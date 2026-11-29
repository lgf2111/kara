#!/usr/bin/env node
// Kara Studio's Practice mode, measured in a real browser with a microphone
// that sings.
//
// It builds the site, adds the deploy-only files, serves the result on
// loopback and drives one song through Practice: the Practice button absent
// until a score is added, the practice view fetched only when it is opened,
// the set-up (microphone, its meter, the headphones tip), the 3-2-1 count-in,
// the lane drawing bars, hits registering and the points rising, a phrase
// sung on the wrong pitch scoring low, Space to pause, a phrase jump, the
// slower speed, the microphone going away mid-song, the result with its
// phrases to sing again, the best score kept on this device under its own
// key and shown in Your songs, and Esc and Stop going back to the studio.
//
// The song is synthesised here: a vowel sung on the notes of a small score
// (additive harmonics shaped by "ah" formants, with vibrato, a scoop and
// breath), over a bed of tones and noise made by ffmpeg, so the separation has
// a voice to find. The microphone is Chrome's fake capture device playing a
// second synthesised file, which starts when the microphone opens: a few
// seconds of the note A (so the meter has something to hear), then the same
// melody as the song, sung an octave low for the first two phrases (octaves
// are forgiven), a tritone off for the middle phrase (the wrong one), and in
// the score's octave after that. The run starts the song at the moment that
// puts the file in step with it, measured from when the microphone opened.
// Everything lands in the gitignored fixtures/generated/.
//
// Screenshots of the set-up, the count-in, the lane while singing and the
// summary, light and dark, at 390x844, 844x390 and 1280x900, go to the
// gitignored test-results/web-practice/. This is not part of `pnpm run
// verify`: it needs ffmpeg, the Playwright browser and the separation model.
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const webRoot = join(repoRoot, 'apps/web');
const shotDir = join(repoRoot, 'test-results/web-practice');
const FIXTURE = join(repoRoot, 'fixtures/generated/practice-sung.wav');
const MIC_FILE = join(repoRoot, 'fixtures/generated/practice-mic.wav');
const SEPARATION_TIMEOUT = 600_000;
const RATE = 44_100;

/** Where the score's clock starts on the song's. */
const LEAD = 1;
/** The first note, on the song's clock: less than the practice intro, so practice starts at 0:00. */
const INTRO = 2;
const NOTE_STEP = 0.7;
const NOTE_LENGTH = 0.6;
/** The last note of a phrase is held. */
const HELD_LENGTH = 1.2;
const REST = 1.5;
/** Each phrase's notes. */
const PHRASES = [
  [60, 62, 64, 65],
  [67, 65, 64, 62],
  [64, 67, 69, 67],
  [65, 64, 62, 60],
  [62, 64, 65, 60],
];
/** What the microphone sings against each phrase, in semitones: an octave low, a tritone off, as written. */
const MIC_SHIFT = [-12, -12, 6, 0, 0];
const WRONG = 2;
/** Seconds of the note A at the head of the microphone's file, before the melody. */
const MIC_LEAD = 6;
/** The practice count-in: three beats of 800 ms. */
const COUNT_IN_MS = 2400;
const LYRICS = ['Sing it out now', 'Hold the line here', 'This one goes wrong', 'Back on the note', 'End it with me'].join('\n');

const requireFromWeb = createRequire(join(webRoot, 'package.json'));
const viteBin = join(dirname(requireFromWeb.resolve('vite/package.json')), 'bin/vite.js');

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`test-web-practice: ${message}`);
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
  fail('models/htdemucs-web is missing (scripts/spike/models.mjs fetch htdemucs-web)');
}

/** The notes on the song's clock. */
/** @type {{ start: number, end: number, midi: number, phrase: number }[]} */
const NOTES = [];
{
  let clock = INTRO;
  PHRASES.forEach((keys, phrase) => {
    keys.forEach((midi, index) => {
      const length = index === keys.length - 1 ? HELD_LENGTH : NOTE_LENGTH;
      NOTES.push({ start: clock, end: clock + length, midi, phrase });
      clock += index === keys.length - 1 ? length : NOTE_STEP;
    });
    clock += REST;
  });
}
const PHRASE_STARTS = PHRASES.map((_, phrase) => NOTES.find((note) => note.phrase === phrase)?.start ?? 0);
const LAST_END = Math.max(...NOTES.map((note) => note.end));
const SECONDS = LAST_END + 4;

/** "ah": formant centres and widths, in Hz. */
const FORMANTS = [
  [750, 90, 1],
  [1150, 110, 0.6],
  [2600, 160, 0.25],
];

/**
 * A sung vowel: harmonics of the pitch with vibrato, weighted by a gentle
 * tilt and the formants, with a soft attack and release.
 * @param {Float32Array} out @param {number} from seconds @param {number} length seconds @param {number} midi @param {number} gain
 */
function singVowel(out, from, length, midi, gain) {
  const f0 = 440 * 2 ** ((midi - 69) / 12);
  const harmonics = Math.floor(4000 / f0);
  const weights = [];
  for (let k = 1; k <= harmonics; k += 1) {
    const f = k * f0;
    let envelope = 0.08;
    for (const [centre, width, height] of FORMANTS) {
      envelope += (height ?? 0) * Math.exp(-(((f - (centre ?? 0)) / (width ?? 1)) ** 2) / 2);
    }
    weights.push(envelope / Math.sqrt(k));
  }
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const first = Math.round(from * RATE);
  const frames = Math.round(length * RATE);
  let phase = 0;
  // A little of what makes a voice a voice: a scoop up into the note, a
  // wandering pitch, and breath. Seeded, so a fixture is the same every time.
  let seed = Math.round(midi * 7919 + from * 1000);
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648 - 0.5;
  };
  let wander = 0;
  for (let n = 0; n < frames && first + n < out.length; n += 1) {
    const t = n / RATE;
    const vibrato = t > 0.15 ? 0.25 * Math.sin(2 * Math.PI * 5.5 * t) : 0;
    const scoop = t < 0.08 ? -0.3 * (1 - t / 0.08) : 0;
    wander = wander * 0.999 + random() * 0.002;
    const f = f0 * 2 ** ((vibrato + scoop + wander) / 12);
    phase += (2 * Math.PI * f) / RATE;
    let sample = 0;
    for (let k = 0; k < weights.length; k += 1) {
      sample += (weights[k] ?? 0) * Math.sin((k + 1) * phase);
    }
    const attack = Math.min(1, t / 0.04);
    const release = Math.min(1, (length - t) / 0.06);
    const breath = random() * 0.06 * total;
    out[first + n] = (out[first + n] ?? 0) + (gain * (sample + breath) * attack * Math.max(0, release)) / total;
  }
}

/** @param {Float32Array} samples @param {string} file @param {number} rate */
function writeWav16(samples, file, rate) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), index * 2);
  });
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([header, data]));
}

function makeFixtures() {
  mkdirSync(dirname(FIXTURE), { recursive: true });
  if (!existsSync(FIXTURE)) {
    const vocal = new Float32Array(Math.round(SECONDS * RATE));
    for (const note of NOTES) {
      singVowel(vocal, note.start, note.end - note.start + 0.05, note.midi, 0.6);
    }
    const vocalFile = join(tmpdir(), `kara-practice-vocal-${String(process.pid)}.f32`);
    writeFileSync(vocalFile, Buffer.from(vocal.buffer));
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-f', 'f32le', '-ar', String(RATE), '-ac', '1', '-i', vocalFile,
      '-f', 'lavfi', '-i', `sine=frequency=110:duration=${String(SECONDS)}:sample_rate=${String(RATE)}`,
      '-f', 'lavfi', '-i', `sine=frequency=165:duration=${String(SECONDS)}:sample_rate=${String(RATE)}`,
      '-f', 'lavfi', '-i', `anoisesrc=color=pink:duration=${String(SECONDS)}:sample_rate=${String(RATE)}:amplitude=0.3`,
      '-filter_complex',
      '[0]volume=0.9[v];[1][2][3]amix=inputs=3:normalize=0:weights=0.12 0.10 0.08[bed];[v][bed]amix=inputs=2:normalize=0,aformat=channel_layouts=stereo[out]',
      '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', String(RATE), FIXTURE,
    ]);
    rmSync(vocalFile, { force: true });
  }
  if (!existsSync(MIC_FILE)) {
    // A for a few seconds, then the melody on the song's clock moved by MIC_LEAD.
    const mic = new Float32Array(Math.round((MIC_LEAD + SECONDS) * RATE));
    for (let at = 0, index = 0; at < MIC_LEAD - 0.8; at += 0.8, index += 1) {
      singVowel(mic, at, 0.72, index % 2 === 0 ? 57 : 69, 0.5);
    }
    for (const note of NOTES) {
      singVowel(mic, MIC_LEAD + note.start, note.end - note.start, note.midi + (MIC_SHIFT[note.phrase] ?? 0), 0.5);
    }
    writeWav16(mic, MIC_FILE, RATE);
  }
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

/** The score: a Voice track of the notes (on the score's clock, the song's less LEAD) and a Piano. */
function makeMidi() {
  const ticks = (/** @type {number} */ seconds) => Math.round(seconds * 960);
  const text = (/** @type {string} */ value) => [...Buffer.from(value, 'utf8')];
  const chunk = (/** @type {number[]} */ body) => [0x4d, 0x54, 0x72, 0x6b, 0, 0, (body.length >> 8) & 255, body.length & 255, ...body];
  /** @type {number[]} */
  const voice = [0, 0xff, 0x03, 5, ...text('Voice')];
  let clock = 0;
  for (const note of NOTES) {
    const start = ticks(note.start - LEAD);
    const end = ticks(note.end - LEAD);
    voice.push(...vlq(start - clock), 0x90, note.midi, 80, ...vlq(end - start), 0x80, note.midi, 0);
    clock = end;
  }
  voice.push(0, 0xff, 0x2f, 0);
  /** @type {number[]} */
  const piano = [0, 0xff, 0x03, 5, ...text('Piano')];
  clock = 0;
  for (let at = 0; at < 12; at += 1) {
    const start = ticks(at * 2);
    piano.push(...vlq(start - clock), 0x92, 45 + (at % 3) * 4, 60, ...vlq(480), 0x82, 45 + (at % 3) * 4, 0);
    clock = start + 480;
  }
  piano.push(0, 0xff, 0x2f, 0);
  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 3, 0x01, 0xe0];
  const tempo = chunk([0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0, 0xff, 0x2f, 0]);
  return Buffer.from([...header, ...tempo, ...chunk(voice), ...chunk(piano)]);
}

makeFixtures();
console.log(`fixture ${relative(repoRoot, FIXTURE)}: ${SECONDS.toFixed(1)} s, ${String(NOTES.length)} notes in ${String(PHRASES.length)} phrases`);

if (process.env['PRACTICE_SKIP_BUILD'] !== '1') {
  const build = spawnSync(process.execPath, [viteBin, 'build'], { cwd: webRoot, stdio: 'inherit', env: process.env });
  if (build.status !== 0) {
    fail('the site build failed');
  }
  const deploy = spawnSync(process.execPath, ['scripts/prepare-deploy.mjs'], { cwd: repoRoot, stdio: 'inherit', env: process.env });
  if (deploy.status !== 0) {
    fail('prepare-deploy.mjs failed');
  }
}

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

const browser = await chromium.launch({
  headless: true,
  args: [
    '--enable-unsafe-webgpu',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-audio-capture=${MIC_FILE}`,
    '--autoplay-policy=no-user-gesture-required',
  ],
});

// The CSP watch, and a handle on the microphone's tracks so a run can unplug it.
const INIT = `
  window.__karaCsp = [];
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__karaCsp.push({ directive: event.violatedDirective, blocked: event.blockedURI });
  });
  window.__karaMicTracks = [];
  window.__karaMicOpenedAt = null;
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await open(constraints);
      window.__karaMicOpenedAt = performance.now();
      window.__karaMicTracks.push(...stream.getAudioTracks());
      return stream;
    };
  }
`;

/** @typedef {{ console: string[], page: string[], foreign: string[], failed: string[], requests: string[] }} Problems */

/** @param {import('playwright').Page} page @param {string} expression @param {number} timeout */
async function waitUntil(page, expression, timeout) {
  const until = Date.now() + timeout;
  for (;;) {
    if ((await page.evaluate(expression)) === true) {
      return;
    }
    if (Date.now() > until) {
      const state = await page.evaluate('window.__karaStudio?.state() ?? null').catch(() => null);
      const practice = await page.evaluate(`(() => { const v = document.querySelector('[data-practice-view]'); return v === null ? null : { phase: v.dataset.phase, mic: v.dataset.mic }; })()`).catch(() => null);
      fail(`timed out waiting for ${expression} (studio ${show(state)}, practice ${show(practice)})`);
    }
    await page.waitForTimeout(100);
  }
}

/** @param {import('playwright').Page} page */
async function settle(page) {
  await page.evaluate('document.fonts.ready.then(() => true)');
  await page.waitForTimeout(250);
}

/** @param {import('playwright').Page} page @returns {Promise<any>} */
const studio = async (page) => page.evaluate('window.__karaStudio.state()');

/** @param {import('playwright').Page} page */
const phase = async (page) => String(await page.locator('[data-practice-view]').getAttribute('data-phase'));

/** @param {import('playwright').Page} page */
const points = async (page) => Number((await page.locator('[data-practice-points]').innerText()).replace(/[^0-9]/gu, ''));

/** @param {import('playwright').Page} page */
const themeButton = (page) => page.getByRole('button', { name: /^Switch to (?:dark|light) mode$/u });

/** @param {import('playwright').Page} page @param {string} label */
async function layoutChecks(page, label) {
  const metrics = /** @type {{ scrollWidth: number, innerWidth: number, small: { name: string, width: number, height: number }[], view: boolean, spill: string[] }} */ (
    await page.evaluate(`(() => {
      const view = document.querySelector('[data-practice-view]');
      const small = view === null ? [] : [...view.querySelectorAll('button')]
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return box.width > 1 && box.height > 1 && getComputedStyle(element).visibility !== 'hidden';
        })
        .map((element) => {
          const box = element.getBoundingClientRect();
          return { name: element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 30) ?? '', width: Math.round(box.width), height: Math.round(box.height) };
        })
        .filter((target) => target.width < 44 || target.height < 40);
      const edge = view === null ? 0 : view.getBoundingClientRect().right;
      const spill = view === null ? [] : [...view.querySelectorAll('*')]
        .filter((element) => element.closest('.practice-chips') === null && element.getClientRects().length > 0)
        .filter((element) => element.getBoundingClientRect().right > edge + 1)
        .map((element) => (element.textContent ?? '').trim().slice(0, 30));
      return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, small, view: view !== null, spill };
    })()`)
  );
  check(metrics.view, `${label}: the practice view is on the page`, metrics.view);
  check(metrics.scrollWidth <= metrics.innerWidth + 1, `${label}: no horizontal scroll`, `${String(metrics.scrollWidth)} in ${String(metrics.innerWidth)}`);
  check(metrics.small.length === 0, `${label}: every practice target is big enough to press`, metrics.small);
  check(metrics.spill.length === 0, `${label}: nothing runs off the practice view's edge`, metrics.spill);
}

const SIZES = /** @type {const} */ ([[390, 844], [844, 390], [1280, 900]]);

/**
 * The practice view in both themes at the three sizes. `prepare` puts the
 * screen in the state to show, after each change of size.
 * @param {import('playwright').Page} page @param {string} label @param {() => Promise<void>} [prepare]
 */
async function captureAll(page, label, prepare) {
  for (const theme of ['light', 'dark']) {
    const want = theme === 'dark';
    const dark = await page.evaluate("document.documentElement.classList.contains('dark')");
    if (dark !== want) {
      await themeButton(page).click();
      await waitUntil(page, `document.documentElement.classList.contains('dark') === ${String(want)}`, 3000);
    }
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await settle(page);
      if (prepare !== undefined) {
        await prepare();
      }
      await layoutChecks(page, `${label} ${theme} ${String(width)}x${String(height)}`);
      const path = join(shotDir, `${label}-${theme}-${String(width)}x${String(height)}.png`);
      await page.locator('[data-practice-view]').screenshot({ path, animations: 'disabled' });
      console.log(`screenshot ${relative(repoRoot, path)}`);
    }
  }
  if (await page.evaluate("document.documentElement.classList.contains('dark')")) {
    await themeButton(page).click();
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

/** @type {Problems} */
const problems = { console: [], page: [], foreign: [], failed: [], requests: [] };
/** @type {Record<string, unknown>} */
const report = {};

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await context.addInitScript({ content: INIT });
  await context.grantPermissions(['microphone'], { origin });
  context.on('request', (request) => {
    const url = request.url();
    problems.requests.push(url);
    if (/^(?:https?|wss?):/u.test(url) && new URL(url).origin !== origin) {
      problems.foreign.push(url);
    }
  });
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
  const response = await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
  const servedCsp = (await response?.allHeaders())?.['content-security-policy'] ?? '';
  check(servedCsp === expectedCsp, 'the page is served with the policy in public/_headers, unchanged', servedCsp);

  // The song: a real separation.
  const before = (await studio(page)).song;
  await page.locator('#file').setInputFiles(FIXTURE);
  const separating = Date.now();
  await waitUntil(
    page,
    `(() => { const s = window.__karaStudio.state(); return s.song > ${String(before)} && !document.querySelector('#mixer').hidden && ['ready', 'hit'].includes(s.cache) && s.duration > 0; })()`,
    SEPARATION_TIMEOUT,
  );
  await page.locator('.lyrics-card').waitFor({ timeout: 15_000 });
  report['separationSeconds'] = Number(((Date.now() - separating) / 1000).toFixed(1));
  check((await page.locator('[data-practice-entry]').count()) === 0, 'no score: no Practice button', 0);

  // The lyrics, then the score: it is fitted and times them by itself.
  await page.locator('.lyrics-card textarea').fill(LYRICS);
  const midiFile = join(tmpdir(), `kara-practice-${String(process.pid)}.mid`);
  writeFileSync(midiFile, makeMidi());
  await page.locator('.lyrics-card input[aria-label="MIDI score file"]').setInputFiles(midiFile);
  await page.locator('[data-practice-entry]').waitFor({ timeout: 10_000 }).catch(async () => {
    fail(`no Practice button: ${await page.locator('.lyrics-card').innerText()} / ${await page.evaluate('document.querySelector("#practiceEntry")?.outerHTML ?? "no slot"')}`);
  });
  check(true, 'a score with a singing part: the Practice button is there', 'visible');
  // The fit runs on the separated vocal; wait for it to say how it went.
  const fitUntil = Date.now() + 180_000;
  let fitOutcome = '';
  for (;;) {
    const status = (await page.locator('.lyrics-card [data-score-status]').innerText().catch(() => '')) ?? '';
    if (/Matched to the score/u.test(status)) {
      fitOutcome = 'good';
      break;
    }
    if (/doesn't line up well/u.test(status)) {
      fitOutcome = 'poor';
      break;
    }
    if (Date.now() > fitUntil) {
      fail(`the score was neither matched nor refused: ${status}`);
    }
    await page.waitForTimeout(200);
  }
  report['fit'] = { outcome: fitOutcome, message: await page.locator('.lyrics-card [data-score-message]').innerText().catch(() => '') };
  console.log(`automatic fit on the fixture: ${fitOutcome}`);
  if (fitOutcome === 'poor') {
    // The tap: where the first sung note is, read off the waveform.
    if ((await page.locator('[data-score-adjust]').getAttribute('aria-expanded')) !== 'true') {
      await page.locator('[data-score-adjust]').click();
    }
    const wave = page.locator('#wave');
    const box = await wave.boundingBox();
    const { duration } = await studio(page);
    if (box === null) {
      fail('the waveform is not on screen');
    }
    await wave.click({ position: { x: ((PHRASE_STARTS[0] ?? 0) / duration) * box.width, y: box.height / 2 } });
    await page.getByRole('button', { name: 'Tap when the first sung note starts' }).click();
    await page.waitForTimeout(500);
  }
  rmSync(midiFile, { force: true });
  check(!problems.requests.some((url) => /PracticeView/u.test(url)), 'practice: nothing of it is fetched before it is opened', 'none');

  // Open it.
  await page.locator('[data-practice-open]').click();
  await page.locator('[data-practice-view]').waitFor({ timeout: 10_000 });
  check(problems.requests.some((url) => /PracticeView-[^/]*\.js/u.test(url)), 'practice: its own chunk is fetched when it is opened', problems.requests.filter((url) => /PracticeView/u.test(url)).map((url) => url.replace(origin, '')));
  check(
    await page.evaluate(`(() => { const m = document.querySelector('#mixer'); return m.dataset.practice === 'true' && getComputedStyle(document.querySelector('.deck')).display === 'none' && getComputedStyle(document.querySelector('.lyrics-card')).display === 'none' && getComputedStyle(document.querySelector('#panelSlot')).display === 'none' && getComputedStyle(document.querySelector('#history')).display === 'none'; })()`),
    'practice: it replaces the studio cards and the song list',
    'replaced',
  );
  check((await page.evaluate('document.activeElement?.tagName ?? ""')) === 'H2', 'practice: focus moves to its heading', await page.evaluate('document.activeElement?.textContent ?? ""'));
  check((await phase(page)) === 'setup', 'practice: it opens on the set-up', await phase(page));
  const setupText = await page.locator('[data-practice-view]').innerText();
  check(/Wear headphones/u.test(setupText), 'set-up: a one-line headphones tip', 'Wear headphones…');
  if (fitOutcome === 'poor') {
    check(/doesn’t line up well, so scoring may be off/u.test(setupText), 'set-up: a poor match says scoring may be off, with a way to adjust', 'shown');
  } else {
    check((await page.locator('[data-practice-unsure]').count()) === 0, 'set-up: a good match carries no warning', 'none');
  }

  // The microphone: this site has it already, so it opens without a tap.
  await waitUntil(page, `document.querySelector('[data-practice-view]')?.dataset.mic === 'on'`, 10_000);
  check(true, 'set-up: a microphone already allowed opens by itself', 'on');
  await waitUntil(page, `document.querySelector('[data-practice-heard]')?.dataset.practiceHeard === 'true'`, 4000);
  const meter = await page.evaluate(`document.querySelector('.practice-meter-fill')?.style.transform ?? ''`);
  check(/scaleX\(0\.[1-9]|scaleX\(1/u.test(meter), 'set-up: the meter moves and says Kara can hear you', meter);

  // Start at the moment that puts the microphone's file in step with the song:
  // the song starts at 0:00 after the count-in, when the file is MIC_LEAD in.
  const openedAt = Number(await page.evaluate('window.__karaMicOpenedAt'));
  const startIn = await page.evaluate(`new Promise((resolve) => {
    const wait = ${String(openedAt + MIC_LEAD * 1000 - COUNT_IN_MS)} - performance.now();
    setTimeout(() => { document.querySelector('[data-practice-start]').click(); resolve(wait); }, Math.max(0, wait));
  })`);
  check(Number(startIn) > 0, 'the start is in step with the microphone', `${String(Math.round(Number(startIn)))} ms after the meter check`);
  await page.locator('[data-practice-count]').waitFor({ timeout: 3000 });
  const counts = new Set();
  for (let at = 0; at < 40 && (await phase(page)) === 'countin'; at += 1) {
    counts.add(await page.locator('[data-practice-count]').innerText().catch(() => ''));
    await page.waitForTimeout(80);
  }
  check(['3', '2', '1'].every((count) => counts.has(count)), 'count-in: 3, 2, 1, then the song', [...counts]);
  const started = await studio(page);
  check((await phase(page)) === 'playing' && started.playing && started.position < 0.5, 'playing: the song plays from the top after the count-in', { phase: await phase(page), position: started.position });
  check(started.vocalsGate === 0, 'playing: my part of the vocals is silent', started.vocalsGate);

  // Bars on the lane, and points as the phrases are sung.
  await waitUntil(page, `Number(document.querySelector('[data-practice-lane] canvas')?.dataset.bars ?? 0) > 0`, 5000);
  check(true, 'lane: note bars are drawn', await page.locator('[data-practice-lane] canvas').getAttribute('data-bars'));
  await waitUntil(page, `window.__karaStudio.state().position > ${String((PHRASE_STARTS[1] ?? 0) - 0.3)}`, 20_000);
  const afterFirst = await points(page);
  await waitUntil(page, `window.__karaStudio.state().position > ${String((PHRASE_STARTS[2] ?? 0) - 0.3)}`, 20_000);
  const afterSecond = await points(page);
  const streak = Number(await page.locator('[data-practice-streak]').innerText());
  await waitUntil(page, `window.__karaStudio.state().position > ${String((PHRASE_STARTS[3] ?? 0) - 0.3)}`, 20_000);
  const afterWrong = await points(page);
  report['points'] = { afterFirst, afterSecond, afterWrong, streak };
  check(afterFirst > 0 && afterSecond > afterFirst, 'singing: hits register and the points rise, an octave low', report['points']);
  check(streak >= 4, 'singing: a streak builds over notes sung in tune', streak);
  check(afterWrong - afterSecond < (afterSecond - afterFirst) * 0.35, 'singing: the phrase sung on the wrong pitch earns little', report['points']);
  await waitUntil(page, `document.querySelector('[data-practice-view]')?.dataset.phase === 'result'`, 30_000);

  // The result.
  await page.locator('[data-practice-final]').waitFor({ timeout: 3000 });
  const final = Number(await page.locator('[data-practice-final]').innerText());
  const phraseScores = /** @type {(number | null)[]} */ (JSON.parse((await page.locator('[data-practice-phrase-scores]').getAttribute('data-practice-phrase-scores')) ?? '[]'));
  const retryChips = /** @type {string[]} */ (await page.locator('[data-retry-phrase]').evaluateAll((chips) => chips.map((chip) => chip.getAttribute('data-retry-phrase') ?? '')));
  const pitchScore = Number(await page.locator('[data-practice-measure="pitch"] dt span').innerText());
  const timingScore = Number(await page.locator('[data-practice-measure="timing"] dt span').innerText());
  report['result'] = { final, pitch: pitchScore, timing: timingScore, phrases: phraseScores, retry: retryChips };
  check(final > 0 && final <= 100, 'result: an overall score out of 100', final);
  check(pitchScore > 0 && timingScore > 0, 'result: pitch and timing are scored apart', { pitch: pitchScore, timing: timingScore });
  check(
    phraseScores.length === PHRASES.length && (phraseScores[WRONG] ?? 100) < 30 && phraseScores.every((score, index) => index === WRONG || (score ?? 0) >= 70),
    'result: the phrase sung on the wrong pitch scores low and the others well',
    phraseScores,
  );
  check(retryChips.includes(String(WRONG)), 'result: the wrong phrase is offered to sing again', retryChips);
  check((await page.locator('[data-practice-best="new"]').count()) === 1, 'result: a first run is the new best', 'New best');
  const stored = /** @type {any} */ (await page.evaluate(`JSON.parse(localStorage.getItem('kara.studio.practice') ?? 'null')`));
  const storedScores = stored === null ? [] : Object.values(stored).map((/** @type {any} */ entry) => entry.s);
  check(storedScores.length === 1 && storedScores[0] === final, 'result: the best is kept on this device, one score for the song', stored);
  const notes = /** @type {any} */ (await page.evaluate(`JSON.parse(localStorage.getItem('kara.studio.songs') ?? '{}')`));
  check(!JSON.stringify(notes).includes('"practice"') && !Object.values(notes).some((/** @type {any} */ note) => 's' in note), 'result: the best score is under its own key, apart from the lyrics', Object.keys(notes).length);
  await captureAll(page, 'practice-summary');

  // A phrase to sing again: counts in at it, looping.
  await page.locator(`[data-retry-phrase="${String(WRONG)}"]`).click();
  await waitUntil(page, `document.querySelector('[data-practice-view]')?.dataset.phase === 'countin'`, 2000);
  const retryAt = (await studio(page)).position;
  check(Math.abs(retryAt - ((PHRASE_STARTS[WRONG] ?? 0) - 1.5)) < 0.25 && (await page.locator('[data-practice-loop]').getAttribute('aria-pressed')) === 'true', 'result: a phrase chip jumps back to it, looping', { position: retryAt });
  await captureAll(page, 'practice-countin', async () => {
    if ((await phase(page)) === 'playing') {
      await page.locator('[data-practice-toggle]').click();
      await page.locator('[data-practice-toggle]').click();
    }
    await page.locator('[data-practice-count]').waitFor({ timeout: 3000 });
  });
  await waitUntil(page, `document.querySelector('[data-practice-view]')?.dataset.phase === 'playing'`, 4000);
  await captureAll(page, 'practice-playing', async () => {
    if ((await phase(page)) !== 'playing') {
      return;
    }
    await page.locator('[data-phrase="1"]').click();
    await page.waitForTimeout(1700);
  });

  // Space pauses; a phrase jump while paused moves there; Space resumes with a count-in.
  await page.evaluate('document.activeElement instanceof HTMLElement && document.activeElement.blur()');
  await page.keyboard.press('Space');
  await waitUntil(page, `document.querySelector('[data-practice-view]')?.dataset.phase === 'paused'`, 2000);
  check(!(await studio(page)).playing, 'Space: pauses the song', 'paused');
  await page.locator('[data-phrase="3"]').click();
  const jumped = (await studio(page)).position;
  check(Math.abs(jumped - ((PHRASE_STARTS[3] ?? 0) - 1.5)) < 0.25, 'phrase jump: tapping a phrase moves the song to just before it', { position: jumped, phrase: PHRASE_STARTS[3] });
  await page.evaluate('document.activeElement instanceof HTMLElement && document.activeElement.blur()');
  await page.keyboard.press('Space');
  await waitUntil(page, `document.querySelector('[data-practice-view]')?.dataset.phase === 'countin'`, 2000);
  check(true, 'Space: carries on, with a count-in', 'countin');
  await waitUntil(page, `document.querySelector('[data-practice-view]')?.dataset.phase === 'playing'`, 4000);
  const resumedAt = (await studio(page)).position;
  check(Math.abs(resumedAt - ((PHRASE_STARTS[3] ?? 0) - 1.5)) < 0.4, 'phrase jump: the song carries on from the chosen phrase', resumedAt);

  // The slower speed: the clock runs at three quarters.
  await page.getByRole('button', { name: 'Three quarters speed' }).click();
  const slowFrom = await studio(page);
  await page.waitForTimeout(1200);
  const slowTo = await studio(page);
  const slowRate = (slowTo.position - slowFrom.position) / 1.2;
  check(slowTo.rate === 0.75 && slowRate > 0.6 && slowRate < 0.9, 'speed: 0.75× plays the song at three quarters', { rate: slowTo.rate, measured: Number(slowRate.toFixed(2)) });
  await page.getByRole('button', { name: 'Normal speed' }).click();
  check((await studio(page)).rate === 1, 'speed: 1× puts it back', (await studio(page)).rate);

  // The microphone goes away mid-song: the song pauses and says so, and it can come back.
  await page.evaluate(`window.__karaMicTracks.forEach((track) => track.dispatchEvent(new Event('ended')))`);
  await waitUntil(page, `document.querySelector('[data-practice-view]')?.dataset.phase === 'paused'`, 2000);
  const lostText = await page.locator('[data-practice-paused]').innerText();
  check(/The microphone stopped/u.test(lostText) && !(await studio(page)).playing, 'microphone lost: the song pauses and says so', lostText.split('\n')[0]);
  check(await page.locator('[data-practice-toggle]').isDisabled(), 'microphone lost: Play waits for the microphone', 'disabled');
  await page.getByRole('button', { name: 'Turn the microphone back on' }).click();
  await waitUntil(page, `document.querySelector('[data-practice-view]')?.dataset.mic === 'on'`, 5000);
  check(!(await page.locator('[data-practice-toggle]').isDisabled()), 'microphone back: Play can carry on', 'enabled');

  // Esc stops and returns to the studio.
  await page.keyboard.press('Escape');
  await waitUntil(page, `document.querySelector('[data-practice-view]') === null`, 3000);
  const back = await studio(page);
  check(
    !back.playing && back.rate === 1 && back.vocalsGate === 1 && (await page.evaluate(`document.querySelector('#mixer').dataset.practice === undefined && getComputedStyle(document.querySelector('.deck')).display !== 'none'`)),
    'Esc: practice closes, the song is paused and the studio is as it was',
    { playing: back.playing, rate: back.rate, vocalsGate: back.vocalsGate },
  );
  check((await page.evaluate('document.activeElement?.hasAttribute("data-practice-open") ?? false')) === true, 'Esc: focus goes back to the Practice button', 'Practice');
  check(new RegExp(`Your best: ${String(final)}`, 'u').test(await page.locator('[data-practice-entry]').innerText()), 'the Practice button shows the best score', final);
  check(new RegExp(`Practice best ${String(final)}`, 'u').test(await page.locator('#history').innerText()), 'Your songs shows the best score on the song', (await page.locator('#history').innerText()).match(/Practice best \d+/u)?.[0]);

  // The set-up again, for its pictures, then Stop.
  await page.locator('[data-practice-open]').click();
  await page.locator('[data-practice-view]').waitFor({ timeout: 5000 });
  await waitUntil(page, `document.querySelector('[data-practice-heard]')?.dataset.practiceHeard === 'true'`, 6000);
  await captureAll(page, 'practice-setup');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await waitUntil(page, `document.querySelector('[data-practice-view]') === null`, 3000);
  check(true, 'Stop: returns to the studio', 'closed');

  const csp = /** @type {unknown[]} */ (await page.evaluate('window.__karaCsp ?? []'));
  check(problems.console.length === 0, 'no console errors', problems.console);
  check(problems.page.length === 0, 'no uncaught errors', problems.page);
  check(problems.foreign.length === 0, 'nothing but this origin was requested', problems.foreign);
  check(problems.failed.length === 0, 'no failed request', problems.failed);
  check(csp.length === 0, 'no CSP violation', csp);
  await context.close();

  console.log(`practice on the sung fixture: ${JSON.stringify(report)}`);
  await writeFile(join(shotDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log('test-web-practice: every check passed');
} finally {
  await browser.close();
  await new Promise((resolve) => {
    server.httpServer.close(() => {
      resolve(undefined);
    });
  });
}
