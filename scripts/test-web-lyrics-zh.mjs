#!/usr/bin/env node
// Kara Studio's lyrics card with Chinese lyrics, measured in a real browser.
//
// It builds the site, adds the deploy-only files (the separation model, both
// lyrics models, the runtime and the worklets), serves the result on loopback
// and drives one song through Align lyrics with a Mandarin paste: the card
// says the lyrics are Chinese and how big the Mandarin model is before the
// download, only the Mandarin model is fetched (from this origin, in the
// pieces its manifest lists), every line is matched to the voice, each line
// keeps a time for every character (traditional characters included), the
// model's file is not the English one, and the page makes no other request.
//
// The song is synthesised here: each line is spoken by the system's Mandarin
// voice (macOS `say -v Tingting`), so where every line starts is known to the
// sample, and it is laid over a bed of tones and noise made by ffmpeg, so the
// separation has something to take the voice out of. Speech is not singing, so
// the accuracy it reports is for speech. It lands in the gitignored
// fixtures/generated/. Nothing in it is anyone's recording.
//
// Not part of `pnpm run verify`: it needs macOS, the Playwright browser, the
// models and a minute of real work.
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const webRoot = join(repoRoot, 'apps/web');
const FIXTURE = join(repoRoot, 'fixtures/generated/lyrics-zh-spoken.wav');
const TRUTH = join(repoRoot, 'fixtures/generated/lyrics-zh-spoken.json');
const SEPARATION_TIMEOUT = 600_000;
const RATE = 44_100;
const VOICE = 'Tingting';

/** What is spoken, line by line; the blank line is a section break. */
const SPOKEN = [
  '清晨的阳光照在小河边',
  '我们一起走过长长的街',
  '每一扇窗里都有故事',
  '',
  '唱一首歌带我回家乡',
  '风吹过了远处的山岗',
  '',
  '月亮挂在高高的树上',
  '纸船慢慢地漂回家',
];
/** What is pasted: the same lines, two of them in traditional characters. */
const PASTED = [
  '清晨的阳光照在小河边',
  '我們一起走過長長的街',
  '每一扇窗里都有故事',
  '',
  '唱一首歌帶我回家鄉',
  '风吹过了远处的山岗',
  '',
  '月亮挂在高高的树上 (啊)',
  '纸船慢慢地漂回家',
];

const requireFromWeb = createRequire(join(webRoot, 'package.json'));
const viteBin = join(dirname(requireFromWeb.resolve('vite/package.json')), 'bin/vite.js');

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`test-web-lyrics-zh: ${message}`);
  process.exit(1);
}

/** @param {unknown} detail */
const show = (detail) => (typeof detail === 'object' ? JSON.stringify(detail) : String(detail));

/** @param {boolean} ok @param {string} what @param {unknown} detail */
function check(ok, what, detail) {
  if (!ok) {
    fail(`${what} (measured ${show(detail)})`);
  }
  console.log(`  ok  ${what}: ${show(detail)}`);
}

if (!existsSync(join(repoRoot, 'models/htdemucs-web'))) {
  fail('models/htdemucs-web (scripts/spike/models.mjs fetch htdemucs-web) is missing');
}
if (!existsSync(join(repoRoot, 'models/lyrics-zh/lyrics_manifest.json'))) {
  fail('models/lyrics-zh (scripts/spike/models.mjs lyrics) is missing');
}
if (spawnSync('say', ['-v', '?'], { encoding: 'utf8' }).stdout?.includes(VOICE) !== true) {
  fail(`this needs the macOS voice "${VOICE}" to speak the fixture`);
}

/** @param {string} file @returns {Float32Array} mono at RATE */
function readMono(file) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'], {
    maxBuffer: 1 << 30,
  });
  return new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4).slice();
}

/** @param {Float32Array} samples */
function trimSilence(samples) {
  let from = 0;
  let to = samples.length;
  while (from < to && Math.abs(samples[from] ?? 0) < 0.01) from += 1;
  while (to > from && Math.abs(samples[to - 1] ?? 0) < 0.01) to -= 1;
  return samples.slice(from, to);
}

/**
 * Speaks each line on its own, lays them end to end with gaps and an intro,
 * and writes the start and end of every line.
 * @returns {{ lines: { text: string, start: number, end: number }[], seconds: number }}
 */
function makeFixture() {
  if (existsSync(FIXTURE) && existsSync(TRUTH)) {
    return JSON.parse(readFileSync(TRUTH, 'utf8'));
  }
  mkdirSync(dirname(FIXTURE), { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), 'kara-lyrics-zh-'));
  /** @type {Float32Array[]} */
  const parts = [new Float32Array(RATE * 3)];
  /** @type {{ text: string, start: number, end: number }[]} */
  const lines = [];
  let clock = 3;
  let index = 0;
  for (const text of SPOKEN) {
    if (text === '') {
      parts.push(new Float32Array(Math.round(RATE * 2.5)));
      clock += 2.5;
      continue;
    }
    const file = join(scratch, `line-${String(index)}.aiff`);
    execFileSync('say', ['-v', VOICE, '-o', file, text]);
    const voice = trimSilence(readMono(file));
    lines.push({ text, start: clock, end: clock + voice.length / RATE });
    parts.push(voice);
    clock += voice.length / RATE;
    const gap = 0.6 + (index % 3) * 0.4;
    parts.push(new Float32Array(Math.round(RATE * gap)));
    clock += gap;
    index += 1;
  }
  parts.push(new Float32Array(RATE * 3));
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const vocal = new Float32Array(total);
  let at = 0;
  for (const part of parts) {
    vocal.set(part, at);
    at += part.length;
  }
  const vocalFile = join(scratch, 'vocal.f32');
  writeFileSync(vocalFile, Buffer.from(vocal.buffer));
  const seconds = total / RATE;
  // The bed: two tones and pink noise, under the voice.
  execFileSync('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'f32le', '-ar', String(RATE), '-ac', '1', '-i', vocalFile,
    '-f', 'lavfi', '-i', `sine=frequency=110:duration=${String(seconds)}:sample_rate=${String(RATE)}`,
    '-f', 'lavfi', '-i', `sine=frequency=165:duration=${String(seconds)}:sample_rate=${String(RATE)}`,
    '-f', 'lavfi', '-i', `anoisesrc=color=pink:duration=${String(seconds)}:sample_rate=${String(RATE)}:amplitude=0.3`,
    '-filter_complex',
    '[0]volume=0.9[v];[1][2][3]amix=inputs=3:normalize=0:weights=0.12 0.10 0.08[bed];[v][bed]amix=inputs=2:normalize=0,aformat=channel_layouts=stereo[out]',
    '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', String(RATE), FIXTURE,
  ]);
  rmSync(scratch, { recursive: true, force: true });
  const truth = { lines, seconds };
  writeFileSync(TRUTH, `${JSON.stringify(truth, null, 2)}\n`);
  return truth;
}

const truth = makeFixture();
console.log(`fixture ${relative(repoRoot, FIXTURE)}: ${truth.seconds.toFixed(1)} s, ${String(truth.lines.length)} lines`);

const build = spawnSync(process.execPath, [viteBin, 'build'], { cwd: webRoot, stdio: 'inherit', env: process.env });
if (build.status !== 0) {
  fail('the site build failed');
}
const deploy = spawnSync(process.execPath, ['scripts/prepare-deploy.mjs'], { cwd: repoRoot, stdio: 'inherit', env: process.env });
if (deploy.status !== 0) {
  fail('prepare-deploy.mjs failed');
}
const sizes = JSON.parse(readFileSync(join(webRoot, 'dist/weights/lyrics-zh/sizes.json'), 'utf8'));
const modelBytes = Object.values(sizes).reduce((sum, size) => sum + Number(size), 0);
check(modelBytes > 0, 'the deploy says how big the Mandarin model is', `${String(modelBytes)} bytes`);

const headersText = readFileSync(join(webRoot, 'public/_headers'), 'utf8');
const expectedCsp = /^\s*Content-Security-Policy:\s*(.+)$/mu.exec(headersText)?.[1]?.trim() ?? '';

const vite = await import(requireFromWeb.resolve('vite'));
const server = await vite.preview({
  root: webRoot,
  configFile: join(webRoot, 'vite.config.ts'),
  preview: { host: '127.0.0.1', port: 0 },
});
const address = server.resolvedUrls?.local?.[0] ?? null;
if (address === null) {
  fail('the preview server did not say its address');
}
const origin = address.replace(/\/$/u, '');

// WebGPU in headless Chromium, so the model runs where a visitor's would.
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu'] });

/** @param {import('playwright').Page} page @param {string} expression @param {number} timeout */
async function waitUntil(page, expression, timeout) {
  const until = Date.now() + timeout;
  for (;;) {
    if ((await page.evaluate(expression)) === true) {
      return;
    }
    if (Date.now() > until) {
      fail(`timed out waiting for ${expression}`);
    }
    await page.waitForTimeout(100);
  }
}

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript({
    content: `
      window.__karaCsp = [];
      document.addEventListener('securitypolicyviolation', (event) => {
        window.__karaCsp.push({ directive: event.violatedDirective, blocked: event.blockedURI });
      });
    `,
  });
  /** @type {string[]} */
  const requests = [];
  /** @type {string[]} */
  const problems = [];
  context.on('request', (request) => {
    requests.push(request.url());
    if (/^(?:https?|wss?):/u.test(request.url()) && new URL(request.url()).origin !== origin) {
      problems.push(`foreign request ${request.url()}`);
    }
  });
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.push(`console ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => {
    problems.push(`page ${error.message}`);
  });
  page.on('requestfailed', (request) => {
    problems.push(`failed ${request.url()}`);
  });
  const response = await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
  const servedCsp = (await response?.allHeaders())?.['content-security-policy'] ?? '';
  check(servedCsp === expectedCsp, 'the page is served with the policy in public/_headers, unchanged', servedCsp);

  const before = Number(await page.evaluate('window.__karaStudio.state().song'));
  await page.locator('#file').setInputFiles(FIXTURE);
  await waitUntil(
    page,
    `(() => { const s = window.__karaStudio.state(); return s.song > ${String(before)} && !document.querySelector('#mixer').hidden && ['ready', 'hit'].includes(s.cache) && s.duration > 0; })()`,
    SEPARATION_TIMEOUT,
  );
  await page.locator('.lyrics-card').waitFor({ timeout: 15_000 });

  const text = PASTED.join('\n');
  await page.locator('.lyrics-card textarea').fill(text);
  await page.getByText('These lyrics are in Chinese.').waitFor({ timeout: 15_000 });
  const said = (await page.locator('.lyrics-card').textContent()) ?? '';
  check(
    said.includes(`The first time, Align lyrics downloads the Mandarin lyrics model (${(modelBytes / 1_000_000).toFixed(1)} MB)`),
    'before the download: the card says the lyrics are Chinese and how big the Mandarin model is',
    said.match(/These lyrics are in Chinese\.[^.]*\./u)?.[0] ?? said,
  );
  check(!said.includes('not in the Latin alphabet'), 'before the download: no warning that the lyrics get rough timing', 'none');
  check(
    !requests.some((url) => /\/weights\/lyrics-(?:zh|align)\/.+\.bin$/u.test(url)),
    'before the download: nothing of either lyrics model is fetched',
    'none',
  );

  const started = Date.now();
  await page.getByRole('button', { name: 'Align lyrics' }).click();
  await page.locator('.lyrics-card [role="progressbar"]').waitFor({ timeout: 10_000 });
  await page.locator('.lyrics-card ol[aria-label="Lyric lines"]').waitFor({ timeout: 300_000 });
  const seconds = (Date.now() - started) / 1000;
  const modelRequests = requests.filter((url) => url.includes('/weights/lyrics-zh/'));
  check(modelRequests.length >= 5 && modelRequests.every((url) => url.startsWith(origin)), 'align: the Mandarin model came from this origin', modelRequests.length);
  check(!requests.some((url) => /\/weights\/lyrics-align\/.+\.bin$/u.test(url)), 'align: the English model was not fetched', 'none');

  await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.method === 'aligned'`, 3000);
  const lyrics = /** @type {any} */ (
    await page.evaluate(`Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0].lyrics`)
  );
  check(lyrics.lines.length === truth.lines.length, 'align: every pasted line is matched and kept with the song', lyrics.lines.length);
  const errors = lyrics.lines.map((/** @type {any} */ line, /** @type {number} */ index) => Math.abs(line.a - (truth.lines[index]?.start ?? 0)));
  const mean = errors.reduce((/** @type {number} */ sum, /** @type {number} */ error) => sum + error, 0) / errors.length;
  console.log(`  accuracy on spoken lines: mean ${mean.toFixed(3)} s, worst ${Math.max(...errors).toFixed(2)} s, ${seconds.toFixed(1)} s to align`);
  check(Math.max(...errors) <= 0.75, 'align: every line starts within three quarters of a second of where it is spoken', errors.map((/** @type {number} */ e) => Number(e.toFixed(2))));

  // Each line keeps a time for every character, in order, inside the line.
  const wordsOk = lyrics.lines.every((/** @type {any} */ line, /** @type {number} */ index) => {
    const words = line.w ?? [];
    const joined = words.map((/** @type {any[]} */ word) => word[0]).join('');
    const ordered = words.every((/** @type {any[]} */ word, /** @type {number} */ at) => at === 0 || word[1] >= words[at - 1][1]);
    return joined === PASTED.filter((row) => row !== '')[index] && ordered;
  });
  check(wordsOk, 'align: every line keeps its characters, in order, each with a start time', lyrics.lines[1]?.w?.slice(0, 4));

  const done = (await page.locator('.lyrics-card').textContent()) ?? '';
  check(/Matched \d+ lines to the voice, as Chinese/u.test(done), 'align: the card says the lines were matched as Chinese', done.match(/Matched[^.]*\./u)?.[0] ?? '');

  const csp = /** @type {unknown[]} */ (await page.evaluate('window.__karaCsp ?? []'));
  check(problems.length === 0, 'no console error, uncaught error, failed or foreign request', problems);
  check(csp.length === 0, 'no CSP violation', csp);
  await context.close();
  console.log('test-web-lyrics-zh: every check passed');
} finally {
  await browser.close();
  await new Promise((resolve) => {
    server.httpServer.close(() => {
      resolve(undefined);
    });
  });
}
