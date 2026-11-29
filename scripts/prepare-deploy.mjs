#!/usr/bin/env node
// Fills apps/web/dist with the files the built site fetches from its own
// origin, so a Pages deploy is self-contained: the separation weights, the
// lyrics weights (English and Mandarin), the ONNX runtime and the two audio worklets.
//
//   pnpm --filter ./apps/web build && node scripts/prepare-deploy.mjs
//
// Pages refuses any asset over 25 MiB. The runtime's wasm is bigger, so it is
// shipped gzipped (the worker unzips it), and the plain copy the build emitted
// is removed. Every file is checked against the limit at the end.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const web = join(repoRoot, 'apps/web');
const dist = join(web, 'dist');
const require = createRequire(join(web, 'package.json'));
const LIMIT = 25 * 1024 * 1024;

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`prepare-deploy: ${message}`);
  process.exit(1);
}

/**
 * @param {string} from
 * @param {string} toDir
 * @param {(name: string) => boolean} [keep]
 */
function copyInto(from, toDir, keep = () => true) {
  mkdirSync(toDir, { recursive: true });
  for (const name of readdirSync(from)) {
    if (keep(name) && statSync(join(from, name)).isFile()) {
      copyFileSync(join(from, name), join(toDir, name));
    }
  }
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

if (!existsSync(dist)) {
  fail('apps/web/dist is missing; run the build first');
}

const weights = join(repoRoot, 'models/htdemucs-web');
if (!existsSync(weights)) {
  fail('models/htdemucs-web is missing; fetch it with scripts/spike/models.mjs');
}
/**
 * Copies one model's pieces and writes its sizes.json. The studio page tells
 * the person how big a model is before it fetches it, and a static host will
 * not say so in answer to a HEAD, so the sizes ship beside the pieces.
 *
 * @param {string} from
 * @param {string} name
 * @param {(file: string) => boolean} isPiece
 */
function copyModel(from, name, isPiece) {
  copyInto(from, join(dist, 'weights', name));
  writeFileSync(
    join(dist, 'weights', name, 'sizes.json'),
    JSON.stringify(
      Object.fromEntries(
        readdirSync(from)
          .filter(isPiece)
          .map((file) => [file, statSync(join(from, file)).size]),
      ),
    ),
  );
}

copyModel(weights, 'htdemucs-web', (name) => name.endsWith('.onnx'));

// The lyrics model is optional for a deploy: without it the studio still
// times lyrics roughly, and says the closer matching is not on this site.
const lyricsWeights = join(repoRoot, 'models/lyrics-align');
if (existsSync(join(lyricsWeights, 'lyrics_manifest.json'))) {
  copyModel(lyricsWeights, 'lyrics-align', (name) => name.endsWith('.bin'));
} else {
  console.warn('prepare-deploy: models/lyrics-align is missing, so the site will offer rough lyric timing only; fetch it with scripts/spike/models.mjs lyrics');
}

// The Mandarin lyrics model is optional too: without it, Chinese lyrics get
// rough timing and the studio says the closer matching is not on this site.
const mandarinWeights = join(repoRoot, 'models/lyrics-zh');
if (existsSync(join(mandarinWeights, 'lyrics_manifest.json'))) {
  copyModel(mandarinWeights, 'lyrics-zh', (name) => name.endsWith('.bin'));
} else {
  console.warn('prepare-deploy: models/lyrics-zh is missing, so Chinese lyrics will get rough timing only; fetch it with scripts/spike/models.mjs lyrics (it needs uv)');
}

const ort = dirname(require.resolve('onnxruntime-web'));
const ortOut = join(dist, 'spike-ort');
copyInto(ort, ortOut, (name) => name === 'ort-wasm-simd-threaded.asyncify.mjs');
writeFileSync(
  join(ortOut, 'ort-wasm-simd-threaded.asyncify.wasm.gz'),
  gzipSync(readFileSync(join(ort, 'ort-wasm-simd-threaded.asyncify.wasm')), { level: 9 }),
);

// The studio page plays through the extension's two audio worklets, which are
// plain files the page loads by URL. The player worklet is a build of its own
// (a worklet cannot have an import in it), made here into a scratch folder so
// nothing else the extension's build emits lands in the site.
const extension = join(repoRoot, 'apps/extension');
const extensionRequire = createRequire(join(extension, 'package.json'));
const viteBin = join(dirname(extensionRequire.resolve('vite/package.json')), 'bin/vite.js');
const scratch = mkdtempSync(join(tmpdir(), 'kara-worklet-'));
const built = spawnSync(process.execPath, [viteBin, 'build', '--outDir', scratch], {
  cwd: extension,
  stdio: 'inherit',
  env: { ...process.env, KARA_EXT_TARGET: 'stem-player' },
});
if (built.status !== 0 || !existsSync(join(scratch, 'stem-player.js'))) {
  fail('the stem-player worklet did not build');
}
copyFileSync(join(scratch, 'stem-player.js'), join(dist, 'stem-player.js'));
rmSync(scratch, { recursive: true, force: true });
copyFileSync(
  join(dirname(extensionRequire.resolve('signalsmith-stretch')), 'SignalsmithStretch.mjs'),
  join(dist, 'signalsmith-stretch.js'),
);

// The build emits the runtime wasm as an asset too, but the worker is given
// the unzipped bytes and never fetches it.
for (const file of readdirSync(join(dist, 'assets'))) {
  const path = join(dist, 'assets', file);
  if (file.endsWith('.wasm') && statSync(path).size > LIMIT) {
    rmSync(path);
  }
}

const tooBig = filesUnder(dist).filter((path) => statSync(path).size > LIMIT);
if (tooBig.length > 0) {
  fail(`over the 25 MiB asset limit: ${tooBig.join(', ')}`);
}
console.log(`prepare-deploy: ${String(filesUnder(dist).length)} files, none over 25 MiB`);
