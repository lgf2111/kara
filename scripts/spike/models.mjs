#!/usr/bin/env node
// Lists or downloads the spike's candidate weights into models/, which is
// gitignored. Weights are never committed. Usage:
//
//   node scripts/spike/models.mjs list <repo>
//   node scripts/spike/models.mjs fetch [candidate...]
//   node scripts/spike/models.mjs report
//   node scripts/spike/models.mjs lyrics   (English, and Mandarin, which needs uv)
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const HOST = 'https://huggingface.co';
const ROOT = 'models';

/**
 * @typedef {object} Candidate
 * @property {string} id directory under models/
 * @property {string} repo Hugging Face repo
 * @property {string} licence as declared by the repo
 * @property {string} note
 * @property {RegExp} files which paths to take from the repo tree
 */

/** @type {readonly Candidate[]} */
const CANDIDATES = [
  {
    id: 'htdemucs-web',
    repo: 'monteslu/htdemucs-web-onnx',
    licence: 'mit',
    note: 'htdemucs 4-stem, fp16 except Conv/ConvTranspose, 21 chained pieces',
    files: /^(htdemucs_split_manifest\.json|htdemucs_p\d\d\.onnx)$/u,
  },
  {
    id: 'mdx-inst-hq5',
    repo: 'raydotac/AudioSeparatorONNX',
    licence: 'mit (repo); upstream UVR weight provenance undocumented',
    note: 'UVR-MDX-NET-Inst_HQ_5, single file, vocals/instrumental, params in sep_meta',
    files: /^(metadata\.json|UVR-MDX-NET-Inst_HQ_5\.onnx)$/u,
  },
  {
    id: 'whisper-base',
    repo: 'onnx-community/whisper-base',
    licence: 'apache-2.0',
    note: 'whisper-base int8 encoder and merged decoder, same weights on both backends',
    files:
      /^(config\.json|generation_config\.json|preprocessor_config\.json|tokenizer\.json|tokenizer_config\.json|special_tokens_map\.json|added_tokens\.json|normalizer\.json|merges\.txt|vocab\.json|onnx\/(encoder_model_quantized|decoder_model_merged_quantized)\.onnx)$/u,
  },
];

/**
 * @param {string} url
 * @returns {Promise<unknown>}
 */
async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url} -> ${String(response.status)} ${response.statusText}`);
  }
  return response.json();
}

/**
 * @typedef {object} TreeEntry
 * @property {string} path
 * @property {number} size
 */

/**
 * @param {string} repo
 * @returns {Promise<TreeEntry[]>}
 */
async function readTree(repo) {
  const tree = await getJson(`${HOST}/api/models/${repo}/tree/main?recursive=1`);
  if (!Array.isArray(tree)) {
    throw new Error(`unexpected tree for ${repo}`);
  }
  /** @type {TreeEntry[]} */
  const entries = [];
  for (const raw of tree) {
    const entry = /** @type {Record<string, unknown>} */ (raw);
    if (entry['type'] !== 'file') {
      continue;
    }
    const path = typeof entry['path'] === 'string' ? entry['path'] : '';
    const lfs = /** @type {Record<string, unknown> | undefined} */ (entry['lfs']);
    const size =
      typeof lfs?.['size'] === 'number'
        ? lfs['size']
        : typeof entry['size'] === 'number'
          ? entry['size']
          : 0;
    entries.push({ path, size });
  }
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function mib(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

/**
 * @param {string} repo
 * @param {string} path
 * @param {string} destination
 * @param {string} [revision]
 * @returns {Promise<number>}
 */
async function download(repo, path, destination, revision = 'main') {
  const response = await fetch(`${HOST}/${repo}/resolve/${revision}/${path}`);
  if (!response.ok || response.body === null) {
    throw new Error(`${repo}/${path} -> ${String(response.status)} ${response.statusText}`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
  return statSync(destination).size;
}

/**
 * @param {Candidate} candidate
 * @returns {Promise<void>}
 */
async function fetchCandidate(candidate) {
  const wanted = (await readTree(candidate.repo)).filter((entry) => candidate.files.test(entry.path));
  if (wanted.length === 0) {
    throw new Error(`no files matched for ${candidate.repo}`);
  }
  const total = wanted.reduce((sum, entry) => sum + entry.size, 0);
  console.log(`${candidate.id}: ${String(wanted.length)} file(s), ${mib(total)} from ${candidate.repo}`);

  for (const entry of wanted) {
    const target = `${ROOT}/${candidate.id}/${entry.path}`;
    const directory = target.slice(0, target.lastIndexOf('/'));
    mkdirSync(directory, { recursive: true });
    const existing = (() => {
      try {
        return statSync(target).size;
      } catch {
        return 0;
      }
    })();
    if (existing > 0 && (entry.size === 0 || existing === entry.size)) {
      console.log(`  have ${entry.path} (${mib(existing)})`);
      continue;
    }
    const written = await download(candidate.repo, entry.path, target);
    console.log(`  got  ${entry.path} (${mib(written)})`);
  }
}

/**
 * @param {string} directory
 * @returns {{ files: number, bytes: number }}
 */
function measure(directory) {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) {
      continue;
    }
    files += 1;
    bytes += statSync(`${entry.parentPath}/${entry.name}`).size;
  }
  return { files, bytes };
}

/**
 * The lyrics model: one file from a pinned revision, checked against its
 * published hash, then cut into pieces the static host will serve (it refuses
 * anything over 25 MiB) with a manifest the page and the worker read. The
 * pieces are the file's bytes in order; the worker joins them and checks the
 * hash again before it builds a session.
 */
const LYRICS = {
  id: 'lyrics-align',
  repo: 'Xenova/wav2vec2-base-960h',
  revision: 'a19f851b3d42865797e410752b4c570c871e4825',
  path: 'onnx/model_q4f16.onnx',
  sha256: 'd5a7a3e9f32bdb9cca98404fa006d6e4bafae233c3f3171aacbc7a34e90d5f28',
  licence: 'apache-2.0 (facebook/wav2vec2-base-960h)',
  note: 'English letters CTC, 4-bit weights, 16 kHz mono in, 20 ms frames out',
  pieceBytes: 20 * 1024 * 1024,
};

/**
 * Cuts a model's bytes into the pieces the static host will serve and writes
 * the manifest the page and the worker read. `extra` is written into the
 * manifest as well.
 *
 * @param {string} directory
 * @param {Uint8Array} bytes
 * @param {string} source
 * @param {string} licence
 * @param {Record<string, unknown>} [extra]
 */
function writePieces(directory, bytes, source, licence, extra = {}) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const pieces = [];
  for (let at = 0, index = 0; at < bytes.length; at += LYRICS.pieceBytes, index += 1) {
    const file = `lyrics_p${String(index).padStart(2, '0')}.bin`;
    writeFileSync(`${directory}/${file}`, bytes.subarray(at, at + LYRICS.pieceBytes));
    pieces.push({ file });
  }
  writeFileSync(
    `${directory}/lyrics_manifest.json`,
    `${JSON.stringify({ source, licence, bytes: bytes.length, sha256, pieces, ...extra }, null, 2)}\n`,
  );
  return { pieces: pieces.length, sha256 };
}

async function fetchLyricsModel() {
  const directory = `${ROOT}/${LYRICS.id}`;
  const manifestPath = `${directory}/lyrics_manifest.json`;
  try {
    const kept = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (kept.sha256 === LYRICS.sha256) {
      console.log(`${LYRICS.id}: have it (${mib(kept.bytes)})`);
      return;
    }
  } catch {
    // Not fetched yet.
  }
  mkdirSync(directory, { recursive: true });
  const whole = `${directory}/whole.download`;
  const response = await fetch(`${HOST}/${LYRICS.repo}/resolve/${LYRICS.revision}/${LYRICS.path}`);
  if (!response.ok || response.body === null) {
    throw new Error(`${LYRICS.repo}/${LYRICS.path} -> ${String(response.status)} ${response.statusText}`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(whole));
  const bytes = readFileSync(whole);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== LYRICS.sha256) {
    rmSync(whole);
    throw new Error(`${LYRICS.path} has sha256 ${sha256}, expected ${LYRICS.sha256}`);
  }
  rmSync(whole);
  const { pieces } = writePieces(directory, bytes, `${LYRICS.repo}@${LYRICS.revision}/${LYRICS.path}`, LYRICS.licence);
  console.log(`${LYRICS.id}: ${String(pieces)} piece(s), ${mib(bytes.length)} from ${LYRICS.repo}`);
}

/**
 * The Mandarin lyrics model. Its source is PyTorch weights, so the pinned
 * files are fetched, checked, and converted here by convert-mandarin.py with
 * pinned tools (it needs `uv`), then cut like the English one. The converted
 * bytes are not pinned (the converter is not promised to be byte-exact); the
 * manifest carries their hash for the worker to check, and the model's
 * characters, so the page needs no other file.
 */
const LYRICS_ZH = {
  id: 'lyrics-zh',
  repo: 'kehanlu/mandarin-wav2vec2-aishell1',
  revision: '8b883c2d6c241b4557c26686c4a5499f7158570a',
  files: {
    'config.json': '59d804fe088b03156f5d61f92fe3110f36859461e40ee5c39840d7bb4d6e9714',
    'vocab.json': 'b765026e4517de24ff67a450c872ffc3dbc2b78b0971ec7fede20a4b91307f39',
    'pytorch_model.bin': 'fa0d70b8f2da42801417e13cb6170db0b84c608136f2d65428501c0f36acbaf9',
  },
  licence: 'none declared by the repo (wav2vec2 pre-trained on AISHELL-2, fine-tuned on AISHELL-1, Apache-2.0 data); see docs/deploy.md',
  note: 'Mandarin characters CTC (4230 characters), 4-bit weights, 16 kHz mono in, 20 ms frames out',
  tools: ['torch==2.15.0', 'transformers==5.24.0', 'onnx==1.23.2', 'onnxruntime==1.32.0', 'numpy==2.5.5', 'onnx-ir==1.1.0', 'onnxscript==0.7.2'],
};

async function fetchMandarinModel() {
  const directory = `${ROOT}/${LYRICS_ZH.id}`;
  const manifestPath = `${directory}/lyrics_manifest.json`;
  try {
    const kept = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (typeof kept.source === 'string' && kept.source.includes(LYRICS_ZH.revision)) {
      console.log(`${LYRICS_ZH.id}: have it (${mib(kept.bytes)})`);
      return;
    }
  } catch {
    // Not fetched yet.
  }
  const source = `${ROOT}/${LYRICS_ZH.id}-source`;
  mkdirSync(source, { recursive: true });
  for (const [file, expected] of Object.entries(LYRICS_ZH.files)) {
    const target = `${source}/${file}`;
    const have = () => createHash('sha256').update(readFileSync(target)).digest('hex');
    try {
      if (have() === expected) {
        continue;
      }
    } catch {
      // Not here yet.
    }
    await download(LYRICS_ZH.repo, file, target, LYRICS_ZH.revision);
    if (have() !== expected) {
      rmSync(target);
      throw new Error(`${LYRICS_ZH.repo}/${file} is not the pinned file`);
    }
  }
  const run = spawnSync(
    'uv',
    [
      'run',
      '--python',
      '3.12',
      ...LYRICS_ZH.tools.flatMap((tool) => ['--with', tool]),
      'scripts/spike/convert-mandarin.py',
      source,
      `${directory}/converted`,
    ],
    { stdio: 'inherit' },
  );
  if (run.status !== 0) {
    throw new Error('the Mandarin lyrics model could not be converted (it needs uv, https://docs.astral.sh/uv/)');
  }
  const bytes = readFileSync(`${directory}/converted/model.onnx`);
  const tokens = JSON.parse(readFileSync(`${directory}/converted/tokens.json`, 'utf8'));
  const { pieces } = writePieces(
    directory,
    bytes,
    `${LYRICS_ZH.repo}@${LYRICS_ZH.revision}, converted by scripts/spike/convert-mandarin.py`,
    LYRICS_ZH.licence,
    { tokens },
  );
  rmSync(`${directory}/converted`, { recursive: true });
  console.log(`${LYRICS_ZH.id}: ${String(pieces)} piece(s), ${mib(bytes.length)} from ${LYRICS_ZH.repo}`);
}

const [, , command = 'report', ...rest] = process.argv;

if (command === 'list') {
  const repo = rest[0];
  if (repo === undefined) {
    throw new Error('list needs a repo, for example: list onnx-community/whisper-base');
  }
  const entries = await readTree(repo);
  const total = entries.reduce((sum, entry) => sum + entry.size, 0);
  for (const entry of entries) {
    console.log(`${mib(entry.size).padStart(10)}  ${entry.path}`);
  }
  console.log(`${String(entries.length)} file(s), ${mib(total)} total`);
} else if (command === 'grab') {
  const [repo, path, destination] = rest;
  if (repo === undefined || path === undefined || destination === undefined) {
    throw new Error('grab needs <repo> <path> <destination-under-models>');
  }
  const target = `${ROOT}/${destination}`;
  mkdirSync(target.slice(0, target.lastIndexOf('/')), { recursive: true });
  console.log(`got ${path} (${mib(await download(repo, path, target))}) -> ${target}`);
} else if (command === 'fetch') {
  const chosen = rest.length > 0 ? CANDIDATES.filter((c) => rest.includes(c.id)) : CANDIDATES;
  if (chosen.length === 0) {
    throw new Error(`no such candidate: ${rest.join(', ')}`);
  }
  for (const candidate of chosen) {
    await fetchCandidate(candidate);
  }
  const { files, bytes } = measure(ROOT);
  console.log(`models/ now holds ${String(files)} file(s), ${mib(bytes)}`);
} else if (command === 'lyrics') {
  await fetchLyricsModel();
  await fetchMandarinModel();
} else if (command === 'report') {
  for (const candidate of CANDIDATES) {
    console.log(`${candidate.id}\t${candidate.repo}\tlicence ${candidate.licence}\t${candidate.note}`);
  }
  console.log(`${LYRICS.id}\t${LYRICS.repo}\tlicence ${LYRICS.licence}\t${LYRICS.note}`);
  console.log(`${LYRICS_ZH.id}\t${LYRICS_ZH.repo}\tlicence ${LYRICS_ZH.licence}\t${LYRICS_ZH.note}`);
  try {
    const { files, bytes } = measure(ROOT);
    console.log(`models/ holds ${String(files)} file(s), ${mib(bytes)}`);
  } catch {
    console.log('models/ does not exist yet');
  }
} else {
  throw new Error(`unknown command: ${command}`);
}
