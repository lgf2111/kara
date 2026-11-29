#!/usr/bin/env node
// Kara Studio's lyrics card, measured in a real browser.
//
// It builds the site, adds the deploy-only files (both models, the runtime and
// the worklets), serves the result on loopback and drives one song through the
// card's whole life: the empty card, a pasted lyric lined up by the lyrics
// model, the lit line following play, pause and seeks both ways and a tap on a
// line, the list scrolled by hand and Follow, a line nudged and reset, a
// reload that brings the lyrics back from the list of songs without timing
// them again, rough timing, Remove lyrics, timestamped lyrics (shown at once
// with no model and no worker, all lines moved by the offset buttons and
// synced to the playhead, and the highlight's glide and the list's scroll
// sampled every frame for smoothness), and Clear all taking the lyrics
// with the song. A small MIDI score built in the test is then imported: its
// tracks and parts, the preview, tap and nudge, lyrics timed from it, the duet
// badge following the part, the automatic fit on the fixture's vocals with the
// page's frames sampled, and the score removed with the song. Light and dark,
// at a phone and a desktop width.
//
// The song is synthesised here: each line is sung by the system's singing
// voice (macOS `say`), so where every line starts is known to the sample, and
// it is laid over a bed of tones and noise made by ffmpeg, so the separation
// has something to take the voice out of. It lands in the gitignored
// fixtures/generated/. Nothing in it is anyone's recording.
//
// Screenshots and accessibility snapshots go to the gitignored
// test-results/web-lyrics/. This is not part of `pnpm run verify`: it needs
// macOS, the Playwright browser, both models and a minute of real work.
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const webRoot = join(repoRoot, 'apps/web');
const shotDir = join(repoRoot, 'test-results/web-lyrics');
const FIXTURE = join(repoRoot, 'fixtures/generated/lyrics-sung.wav');
const TRUTH = join(repoRoot, 'fixtures/generated/lyrics-sung.json');
const TITLE = 'lyrics-sung';
const SEPARATION_TIMEOUT = 600_000;
const RATE = 44_100;

/** Lines written for this test; the blank lines are section breaks. */
const LYRICS = [
  'The morning light is on the river',
  'We walk together down the road',
  'And every window holds a story',
  '',
  'Sing it loud and sing it slow',
  'Carry me where the rivers go',
  '',
  'The city sleeps beneath the thunder',
  'A paper boat is sailing home',
  '',
  'Sing it loud and sing it slow',
  'Carry me where the rivers go',
].join('\n');
/** Sung before "The city sleeps", and not in the pasted text. */
const AD_LIB = 'oh oh oh yeah';
const VOICE = 'Good News';

const requireFromWeb = createRequire(join(webRoot, 'package.json'));
const viteBin = join(dirname(requireFromWeb.resolve('vite/package.json')), 'bin/vite.js');

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`test-web-lyrics: ${message}`);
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

for (const [path, what] of [
  [join(repoRoot, 'models/htdemucs-web'), 'models/htdemucs-web (scripts/spike/models.mjs fetch htdemucs-web)'],
  [join(repoRoot, 'models/lyrics-align/lyrics_manifest.json'), 'models/lyrics-align (scripts/spike/models.mjs lyrics)'],
]) {
  if (!existsSync(path ?? '')) {
    fail(`${what ?? ''} is missing`);
  }
}
if (spawnSync('say', ['-v', '?'], { encoding: 'utf8' }).stdout?.includes(VOICE) !== true) {
  fail(`this needs the macOS voice "${VOICE}" to sing the fixture`);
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
 * Sings each line on its own, lays them end to end with gaps, an intro and an
 * ad-lib, and writes the start and end of every line.
 * @returns {{ lines: { text: string, start: number, end: number }[], seconds: number }}
 */
function makeFixture() {
  if (existsSync(FIXTURE) && existsSync(TRUTH)) {
    return JSON.parse(readFileSync(TRUTH, 'utf8'));
  }
  mkdirSync(dirname(FIXTURE), { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), 'kara-lyrics-'));
  /** @param {string} text @param {string} name */
  const sing = (text, name) => {
    const file = join(scratch, `${name}.aiff`);
    execFileSync('say', ['-v', VOICE, '-o', file, text]);
    return trimSilence(readMono(file));
  };
  /** @type {Float32Array[]} */
  const parts = [new Float32Array(RATE * 3)];
  /** @type {{ text: string, start: number, end: number }[]} */
  const lines = [];
  let clock = 3;
  let index = 0;
  for (const text of LYRICS.split('\n')) {
    if (text === '') {
      parts.push(new Float32Array(Math.round(RATE * 2.5)));
      clock += 2.5;
      continue;
    }
    if (text.startsWith('The city')) {
      const extra = sing(AD_LIB, 'ad-lib');
      parts.push(extra, new Float32Array(Math.round(RATE * 0.8)));
      clock += extra.length / RATE + 0.8;
    }
    const voice = sing(text, `line-${String(index)}`);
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
  // The bed: two tones and pink noise per side, under the voice.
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
const sizes = JSON.parse(readFileSync(join(webRoot, 'dist/weights/lyrics-align/sizes.json'), 'utf8'));
const modelBytes = Object.values(sizes).reduce((sum, size) => sum + Number(size), 0);
check(modelBytes > 0, 'the deploy says how big the lyrics model is', `${String(modelBytes)} bytes`);

const headersText = readFileSync(join(webRoot, 'public/_headers'), 'utf8');
const expectedCsp = /^\s*Content-Security-Policy:\s*(.+)$/mu.exec(headersText)?.[1]?.trim() ?? '';

await mkdir(shotDir, { recursive: true });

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

// WebGPU in headless Chromium, so the lyrics model runs where a visitor's would.
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu'] });

const INIT = `
  window.__karaCsp = [];
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__karaCsp.push({ directive: event.violatedDirective, blocked: event.blockedURI });
  });
`;

/** @typedef {{ console: string[], page: string[], foreign: string[], failed: string[], requests: string[] }} Problems */

/** @param {import('playwright').BrowserContext} context @param {Problems} problems */
async function openPage(context, problems) {
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.console.push(message.text());
    }
  });
  page.on('pageerror', (error) => {
    problems.page.push(error.message);
  });
  page.on('requestfailed', (request) => {
    problems.failed.push(`${request.url()} ${request.failure()?.errorText ?? ''}`);
  });
  return page;
}

/** @param {import('playwright').Page} page @param {string} expression @param {number} timeout */
async function waitUntil(page, expression, timeout) {
  const until = Date.now() + timeout;
  for (;;) {
    if ((await page.evaluate(expression)) === true) {
      return;
    }
    if (Date.now() > until) {
      const state = await page.evaluate('window.__karaStudio?.state() ?? null').catch(() => null);
      fail(`timed out waiting for ${expression} (studio ${show(state)})`);
    }
    await page.waitForTimeout(100);
  }
}

/** @param {import('playwright').Page} page */
async function settle(page) {
  await page.evaluate('document.fonts.ready.then(() => true)');
  await page.waitForTimeout(300);
}

/** @param {import('playwright').Page} page */
async function axSnapshot(page) {
  const client = await page.context().newCDPSession(page);
  try {
    const { nodes } = await client.send('Accessibility.getFullAXTree');
    return nodes
      .filter((node) => node.ignored !== true)
      .map((node) => ({ role: String(node.role?.value ?? ''), name: String(node.name?.value ?? '') }));
  } finally {
    await client.detach();
  }
}

/** @param {import('playwright').Page} page @param {string} label */
async function layoutChecks(page, label) {
  const metrics = /** @type {{ scrollWidth: number, innerWidth: number, small: { name: string, width: number, height: number }[], card: boolean }} */ (
    await page.evaluate(`(() => {
      const card = document.querySelector('.lyrics-card');
      const small = card === null ? [] : [...card.querySelectorAll('button, textarea')]
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return box.width > 1 && box.height > 1 && getComputedStyle(element).visibility !== 'hidden';
        })
        .map((element) => {
          const box = element.getBoundingClientRect();
          return { name: element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 30) ?? '', width: Math.round(box.width), height: Math.round(box.height) };
        })
        .filter((target) => target.width < 44 || target.height < 44);
      return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, small, card: card !== null };
    })()`)
  );
  check(metrics.card, `${label}: the lyrics card is on the page`, metrics.card);
  check(metrics.scrollWidth <= metrics.innerWidth + 1, `${label}: no horizontal scroll`, `${String(metrics.scrollWidth)} in ${String(metrics.innerWidth)}`);
  if (page.viewportSize()?.width === 390) {
    check(metrics.small.length === 0, `${label}: every lyrics target is at least 44px on a phone`, metrics.small);
  }
}

/** @param {import('playwright').Page} page */
const themeButton = (page) => page.getByRole('button', { name: /^Switch to (?:dark|light) mode$/u });

/**
 * Both widths in the current theme, then both again in the other theme.
 * @param {import('playwright').Page} page @param {string} label
 */
async function captureBoth(page, label) {
  for (const theme of ['light', 'dark']) {
    const want = theme === 'dark';
    const dark = await page.evaluate("document.documentElement.classList.contains('dark')");
    if (dark !== want) {
      await themeButton(page).click();
      await waitUntil(page, `document.documentElement.classList.contains('dark') === ${String(want)}`, 3000);
    }
    for (const [width, height] of [[1280, 900], [390, 844]]) {
      await page.setViewportSize({ width: width ?? 1280, height: height ?? 900 });
      await page.locator('.lyrics-card').scrollIntoViewIfNeeded();
      await settle(page);
      await layoutChecks(page, `${label} ${theme} ${String(width)}`);
      const path = join(shotDir, `${label}-${theme}-${String(width)}x${String(height)}.png`);
      await page.screenshot({ path, fullPage: true, animations: 'disabled' });
      console.log(`screenshot ${relative(repoRoot, path)}`);
      const ax = await axSnapshot(page);
      await writeFile(join(shotDir, `ax-${label}-${theme}-${String(width)}.json`), `${JSON.stringify(ax, null, 2)}\n`);
    }
  }
  if (await page.evaluate("document.documentElement.classList.contains('dark')")) {
    await themeButton(page).click();
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

/** @param {import('playwright').Page} page @returns {Promise<{ position: number, playing: boolean, duration: number, song: number, cache: string | null, vocalsGate: number, vocalsLevel: number, vocalsGain: number }>} */
const studio = async (page) => /** @type {any} */ (await page.evaluate('window.__karaStudio.state()'));

/** The lit line, as the list marks it, or -1. @param {import('playwright').Page} page @returns {Promise<number>} */
const litLine = async (page) =>
  Number(await page.evaluate(`(() => {
    const lit = document.querySelector('.lyrics-card [aria-current="true"]');
    return lit === null ? -1 : Number(lit.closest('li').dataset.line);
  })()`));

/** The stored lyrics for the one song in the list. @param {import('playwright').Page} page */
const stored = async (page) =>
  /** @type {any} */ (await page.evaluate(`(() => {
    const notes = JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}');
    const note = Object.values(notes)[0];
    return note?.lyrics ?? null;
  })()`));

/**
 * Waits until the kept start of line `index` is `seconds`: the save is a
 * write after the click, not part of it.
 * @param {import('playwright').Page} page @param {number} index @param {number} seconds
 */
const keptStart = (page, index, seconds) =>
  waitUntil(
    page,
    `(() => {
      const note = Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0];
      const line = note?.lyrics?.lines?.[${String(index)}];
      return line !== undefined && Math.abs(line.a - ${String(seconds)}) < 0.002;
    })()`,
    3000,
  );

/** Clicks the waveform at `seconds`. @param {import('playwright').Page} page @param {number} seconds */
async function seekWave(page, seconds) {
  const wave = page.locator('#wave');
  await wave.scrollIntoViewIfNeeded();
  const box = await wave.boundingBox();
  const { duration } = await studio(page);
  if (box === null || duration === 0) {
    fail('the waveform is not on screen');
  }
  await wave.click({ position: { x: (seconds / duration) * box.width, y: box.height / 2 } });
}

/** @param {{ start: number }[]} got */
function accuracy(got) {
  const errors = got.map((line, index) => Math.abs(line.start - (truth.lines[index]?.start ?? 0)));
  return {
    meanSeconds: Number((errors.reduce((sum, error) => sum + error, 0) / errors.length).toFixed(3)),
    worstSeconds: Number(Math.max(...errors).toFixed(2)),
    within500ms: `${String(errors.filter((error) => error <= 0.5).length)}/${String(errors.length)}`,
    within1s: `${String(errors.filter((error) => error <= 1).length)}/${String(errors.length)}`,
    byLine: got.map((line, index) => `${line.start.toFixed(2)}/${(truth.lines[index]?.start ?? 0).toFixed(2)}`),
  };
}

/** `[mm:ss.xx]` for `seconds`. @param {number} seconds */
function lrcTag(seconds) {
  const hundredths = Math.round(seconds * 100);
  const minutes = Math.floor(hundredths / 6000);
  return `[${String(minutes).padStart(2, '0')}:${((hundredths % 6000) / 100).toFixed(2).padStart(5, '0')}]`;
}

/** Where the instrumental marker goes: after the fifth line, before the ad-lib. */
const INTERLUDE_AFTER = 4;

/**
 * The fixture's lines as a timestamped paste, with the page text a real one
 * has around it, an instrumental marker and an empty tag that ends the last
 * line.
 */
function makeLrc() {
  const rows = ['Lyrics lyrics-sung.lrc Test Voice', '[ar: Test Voice]', '[ti: lyrics-sung]', `[length: ${lrcTag(truth.seconds).slice(1, 6)}]`, ''];
  truth.lines.forEach((/** @type {{ text: string, start: number, end: number }} */ line, index) => {
    rows.push(`${lrcTag(line.start)}${line.text}`);
    if (index === INTERLUDE_AFTER) {
      rows.push(`${lrcTag(line.end + 0.2)}*instrumental*`);
    }
  });
  rows.push(lrcTag((truth.lines.at(-1)?.end ?? 0) + 0.3), '', 'Year of Release: 2026');
  return rows.join('\n');
}

/**
 * Records, every frame, the lit line, the list's scroll and where the
 * highlight is drawn, until {@link stopSampling}.
 */
const START_SAMPLING = `(() => {
  const list = document.querySelector('.lyrics-card ol[aria-label="Lyric lines"]');
  const pill = list.previousElementSibling;
  const box = list.parentElement.parentElement;
  const samples = [];
  window.__karaSamples = samples;
  window.__karaSampling = true;
  const tick = () => {
    if (!window.__karaSampling) return;
    const lit = document.querySelector('.lyrics-card [aria-current="true"]');
    const style = getComputedStyle(pill);
    samples.push({
      t: performance.now(),
      lit: lit === null ? -1 : Number(lit.closest('li').dataset.line),
      top: box.scrollTop,
      y: new DOMMatrix(style.transform).m42,
      opacity: Number(style.opacity),
    });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
})()`;

/** @param {import('playwright').Page} page @returns {Promise<{ t: number, lit: number, top: number, y: number, opacity: number }[]>} */
const stopSampling = async (page) =>
  /** @type {any} */ (await page.evaluate('(() => { window.__karaSampling = false; return window.__karaSamples; })()'));

/** A frame at 60 Hz, which steps are scaled to so a late frame is not counted as a jump. */
const FRAME_MS = 1000 / 60;
/**
 * The most the list's scroll or the highlight may move in one frame. A row is
 * at least 44 px tall, so a step of half a row or more in one frame is a
 * jump to the eye, not a glide.
 */
const SMOOTH_STEP = 22;

/**
 * What the samples say about smoothness: the lit lines in the order they were
 * lit, the sampling rate, and the biggest step per 60 Hz frame and the
 * biggest step backwards of the scroll and of the highlight.
 * @param {{ t: number, lit: number, top: number, y: number, opacity: number }[]} samples
 */
function smoothness(samples) {
  const order = samples.map((sample) => sample.lit).filter((lit, index, all) => index === 0 || lit !== all[index - 1]);
  let scrollStep = 0;
  let scrollBack = 0;
  let glideStep = 0;
  let glideBack = 0;
  let longestFrame = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const before = samples[index - 1];
    const after = samples[index];
    if (before === undefined || after === undefined) continue;
    const frames = Math.max(1, (after.t - before.t) / FRAME_MS);
    longestFrame = Math.max(longestFrame, after.t - before.t);
    scrollStep = Math.max(scrollStep, Math.abs(after.top - before.top) / frames);
    scrollBack = Math.max(scrollBack, before.top - after.top);
    if (before.opacity > 0.99 && after.opacity > 0.99) {
      glideStep = Math.max(glideStep, Math.abs(after.y - before.y) / frames);
      glideBack = Math.max(glideBack, before.y - after.y);
    }
  }
  const first = samples[0]?.t ?? 0;
  const last = samples.at(-1)?.t ?? 0;
  return {
    order,
    hertz: Math.round(samples.length / Math.max(0.001, (last - first) / 1000)),
    longestFrameMs: Math.round(longestFrame),
    scrolled: Math.round((samples.at(-1)?.top ?? 0) - (samples[0]?.top ?? 0)),
    scrollStepPerFrame: Number(scrollStep.toFixed(1)),
    scrollBack: Number(scrollBack.toFixed(1)),
    glided: Math.round((samples.at(-1)?.y ?? 0) - (samples[0]?.y ?? 0)),
    glideStepPerFrame: Number(glideStep.toFixed(1)),
    glideBack: Number(glideBack.toFixed(1)),
    lowestOpacity: Math.min(...samples.map((sample) => sample.opacity)),
  };
}


/** @param {number} value @returns {number[]} a MIDI variable-length quantity */
function vlq(value) {
  const out = [value & 0x7f];
  let rest = value >> 7;
  while (rest > 0) {
    out.unshift((rest & 0x7f) | 0x80);
    rest >>= 7;
  }
  return out;
}

/**
 * A small score built byte by byte: a Piano track of chords, a Tenor and a
 * Soprano. Each sung line of the fixture is a phrase of four notes that starts
 * where the line starts, on the score's own clock, which is the song's less
 * `lead` seconds. 120 bpm at 480 ticks a quarter is 960 ticks a second.
 * @param {number[]} tenorLines @param {number[]} sopranoLines @param {number} lead
 */
function makeMidi(tenorLines, sopranoLines, lead) {
  const ticks = (/** @type {number} */ seconds) => Math.round(seconds * 960);
  const text = (/** @type {string} */ value) => [...Buffer.from(value, 'utf8')];
  const chunk = (/** @type {number[]} */ body) => [0x4d, 0x54, 0x72, 0x6b, 0, 0, (body.length >> 8) & 255, body.length & 255, ...body];
  /** @param {string} title @param {number} channel @param {number[]} lines @param {number} base */
  const sungTrack = (title, channel, lines, base) => {
    /** @type {number[]} */
    const body = [0, 0xff, 0x03, title.length, ...text(title)];
    let clock = 0;
    for (const index of lines) {
      const line = /** @type {{ start: number, end: number }} */ (truth.lines[index]);
      const from = line.start - lead;
      const length = Math.max(0.5, line.end - line.start - 0.3);
      for (let note = 0; note < 4; note += 1) {
        const start = ticks(from + (length * note) / 4);
        const end = ticks(from + (length * (note + 0.85)) / 4);
        const key = base + (/** @type {number[]} */ ([0, 2, 4, 2])[note] ?? 0);
        body.push(...vlq(start - clock), 0x90 | channel, key, 80, ...vlq(end - start), 0x80 | channel, key, 0);
        clock = end;
      }
    }
    body.push(0, 0xff, 0x2f, 0);
    return chunk(body);
  };
  /** @type {number[]} */
  const piano = [0, 0xff, 0x03, 5, ...text('Piano')];
  let clock = 0;
  for (let at = 0; at < 24; at += 1) {
    const start = ticks(at * 2);
    piano.push(...vlq(start - clock), 0x92, 48 + (at % 4) * 3, 60, ...vlq(480), 0x82, 48 + (at % 4) * 3, 0);
    clock = start + 480;
  }
  piano.push(0, 0xff, 0x2f, 0);
  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 4, 0x01, 0xe0];
  const tempo = chunk([0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0, 0xff, 0x2f, 0]);
  return Buffer.from([...header, ...tempo, ...sungTrack('Tenor', 0, tenorLines, 55), ...sungTrack('Soprano', 1, sopranoLines, 69), ...chunk(piano)]);
}

/** The kept score and its song id, read from IndexedDB. @param {import('playwright').Page} page */
const keptScores = (page) =>
  /** @type {Promise<{ keys: string[], values: any[] } | null>} */ (
    page.evaluate(`new Promise((resolve) => {
      const open = indexedDB.open('kara-scores');
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('scores')) { db.close(); resolve({ keys: [], values: [] }); return; }
        const transaction = db.transaction('scores');
        const store = transaction.objectStore('scores');
        const keys = store.getAllKeys();
        const values = store.getAll();
        transaction.oncomplete = () => { db.close(); resolve({ keys: keys.result, values: values.result }); };
      };
    })`)
  );

/** @type {Problems} */
const problems = { console: [], page: [], foreign: [], failed: [], requests: [] };
/** @type {Record<string, unknown>} */
const report = {};

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await context.addInitScript({ content: INIT });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  context.on('request', (request) => {
    const url = request.url();
    problems.requests.push(url);
    if (/^(?:https?|wss?):/u.test(url) && new URL(url).origin !== origin) {
      problems.foreign.push(url);
    }
  });
  const page = await openPage(context, problems);
  const response = await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
  const servedCsp = (await response?.allHeaders())?.['content-security-policy'] ?? '';
  check(servedCsp === expectedCsp, 'the page is served with the policy in public/_headers, unchanged', servedCsp);
  check((await page.locator('.lyrics-card').count()) === 0, 'no song: no lyrics card', 0);

  // The song: a real separation.
  const before = (await studio(page)).song;
  await page.locator('#file').setInputFiles(FIXTURE);
  await waitUntil(
    page,
    `(() => { const s = window.__karaStudio.state(); return s.song > ${String(before)} && !document.querySelector('#mixer').hidden && ['ready', 'hit'].includes(s.cache) && s.duration > 0; })()`,
    SEPARATION_TIMEOUT,
  );
  await page.locator('.lyrics-card').waitFor({ timeout: 15_000 });

  // Empty.
  await page.getByText('Align lyrics downloads the lyrics model').waitFor({ timeout: 15_000 });
  const emptyText = (await page.locator('.lyrics-card').textContent()) ?? '';
  check(
    emptyText.includes(`(${(modelBytes / 1_000_000).toFixed(1)} MB)`),
    'empty: the model size is said before the download',
    emptyText.match(/downloads the lyrics model \([^)]+\)/u)?.[0] ?? emptyText,
  );
  check(emptyText.includes('made for English and Chinese'), 'empty: the languages are said plainly', 'yes');
  const ax = await axSnapshot(page);
  check(ax.some((node) => node.role === 'textbox' && node.name === 'Lyrics text'), 'empty: the field has a name', 'Lyrics text');
  check(ax.some((node) => node.role === 'button' && node.name === 'Align lyrics'), 'empty: Align lyrics is a button', 'yes');
  check(ax.some((node) => node.role === 'heading' && node.name === 'Lyrics'), 'empty: the card has a heading', 'yes');
  check(
    (await page.locator('.lyrics-card textarea').getAttribute('placeholder')) === 'Paste the lyrics here',
    'empty: the placeholder asks for a paste',
    'Paste the lyrics here',
  );
  check(
    !problems.requests.some((url) => url.includes('/weights/lyrics-align/') && url.endsWith('.bin')),
    'empty: nothing of the lyrics model is fetched before it is asked for',
    'none',
  );
  await captureBoth(page, 'lyrics-empty');

  // Paste, then the focus order: the field, Align lyrics, Rough timing.
  await page.locator('.lyrics-card textarea').fill(LYRICS);
  await page.locator('.lyrics-card textarea').focus();
  /** @type {string[]} */
  const order = [];
  for (let step = 0; step < 2; step += 1) {
    await page.keyboard.press('Tab');
    order.push(String(await page.evaluate('document.activeElement?.textContent ?? ""')));
  }
  check(
    order[0] === 'Align lyrics' && order[1] === 'Rough timing (no download)',
    'focus: the field, then Align lyrics, then Rough timing',
    order,
  );

  // Align, with the model.
  const started = Date.now();
  await page.getByRole('button', { name: 'Align lyrics' }).click();
  await page.locator('.lyrics-card [role="progressbar"]').waitFor({ timeout: 10_000 });
  await page.locator('.lyrics-card ol[aria-label="Lyric lines"]').waitFor({ timeout: 300_000 });
  const alignMs = Date.now() - started;
  const modelRequests = problems.requests.filter((url) => url.includes('/weights/lyrics-align/'));
  check(modelRequests.length > 0 && modelRequests.every((url) => url.startsWith(origin)), 'align: the model came from this origin', modelRequests.length);
  await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.method === 'aligned'`, 3000);
  const aligned = await stored(page);
  check(aligned !== null && aligned.method === 'aligned' && aligned.lines.length === truth.lines.length, 'align: the lines are matched and kept with the song', aligned?.method);
  const alignedAccuracy = accuracy(aligned.lines.map((/** @type {any} */ line) => ({ start: line.a })));
  report['aligned'] = { ...alignedAccuracy, seconds: Number((alignMs / 1000).toFixed(1)), notSure: aligned.lines.filter((/** @type {any} */ line) => line.u === 0).length };
  check(alignedAccuracy.within1s === `${String(truth.lines.length)}/${String(truth.lines.length)}`, 'align: every line starts within a second of where it is sung', alignedAccuracy);
  check(aligned.text === LYRICS, 'align: the pasted text is kept as it was pasted', 'yes');
  const badge = (await page.locator('.lyrics-card').textContent()) ?? '';
  check(badge.includes('Matched to the voice'), 'align: the card says how the lines were timed', 'Matched to the voice');

  // The lit line follows play, pause and seeks.
  const starts = aligned.lines.map((/** @type {any} */ line) => Number(line.a));
  const ends = aligned.lines.map((/** @type {any} */ line) => Number(line.b));
  check((await litLine(page)) === -1, 'at 0:00 before the first line: nothing is lit', await litLine(page));
  await seekWave(page, starts[1] - 0.6);
  await page.locator('#play').click();
  await waitUntil(page, `window.__karaStudio.state().position > ${String(starts[1] + 0.3)}`, 10_000);
  check((await litLine(page)) === 1, 'playing: line 2 is lit while it is sung', await litLine(page));
  const nextState = await page.locator('.lyrics-card li[data-line="2"]').getAttribute('data-state');
  check(nextState === 'next', 'playing: the line after it is the next line', nextState);
  await waitUntil(page, `window.__karaStudio.state().position > ${String(starts[2] + 0.3)}`, 15_000);
  check((await litLine(page)) === 2, 'playing: the lit line moves on by itself', await litLine(page));
  await page.locator('#play').click();
  const pausedAt = (await studio(page)).position;
  await page.waitForTimeout(800);
  check((await litLine(page)) === 2 && Math.abs((await studio(page)).position - pausedAt) < 0.05, 'paused: the lit line stays', await litLine(page));

  await seekWave(page, starts[6] + 0.5);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '6'`, 3000);
  check(true, 'seek forward: the line at the new place is lit', 6);
  await seekWave(page, starts[0] + 0.5);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '0'`, 3000);
  check(true, 'seek back: the first line is lit again', 0);
  // A gap long after a line ends is dark.
  const gap = ends[2] + 2;
  if (gap < starts[3] - 0.2) {
    await seekWave(page, gap);
    await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]') === null`, 3000);
    check(true, 'in a gap between sections: no line is lit', gap.toFixed(1));
  }

  // A tap on a line goes there.
  await page.locator('.lyrics-card li[data-line="4"] > button').first().click();
  const tapped = await studio(page);
  check(Math.abs(tapped.position - starts[4]) < 0.25, 'tap a line: the playhead goes to its start', `${tapped.position.toFixed(2)} for ${String(starts[4])}`);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '4'`, 3000);
  check(true, 'tap a line: it is lit', 4);
  await captureBoth(page, 'lyrics-list');

  // Scrolled by hand: following stops, and Follow brings it back.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.lyrics-card ol').scrollIntoViewIfNeeded();
  await page.locator('.lyrics-card ol').hover();
  await page.mouse.wheel(0, 400);
  await page.getByRole('button', { name: 'Follow' }).waitFor({ timeout: 3000 });
  check(true, 'scrolled by hand: a Follow button appears', 'Follow');
  await page.getByRole('button', { name: 'Follow' }).click();
  await waitUntil(page, `[...document.querySelectorAll('.lyrics-card button')].every((b) => b.textContent !== 'Follow')`, 3000);
  check(true, 'Follow: the list follows again', 'yes');
  await page.setViewportSize({ width: 1280, height: 900 });

  // Fix timing: a nudge, a reset, and a line set to now.
  await page.getByRole('button', { name: 'Fix timing' }).click();
  const line3 = truth.lines[3]?.text ?? '';
  await page.getByRole('button', { name: `Move “${line3}” half a second later` }).first().click();
  await keptStart(page, 3, starts[3] + 0.5);
  let kept = await stored(page);
  check(Math.abs(kept.lines[3].a - (starts[3] + 0.5)) < 0.001 && kept.lines[3].o === starts[3], 'nudge: +0.5 s moves the line and is kept', `${String(kept.lines[3].a)} from ${String(starts[3])}`);
  await page.getByRole('button', { name: `Move “${line3}” half a second earlier` }).first().click();
  await page.getByRole('button', { name: `Move “${line3}” half a second earlier` }).first().click();
  await keptStart(page, 3, starts[3] - 0.5);
  kept = await stored(page);
  check(Math.abs(kept.lines[3].a - (starts[3] - 0.5)) < 0.001, 'nudge: −0.5 s twice moves it back past where it was', kept.lines[3].a);
  await page.getByRole('button', { name: `Reset “${line3}”` }).first().click();
  await keptStart(page, 3, starts[3]);
  kept = await stored(page);
  check(kept.lines[3].a === starts[3], 'reset: the line is back where the timing put it', kept.lines[3].a);
  await seekWave(page, starts[5] + 1.2);
  const nowAt = (await studio(page)).position;
  await page.locator('.lyrics-card li[data-line="5"] > button').first().click();
  await page.waitForTimeout(300);
  kept = await stored(page);
  check(Math.abs(kept.lines[5].a - nowAt) < 0.05, 'fix timing: tapping a line sets it to now', `${String(kept.lines[5].a)} at ${nowAt.toFixed(2)}`);
  await captureBoth(page, 'lyrics-fix');
  await page.getByRole('button', { name: `Reset “${truth.lines[5]?.text ?? ''}”` }).first().click();
  await page.getByRole('button', { name: 'Done' }).click();

  // A reload, then the song from the list: the lyrics are back, not timed again.
  await page.reload({ waitUntil: 'networkidle' });
  problems.requests.length = 0;
  await page.locator('#history li').first().waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: `Open ${TITLE}` }).click();
  await page.locator('.lyrics-card ol[aria-label="Lyric lines"]').waitFor({ timeout: 60_000 });
  check(
    !problems.requests.some((url) => /\/weights\/.+\.(?:bin|onnx)$/u.test(url) || /lyrics\.worker/u.test(url)),
    'reopened: the lyrics came back without the model or the worker',
    problems.requests.filter((url) => url.includes('/weights/')),
  );
  check((await page.locator('.lyrics-card li').count()) === truth.lines.length, 'reopened: every line is back', await page.locator('.lyrics-card li').count());

  // Rough timing, from Edit.
  await page.getByRole('button', { name: 'Edit' }).click();
  check((await page.locator('.lyrics-card textarea').inputValue()) === LYRICS, 'edit: the field opens on the pasted text', 'yes');
  problems.requests.length = 0;
  await page.getByRole('button', { name: 'Rough timing (no download)' }).click();
  await page.locator('.lyrics-card').getByText('Rough timing', { exact: true }).waitFor({ timeout: 60_000 });
  await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.method === 'rough'`, 3000);
  const rough = await stored(page);
  check(rough.method === 'rough', 'rough: the lines are kept as rough timing', rough.method);
  check(!problems.requests.some((url) => url.includes('/weights/lyrics-align/') && url.endsWith('.bin')), 'rough: nothing is downloaded', 'none');
  report['rough'] = accuracy(rough.lines.map((/** @type {any} */ line) => ({ start: line.a })));
  await captureBoth(page, 'lyrics-rough');

  // Remove lyrics: the empty card, and nothing kept.
  await page.getByRole('button', { name: 'Remove lyrics', exact: true }).click();
  await page.locator('.lyrics-card textarea').waitFor({ timeout: 5000 });
  await page.waitForTimeout(300);
  check((await stored(page)) === null, 'remove: the lyrics are gone from the device', await stored(page));

  // Timestamped lyrics: shown at once, with no model, no worker and no download.
  /** The row of fixture line `index` in the timestamped list. @param {number} index */
  const row = (index) => (index <= INTERLUDE_AFTER ? index : index + 1);
  /** @param {number} index */
  const sungAt = (index) => Math.round((truth.lines[index]?.start ?? 0) * 100) / 100;
  const LRC = makeLrc();
  problems.requests.length = 0;
  await page.locator('.lyrics-card textarea').fill(LRC);
  await page.getByRole('button', { name: 'Use timestamps' }).waitFor({ timeout: 3000 });
  check(
    (await page.getByRole('button', { name: /^(?:Align lyrics|Align again|Rough timing \(no download\))$/u }).count()) === 0,
    'timestamps: there is nothing to align, so no Align or Rough timing button',
    0,
  );
  const timedHint = (await page.locator('.lyrics-card').textContent()) ?? '';
  check(timedHint.includes(`timestamps (${String(truth.lines.length)} lines)`), 'timestamps: the card says how many lines it found', timedHint.match(/timestamps \([^)]+\)/u)?.[0] ?? timedHint);
  const usedAt = Date.now();
  await page.getByRole('button', { name: 'Use timestamps' }).click();
  await page.locator('.lyrics-card ol[aria-label="Lyric lines"]').waitFor({ timeout: 3000 });
  const shownMs = Date.now() - usedAt;
  await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.method === 'lrc'`, 3000);
  const lrc = await stored(page);
  check(
    lrc.method === 'lrc' && lrc.f === 0 && lrc.lines.length === truth.lines.length + 1 && lrc.text === LRC,
    'timestamps: kept with the song as "lrc", every line plus the instrumental, offset 0',
    { method: lrc.method, f: lrc.f, lines: lrc.lines.length },
  );
  check(
    truth.lines.every((/** @type {{ start: number }} */ _, index) => lrc.lines[row(index)].a === sungAt(index)),
    'timestamps: each line starts at its tag',
    lrc.lines.map((/** @type {any} */ line) => line.a),
  );
  check(
    !lrc.lines.some((/** @type {any} */ line) => /Year of Release|lyrics-sung\.lrc|Test Voice/u.test(line.t)),
    'timestamps: the page text around the tags is dropped',
    lrc.lines.length,
  );
  check(
    ((await page.locator('.lyrics-card').textContent()) ?? '').includes('Timestamps from your paste'),
    'timestamps: the card says where the times came from',
    `shown ${String(shownMs)} ms after the click`,
  );
  check(
    !problems.requests.some((url) => url.includes('/weights/') || /lyrics\.worker/u.test(url)),
    'timestamps: no model, no weights and no worker were asked for',
    problems.requests.filter((url) => url.includes('/weights/') || url.includes('worker')),
  );

  // The highlight follows the tags while playing, and the interlude is lit through the instrumental.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.lyrics-card ol').scrollIntoViewIfNeeded();
  await seekWave(page, sungAt(1) + 0.3);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '1'`, 3000);
  check(true, 'timestamps: a seek lights the line whose tag it is', 1);
  const interludeAt = (truth.lines[INTERLUDE_AFTER]?.end ?? 0) + 0.2;
  await seekWave(page, interludeAt + 0.4);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '${String(INTERLUDE_AFTER + 1)}'`, 3000);
  check(true, 'timestamps: the instrumental row is lit through the instrumental, not the line before it', INTERLUDE_AFTER + 1);

  // Smoothness: every frame across three line changes, from the fourth line
  // through the instrumental row to the sixth, at the phone width where the
  // list scrolls on each change.
  await seekWave(page, sungAt(3) + 0.2);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '3'`, 3000);
  await page.waitForTimeout(600);
  await page.evaluate(START_SAMPLING);
  await page.locator('#play').click();
  await waitUntil(page, `window.__karaStudio.state().position > ${String(sungAt(5) + 0.6)}`, 45_000);
  await page.locator('#play').click();
  await page.waitForTimeout(400);
  const played = smoothness(await stopSampling(page));
  report['smoothness'] = played;
  const wanted = [3, 4, row(4) + 1, row(5)];
  check(JSON.stringify(played.order) === JSON.stringify(wanted), 'smooth: the lit line steps forward one line at a time and never flips back', played.order);
  check(played.hertz >= 10 && played.longestFrameMs < 250, 'smooth: sampled at least ten times a second', `${String(played.hertz)} Hz, longest gap ${String(played.longestFrameMs)} ms`);
  check(played.lowestOpacity > 0.99, 'smooth: the highlight never goes out between lines that touch', played.lowestOpacity);
  check(played.scrolled > 40 && played.scrollBack <= 1, 'smooth: the list scrolls down and never back while playing forward', `${String(played.scrolled)} px, back ${String(played.scrollBack)} px`);
  check(played.glided > 40 && played.glideBack <= 1, 'smooth: the highlight glides down and never back', `${String(played.glided)} px, back ${String(played.glideBack)} px`);
  check(played.scrollStepPerFrame <= SMOOTH_STEP, `smooth: the scroll moves at most ${String(SMOOTH_STEP)} px in a frame`, played.scrollStepPerFrame);
  check(played.glideStepPerFrame <= SMOOTH_STEP, `smooth: the highlight moves at most ${String(SMOOTH_STEP)} px in a frame`, played.glideStepPerFrame);

  // A seek is one change, straight to the new line.
  await page.evaluate(START_SAMPLING);
  await seekWave(page, sungAt(1) + 0.3);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '1'`, 3000);
  await page.waitForTimeout(500);
  const sought = smoothness(await stopSampling(page));
  check(JSON.stringify(sought.order) === JSON.stringify([row(5), 1]), 'smooth: a seek back lights the new line once, with nothing in between', sought.order);
  report['seek'] = sought;

  // With reduced motion, nothing glides.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seekWave(page, sungAt(3) + 0.3);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '3'`, 3000);
  const still = /** @type {{ glide: string, property: string }} */ (await page.evaluate(`(() => {
    const pill = document.querySelector('.lyrics-card ol[aria-label="Lyric lines"]').previousElementSibling;
    return { glide: pill.dataset.glide, property: getComputedStyle(pill).transitionProperty };
  })()`));
  check(still.glide === 'false' && still.property === 'none', 'reduced motion: the highlight moves without a transition', still);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1280, height: 900 });

  // The lit list, then calibrating: all lines moved by a step, then synced to now.
  const lrcPausedAt = sungAt(6) + 0.3;
  await seekWave(page, lrcPausedAt);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '${String(row(6))}'`, 3000);
  const heldAt = (await studio(page)).position;
  await captureBoth(page, 'lyrics-lrc');
  await page.getByRole('button', { name: 'Fix timing' }).click();
  check(
    (await page.getByRole('button', { name: /half a second (?:earlier|later)$/u }).count()) === 0,
    'calibrate: timestamped lines have no buttons of their own, only the ones for all lines',
    0,
  );
  /** @param {number} seconds */
  const keptOffset = (seconds) =>
    waitUntil(page, `Math.abs((Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.f ?? NaN) - (${String(seconds)})) < 0.002`, 3000);
  const card = page.locator('.lyrics-card');
  await page.getByRole('button', { name: 'All lines 0.5 s later' }).click();
  await keptOffset(0.5);
  const later = await litLine(page);
  check(
    (heldAt - sungAt(6) < 0.5 ? later === row(6) - 1 : later === row(6)) && ((await card.textContent()) ?? '').includes('Lyrics +0.5 s'),
    'calibrate: +0.5 s moves every line later, and the lit line with them',
    { lit: later, at: heldAt.toFixed(2), lineAt: sungAt(6) },
  );
  for (let step = 0; step < 3; step += 1) {
    await page.getByRole('button', { name: 'All lines 0.1 s earlier' }).click();
  }
  await keptOffset(0.2);
  check(((await card.textContent()) ?? '').includes('Lyrics +0.2 s'), 'calibrate: −0.1 s three times makes +0.2 s, exactly', (await stored(page)).f);
  await page.getByRole('button', { name: 'Reset all lines to their timestamps' }).click();
  await keptOffset(0);
  kept = await stored(page);
  check(
    kept.f === 0 && kept.lines.every((/** @type {any} */ line, /** @type {number} */ index) => line.a === lrc.lines[index].a) && (await litLine(page)) === row(6),
    'calibrate: Reset puts every line back on its tag exactly',
    kept.f,
  );
  // Sync to now: the line two on is said to be the one sung now.
  await page.locator(`.lyrics-card li[data-line="${String(row(8))}"] > button`).click();
  const expected = Math.floor((heldAt - sungAt(8)) * 1000 + 1e-6) / 1000;
  await keptOffset(expected);
  kept = await stored(page);
  const syncedLit = await litLine(page);
  check(
    syncedLit === row(8) && kept.lines.every((/** @type {any} */ line, /** @type {number} */ index) => line.a === lrc.lines[index].a),
    'sync to now: the tapped line is lit now, every line moved with it, their own times kept',
    { f: kept.f, expected, lit: syncedLit },
  );
  check(Math.abs((await studio(page)).position - heldAt) < 0.05, 'sync to now: the playhead did not move', heldAt.toFixed(2));
  await captureBoth(page, 'lyrics-lrc-calibrate');

  // Copy as timestamps: plain LRC with the calibrate offset in the times.
  await page.getByRole('button', { name: 'Copy as timestamps' }).click();
  await page.getByText('Copied', { exact: true }).waitFor({ timeout: 3000 });
  const copiedText = /** @type {string} */ (await page.evaluate('navigator.clipboard.readText()'));
  const copiedLines = copiedText.split('\n');
  const hundredths = (/** @type {number} */ seconds) => Math.max(0, Math.round(seconds * 100));
  const tagOf = (/** @type {string} */ tag) => {
    const [, minutes = '', seconds = '', fraction = ''] = /^\[(\d+):(\d\d)\.(\d\d)\]/u.exec(tag) ?? [];
    return Number(minutes) * 6000 + Number(seconds) * 100 + Number(fraction);
  };
  kept = await stored(page);
  check(
    kept.f !== 0 &&
      copiedLines.length === kept.lines.length &&
      copiedLines.every((/** @type {string} */ text, /** @type {number} */ index) => /^\[\d+:\d\d\.\d\d\]/u.test(text) && tagOf(text) === hundredths(kept.lines[index].a + kept.f)),
    'copy: the clipboard holds one [mm:ss.xx] line per lyric line, at the times with the calibrate offset',
    { offset: kept.f, first: copiedLines[0], count: copiedLines.length },
  );
  check(
    (await page.locator('.lyrics-card [data-copied]').getAttribute('aria-live')) === 'polite' &&
      (await page.locator('.lyrics-card [data-copied]').getAttribute('role')) === 'status',
    'copy: the confirmation is a polite status',
    'role=status aria-live=polite',
  );
  await waitUntil(page, `document.querySelector('.lyrics-card [data-copied]').textContent === ''`, 5000);
  check(true, 'copy: the confirmation goes away by itself', 'gone');

  // A refused clipboard shows the text, selected, to copy by hand.
  await page.evaluate("navigator.clipboard.writeText = () => Promise.reject(new Error('refused'))");
  await page.getByRole('button', { name: 'Copy as timestamps' }).click();
  const byHand = page.locator('.lyrics-card textarea[readonly]');
  await byHand.waitFor({ timeout: 3000 });
  const handState = /** @type {{ value: string, selected: boolean }} */ (await page.evaluate(`(() => {
    const box = document.querySelector('.lyrics-card textarea[readonly]');
    return { value: box.value, selected: box.selectionStart === 0 && box.selectionEnd === box.value.length && document.activeElement === box };
  })()`));
  check(handState.value === copiedText && handState.selected, 'copy: a refused clipboard shows the same text, read-only and selected', handState.selected);
  await captureBoth(page, 'lyrics-copy');

  await page.getByRole('button', { name: 'Reset all lines to their timestamps' }).click();
  await keptOffset(0);
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Remove lyrics', exact: true }).click();
  await page.locator('.lyrics-card textarea').waitFor({ timeout: 5000 });

  // Duets and word-by-word lyrics: enhanced LRC with word tags and singers.
  const SINGERS = ['M:', 'F:', 'M:', 'F:', 'Both:', 'M:', 'F:', 'F:', 'M:', 'Both:'];
  /** @type {Record<string, string>} */
  const PART = { 'M:': 'A', 'F:': 'B', 'Both:': 'both' };
  /** @param {number} seconds */
  const wordTag = (seconds) => `<${lrcTag(seconds).slice(1, -1)}>`;
  const DUET_LRC = [
    ...truth.lines.map((/** @type {{ text: string, start: number, end: number }} */ line, /** @type {number} */ index) => {
      const words = line.text.split(' ');
      const span = (line.end - line.start) / words.length;
      return `${lrcTag(line.start)}${SINGERS[index % SINGERS.length]} ${words.map((word, at) => `${wordTag(line.start + at * span)}${word} `).join('')}`.trimEnd();
    }),
    lrcTag((truth.lines.at(-1)?.end ?? 0) + 0.3),
  ].join('\n');
  /** The part singing line `index`: "A", "B" or "both". @param {number} index */
  const singerOf = (index) => PART[SINGERS[index % SINGERS.length] ?? ''] ?? '';
  /** @param {number} index */
  const lineStart = (index) => Math.round((truth.lines[index]?.start ?? 0) * 100) / 100;
  /** @param {number} index */
  const lineMiddle = (index) => ((truth.lines[index]?.start ?? 0) + (truth.lines[index]?.end ?? 0)) / 2;
  /** @param {number} index */
  const seekToLine = async (index, seconds = lineMiddle(index)) => {
    await seekWave(page, seconds);
    await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '${String(index)}'`, 3000);
  };
  const part = (/** @type {string} */ name) => page.locator('.lyrics-card [data-duet-panel]').getByRole('button', { name, exact: true });

  await page.locator('.lyrics-card textarea').fill(DUET_LRC);
  await page.getByRole('button', { name: 'Use timestamps' }).click();
  await page.locator('.lyrics-card ol[aria-label="Lyric lines"]').waitFor({ timeout: 3000 });
  await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.n === 'mf'`, 3000);
  const duetKept = await stored(page);
  check(
    duetKept.lines.every((/** @type {any} */ line, /** @type {number} */ index) => line.t === truth.lines[index]?.text && line.w?.length === truth.lines[index]?.text.split(' ').length),
    'duet: prefixes are stripped from the text and every line keeps its word times',
    duetKept.lines.slice(0, 2),
  );
  check(
    duetKept.lines.every((/** @type {any} */ line, /** @type {number} */ index) => line.g === (singerOf(index) === 'both' ? 'D' : singerOf(index))),
    'duet: who sings each line is kept with the song',
    duetKept.lines.map((/** @type {any} */ line) => line.g).join(''),
  );
  check(
    (await part('Male').count()) === 1 && (await part('Female').count()) === 1 && (await part('None').count()) === 1,
    'duet: M and F prefixes name the parts Male and Female, in My part and Other part where they apply',
    await page.locator('.lyrics-card [data-duet-panel]').innerText(),
  );
  check(
    ((await page.locator('.lyrics-card [data-duet-panel]').textContent()) ?? '').includes('when both sing at once the voices can’t be split here'),
    'duet: the card says plainly that two voices at once cannot be split',
    'yes',
  );

  // The badge, the colours and the cue.
  /** What the card shows for the lit line. */
  const turnState = async () =>
    /** @type {{ line: number, badge: string | null, part: string, pill: string, border: string, cue: string, turn: string }} */ (await page.evaluate(`(() => {
      const li = document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li');
      const pill = document.querySelector('.lyrics-card ol[aria-label="Lyric lines"]').previousElementSibling;
      return {
        line: li === null || li === undefined ? -1 : Number(li.dataset.line),
        badge: li?.querySelector('[data-turn-badge]')?.textContent ?? null,
        part: pill.dataset.part,
        pill: getComputedStyle(pill).backgroundColor,
        border: li === null || li === undefined ? '' : getComputedStyle(li.querySelector('button'), '::before').backgroundColor,
        cue: document.querySelector('.lyrics-card [data-cue]').textContent,
        turn: document.querySelector('.lyrics-card [data-turn]').textContent,
      };
    })()`));
  /** @type {Record<string, any>} */
  const seen = {};
  for (const index of [0, 1, 4]) {
    await seekToLine(index);
    await page.waitForTimeout(500);
    const state = await turnState();
    seen[singerOf(index)] = state;
    const word = singerOf(index) === 'A' ? 'Male' : singerOf(index) === 'B' ? 'Female' : 'Both';
    check(state.badge === word && state.part === singerOf(index) && state.turn === `Singing: ${word}`, `duet: line ${String(index)} shows the badge "${word}" and the turn`, state);
  }
  check(
    new Set(Object.values(seen).map((state) => state.pill)).size === 3 && new Set(Object.values(seen).map((state) => state.border)).size === 3,
    'duet: each part has its own highlight and its own line colour',
    Object.fromEntries(Object.entries(seen).map(([key, state]) => [key, [state.pill, state.border]])),
  );
  // The cue: line 3 (F) after line 2 (M), shortly before it, and not long before it.
  const cueAt = lineStart(3) - 2;
  await seekToLine(2, Math.max(lineStart(2) + 0.1, cueAt));
  await page.waitForTimeout(400);
  const cue = await turnState();
  check(cue.cue === 'Next: Female', 'duet: just before a change the card says who is next', cue.cue);
  await seekToLine(1, lineStart(1) + 0.1);
  await page.waitForTimeout(400);
  const farCue = await turnState();
  const gapToNext = lineStart(2) - lineStart(1);
  check(gapToNext <= 4 ? farCue.cue === 'Next: Male' : farCue.cue === '', 'duet: the cue shows only within four seconds of the change', { cue: farCue.cue, gapToNext });
  await seekToLine(6, lineStart(6) + 0.1);
  await page.waitForTimeout(300);
  check((await turnState()).cue === '' || lineStart(7) - lineStart(6) > 4, 'duet: no cue when the next line has the same singer', (await turnState()).cue);

  // The wipe: sampled every frame while the song plays across three lines.
  /** @param {import('playwright').Page} target */
  const startDuetSampling = (target) =>
    target.evaluate(`(() => {
      window.__duet = { running: true, frames: [] };
      const sample = () => {
        if (!window.__duet.running) return;
        const li = document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li');
        const state = window.__karaStudio.state();
        window.__duet.frames.push({
          t: performance.now(),
          pos: state.position,
          line: li === null || li === undefined ? -1 : Number(li.dataset.line),
          fills: li === null || li === undefined ? [] : [...li.querySelectorAll('.lyric-word')].map((word) => Number(word.style.getPropertyValue('--fill'))),
          gate: state.vocalsGate,
          level: state.vocalsLevel,
        });
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    })()`);
  const stopDuetSampling = async () => {
    await page.evaluate('window.__duet.running = false');
    return /** @type {{ t: number, pos: number, line: number, fills: number[], gate: number, level: number }[]} */ (await page.evaluate('window.__duet.frames'));
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await seekToLine(0, lineStart(0) + 0.05);
  await page.waitForTimeout(300);
  await startDuetSampling(page);
  await page.locator('#play').click();
  await waitUntil(page, `window.__karaStudio.state().position > ${String(lineStart(3) + 0.8)}`, 45_000);
  await page.locator('#play').click();
  const frames = await stopDuetSampling();
  const wipe = { frames: 0, regressions: 0, biggestStep: 0, partial: 0, lines: new Set(), minFill: 1, maxFill: 0 };
  for (let at = 1; at < frames.length; at += 1) {
    const before = frames[at - 1];
    const frame = frames[at];
    if (before === undefined || frame === undefined || frame.line < 0 || frame.line !== before.line || frame.fills.length === 0) {
      continue;
    }
    wipe.frames += 1;
    wipe.lines.add(frame.line);
    const total = frame.fills.reduce((sum, fill) => sum + fill, 0);
    const was = before.fills.reduce((sum, fill) => sum + fill, 0);
    if (total < was - 1e-6) wipe.regressions += 1;
    wipe.biggestStep = Math.max(wipe.biggestStep, total - was);
    if (frame.fills.some((fill) => fill > 0 && fill < 1)) wipe.partial += 1;
  }
  const fps = frames.length / Math.max(0.001, ((frames.at(-1)?.t ?? 0) - (frames[0]?.t ?? 0)) / 1000);
  const wipeReport = { frames: wipe.frames, lines: [...wipe.lines], regressions: wipe.regressions, biggestStepInWords: Number(wipe.biggestStep.toFixed(3)), framesWithPartialWord: wipe.partial, hertz: Number(fps.toFixed(1)) };
  report['wipe'] = wipeReport;
  check(wipe.lines.size >= 3, 'wipe: sampled across at least three lit lines', wipeReport);
  check(wipe.regressions === 0, 'wipe: across every frame the filled amount never goes down within a line', wipeReport);
  check(wipe.partial >= wipe.frames * 0.5, 'wipe: most frames have a word part-filled, so it is a sweep and not word flicker', wipeReport);
  check(wipe.biggestStep <= 0.5, 'wipe: no frame fills more than half a word more than the frame before', wipeReport);

  // The vocals gain follows who is singing, for each setting of Other part.
  await part('Male').first().click();
  /** @type {Record<string, any>} */
  const gateReport = {};
  for (const [setting, lowered] of /** @type {[string, number][]} */ ([['On', 1], ['Quieter', 0.25], ['Off', 0]])) {
    await part(setting).click();
    await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.d !== undefined || ${String(setting === 'On')}`, 3000);
    /** @type {Record<string, number>} */
    const levels = {};
    for (const index of [0, 1, 4]) {
      await seekToLine(index);
      await waitUntil(page, `window.__karaStudio.state().vocalsGate === ${String(singerOf(index) === 'B' ? lowered : 1)}`, 3000);
      levels[`${singerOf(index)}`] = (await studio(page)).vocalsLevel;
    }
    gateReport[setting] = levels;
    check(
      levels['A'] === 1 && levels['both'] === 1 && levels['B'] === lowered,
      `gain: Other part ${setting}: the vocals stay at the Vocals knob on my part and on both, and go to ${String(lowered)} while the other part sings alone`,
      levels,
    );
  }
  report['gain'] = gateReport;
  const keptChoice = (await stored(page)).d;
  check(keptChoice.m === 'A' && keptChoice.o === 'off', 'duet: the picker is kept with the song', keptChoice);

  // Over time, with Off: gate against who is singing at each frame, with the song playing through changes.
  await seekToLine(0, lineStart(0) + 0.05);
  await page.waitForTimeout(300);
  await startDuetSampling(page);
  await page.locator('#play').click();
  await waitUntil(page, `window.__karaStudio.state().position > ${String(lineStart(4) + 0.5)}`, 45_000);
  await page.locator('#play').click();
  const gated = await stopDuetSampling();
  const bounds = truth.lines.flatMap((/** @type {{ start: number, end: number }} */ line) => [line.start, line.end]);
  let mismatched = 0;
  let checked = 0;
  let lowFrames = 0;
  for (const frame of gated) {
    if (frame.pos < lineStart(0) || frame.pos > lineStart(4) + 0.4 || bounds.some((edge) => Math.abs(edge - frame.pos) < 0.35)) {
      continue;
    }
    const index = truth.lines.findIndex((/** @type {{ start: number, end: number }} */ line) => frame.pos >= line.start && frame.pos <= line.end);
    if (index < 0) {
      continue;
    }
    checked += 1;
    const want = singerOf(index) === 'B' ? 0 : 1;
    if (want === 0) lowFrames += 1;
    if (frame.gate !== want) mismatched += 1;
  }
  const gateOverTime = { framesChecked: checked, framesWhileOtherPartAlone: lowFrames, mismatched, hertz: Number((gated.length / Math.max(0.001, ((gated.at(-1)?.t ?? 0) - (gated[0]?.t ?? 0)) / 1000)).toFixed(1)) };
  report['gainOverTime'] = gateOverTime;
  check(checked > 20 && lowFrames > 5 && mismatched === 0, 'gain: playing through changes, the vocals gate matches who is singing on every frame (±0.35 s of a line edge not counted)', gateOverTime);
  const pausedState = await studio(page);
  check(pausedState.vocalsGate === 0 || pausedState.vocalsGate === 1, 'gain: the gate is exactly 0 or 1 with Other part Off', pausedState.vocalsGate);

  // Reduced motion: the current word only, no sweep.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seekToLine(1, (truth.lines[1]?.start ?? 0) + ((truth.lines[1]?.end ?? 0) - (truth.lines[1]?.start ?? 0)) * 0.45);
  await page.waitForTimeout(400);
  const stepped = /** @type {number[]} */ (await page.evaluate(`[...document.querySelectorAll('.lyrics-card [aria-current="true"]')].flatMap((b) => [...b.querySelectorAll('.lyric-word')].map((w) => Number(w.style.getPropertyValue('--fill'))))`));
  check(stepped.length > 2 && stepped.every((fill) => fill === 0 || fill === 1) && stepped.includes(1) && stepped.includes(0), 'reduced motion: words light up whole, none half-filled', stepped);
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // Contrast of the sung and unsung words on each part's highlight, both themes.
  /** @type {Record<string, number>} */
  const ratios = {};
  for (const theme of ['light', 'dark']) {
    if ((await page.evaluate("document.documentElement.classList.contains('dark')")) !== (theme === 'dark')) {
      await themeButton(page).click();
    }
    for (const index of [0, 1, 4]) {
      await seekToLine(index);
      await page.waitForTimeout(450);
      const [sung, unsung] = /** @type {number[]} */ (await page.evaluate(`(() => {
        const li = document.querySelector('.lyrics-card [aria-current="true"]').closest('li');
        const pill = document.querySelector('.lyrics-card ol[aria-label="Lyric lines"]').previousElementSibling;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const rgb = (back, front) => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = back; context.fillRect(0, 0, 1, 1);
          context.fillStyle = front; context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const luminance = (c) => c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
        const back = getComputedStyle(pill).backgroundColor;
        const style = getComputedStyle(li);
        const bg = rgb('#808080', back);
        return [ratio(rgb(back, style.getPropertyValue('--word-on')), bg), ratio(rgb(back, style.getPropertyValue('--word-off')), bg)];
      })()`));
      ratios[`${theme}-${singerOf(index)}-sung`] = Number((sung ?? 0).toFixed(2));
      ratios[`${theme}-${singerOf(index)}-unsung`] = Number((unsung ?? 0).toFixed(2));
    }
  }
  report['contrast'] = ratios;
  check(Object.entries(ratios).every(([key, ratio]) => (key.endsWith('-sung') ? ratio >= 4.5 : ratio >= 3)), 'colour: sung words have 4.5:1 and unsung words 3:1 on every part highlight, light and dark', ratios);
  if (await page.evaluate("document.documentElement.classList.contains('dark')")) {
    await themeButton(page).click();
  }

  // The words sweep mid-line, in every theme and width.
  await page.setViewportSize({ width: 1280, height: 900 });
  await seekToLine(1, (truth.lines[1]?.start ?? 0) + ((truth.lines[1]?.end ?? 0) - (truth.lines[1]?.start ?? 0)) * 0.45);
  await page.waitForTimeout(500);
  await captureBoth(page, 'lyrics-duet');

  // Fix timing: tap a line's chip to change who sings it, kept with the song.
  await page.getByRole('button', { name: 'Fix timing' }).click();
  const chip = page.locator('.lyrics-card li[data-line="2"] [data-singer-chip]');
  check((await chip.getAttribute('data-singer-chip')) === 'A', 'chip: line 2 starts as Male (Part A)', await chip.innerText());
  await chip.click();
  await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.lines?.[2]?.g === 'B'`, 3000);
  await chip.click();
  await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.lines?.[2]?.g === 'D'`, 3000);
  await chip.click();
  await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.lines?.[2]?.g === undefined`, 3000);
  await chip.click();
  await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.lines?.[2]?.g === 'A'`, 3000);
  check(true, 'chip: tapping cycles Female, Both, none and back to Male, each kept', 'yes');
  await captureBoth(page, 'lyrics-duet-fix');
  await page.getByRole('button', { name: 'Done' }).click();

  // Reload: the words, the singers and the picker come back with the song.
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('#history li').first().waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: `Open ${TITLE}` }).click();
  await page.locator('.lyrics-card ol[aria-label="Lyric lines"]').waitFor({ timeout: 60_000 });
  check(
    (await part('Male').first().getAttribute('aria-pressed')) === 'true' && (await part('Off').getAttribute('aria-pressed')) === 'true',
    'duet: after a reload My part and Other part are as they were',
    await page.locator('.lyrics-card [data-duet-panel]').innerText(),
  );
  await seekToLine(1);
  await waitUntil(page, 'window.__karaStudio.state().vocalsGate === 0', 3000);
  check(true, 'gain: after a reload the other part is still lowered', 0);
  await page.getByRole('button', { name: 'Remove lyrics', exact: true }).click();
  await page.locator('.lyrics-card textarea').waitFor({ timeout: 5000 });
  await waitUntil(page, 'window.__karaStudio.state().vocalsGate === 1', 3000);
  check(true, 'gain: removing the lyrics gives the vocals back to the Vocals knob', 1);


  // Two singers inside one line: brackets are the other singer's words, in their own colour.
  const SEG_LINES = [
    'M: Walking home (slowly) along the river',
    'F: 晨光落在窗前 (輕聲說再見) 我們慢慢走',
    'Both: Hold the light (hold it close) tonight',
    'Sing it soft (la la la) and low',
    '(Another voice sings this whole line, start to end)',
    'F: 風吹過海面 （你說的話） 我聽得見',
    'M: A plain line with no brackets at all',
  ];
  /** @param {string} text @returns {string[]} the pieces a word tag goes before: a character of Chinese, or a word with its space */
  const pieceOf = (text) => text.match(/[一-鿿]\s*|[^\s一-鿿]+\s*/gu) ?? [text];
  const SEG_LRC = SEG_LINES.map((row, index) => {
    const line = truth.lines[index];
    const start = line?.start ?? 0;
    const span = ((line?.end ?? 0) - start) / 1;
    const prefix = /^(?:M|F|Both):\s*/u.exec(row)?.[0] ?? '';
    const pieces = pieceOf(row.slice(prefix.length));
    return `${lrcTag(start)}${prefix}${pieces.map((piece, at) => `<${lrcTag(start + (span * at) / pieces.length).slice(1, -1)}>${piece}`).join('')}`;
  })
    .concat(lrcTag((truth.lines[SEG_LINES.length - 1]?.end ?? 0) + 0.3))
    .join('\n');
  await page.locator('.lyrics-card textarea').fill(SEG_LRC);
  await page.getByRole('button', { name: 'Use timestamps' }).click();
  await page.locator('.lyrics-card ol[aria-label="Lyric lines"]').waitFor({ timeout: 3000 });
  // Nothing is lit, so every line shows as it rests.
  await seekWave(page, 0.05);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]') === null`, 3000);
  const legend = /** @type {string[]} */ (await page.evaluate(`[...document.querySelectorAll('.lyrics-card [data-legend] li')].map((li) => li.textContent)`));
  check(legend.length === 3 && legend[0]?.includes('M') === true && legend[0]?.includes('Male') === true && legend[1]?.includes('Female') === true && legend[2]?.includes('Both') === true, 'segments: a legend above the list names the parts with a letter on each swatch', legend);
  /** What each line is cut into: [part, text] per segment, for lines that are not lit. @param {number} index */
  const segmentsOf = async (index) =>
    /** @type {[string, string][]} */ (await page.evaluate(`[...document.querySelectorAll('.lyrics-card li[data-line="${String(index)}"] .lyric-seg')].map((span) => [span.dataset.seg, span.textContent])`));
  check(JSON.stringify(await segmentsOf(0)) === JSON.stringify([['A', 'Walking home '], ['B', '(slowly)'], ['A', ' along the river']]), 'segments: Male line: plain words are Part A, the bracket is the other part, brackets stay visible', await segmentsOf(0));
  check(JSON.stringify(await segmentsOf(1)) === JSON.stringify([['B', '晨光落在窗前 '], ['A', '(輕聲說再見)'], ['B', ' 我們慢慢走']]), 'segments: Female line with Chinese text: bracket is the Male part', await segmentsOf(1));
  check(JSON.stringify(await segmentsOf(2)) === JSON.stringify([['both', 'Hold the light (hold it close) tonight']]), 'segments: a Both line is both throughout, brackets included', await segmentsOf(2));
  check(JSON.stringify(await segmentsOf(3)) === JSON.stringify([['A', 'Sing it soft '], ['B', '(la la la)'], ['A', ' and low']]), 'segments: a line with no singer, in a duet, is Part A with the bracket on Part B', await segmentsOf(3));
  check(JSON.stringify(await segmentsOf(4)) === JSON.stringify([['B', '(Another voice sings this whole line, start to end)']]), 'segments: a line wholly in brackets is Part B and not split', await segmentsOf(4));
  check(JSON.stringify(await segmentsOf(5)) === JSON.stringify([['B', '風吹過海面 '], ['A', '（你說的話）'], ['B', ' 我聽得見']]), 'segments: full-width brackets split too', await segmentsOf(5));
  check((await segmentsOf(6)).length === 0, 'segments: a line with no brackets is left as it was', 'none');

  /** Colours of the three parts and the dim text, as sRGB, and what they sit on. */
  const readColours = () =>
    /** @type {Promise<{ A: number[], B: number[], both: number[], dim: number[], card: number[], pill: number[] }>} */ (
      page.evaluate(`(() => {
        const card = document.querySelector('.lyrics-card');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const rgb = (css) => { context.clearRect(0, 0, 1, 1); context.fillStyle = '#808080'; context.fillRect(0, 0, 1, 1); context.fillStyle = css; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const probe = (css, property) => { const el = document.createElement('span'); el.style.cssText = property + ':' + css; card.append(el); const value = getComputedStyle(el)[property === 'color' ? 'color' : 'backgroundColor']; el.remove(); return rgb(value); };
        return {
          A: probe('var(--part-a)', 'color'), B: probe('var(--part-b)', 'color'), both: probe('var(--part-both)', 'color'),
          dim: probe('var(--muted-foreground)', 'color'), card: probe('var(--card)', 'background-color'), pill: probe('var(--accent)', 'background-color'),
        };
      })()`)
    );
  const contrast = (/** @type {number[]} */ x, /** @type {number[]} */ y) => {
    const lum = (/** @type {number[]} */ c) => c.map((v) => { const t = v / 255; return t <= 0.03928 ? t / 12.92 : ((t + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * (/** @type {number[]} */ ([0.2126, 0.7152, 0.0722])[i] ?? 0), 0);
    const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p);
    return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
  };
  const apart = (/** @type {number[]} */ x, /** @type {number[]} */ y) => Math.hypot(...x.map((v, i) => v - (y[i] ?? 0)));
  /** @type {Record<string, unknown>} */
  const segmentColours = {};
  for (const theme of ['light', 'dark']) {
    if ((await page.evaluate("document.documentElement.classList.contains('dark')")) !== (theme === 'dark')) {
      await themeButton(page).click();
      await waitUntil(page, `document.documentElement.classList.contains('dark') === ${String(theme === 'dark')}`, 3000);
    }
    await page.waitForTimeout(300);
    const c = await readColours();
    const row = {
      onCard: { A: Number(contrast(c.A, c.card).toFixed(2)), B: Number(contrast(c.B, c.card).toFixed(2)), both: Number(contrast(c.both, c.card).toFixed(2)) },
      onLit: { A: Number(contrast(c.A, c.pill).toFixed(2)), B: Number(contrast(c.B, c.pill).toFixed(2)), both: Number(contrast(c.both, c.pill).toFixed(2)) },
      apart: { AB: Math.round(apart(c.A, c.B)), Aboth: Math.round(apart(c.A, c.both)), Bboth: Math.round(apart(c.B, c.both)), AdimText: Math.round(apart(c.A, c.dim)), BdimText: Math.round(apart(c.B, c.dim)), bothDimText: Math.round(apart(c.both, c.dim)) },
    };
    segmentColours[theme] = row;
    check(Object.values(row.onCard).every((ratio) => ratio >= 4.5), `segments: ${theme}: each part's words have 4.5:1 against the card`, row.onCard);
    check(Object.values(row.onLit).every((ratio) => ratio >= 4.5), `segments: ${theme}: each part's words have 4.5:1 on the lit line's highlight`, row.onLit);
    check(row.apart.AB >= 60 && row.apart.Aboth >= 60 && row.apart.Bboth >= 60, `segments: ${theme}: the three colours are clearly different from one another`, row.apart);
    check(row.apart.AdimText >= 40 && row.apart.BdimText >= 40 && row.apart.bothDimText >= 40, `segments: ${theme}: each colour is clearly different from the dim unsung text`, row.apart);
    // The rendered words carry those colours.
    const used = /** @type {Record<string, string>} */ (await page.evaluate(`Object.fromEntries(['A', 'B', 'both'].map((part) => [part, getComputedStyle(document.querySelector('.lyrics-card li[data-line="${theme === 'light' ? '0' : '0'}"] .lyric-seg[data-seg="' + part + '"], .lyrics-card li:not([data-line="0"]) .lyric-seg[data-seg="' + part + '"]')).color]))`));
    check(new Set(Object.values(used)).size === 3, `segments: ${theme}: the rendered A, B and both words have three different computed colours`, used);
  }
  report['segmentColours'] = segmentColours;
  check(
    await page.evaluate(`(() => { const bar = getComputedStyle(document.querySelector('.lyrics-card li[data-line="0"] > button'), '::before'); const button = document.querySelector('.lyrics-card li[data-line="0"] > button'); return bar.width === '4px' && getComputedStyle(button).borderLeftWidth === '0px'; })()`),
    'bar: the singer accent is a straight 4px bar with no rounded border on the row',
    'yes',
  );

  // The edge of a row: how it was (a rounded row with a 4px left border, which bends at the corners) and how it is.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['light', 'dark']) {
    if ((await page.evaluate("document.documentElement.classList.contains('dark')")) !== (theme === 'dark')) {
      await themeButton(page).click();
      await waitUntil(page, `document.documentElement.classList.contains('dark') === ${String(theme === 'dark')}`, 3000);
    }
    const list = page.locator('.lyrics-card ol[aria-label="Lyric lines"]');
    await list.scrollIntoViewIfNeeded();
    await settle(page);
    await list.screenshot({ path: join(shotDir, `bar-after-${theme}-390.png`), animations: 'disabled' });
    await page.addStyleTag({ content: `.lyrics-card .lyric-bar { padding-left: 0.75rem !important; border-left: 4px solid var(--part-a); } .lyrics-card [data-singer='B'] > .lyric-bar { border-left-color: var(--part-b); } .lyrics-card [data-singer='both'] > .lyric-bar { border-left-color: var(--part-both); } .lyrics-card .lyric-bar::before { display: none !important; }` }).then(async (tag) => {
      await settle(page);
      await list.screenshot({ path: join(shotDir, `bar-before-${theme}-390.png`), animations: 'disabled' });
      await tag.evaluate((element) => { element.remove(); });
    });
  }
  console.log('screenshot test-results/web-lyrics/bar-before-*.png and bar-after-*.png');
  await page.setViewportSize({ width: 1280, height: 900 });

  // The lit line: two singers in one line, in their own colours, filling left to right.
  await seekWave(page, (truth.lines[1]?.start ?? 0) + ((truth.lines[1]?.end ?? 0) - (truth.lines[1]?.start ?? 0)) * 0.6);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '1'`, 3000);
  await page.waitForTimeout(400);
  const lit = /** @type {{ parts: string[], badge: string, mixed: string | undefined, pill: string | undefined }} */ (
    await page.evaluate(`(() => {
      const li = document.querySelector('.lyrics-card [aria-current="true"]').closest('li');
      return { parts: [...li.querySelectorAll('.lyric-word')].map((word) => word.dataset.seg), badge: li.querySelector('[data-turn-badge]')?.textContent, mixed: li.dataset.mixed, pill: document.querySelector('.lyrics-card [data-pill]').dataset.mixed };
    })()`)
  );
  check(lit.parts.includes('A') && lit.parts.includes('B') && lit.mixed === 'true' && lit.pill === 'true', 'segments: the lit mixed line has both parts on its words, on a neutral highlight', lit);
  check(lit.badge === 'Female + Male', 'segments: the lit line badge names both singers, a cue that is not colour', lit.badge);
  // The word colours are the part colours (not the highlight's white).
  const litColours = /** @type {string[]} */ (await page.evaluate(`[...document.querySelectorAll('.lyrics-card [aria-current="true"] .lyric-word')].map((word) => getComputedStyle(word).getPropertyValue('--word-on').trim() + '|' + word.dataset.seg)`));
  check(new Set(litColours.map((entry) => entry.split('|')[0])).size >= 2, 'segments: the lit words are filled in two different colours', [...new Set(litColours)].slice(0, 4));
  await captureBoth(page, 'segments-lit');
  await seekWave(page, (truth.lines[5]?.start ?? 0) - 0.4);
  await page.waitForTimeout(400);
  // The sweep across a Chinese line: sampled while it plays.
  await page.evaluate(`(() => {
    window.__seg = { running: true, frames: [] };
    const sample = () => {
      if (!window.__seg.running) return;
      const li = document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li');
      window.__seg.frames.push({ line: li ? Number(li.dataset.line) : -1, fills: li ? [...li.querySelectorAll('.lyric-word')].map((word) => Number(word.style.getPropertyValue('--fill'))) : [] });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  })()`);
  await page.locator('#play').click();
  await waitUntil(page, `window.__karaStudio.state().position > ${String((truth.lines[5]?.end ?? 0) + 0.2)}`, 45_000);
  await page.locator('#play').click();
  const segFrames = /** @type {{ line: number, fills: number[] }[]} */ (await page.evaluate('(() => { window.__seg.running = false; return window.__seg.frames; })()'));
  let segRegress = 0;
  let segFrames5 = 0;
  for (let at = 1; at < segFrames.length; at += 1) {
    const before = segFrames[at - 1];
    const frame = segFrames[at];
    if (before === undefined || frame === undefined || frame.line !== 5 || before.line !== 5 || frame.fills.length === 0) continue;
    segFrames5 += 1;
    if (frame.fills.reduce((sum, fill) => sum + fill, 0) < before.fills.reduce((sum, fill) => sum + fill, 0) - 1e-6) segRegress += 1;
  }
  check(segFrames5 > 20 && segRegress === 0, 'segments: the wipe across a segmented Chinese line never goes backwards', { frames: segFrames5, regressions: segRegress });

  // The text is kept, and "Copy as timestamps" keeps the brackets and the prefixes.
  await page.getByRole('button', { name: 'Copy as timestamps' }).click();
  const copiedSegments = await page.evaluate('navigator.clipboard.readText()');
  check(
    copiedSegments.includes('M: ') && copiedSegments.includes('F: ') && copiedSegments.includes('Both: ') && copiedSegments.replace(/<[^>]*>/gu, '').includes('(輕聲說再見)') && copiedSegments.replace(/<[^>]*>/gu, '').includes('（你說的話）'),
    'copy: the exported timestamps keep the brackets and the singer prefixes',
    copiedSegments.split('\n').slice(0, 3),
  );
  await page.getByRole('button', { name: 'Remove lyrics', exact: true }).click();
  await page.locator('.lyrics-card textarea').waitFor({ timeout: 5000 });
  await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics === undefined`, 5000);
  // With no singer anywhere and no choice, brackets stay plain text.
  await page.locator('.lyrics-card textarea').fill('Walking home (slowly) along the river\nSing it soft (la la la) and low');
  await page.getByRole('button', { name: 'Rough timing (no download)' }).click();
  await page.locator('.lyrics-card ol[aria-label="Lyric lines"]').waitFor({ timeout: 60_000 });
  check((await page.locator('.lyrics-card .lyric-seg').count()) === 0 && (await page.locator('.lyrics-card [data-legend]').count()) === 0, 'segments: in a solo song with no singers, brackets are plain text and there is no legend', 'plain');
  await page.getByRole('button', { name: 'Remove lyrics', exact: true }).click();
  await page.locator('.lyrics-card textarea').waitFor({ timeout: 5000 });
  if (await page.evaluate("document.documentElement.classList.contains('dark')")) {
    await themeButton(page).click();
  }

  // A MIDI score: import, parts, the preview, tap and nudge, timing from the score, the duet, a fit.
  await page.setViewportSize({ width: 1280, height: 900 });
  // Removing the lyrics is saved a moment after the click; a reload before it lands brings the old lyrics back.
  await waitUntil(page, `Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics === undefined`, 5000);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('#history li').first().waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: `Open ${TITLE}` }).click();
  await page.locator('.lyrics-card').waitFor({ timeout: 60_000 });
  await page.locator('.lyrics-card textarea').waitFor({ timeout: 10_000 });
  const SCORE_B = [3, 4, 7, 8];
  const scoreText = LYRICS;
  // Which fixture line each pasted row is, for marking the second part.
  let lineAt = -1;
  const markedText = scoreText
    .split('\n')
    .map((/** @type {string} */ row) => {
      if (row === '') return row;
      lineAt += 1;
      return SCORE_B.includes(lineAt) ? `F: ${row}` : row;
    })
    .join('\n');
  const LEAD_SECONDS = 3;
  const midiFile = join(tmpdir(), `kara-score-${String(process.pid)}.mid`);
  writeFileSync(midiFile, makeMidi([0, 1, 2, 5, 6], SCORE_B, LEAD_SECONDS));
  const garbageFile = join(tmpdir(), `kara-score-${String(process.pid)}.txt`);
  writeFileSync(garbageFile, 'this is not music');
  const scoreInput = page.locator('.lyrics-card input[aria-label="MIDI score file"]');
  const addButton = page.getByRole('button', { name: 'Add a MIDI score' });
  check((await addButton.count()) === 1, 'score: the Add a MIDI score button is on the card', 1);
  check(!problems.requests.some((url) => /ScorePanel|fit\.worker/u.test(url)), 'score: nothing of the score reader is fetched before it is used', 'none');
  await scoreInput.setInputFiles(garbageFile);
  await page.locator('.lyrics-card [role="alert"]', { hasText: 'does not look like a MIDI' }).waitFor({ timeout: 5000 });
  check(true, 'score: a file that is not MIDI is refused in plain words', 'does not look like a MIDI file');
  await scoreInput.setInputFiles(midiFile);
  // The only control is Add a MIDI score: the score is matched by itself and Adjust stays shut.
  await page.locator('.lyrics-card [data-score-status]').waitFor({ timeout: 10_000 });
  const adjustButton = page.getByRole('button', { name: 'Adjust', exact: true });
  const adjustOpen = async () => (await adjustButton.getAttribute('aria-expanded')) === 'true';
  check(!(await adjustOpen()) && (await page.locator('.lyrics-card [data-track]').count()) === 0, 'score: Adjust is collapsed by default and the track list is not on the card', await adjustButton.getAttribute('aria-expanded'));
  const visibleControls = /** @type {string[]} */ (await page.evaluate(`[...document.querySelectorAll('.lyrics-card [data-score] button')].map((button) => button.textContent.trim())`));
  check(
    visibleControls.every((name) => ['Replace the score', 'Adjust'].includes(name)) && !(await page.locator('.lyrics-card [data-score-roll]').count()),
    'score: the only things on the card are the score button and Adjust (no tracks, roll, tap or nudges)',
    visibleControls,
  );
  check((await page.locator('.lyrics-card [data-score-status]').innerText()).includes('Matching the score to the song'), 'score: one calm status line says the score is being matched', await page.locator('.lyrics-card [data-score-status]').innerText());
  check(
    !problems.requests.some((url) => /ScorePanel/u.test(url)) || (await adjustOpen()),
    'score: the Adjust panel is not fetched until Adjust is open',
    'none',
  );
  // Paste the lyrics: nothing else is clicked for the lines to be timed.
  await page.locator('.lyrics-card textarea').fill(markedText);
  const settled = async () => {
    const until = Date.now() + 180_000;
    for (;;) {
      if ((await page.locator('.lyrics-card ol[aria-label="Lyric lines"]').count()) > 0 && (await stored(page))?.method === 'score') return 'timed';
      if (await adjustOpen()) return 'adjust-opened';
      if (Date.now() > until) fail('the score was neither timed nor opened for adjusting');
      await page.waitForTimeout(200);
    }
  };
  const autoPath = await settled();
  report['scoreAuto'] = { path: autoPath, status: await page.locator('.lyrics-card [data-score-status]').innerText() };
  console.log(`automatic fit on the fixture: ${show(report['scoreAuto'])}`);
  if (autoPath === 'adjust-opened') {
    check(
      (await page.locator('.lyrics-card [data-score-status]').innerText()).includes("This score doesn't line up well with the song. Open Adjust to set the start."),
      'score: a poor fit says so in one plain sentence and opens Adjust by itself',
      await page.locator('.lyrics-card [data-score-status]').innerText(),
    );
    check(await page.getByRole('button', { name: 'Time lyrics from the score' }).isDisabled(), 'score: timing waits for a match to the song', 'disabled');
  } else {
    check(!(await adjustOpen()), 'score: a good fit times the lyrics and leaves Adjust shut', 'shut');
    check(/Matched to the score · Male and Female/u.test(await page.locator('.lyrics-card [data-score-status]').innerText()), 'score: the status says "Matched to the score · Male and Female"', await page.locator('.lyrics-card [data-score-status]').innerText());
  }
  if (autoPath === 'timed') {
    await captureBoth(page, 'score-collapsed');
  }
  if (!(await adjustOpen())) {
    await adjustButton.click();
  }
  await page.locator('.lyrics-card [data-track]').first().waitFor({ timeout: 10_000 });
  const trackRows = /** @type {string[]} */ (await page.evaluate(`[...document.querySelectorAll('.lyrics-card [data-track]')].map((row) => row.textContent)`));
  check(
    trackRows.length === 3 && trackRows.some((row) => row.includes('Tenor') && row.includes('20 notes')) && trackRows.some((row) => row.includes('Soprano') && row.includes('16 notes')) && trackRows.some((row) => row.includes('Piano') && row.includes('24 notes')),
    'score: the tracks found are listed with their note counts, inside Adjust',
    trackRows,
  );
  const pressed = async (/** @type {string} */ name) => (await page.getByRole('button', { name, exact: true }).getAttribute('aria-pressed')) === 'true';
  check(
    (await pressed('Tenor: Male')) && (await pressed('Soprano: Female')) && (await pressed('Piano: Ignore')),
    'score: Tenor is guessed as Male, Soprano as Female and the Piano is ignored',
    'yes',
  );
  await page.locator('.lyrics-card [data-score-roll] svg path').first().waitFor({ timeout: 5000 });
  check((await page.locator('.lyrics-card [data-score-roll] svg path').count()) === 2, 'score: the preview draws both parts', 2);
  const keptAfterImport = await keptScores(page);
  check(keptAfterImport !== null && keptAfterImport.keys.length === 1 && keptAfterImport.values[0]?.tracks?.length === 3 && keptAfterImport.values[0]?.a === 1, 'score: it is kept in IndexedDB, one record for the song', keptAfterImport?.keys);
  check(
    !(await page.evaluate("localStorage.getItem('kara.studio.songs') ?? ''")).includes('Tenor'),
    'score: nothing of it is in localStorage',
    'none',
  );
  await captureBoth(page, 'score-adjust');

  // Tap when the first sung note starts: the lyrics are timed again by themselves.
  await seekWave(page, (truth.lines[0]?.start ?? 0) + 0.02);
  await page.waitForTimeout(150);
  const tappedAt = (await studio(page)).position;
  await page.getByRole('button', { name: 'Tap when the first sung note starts' }).click();
  await waitUntil(page, `document.querySelector('.lyrics-card [data-score-message]')?.textContent?.includes('The first sung note is set to')`, 3000);
  await page.locator('.lyrics-card ol[aria-label="Lyric lines"]').waitFor({ timeout: 10_000 });
  await waitUntil(
    page,
    `(() => { const note = Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]; const starts = ${JSON.stringify(truth.lines.map((/** @type {{ start: number }} */ line) => line.start))}; const lines = note?.lyrics?.lines ?? []; return note?.lyrics?.method === 'score' && lines.length === starts.length && lines.every((line, at) => Math.abs(line.a - starts[at]) < 0.35); })()`,
    10_000,
  );
  const timedFromScore = await stored(page);
  const scoreErrors = timedFromScore.lines.map((/** @type {any} */ line, /** @type {number} */ at) => Math.abs(line.a - (truth.lines[at]?.start ?? 0)));
  report['score'] = {
    tappedAt: Number(tappedAt.toFixed(3)),
    lines: timedFromScore.lines.length,
    worstSeconds: Number(Math.max(...scoreErrors).toFixed(3)),
    message: await page.locator('.lyrics-card [data-score-report]').innerText(),
  };
  check(timedFromScore.lines.length === truth.lines.length && timedFromScore.method === 'score', 'score: every pasted line is timed and kept as method "score", with no click on a Time button', timedFromScore.lines.length);
  check(Math.max(...scoreErrors) < 0.35, 'score: each line starts where the fixture sings it (within the tap and the seek)', report['score']);
  check(
    timedFromScore.lines.map((/** @type {any} */ line) => line.g).join('') === 'AAABBAABB',
    'score: the lines got their singers from the parts (A, A, A, B, B, A, A, B, B)',
    timedFromScore.lines.map((/** @type {any} */ line) => line.g),
  );
  const reportText = (await page.locator('.lyrics-card').innerText());
  check(/Male: 5 lines over 5 phrases\. Female: 4 lines over 4 phrases\./u.test(reportText), 'score: Adjust says how well the lines matched', reportText.match(/Male:[^.]*\.[^.]*\./u)?.[0]);
  check(/Timed from the score/u.test(reportText), 'score: the badge says where the timing came from', 'Timed from the score');
  const listKept = await stored(page);
  check(listKept.n === 'mf', 'score: the parts are named Male and Female', listKept.n);
  // Each line carries its characters, timed from the notes, each with an end.
  const lineWords = /** @type {[string, number, number][][]} */ (timedFromScore.lines.map((/** @type {any} */ line) => line.w ?? []));
  check(
    lineWords.every((words) => words.length >= 4 && words.every((word, at) => word.length === 3 && word[2] >= word[1] && (at === 0 || word[1] >= (words[at - 1]?.[1] ?? 0)))) &&
      lineWords.every((words, at) => words.map((word) => word[0]).join('') === timedFromScore.lines[at].t),
    'score: every line has its words timed from the notes, in order, spelling the line, each with an end',
    lineWords.map((words) => words.length),
  );
  const firstLine = lineWords[0] ?? [];
  const lineNotes = /** @type {number} */ (truth.lines[0]?.start ?? 0);
  check(Math.abs((firstLine[0]?.[1] ?? 0) - lineNotes) < 0.35 && (firstLine.at(-1)?.[2] ?? 0) > (firstLine.at(-1)?.[1] ?? 0), 'score: the first word starts with the line and the last one lasts through its note', firstLine.slice(0, 2));
  check(await page.locator('.lyrics-card [data-score-roll]').isVisible(), 'score: the preview and the report are in Adjust', 'visible');
  await captureBoth(page, 'score-imported');

  // Left to right: the lit line fills through its words as it is sung, monotonic and part-filled most of the time.
  await seekWave(page, (truth.lines[1]?.start ?? 0) - 0.3);
  await waitUntil(page, `window.__karaStudio.state().position > 0`, 3000);
  await page.evaluate(`(() => {
    window.__sing = { running: true, frames: [] };
    const sample = () => {
      if (!window.__sing.running) return;
      const li = document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li');
      window.__sing.frames.push({ pos: window.__karaStudio.state().position, line: li ? Number(li.dataset.line) : -1, fills: li ? [...li.querySelectorAll('.lyric-word')].map((word) => Number(word.style.getPropertyValue('--fill'))) : [] });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  })()`);
  await page.locator('#play').click();
  await waitUntil(page, `window.__karaStudio.state().position > ${String((truth.lines[2]?.start ?? 0) + 1)}`, 45_000);
  await page.locator('#play').click();
  const singing = /** @type {{ pos: number, line: number, fills: number[] }[]} */ (await page.evaluate('(() => { window.__sing.running = false; return window.__sing.frames; })()'));
  const sweep = { frames: 0, regressions: 0, reversed: 0, partial: 0, lines: new Set(), words: 0 };
  for (let at = 1; at < singing.length; at += 1) {
    const before = singing[at - 1];
    const frame = singing[at];
    if (before === undefined || frame === undefined || frame.line < 0 || frame.line !== before.line || frame.fills.length < 3) continue;
    sweep.frames += 1;
    sweep.lines.add(frame.line);
    sweep.words = Math.max(sweep.words, frame.fills.length);
    if (frame.fills.reduce((sum, fill) => sum + fill, 0) < before.fills.reduce((sum, fill) => sum + fill, 0) - 1e-6) sweep.regressions += 1;
    // Left to right: a word is never more filled than the one before it.
    if (frame.fills.some((fill, index) => index > 0 && fill > (frame.fills[index - 1] ?? 0) + 1e-6 && (frame.fills[index - 1] ?? 0) < 1)) sweep.reversed += 1;
    if (frame.fills.some((fill) => fill > 0 && fill < 1)) sweep.partial += 1;
  }
  const sweepReport = { frames: sweep.frames, lines: [...sweep.lines], words: sweep.words, regressions: sweep.regressions, notLeftToRight: sweep.reversed, partial: sweep.partial };
  report['scoreSweep'] = sweepReport;
  check(sweep.lines.size >= 2 && sweep.words >= 4, 'score fill: sampled across lines with several words each', sweepReport);
  check(sweep.regressions === 0 && sweep.reversed === 0, 'score fill: across every frame the fill only grows and never gets ahead of the word before it (left to right)', sweepReport);
  check(sweep.partial >= sweep.frames * 0.3, 'score fill: the words fill smoothly, with a word part-filled in a good share of frames', sweepReport);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seekWave(page, (truth.lines[1]?.start ?? 0) + ((truth.lines[1]?.end ?? 0) - (truth.lines[1]?.start ?? 0)) * 0.5);
  await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '1'`, 3000);
  await page.waitForTimeout(250);
  const steppedScore = /** @type {number[]} */ (await page.evaluate(`[...document.querySelectorAll('.lyrics-card [aria-current="true"]')].flatMap((button) => [...button.querySelectorAll('.lyric-word')].map((word) => Number(word.style.getPropertyValue('--fill'))))`));
  check(steppedScore.length >= 4 && steppedScore.every((fill) => fill === 0 || fill === 1) && steppedScore.includes(1) && steppedScore.includes(0), 'score fill: with reduced motion a character lights whole at its start', steppedScore);
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // The duet badge follows the part.
  await page.locator('.lyrics-card [data-duet-panel]').waitFor({ timeout: 5000 });
  /** @param {number} index */
  const seekToScoreLine = async (index) => {
    await seekWave(page, (truth.lines[index]?.start ?? 0) + 0.3);
    await waitUntil(page, `document.querySelector('.lyrics-card [aria-current="true"]')?.closest('li')?.dataset.line === '${String(index)}'`, 3000);
  };
  await seekToScoreLine(1);
  check((await page.locator('.lyrics-card [data-turn-badge]').innerText()) === 'Male', 'score: the turn badge says Male on a Tenor line', 'Male');
  await seekToScoreLine(3);
  check((await page.locator('.lyrics-card [data-turn-badge]').innerText()) === 'Female', 'score: the turn badge says Female on a Soprano line', 'Female');
  check((await page.locator('.lyrics-card [data-turn]').first().getAttribute('data-turn')) === 'B', 'score: the duet panel shows whose turn it is', 'B');
  await captureBoth(page, 'score-duet');

  // Nudge the score, kept with it.
  const shiftNow = async () => (await page.locator('.lyrics-card [data-score-shift]').innerText()).trim();
  const beforeNudge = (await stored(page)).lines[0].a;
  await page.getByRole('button', { name: 'Score 0.5 s later' }).click();
  await waitUntil(page, `Math.abs(Object.values(JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}'))[0]?.lyrics?.lines?.[0]?.a - ${String(beforeNudge + 0.5)}) < 0.02`, 5000);
  check(true, 'score: a nudge in Adjust times the lyrics again by itself, with no click on a Time button', `${String(beforeNudge)} to ${String((await stored(page)).lines[0].a)}`);
  await page.getByRole('button', { name: 'Score 0.1 s earlier' }).click();
  await waitUntil(page, `document.querySelector('.lyrics-card [data-score-shift]')?.textContent?.trim() === 'Score +0.4 s'`, 3000);
  const nudged = await keptScores(page);
  check(Math.abs((nudged?.values[0]?.f ?? 0) - 0.4) < 0.002, 'score: the nudge is kept with the score', `${await shiftNow()} / f=${String(nudged?.values[0]?.f)}`);
  await page.getByRole('button', { name: 'Reset the score nudge' }).click();
  await waitUntil(page, `document.querySelector('.lyrics-card [data-score-shift]')?.textContent?.trim() === 'Score 0.0 s'`, 3000);

  // Fit automatically on the fixture's vocals: it answers, and the page stays responsive.
  await page.evaluate(`(() => {
    window.__karaFrames = [];
    let last = performance.now();
    const tick = () => { const now = performance.now(); window.__karaFrames.push(now - last); last = now; if (window.__karaFraming) requestAnimationFrame(tick); };
    window.__karaFraming = true;
    requestAnimationFrame(tick);
  })()`);
  const fitStarted = Date.now();
  await page.getByRole('button', { name: 'Fit again' }).click();
  await page.locator('.lyrics-card [aria-label="Fitting the score to the vocals"]').waitFor({ timeout: 5000 });
  await waitUntil(page, `/Good match|Check the marked sections|does not match the vocals/u.test(document.querySelector('.lyrics-card [data-score-message]')?.textContent ?? '')`, 120_000);
  const fitMs = Date.now() - fitStarted;
  const fitFrames = /** @type {number[]} */ (await page.evaluate('(() => { window.__karaFraming = false; return window.__karaFrames; })()'));
  const fitMessage = await page.locator('.lyrics-card [data-score-message]').innerText();
  const afterFit = await keptScores(page);
  const fitted = afterFit?.values[0];
  report['fit'] = {
    seconds: Number((fitMs / 1000).toFixed(1)),
    longestFrameMs: Math.round(Math.max(...fitFrames)),
    fitFrames: fitFrames.length,
    message: fitMessage,
    anchors: fitted?.m?.s?.length ?? 0,
  };
  check(Math.max(...fitFrames) < 500, 'fit: the page keeps drawing frames while it fits (no frame over half a second)', report['fit']);
  check(
    /^Poor|does not match/u.test(fitMessage) ? fitted?.m?.s?.length === 2 : (fitted?.m?.s?.length ?? 0) > 2,
    'fit: a usable fit stores a map, an unusable one is not applied and leaves the tapped start',
    report['fit'],
  );
  await captureBoth(page, 'score-fit');

  // A fit of the score to itself would be exact; here: a new lead part gives a new fit state.
  await page.getByRole('button', { name: 'Remove lyrics', exact: true }).click();
  await page.locator('.lyrics-card textarea').waitFor({ timeout: 5000 });
  const forScores = await keptScores(page);
  check(forScores !== null && forScores.keys.length === 1, 'score: removing the lyrics keeps the score', forScores?.keys);
  // Removing the score is how a fit is cancelled; it goes from the device with it.
  await page.getByRole('button', { name: 'Remove score' }).click();
  await waitUntil(page, `document.querySelector('.lyrics-card [data-score-status]') === null`, 3000);
  const afterRemove = await keptScores(page);
  check(afterRemove !== null && afterRemove.keys.length === 0, 'score: Remove score takes it off the device', afterRemove?.keys);
  rmSync(midiFile, { force: true });
  rmSync(garbageFile, { force: true });

  // Clear all takes lyrics with the song.
  await page.locator('.lyrics-card textarea').fill(LYRICS);
  await page.getByRole('button', { name: 'Rough timing (no download)' }).click();
  await page.locator('.lyrics-card ol[aria-label="Lyric lines"]').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(300);
  check((await stored(page)) !== null, 'clear: the song has lyrics before', 'yes');
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.locator('#history', { hasText: 'No songs yet' }).waitFor({ timeout: 15_000 });
  check((await page.evaluate("localStorage.getItem('kara.studio.songs')")) === null, 'clear: no note, so no lyrics, is left', 'none');
  const afterClear = await keptScores(page);
  check(afterClear !== null && afterClear.keys.length === 0, 'clear: the score goes with the song', afterClear?.keys);

  const csp = /** @type {unknown[]} */ (await page.evaluate('window.__karaCsp ?? []'));
  check(problems.console.length === 0, 'no console errors', problems.console);
  check(problems.page.length === 0, 'no uncaught errors', problems.page);
  check(problems.foreign.length === 0, 'nothing but this origin was requested', problems.foreign);
  check(problems.failed.length === 0, 'no failed request', problems.failed);
  check(csp.length === 0, 'no CSP violation', csp);
  await context.close();

  console.log(`accuracy on the sung fixture: ${JSON.stringify(report)}`);
  await writeFile(join(shotDir, 'accuracy.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log('test-web-lyrics: every check passed');
} finally {
  await browser.close();
  await new Promise((resolve) => {
    server.httpServer.close(() => {
      resolve(undefined);
    });
  });
}
