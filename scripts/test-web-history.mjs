#!/usr/bin/env node
// Kara Studio's list of songs, measured in a real browser.
//
// It builds the site, adds the deploy-only files, serves the result on
// loopback and drives the studio through the list's whole life: empty, one
// real separation, the same file opened again (which must not separate), two
// more songs, a song opened from the list, a reload, one song removed and the
// list cleared. Then a browser without an Opus encoder, which must say plainly
// that it keeps nothing. Every song is a synthesised tone fixture made by
// scripts/spike/make-fixtures.mjs into the gitignored fixtures/generated/.
//
// Screenshots and accessibility snapshots go to the gitignored
// test-results/web-history/. This is not part of `pnpm run verify`: it needs
// the Playwright browser, the model weights and a few minutes of real
// separation.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const webRoot = join(repoRoot, 'apps/web');
const shotDir = join(repoRoot, 'test-results/web-history');
const MODELS = join(repoRoot, 'models/htdemucs-web');
const SECONDS = [5, 6, 7];
const FIXTURES = SECONDS.map((seconds) => join(repoRoot, `fixtures/generated/tone-${String(seconds)}s.wav`));
const TITLES = SECONDS.map((seconds) => `tone-${String(seconds)}s`);
const SEPARATION_TIMEOUT = 600_000;

const requireFromWeb = createRequire(join(webRoot, 'package.json'));
const viteBin = join(dirname(requireFromWeb.resolve('vite/package.json')), 'bin/vite.js');

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`test-web-history: ${message}`);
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

if (!existsSync(MODELS)) {
  fail('models/htdemucs-web is missing; the list needs one real separation to have anything in it');
}

/** @param {string[]} args @param {string} what */
function run(args, what) {
  const result = spawnSync(process.execPath, args, { cwd: repoRoot, stdio: 'inherit', env: process.env });
  if (result.status !== 0) {
    fail(`${what} failed`);
  }
}

const build = spawnSync(process.execPath, [viteBin, 'build'], { cwd: webRoot, stdio: 'inherit', env: process.env });
if (build.status !== 0) {
  fail('the site build failed');
}
run(['scripts/prepare-deploy.mjs'], 'prepare-deploy.mjs');
const missing = SECONDS.filter((_, index) => !existsSync(FIXTURES[index] ?? ''));
if (missing.length > 0) {
  run(['scripts/spike/make-fixtures.mjs', ...missing.map(String)], 'making the synthesised fixtures');
}

// The policy the page must be served with, read from the one file that sets it.
const headersText = readFileSync(join(webRoot, 'public/_headers'), 'utf8');
const expectedCsp = /^\s*Content-Security-Policy:\s*(.+)$/mu.exec(headersText)?.[1]?.trim() ?? '';
if (expectedCsp === '') {
  fail('public/_headers has no Content-Security-Policy');
}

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

const browser = await chromium.launch({ headless: true });

// Every CSP violation, and every line the working card showed, from the very
// first script: a separation that happened is a line part of the way along.
const INIT = `
  window.__karaCsp = [];
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__karaCsp.push({ directive: event.violatedDirective, blocked: event.blockedURI });
  });
  window.__karaStages = [];
  new MutationObserver(() => {
    const line = document.querySelector('#workingStatus')?.textContent ?? '';
    if (line !== '' && window.__karaStages.at(-1) !== line) {
      window.__karaStages.push(line);
    }
  }).observe(document, { subtree: true, childList: true, characterData: true });
`;
const GPU_PRESENT = `
  Object.defineProperty(navigator, 'gpu', {
    configurable: true,
    value: {
      requestAdapter: async () => ({
        features: ['shader-f16'],
        info: { vendor: 'test', architecture: 'test' },
      }),
    },
  });
`;
const NO_OPUS = `
  Object.defineProperty(window, 'AudioEncoder', { configurable: true, value: undefined });
`;

/**
 * @typedef {{ console: string[], page: string[], foreign: string[], failed: string[], requests: string[], label: string }} PageProblems
 */

/** @type {WeakMap<import('playwright').Page, PageProblems>} */
const pageProblems = new WeakMap();

/** @param {import('playwright').BrowserContext} context @param {string} label */
async function openPage(context, label) {
  const page = await context.newPage();
  /** @type {PageProblems} */
  const problems = { console: [], page: [], foreign: [], failed: [], requests: [], label };
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.console.push(message.text());
    }
  });
  page.on('pageerror', (error) => {
    problems.page.push(error.message);
  });
  // Workers' requests are the page's too: the separation worker fetches the model.
  context.on('request', (request) => {
    const url = request.url();
    problems.requests.push(url);
    if (/^(?:https?|wss?):/u.test(url) && new URL(url).origin !== origin) {
      problems.foreign.push(url);
    }
  });
  page.on('requestfailed', (request) => {
    problems.failed.push(`${request.url()} ${request.failure()?.errorText ?? ''}`);
  });
  pageProblems.set(page, problems);
  return page;
}

/** @param {import('playwright').Page} page */
function problemsOf(page) {
  const problems = pageProblems.get(page);
  if (problems === undefined) {
    fail('the page was not opened through openPage');
  }
  return problems;
}

/** @param {import('playwright').Page} page */
async function collectProblems(page) {
  const problems = problemsOf(page);
  const csp = /** @type {unknown[]} */ (await page.evaluate('window.__karaCsp ?? []'));
  check(problems.console.length === 0, `${problems.label}: no console errors`, problems.console);
  check(problems.page.length === 0, `${problems.label}: no uncaught errors`, problems.page);
  check(problems.foreign.length === 0, `${problems.label}: nothing but this origin was requested`, problems.foreign);
  check(problems.failed.length === 0, `${problems.label}: no failed request`, problems.failed);
  check(csp.length === 0, `${problems.label}: no CSP violation`, csp);
}

/** @param {import('playwright').Page} page */
async function settle(page) {
  await page.evaluate('document.fonts.ready.then(() => true)');
  await page.waitForTimeout(250);
}

/**
 * @typedef {{ role: string, name: string, description: string }} AxNode
 */

/** @param {import('playwright').Page} page @returns {Promise<AxNode[]>} */
async function axSnapshot(page) {
  const client = await page.context().newCDPSession(page);
  try {
    const { nodes } = await client.send('Accessibility.getFullAXTree');
    return nodes
      .filter((node) => node.ignored !== true)
      .map((node) => ({
        role: String(node.role?.value ?? ''),
        name: String(node.name?.value ?? ''),
        description: String(node.description?.value ?? ''),
      }));
  } finally {
    await client.detach();
  }
}

/** @param {AxNode[]} ax @param {string} role @param {string} name */
const axHas = (ax, role, name) => ax.some((node) => node.role === role && node.name === name);
/** @param {AxNode[]} ax @param {string} text */
const axText = (ax, text) => ax.some((node) => node.name.includes(text));

/** @param {import('playwright').Page} page @param {string} label */
async function layoutChecks(page, label) {
  const metrics = /** @type {{ scrollWidth: number, innerWidth: number, headings: number[], small: { name: string, width: number, height: number }[] }} */ (
    await page.evaluate(`(() => {
      const visible = (element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return box.width > 1 && box.height > 1 && style.display !== 'none' && style.visibility !== 'hidden';
      };
      const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')]
        .filter(visible)
        .map((heading) => Number(heading.tagName.slice(1)));
      const small = [...document.querySelectorAll('#history button')]
        .filter(visible)
        .map((element) => {
          const box = element.getBoundingClientRect();
          return { name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '', width: box.width, height: box.height };
        })
        .filter((target) => target.width < 44 || target.height < 44);
      return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, headings, small };
    })()`)
  );
  check(metrics.scrollWidth <= metrics.innerWidth + 1, `${label}: no horizontal scroll`, `${String(metrics.scrollWidth)} in ${String(metrics.innerWidth)}`);
  let previous = 0;
  for (const level of metrics.headings) {
    if (level > previous + 1) {
      check(false, `${label}: no skipped heading level`, metrics.headings);
    }
    previous = level;
  }
  check(metrics.small.length === 0, `${label}: every list target is at least 44px`, metrics.small);
}

/** @param {import('playwright').Page} page @param {string} label */
async function capture(page, label) {
  /** @type {AxNode[]} */
  let ax = [];
  for (const [width, height] of [[1280, 800], [390, 844]]) {
    await page.setViewportSize({ width: width ?? 1280, height: height ?? 800 });
    await settle(page);
    await layoutChecks(page, `${label} ${String(width)}x${String(height)}`);
    const path = join(shotDir, `${label}-${String(width)}x${String(height)}.png`);
    await page.screenshot({ path, fullPage: true, animations: 'disabled' });
    console.log(`screenshot ${relative(repoRoot, path)}`);
    ax = await axSnapshot(page);
    await writeFile(join(shotDir, `ax-${label}-${String(width)}x${String(height)}.json`), `${JSON.stringify(ax, null, 2)}\n`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  return ax;
}

/**
 * Polls an expression in the page. waitForFunction would compile it with
 * eval inside the page, which the page's own policy rightly refuses.
 * @param {import('playwright').Page} page @param {string} expression @param {number} timeout
 */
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

/** @param {import('playwright').Page} page */
const rows = (page) => page.locator('#history li');

/** @param {import('playwright').Page} page @returns {Promise<{ cache: string | null, duration: number, song: number }>} */
const studioState = async (page) =>
  /** @type {{ cache: string | null, duration: number, song: number }} */ (await page.evaluate('window.__karaStudio.state()'));

/** @param {import('playwright').Page} page */
async function resetTrace(page) {
  problemsOf(page).requests.length = 0;
  await page.evaluate('window.__karaStages.length = 0');
}

/** @param {import('playwright').Page} page */
async function trace(page) {
  const stages = /** @type {string[]} */ (await page.evaluate('window.__karaStages'));
  const requests = problemsOf(page).requests;
  return {
    // A separation moves the bar through the middle; a song found on the
    // device goes straight from nothing to done.
    separated: stages.some((line) => /^(?:Removing the vocal|Working)… (?:[1-9]|[1-9]\d)%$/u.test(line)),
    stages,
    model: requests.filter((url) => url.includes('/weights/') && url.endsWith('.onnx')).length,
    worker: requests.filter((url) => /separator/u.test(url)).length,
  };
}

/**
 * Picks a file and waits until it is playable and its stems are kept: the
 * mixer is up and the stem cache has said `ready` (written) or `hit` (found).
 * @param {import('playwright').Page} page @param {string | { name: string, mimeType: string, buffer: Buffer }} file
 */
async function openFile(page, file) {
  const before = (await studioState(page)).song;
  const started = Date.now();
  await page.locator('#file').setInputFiles(file);
  await waitUntil(page, songReady(before), SEPARATION_TIMEOUT);
  return Date.now() - started;
}

/**
 * True once a song after `before` is on screen, playable, and its stems are
 * kept: written (`ready`) or found (`hit`).
 * @param {number} before
 */
const songReady = (before) =>
  `(() => {
    const state = window.__karaStudio.state();
    return state.song > ${String(before)} &&
      !document.querySelector('#mixer').hidden &&
      ['ready', 'hit'].includes(state.cache);
  })()`;

const STUDIO_CONTEXT = { viewport: { width: 1280, height: 800 }, hasTouch: true };

try {
  const context = await browser.newContext(STUDIO_CONTEXT);
  await context.addInitScript({ content: INIT + GPU_PRESENT });
  const page = await openPage(context, 'history');
  const response = await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
  const servedCsp = (await response?.allHeaders())?.['content-security-policy'] ?? '';
  check(servedCsp === expectedCsp, 'the page is served with the policy in public/_headers, unchanged', servedCsp);
  check(
    /connect-src 'self' blob:;/u.test(servedCsp) && !servedCsp.includes('*') && !servedCsp.includes('http'),
    'the policy allows no other origin',
    servedCsp,
  );

  // Empty.
  await page.locator('#history', { hasText: 'No songs yet' }).waitFor({ timeout: 15_000 });
  let ax = await capture(page, 'history-empty');
  check(axHas(ax, 'heading', 'Your songs'), 'empty: the list has a heading', ax.filter((node) => node.role === 'heading').map((node) => node.name));
  check(axText(ax, 'Saved on this device only. Clear any time.'), 'empty: the privacy line is said', 'yes');
  check(axText(ax, 'Your song file never leaves this device'), 'empty: the file is said to stay here', 'yes');
  check(axText(ax, 'No songs yet'), 'empty: the empty state is said', 'yes');
  check(axText(ax, 'Keeps your last 20 songs, up to 500 MB. The oldest is removed first.'), 'empty: the cap is said', 'yes');
  check(!axHas(ax, 'button', 'Clear all'), 'empty: no Clear all with nothing to clear', 'none');
  check(
    axText(ax, 'If you want to use Kara on other music streaming platforms, get the music first and then upload it into Kara Studio.'),
    'empty: the other-platforms note is in the card',
    'yes',
  );

  // First song: a real separation.
  const [first, second, third] = FIXTURES;
  if (first === undefined || second === undefined || third === undefined) {
    fail('the fixtures are missing');
  }
  await resetTrace(page);
  const firstMs = await openFile(page, first);
  const firstTrace = await trace(page);
  const firstState = await studioState(page);
  check(firstState.cache === 'ready', 'first open: the stems were written to the device', firstState.cache);
  check(firstTrace.separated && firstTrace.model > 0 && firstTrace.worker > 0, 'first open: the song was separated', firstTrace);
  await rows(page).first().waitFor({ timeout: 15_000 });
  check((await rows(page).count()) === 1, 'first open: one row in the list', await rows(page).count());

  // The same file again: found, not separated.
  await resetTrace(page);
  const againMs = await openFile(page, first);
  const againTrace = await trace(page);
  const againState = await studioState(page);
  check(againState.cache === 'hit', 'second open: the stems were found on the device', againState.cache);
  check(!againTrace.separated, 'second open: no separation stage was shown', againTrace.stages);
  check(againTrace.model === 0 && againTrace.worker === 0, 'second open: no model and no separation worker were fetched', againTrace);
  check(againMs < firstMs, 'second open: faster than the first', `${String(againMs)} ms after ${String(firstMs)} ms`);
  check(
    ((await page.locator('#status').textContent()) ?? '').includes('opened from this device'),
    'second open: the status says where it came from',
    await page.locator('#status').textContent(),
  );
  check((await rows(page).count()) === 1, 'second open: still one row', await rows(page).count());

  // The same bytes under another name are the same song.
  await resetTrace(page);
  await openFile(page, { name: 'renamed copy.wav', mimeType: 'audio/wav', buffer: readFileSync(first) });
  const renamedState = await studioState(page);
  check(renamedState.cache === 'hit' && !(await trace(page)).separated, 'renamed copy: found by its content', renamedState.cache);
  check((await rows(page).count()) === 1, 'renamed copy: still one row', await rows(page).count());

  // Two more songs.
  await openFile(page, second);
  await openFile(page, third);
  await waitUntil(page, "document.querySelectorAll('#history li').length === 3", 15_000);
  ax = await capture(page, 'history-three');
  check(ax.filter((node) => node.role === 'listitem').length >= 3, 'three songs: three list items', ax.filter((node) => node.role === 'listitem').length);
  for (const title of TITLES) {
    check(axHas(ax, 'button', `Open ${title}`), `three songs: Open ${title} is a button`, 'yes');
    check(axHas(ax, 'button', `Remove ${title}`), `three songs: Remove ${title} is a button`, 'yes');
  }
  const described = ax.find((node) => node.name === `Open ${TITLES[0] ?? ''}`);
  check(
    /^0:05 · .+ · Added today$/u.test(described?.description ?? ''),
    'three songs: a row says its length, size and when it was added',
    described?.description,
  );
  check(axHas(ax, 'button', 'Clear all'), 'three songs: Clear all is a button', 'yes');
  const total = (await page.locator('#history').textContent()) ?? '';
  check(/3 songs · [\d.]+ [KM]B on this device/u.test(total), 'three songs: the total line', total.match(/3 songs[^.]*\.\d? ?[KM]B on this device/u)?.[0] ?? total);
  check(
    (await rows(page).first().textContent())?.includes(TITLES[2] ?? '') === true,
    'three songs: the newest is first',
    await rows(page).first().textContent(),
  );

  // Open one from the list: no file, no separation.
  await resetTrace(page);
  const beforeList = (await studioState(page)).song;
  const clicked = Date.now();
  await page.getByRole('button', { name: `Open ${TITLES[0] ?? ''}` }).click();
  await waitUntil(page, songReady(beforeList), 60_000);
  const listMs = Date.now() - clicked;
  const listTrace = await trace(page);
  check(!listTrace.separated && listTrace.model === 0 && listTrace.worker === 0, 'from the list: opened without separating', listTrace);
  check(listMs < firstMs, 'from the list: faster than separating', `${String(listMs)} ms`);
  const listState = await studioState(page);
  check(Math.abs(listState.duration - 5) < 0.2, 'from the list: the length is the song’s', listState.duration);
  check(
    (await page.locator('#songName').textContent()) === basename(first),
    'from the list: the mixer is named for the song',
    await page.locator('#songName').textContent(),
  );
  await page.locator('#play').click();
  await page.waitForTimeout(1200);
  await page.locator('#play').click();
  const elapsed = await page.locator('#elapsed').textContent();
  check(elapsed !== '0:00', 'from the list: it plays', elapsed);

  // A reload: the list is still there.
  await page.reload({ waitUntil: 'networkidle' });
  await waitUntil(page, "document.querySelectorAll('#history li').length === 3", 15_000);
  check((await rows(page).count()) === 3, 'after a reload: the three songs are still listed', await rows(page).count());

  // Remove one.
  await page.getByRole('button', { name: `Remove ${TITLES[1] ?? ''}` }).click();
  await waitUntil(page, "document.querySelectorAll('#history li').length === 2", 15_000);
  const removedLine = (await page.locator('#history [role="status"]').textContent()) ?? '';
  check(removedLine === `Removed ${TITLES[1] ?? ''} from this device.`, 'remove: the row goes and it is said', removedLine);

  // Clear all.
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.locator('#history', { hasText: 'No songs yet' }).waitFor({ timeout: 15_000 });
  ax = await capture(page, 'history-cleared');
  check(axText(ax, 'Cleared. No songs are kept on this device now.'), 'cleared: it is said', 'yes');
  check(ax.filter((node) => node.role === 'listitem' && node.name.startsWith('tone-')).length === 0, 'cleared: no rows', 'none');
  const left = /** @type {{ entries: number, notes: string | null }} */ (
    await page.evaluate(`(async () => {
      const root = await navigator.storage.getDirectory();
      let entries = 0;
      try {
        const cache = await root.getDirectoryHandle('kara-cache');
        const dir = await cache.getDirectoryHandle('entries');
        for await (const _ of dir.keys()) entries += 1;
      } catch {}
      return { entries, notes: localStorage.getItem('kara.studio.songs') };
    })()`)
  );
  check(left.entries === 0 && left.notes === null, 'cleared: nothing is left on the device', left);
  await collectProblems(page);
  await context.close();

  // No Opus encoder: the memory-only studio, said plainly.
  const fallbackContext = await browser.newContext(STUDIO_CONTEXT);
  await fallbackContext.addInitScript({ content: INIT + GPU_PRESENT + NO_OPUS });
  const fallback = await openPage(fallbackContext, 'history without Opus');
  await fallback.goto(`${origin}/`, { waitUntil: 'networkidle' });
  await fallback.locator('#history', { hasText: 'cannot keep songs' }).waitFor({ timeout: 15_000 });
  ax = await capture(fallback, 'history-memory');
  check(
    axText(ax, 'This browser cannot keep songs on this device, so each song is separated again when you open it. Nothing is saved.'),
    'no Opus: the page says it keeps nothing',
    'yes',
  );
  check(!axText(ax, 'Saved on this device only'), 'no Opus: no claim that songs are saved', 'none');
  await collectProblems(fallback);
  await fallbackContext.close();

  console.log('test-web-history: every check passed');
} finally {
  await browser.close();
  await new Promise((resolve) => {
    server.httpServer.close(() => {
      resolve(undefined);
    });
  });
}
