#!/usr/bin/env node
// The toolbar popup, measured in a real browser.
//
// It builds the extension's pages into `dist/`, serves that directory with the
// manifest's own `script-src 'self' 'wasm-unsafe-eval'` policy, and opens
// `popup.html` with a fake `chrome` for each state at 320 px. The screenshots
// and accessibility trees go to the gitignored `test-results/`.
//
//   node scripts/test-popup-visual.mjs
//
// It also drives the light/dark toggle: by click and by keyboard, the choice
// surviving a reload, the system setting emulated both ways and overridden both
// ways, the class set before first paint, and both themes photographed.
//
// The stable edition is built once more, into a temporary directory, and its
// popup chunks are checked for the beta sections' words. This is deliberately
// outside `pnpm run verify`: it needs Playwright's Chromium and a real browser.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {import('node:net').AddressInfo} AddressInfo */
/** @typedef {import('playwright').Page} Page */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const extension = join(repoRoot, 'apps/extension');
const dist = join(extension, 'dist');
const stableDist = join(tmpdir(), 'kara-popup-stable');
const shotDir = join(repoRoot, 'test-results/popup-latest');

const requireFromExtension = createRequire(join(extension, 'package.json'));
const viteBin = join(dirname(requireFromExtension.resolve('vite/package.json')), 'bin/vite.js');

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`test-popup-visual: ${message}`);
  process.exit(1);
}

/** @param {boolean} ok @param {string} what @param {unknown} detail */
function check(ok, what, detail) {
  if (!ok) {
    fail(`${what} (measured ${String(detail)})`);
  }
  console.log(`  ok  ${what}: ${String(detail)}`);
}

/** @param {string} value @returns {readonly [number, number, number]} */
function channels(value) {
  const rgb = /^rgba?\(([^)]+)\)$/iu.exec(value.trim());
  if (rgb !== null) {
    const parts = (rgb[1] ?? '').split(/[,\s/]+/u).map(Number);
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
  }
  const srgb = /^color\(srgb\s+([^)]+)\)$/iu.exec(value.trim());
  if (srgb !== null) {
    const parts = (srgb[1] ?? '').split(/\s+/u).slice(0, 3).map(Number);
    return [(parts[0] ?? 0) * 255, (parts[1] ?? 0) * 255, (parts[2] ?? 0) * 255];
  }
  throw new Error(`cannot read a colour from ${JSON.stringify(value)}`);
}

/**
 * WCAG 2 contrast, the same formula as packages/ui/test/contrast.test.ts.
 * @param {string} foreground @param {string} background
 */
function contrast(foreground, background) {
  /** @param {string} colour */
  const luminance = (colour) => {
    const [red, green, blue] = channels(colour).map((channel) => {
      const unit = channel / 255;
      return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
  };
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

/** @param {string | Buffer} value */
function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Build one edition's pages into `outDir`.
 * @param {string} edition
 * @param {string} outDir
 */
function build(edition, outDir) {
  const result = spawnSync(
    process.execPath,
    [viteBin, 'build', '--outDir', outDir, '--emptyOutDir'],
    {
      cwd: extension,
      stdio: 'inherit',
      env: {
        ...process.env,
        KARA_EXT_TARGET: 'pages',
        KARA_EXT_EDITION: edition,
        KARA_EXT_LOCALHOST: '0',
      },
    },
  );
  if (result.status !== 0) {
    fail(`the ${edition} pages build failed`);
  }
}

const TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
]);

const CSP = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'";

/**
 * @param {IncomingMessage} request
 * @param {ServerResponse} response
 */
async function serve(request, response) {
  const pathname = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/');
  if (pathname === '/favicon.ico') {
    response.statusCode = 204;
    response.end();
    return;
  }
  const cleaned = normalize(pathname).replace(/^[/\\]+/u, '');
  const file = join(dist, cleaned === '' ? 'popup.html' : cleaned);
  if (!file.startsWith(`${dist}${sep}`)) {
    response.statusCode = 403;
    response.end();
    return;
  }
  try {
    const body = await readFile(file);
    response.setHeader('content-type', TYPES.get(extname(file)) ?? 'application/octet-stream');
    // The extension page policy, applied by the harness rather than by an
    // extension origin. A violation here is a script the shipped popup could
    // not run either.
    response.setHeader('content-security-policy', CSP);
    response.end(body);
  } catch {
    response.statusCode = 404;
    response.end();
  }
}

const BASE_REPORT = {
  type: 'status',
  status: 'idle',
  reason: null,
  prepare: null,
  covered: false,
  mode: 'original',
  mix: {
    levels: { drums: 1, bass: 1, other: 1, vocals: 1 },
    muted: { drums: false, bass: false, other: false, vocals: true },
    soloed: { drums: false, bass: false, other: false, vocals: false },
  },
  semitones: 0,
  cache: null,
  analyzedSeconds: null,
  videoId: null,
  durationSeconds: null,
};

// A made-up video site Kara is on for: the popup knows no site by name.
const VIDEO = 'https://video.example.test/watch?v=abc123';

const CACHE_ENTRIES = [
  {
    key: 'kara.stems/abc123/2/htdemucs/44100/9600000',
    complete: true,
    bytes: 8_000_000,
  },
  {
    key: 'kara.stems/def456/2/htdemucs/44100/7200000',
    complete: true,
    bytes: 6_800_000,
  },
];

const PREPARING_REPORT = {
  ...BASE_REPORT,
  status: 'preparing',
  prepare: { stage: 'separating', fraction: 0.62, pieces: null, aboutSeconds: 20 },
  covered: false,
  mode: 'original',
  analyzedSeconds: 31,
  durationSeconds: 213,
};

const LIVE_REPORT = {
  ...BASE_REPORT,
  status: 'ready',
  covered: true,
  mode: 'instrumental',
  analyzedSeconds: 213,
  durationSeconds: 213,
};

const PAUSED_REPORT = {
  ...LIVE_REPORT,
  status: 'paused',
};

const ERROR_REPORT = {
  ...BASE_REPORT,
  status: 'error',
  reason: 'the audio ended early (12 of 99 bytes)',
};

const UNSUPPORTED_REPORT = {
  ...BASE_REPORT,
  status: 'unsupported',
  reason: 'this machine has no WebGPU',
};

/** One fixture per popup state, plus the advanced panel for the tabs. */
const STATES = [
  {
    name: 'checking',
    checking: true,
    url: VIDEO,
  },
  {
    name: 'not-video',
    url: 'chrome://newtab/',
  },
  {
    name: 'off',
    url: VIDEO,
  },
  {
    name: 'preparing',
    url: VIDEO,
    report: PREPARING_REPORT,
  },
  {
    name: 'live',
    url: VIDEO,
    report: LIVE_REPORT,
  },
  {
    name: 'paused',
    url: VIDEO,
    report: PAUSED_REPORT,
  },
  {
    name: 'error',
    url: VIDEO,
    report: ERROR_REPORT,
  },
  {
    name: 'unsupported',
    url: VIDEO,
    report: UNSUPPORTED_REPORT,
  },
  {
    name: 'advanced',
    url: VIDEO,
    report: LIVE_REPORT,
    showAdvanced: true,
  },
];

/** @param {any} state @returns {any} */
function fixtureFor(state) {
  const session = {};
  if (state.report !== undefined) {
    session['kara.status'] = { tabId: 7, report: state.report };
  }
  return {
    checking: state.checking === true,
    url: state.url,
    session,
    cacheEntries: CACHE_ENTRIES,
    settings: { key: 0, showAdvanced: state.showAdvanced === true },
  };
}

/** @param {any} fixture */
function installChrome(fixture) {
  /** @type {any[]} */
  const sent = [];
  /** @type {any[]} */
  const created = [];
  const page = /** @type {any} */ (globalThis);
  page.__kara = { sent, created, cspViolations: [] };
  page.document.addEventListener(
    'securitypolicyviolation',
    /** @type {(event: any) => void} */ ((event) => {
      page.__kara.cspViolations.push({
        directive: event.violatedDirective,
        uri: event.blockedURI,
      });
    }),
  );

  /** @type {Set<(changes: Record<string, unknown>, area: string) => void>} */
  const listeners = new Set();
  /**
   * @param {Record<string, unknown>} values
   * @param {unknown} key
   * @returns {Record<string, unknown>}
   */
  const read = (values, key) => {
    if (key === null || key === undefined) {
      return { ...values };
    }
    if (typeof key === 'string') {
      return Object.hasOwn(values, key) ? { [key]: values[key] } : {};
    }
    if (Array.isArray(key)) {
      return Object.fromEntries(
        key
          .filter((name) => Object.hasOwn(values, name))
          .map((name) => [name, values[name]]),
      );
    }
    return {};
  };
  /** @param {Record<string, unknown>} values */
  const area = (values) => ({
    get: /** @type {(key: unknown) => Promise<Record<string, unknown>>} */ (
      async (key) => read(values, key)
    ),
    set: /** @type {(patch: Record<string, unknown>) => Promise<void>} */ (
      async (patch) => {
        Object.assign(values, patch);
      }
    ),
    remove: /** @type {(key: unknown) => Promise<void>} */ (async (key) => {
      for (const name of Array.isArray(key) ? key : [key]) {
        delete values[name];
      }
    }),
  });
  const sessionStore = { ...fixture.session };
  const syncStore = { 'kara.settings': fixture.settings };
  /** @type {Record<string, unknown>} */
  const localStore = { 'kara.sites': ['https://video.example.test'] };

  page.chrome = {
    runtime: {
      sendMessage: /** @type {(message: unknown) => Promise<void>} */ (async (message) => {
        sent.push(message);
      }),
      getManifest: () => ({ version: '0.1.2' }),
      getURL: /** @type {(path: string) => string} */ (
        (path) => `chrome-extension://kara/${String(path)}`
      ),
    },
    storage: {
      session: area(sessionStore),
      sync: area(syncStore),
      local: area(localStore),
      onChanged: {
        addListener: /** @type {(listener: any) => void} */ ((listener) => {
          listeners.add(listener);
        }),
        removeListener: /** @type {(listener: any) => void} */ ((listener) => {
          listeners.delete(listener);
        }),
      },
    },
    permissions: {
      contains: async () => true,
    },
    tabs: {
      query: fixture.checking
        ? /** @type {() => Promise<never>} */ (() => new Promise(() => undefined))
        : async () => [{ id: 7, url: fixture.url }],
      create: /** @type {(options: { url: string }) => Promise<{ id: number; url: string }>} */ (
        async ({ url }) => {
          created.push(url);
          return { id: 99, url };
        }
      ),
    },
  };

  // The popup reads the same OPFS index the cache writes. These handles
  // answer just enough for usage and clear; no engine runs in the test.
  const index = JSON.stringify({ version: 2, entries: fixture.cacheEntries });
  const fileHandle = {
    getFile: async () => ({ text: async () => index }),
    createWritable: async () => ({
      write: async () => undefined,
      close: async () => undefined,
    }),
    move: async () => undefined,
  };
  /** @param {string} name */
  const cacheFileHandle = async (name) => {
    if (name === 'index.json' || name === 'index.json.tmp') {
      return fileHandle;
    }
    throw new Error(`no ${String(name)}`);
  };
  const cacheDirectory = {
    getFileHandle: cacheFileHandle,
    removeEntry: async () => undefined,
  };
  /** @param {string} name */
  const cacheDirectoryHandle = async (name) => {
    if (name === 'kara-cache') {
      return cacheDirectory;
    }
    throw new Error(`no ${String(name)}`);
  };
  const root = {
    getDirectoryHandle: cacheDirectoryHandle,
    removeEntry: async () => undefined,
  };
  const storage = /** @type {any} */ (page.navigator.storage);
  Object.defineProperty(storage, 'getDirectory', {
    configurable: true,
    value: async () => root,
  });
  try {
    Object.defineProperty(page.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => undefined },
    });
  } catch {
    // A browser that refuses the override has a real clipboard anyway.
  }
}

const browser = await chromium.launch({ headless: true });

try {
  build('full', dist);
  await mkdir(shotDir, { recursive: true });

  const server = createServer((request, response) => {
    void serve(request, response);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve(undefined);
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    fail('the harness server did not get a port');
  }
  const origin = `http://127.0.0.1:${String(address.port)}`;

  const context = await browser.newContext({
    viewport: { width: 320, height: 600 },
    reducedMotion: 'reduce',
  });

  /**
   * @param {Page} page
   */
  async function waitForRoot(page) {
    await page.waitForFunction(() => {
      const browser = /** @type {any} */ (globalThis);
      return (browser.document.querySelector('#root')?.children.length ?? 0) > 0;
    });
  }

  /**
   * @param {Page} page
   * @param {string[]} words
   */
  async function waitForText(page, words) {
    await page.waitForFunction((wanted) => {
      const browser = /** @type {any} */ (globalThis);
      const text = browser.document.body.textContent ?? '';
      return wanted.some((word) => text.includes(word));
    }, words);
  }

  /** @type {string[]} */
  const consoleErrors = [];
  /** @type {string[]} */
  const pageErrors = [];
  /** @type {string[]} */
  const foreignRequests = [];
  /** @type {string[]} */
  const failedRequests = [];

  /**
   * @param {any} state
   * @param {import('playwright').BrowserContext} [where]
   * @returns {Promise<Page>}
   */
  async function openState(state, where = context) {
    const page = await where.newPage();
    await page.addInitScript(installChrome, fixtureFor(state));

    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(`${state.name}: ${message.text()}`);
      }
    });
    page.on('pageerror', (error) => {
      pageErrors.push(`${state.name}: ${error.message}`);
    });
    page.on('request', (request) => {
      if (!request.url().startsWith(origin)) {
        foreignRequests.push(`${state.name}: ${request.url()}`);
      }
    });
    page.on('requestfailed', (request) => {
      failedRequests.push(`${state.name}: ${request.url()} ${request.failure()?.errorText ?? ''}`);
    });

    const response = await page.goto(`${origin}/popup.html`, { waitUntil: 'load' });
    check(response !== null, `${state.name}: the popup answered`, origin);
    const policy = response?.headers()['content-security-policy'] ?? '';
    check(policy === CSP, `${state.name}: the extension page policy is applied`, policy);
    try {
      await waitForRoot(page);
    } catch (cause) {
      console.error('checking render failed', {
        html: await page.content(),
        consoleErrors,
        pageErrors,
      });
      throw cause;
    }
    await page.waitForTimeout(80);

    if (state.checking !== true) {
      await waitForText(page, ['On for this site', 'Not a web page']);
      await waitForText(page, ['Saved songs']);
      await page.waitForTimeout(80);
    }
    return page;
  }

  /**
   * @param {Page} page
   * @returns {Promise<any[]>}
   */
  async function axTree(page) {
    const client = await page.context().newCDPSession(page);
    const nodes = (await client.send('Accessibility.getFullAXTree')).nodes;
    await client.detach();
    return nodes.filter((node) => node.ignored !== true);
  }

  /** @param {any} node */
  const roleOf = (node) => node.role?.value ?? '';
  /** @param {any} node */
  const nameOf = (node) => node.name?.value ?? '';
  /** @param {any} node @param {string} key */
  const property = (node, key) =>
    /** @type {any[]} */ (node.properties ?? []).find((entry) => entry.name === key)?.value
      ?.value;
  /** @param {unknown} value */
  const isTrue = (value) => value === true || value === 'true';
  /** @param {unknown} value */
  const isFalse = (value) => value === false || value === 'false';
  /** @param {any} node */
  const axValue = (node) => node.value?.value ?? property(node, 'valuenow');
  /** @param {any[]} nodes @param {string} role @param {string} name */
  const find = (nodes, role, name) =>
    nodes.find((node) => roleOf(node) === role && nameOf(node) === name) ?? null;
  /** @param {any[]} nodes @param {string} text */
  const hasText = (nodes, text) => nodes.some((node) => nameOf(node) === text);

  /**
   * @param {Page} page
   * @param {any} state
   */
  async function snapshot(page, state) {
    const nodes = await axTree(page);
    await writeFile(join(shotDir, `ax-${state.name}.json`), `${JSON.stringify(nodes, null, 2)}\n`);
    return nodes;
  }

  /**
   * @param {Page} page
   * @param {any} state
   */
  async function targets(page, state) {
    const result = await page.evaluate(() => {
      const failures = [];
      const browser = /** @type {any} */ (globalThis);
      const elements = Array.from(
        browser.document.querySelectorAll('button, a[href], [role="switch"], input:not([type="hidden"])'),
      );
      for (const element of elements) {
        if (element.tagName === 'INPUT' && element.closest('[role="switch"]') !== null) {
          continue;
        }
        const style = browser.getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden') {
          continue;
        }
        const rect = element.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4) {
          continue;
        }
        let width = rect.width;
        let height = rect.height;
        if (element.getAttribute('role') === 'switch') {
          const after = browser.getComputedStyle(element, '::after');
          const left = Number.parseFloat(after.left);
          const right = Number.parseFloat(after.right);
          const top = Number.parseFloat(after.top);
          const bottom = Number.parseFloat(after.bottom);
          if (Number.isFinite(left) && Number.isFinite(right)) {
            width += Math.abs(left) + Math.abs(right);
          }
          if (Number.isFinite(top) && Number.isFinite(bottom)) {
            height += Math.abs(top) + Math.abs(bottom);
          }
        }
        if (width < 40 || height < 40) {
          failures.push({
            tag: element.tagName.toLowerCase(),
            name:
              element.getAttribute('aria-label') ??
              element.textContent?.trim().slice(0, 32) ??
              '',
            width,
            height,
          });
        }
      }
      return failures;
    });
    check(result.length === 0, `${state.name}: every target is at least 40 px`, JSON.stringify(result));
  }

  /**
   * @param {Page} page
   * @param {any} state
   */
  async function layout(page, state) {
    const measured = await page.evaluate(() => {
      const browser = /** @type {any} */ (globalThis);
      return {
        scrollWidth: browser.document.documentElement.scrollWidth,
        clientWidth: browser.document.documentElement.clientWidth,
        bodyHeight: browser.document.body.getBoundingClientRect().height,
        width: browser.document.body.getBoundingClientRect().width,
      };
    });
    check(
      measured.scrollWidth <= measured.clientWidth,
      `${state.name}: no horizontal scroll`,
      `${String(measured.scrollWidth)} in ${String(measured.clientWidth)}`,
    );
    check(
      Math.abs(measured.width - 320) < 0.51,
      `${state.name}: the popup is 320 px wide`,
      measured.width,
    );
    if (state.name !== 'advanced') {
      check(
        measured.bodyHeight <= 600,
        `${state.name}: the popup is under 600 px tall`,
        measured.bodyHeight,
      );
    }
  }

  console.log('states');
  for (const state of STATES) {
    const page = await openState(state);
    await layout(page, state);
    await targets(page, state);
    const nodes = await snapshot(page, state);
    await page.screenshot({
      path: join(shotDir, `popup-${state.name}.png`),
      fullPage: true,
      animations: 'disabled',
    });

    if (state.name === 'checking') {
      const start = find(nodes, 'button', 'Start karaoke');
      check(start !== null, 'checking: Start karaoke is present', 'yes');
      check(start !== null && isTrue(property(start, 'disabled')), 'checking: the button is disabled', start === null ? 'missing' : property(start, 'disabled'));
      check(hasText(nodes, 'Checking this tab…'), 'checking: the status says it is checking', 'yes');
      check(find(nodes, 'progressbar', 'Getting karaoke ready') === null, 'checking: no progressbar', 'none');
    }

    if (state.name === 'not-video') {
      check(hasText(nodes, 'Open a video page to start'), 'not-video: the headline is the next step', 'yes');
      check(find(nodes, 'button', 'Start karaoke') === null, 'not-video: no Start button', 'none');
      check(find(nodes, 'link', 'Open Kara Studio') !== null, 'not-video: the Studio link is present', 'yes');
      check(hasText(nodes, 'If you want to use Kara on other music streaming platforms, get the music first and then upload it into Kara Studio.'), 'not-video: the other-platforms note sits with the Studio link', 'yes');
    }

    if (state.name === 'off') {
      check(find(nodes, 'button', 'Start karaoke') !== null, 'off: Start karaoke is present', 'yes');
      check(find(nodes, 'button', 'Stop') === null, 'off: no Stop', 'none');
      const advanced = find(nodes, 'switch', 'Show advanced controls');
      check(advanced !== null, 'off: the advanced switch is present', 'yes');
      check(advanced !== null && isFalse(property(advanced, 'checked')), 'off: the advanced switch is off', advanced === null ? 'missing' : property(advanced, 'checked'));
      check(hasText(nodes, 'On for this site'), 'off: the page-kind badge says On for this site', 'yes');
    }

    if (state.name === 'preparing') {
      const bar = find(nodes, 'progressbar', 'Getting karaoke ready');
      check(bar !== null, 'preparing: the progressbar is present', 'yes');
      check(bar !== null && Number(axValue(bar)) === 62, 'preparing: the bar is at 62%', bar === null ? 'missing' : axValue(bar));
      check(find(nodes, 'button', 'Stop') !== null, 'preparing: Stop is present', 'yes');
      check(find(nodes, 'switch', 'Play the original track') === null, 'preparing: no original-track switch yet', 'none');
      check(hasText(nodes, 'Preparing'), 'preparing: the badge says Preparing', 'yes');
    }

    if (state.name === 'live' || state.name === 'paused') {
      check(hasText(nodes, 'Live'), `${state.name}: the badge says Live`, 'yes');
      const vocal = find(nodes, 'switch', 'Play the original track');
      check(vocal !== null, `${state.name}: the original-track switch is present`, 'yes');
      // Off while singing along, as the panel shows it.
      check(vocal !== null && !isTrue(property(vocal, 'checked')), `${state.name}: the original-track switch is off`, vocal === null ? 'missing' : property(vocal, 'checked'));
      check(find(nodes, 'button', 'Stop') !== null, `${state.name}: Stop is present`, 'yes');
    }

    if (state.name === 'error') {
      check(find(nodes, 'alert', '') !== null || nodes.some((node) => roleOf(node) === 'alert'), 'error: a destructive alert is present', 'yes');
      check(find(nodes, 'button', 'Try again') !== null, 'error: Try again is present', 'yes');
      check(find(nodes, 'button', 'Copy debug report') !== null, 'error: Copy debug report is promoted', 'yes');
      check(find(nodes, 'button', 'Stop') === null, 'error: no Stop', 'none');
      check(hasText(nodes, 'The video stopped sending sound before the end. Press play, then try again.'), 'error: the plain reason is shown', 'yes');
    }

    if (state.name === 'unsupported') {
      check(nodes.some((node) => roleOf(node) === 'alert'), 'unsupported: a neutral alert is present', 'yes');
      check(hasText(nodes, 'Use a computer with WebGPU'), 'unsupported: the next step is named', 'yes');
      check(find(nodes, 'button', 'Try again') === null, 'unsupported: no Try again', 'none');
      check(find(nodes, 'button', 'Stop') === null, 'unsupported: no Stop', 'none');
      check(find(nodes, 'link', 'Open Kara Studio') !== null, 'unsupported: the Studio link is present', 'yes');
      check(!hasText(nodes, 'If you want to use Kara on other music streaming platforms, get the music first and then upload it into Kara Studio.'), 'unsupported: the other-platforms note is only on a page that is not a video', 'none');
    }

    if (state.name === 'advanced') {
      check(find(nodes, 'switch', 'Show advanced controls') !== null, 'advanced: the switch is present', 'yes');
      check(find(nodes, 'tab', 'Session') !== null, 'advanced: the Session tab is present', 'yes');
      check(find(nodes, 'tab', 'Analysis') !== null, 'advanced: the Analysis tab is present', 'yes');
      check(find(nodes, 'tab', 'Audio') !== null, 'advanced: the Audio tab is present', 'yes');
      check(find(nodes, 'button', 'Copy debug report') !== null, 'advanced: Copy debug report is present', 'yes');
      check(
        (await page.getByText('Beta', { exact: true }).count()) > 0,
        'advanced: the Beta separator is on screen',
        'yes',
      );
      check(hasText(nodes, 'Duet helper'), 'advanced: the full edition has the Duet section', 'yes');
      check(hasText(nodes, 'Score history'), 'advanced: the full edition has the score history', 'yes');
      check(hasText(nodes, 'Pitch practice'), 'advanced: the full edition has practice', 'yes');
    }

    if (state.name === 'off') {
      const order = [];
      for (let index = 0; index < 16; index += 1) {
        await page.keyboard.press('Tab');
        const next = await page.evaluate(() => {
          const browser = /** @type {any} */ (globalThis);
          const active = browser.document.activeElement;
          if (active === null || active === browser.document.body) {
            return null;
          }
          return (
            active.getAttribute('aria-label') ??
            active.textContent?.trim().slice(0, 40) ??
            ''
          );
        });
        if (next === null || next === '') {
          break;
        }
        order.push(next);
      }
      check(
        JSON.stringify(order) ===
          JSON.stringify([
            'Switch to dark mode',
            'Start karaoke',
            'Lower the key by one semitone',
            'Raise the key by one semitone',
            'Show advanced controls',
            'Clear',
            'Audio source',
            'Open Kara Studio',
          ]),
        'off: Tab walks the controls in order',
        order.join(' -> '),
      );
      check(
        find(nodes, 'link', 'Open Kara Studio') !== null,
        'off: Studio is a link',
        'yes',
      );
      check(!hasText(nodes, 'If you want to use Kara on other music streaming platforms, get the music first and then upload it into Kara Studio.'), 'off: the other-platforms note is only on a page that is not a video', 'none');
      await page.getByRole('button', { name: 'Clear', exact: true }).click();
      check(
        (await page.getByRole('button', { name: 'Clear 14.8 MB?', exact: true }).count()) === 1,
        'off: Clear asks inline before clearing',
        'yes',
      );
      check(
        (await page.getByRole('button', { name: 'Cancel', exact: true }).count()) === 1,
        'off: the inline confirmation offers Cancel',
        'yes',
      );
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByRole('link', { name: 'Open Kara Studio' }).click();
      const created = await page.evaluate(() => /** @type {any} */ (globalThis).__kara.created);
      check(
        created.length === 1 && created[0] === 'https://kara.leeguanfeng.com/',
        'off: Studio opens the site in a new tab',
        JSON.stringify(created),
      );
    }

    if (state.name === 'live') {
      await page.getByRole('switch', { name: 'Play the original track' }).click();
      const sent = /** @type {any[]} */ (
        await page.evaluate(() => /** @type {any} */ (globalThis).__kara.sent)
      );
      const mode = sent.find((message) => message?.body?.type === 'mode');
      check(
        mode !== undefined && mode.body.mode === 'original',
        'live: the mirrored switch sends the vocal back',
        JSON.stringify(mode?.body ?? null),
      );
      check(
        (await page.getByRole('switch', { name: 'Play the original track' }).getAttribute('aria-checked')) === 'true',
        'live: the switch follows the change and is now on',
        await page.getByRole('switch', { name: 'Play the original track' }).getAttribute('aria-checked'),
      );
    }

    if (state.name === 'advanced') {
      await page.getByRole('tab', { name: 'Analysis' }).click();
      check(await page.getByText('Backend', { exact: true }).isVisible(), 'advanced: the Analysis tab shows its rows', 'yes');
    }

    const violations = await page.evaluate(() => /** @type {any} */ (globalThis).__kara.cspViolations);
    check(violations.length === 0, `${state.name}: no CSP violation events`, JSON.stringify(violations));
    await page.close();
  }


  // ---- the light/dark toggle --------------------------------------------
  console.log('theme');

  const LIGHT_GROUND = 'rgb(246, 245, 251)';
  const DARK_GROUND = 'rgb(18, 19, 20)';
  const THEME_KEY = 'kara.theme';
  const grounds = { light: LIGHT_GROUND, dark: DARK_GROUND };

  /**
   * Records every change to a class on the document, with whether the body
   * existed yet. A script in <head> runs before the body does, so a change made
   * while `bodyExists` is false was made before anything could paint.
   */
  function recordClassChanges() {
    const browser = /** @type {any} */ (globalThis);
    browser.__classChanges = [];
    new browser.MutationObserver(() => {
      browser.__classChanges.push({
        className: browser.document.documentElement.className,
        bodyExists: browser.document.body !== null,
        at: browser.performance.now(),
      });
    }).observe(browser.document, { attributes: true, attributeFilter: ['class'], subtree: true });
  }

  /**
   * @param {'light' | 'dark'} scheme the emulated system setting
   * @param {string | null} stored a saved choice to start with, or null
   * @param {{ width: number, height: number }} [viewport]
   */
  async function themeContext(scheme, stored, viewport = { width: 320, height: 600 }) {
    const made = await browser.newContext({
      viewport,
      reducedMotion: 'reduce',
      colorScheme: scheme,
      storageState: {
        cookies: [],
        origins:
          stored === null ? [] : [{ origin, localStorage: [{ name: THEME_KEY, value: stored }] }],
      },
    });
    await made.addInitScript(recordClassChanges);
    return made;
  }

  /** @param {Page} page */
  function readTheme(page) {
    return page.evaluate((key) => {
      const browser = /** @type {any} */ (globalThis);
      const root = browser.document.documentElement;
      const toggle = browser.document.querySelector('button[aria-label^="Switch to"]');
      return {
        className: root.className,
        colorScheme: browser.getComputedStyle(root).colorScheme,
        ground: browser.getComputedStyle(browser.document.body).backgroundColor,
        label: toggle?.getAttribute('aria-label') ?? null,
        stored: browser.localStorage.getItem(key),
        meta: browser.document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null,
        token: browser.getComputedStyle(root).getPropertyValue('--background').trim(),
      };
    }, THEME_KEY);
  }

  /**
   * @param {Page} page
   * @param {'light' | 'dark'} theme
   * @param {string} what
   */
  async function expectTheme(page, theme, what) {
    const seen = await readTheme(page);
    check(seen.ground === grounds[theme], `${what}: the page is ${theme}`, seen.ground);
    check(seen.colorScheme === theme, `${what}: color-scheme is ${theme}`, seen.colorScheme);
    const other = theme === 'dark' ? 'light' : 'dark';
    check(seen.label === `Switch to ${other} mode`, `${what}: the button names its action`, seen.label);
    check(seen.meta === seen.token, `${what}: theme-color follows the page ground`, `${String(seen.meta)} = ${seen.token}`);
    return seen;
  }

  /**
   * @param {Page} page
   * @param {'light' | 'dark'} theme
   * @param {string} what
   */
  async function waitForTheme(page, theme, what) {
    try {
      await page.waitForFunction(
        (wanted) => {
          const browser = /** @type {any} */ (globalThis);
          return browser.getComputedStyle(browser.document.body).backgroundColor === wanted;
        },
        grounds[theme],
        { timeout: 3000 },
      );
    } catch {
      check(false, `${what}: the page turns ${theme}`, JSON.stringify(await readTheme(page)));
    }
  }

  const toggleIn = (/** @type {Page} */ page) => page.getByRole('button', { name: /^Switch to (?:light|dark) mode$/u });
  /** @param {string} name */
  const stateNamed = (name) => {
    const found = STATES.find((state) => state.name === name);
    if (found === undefined) {
      fail(`there is no ${name} state`);
    }
    return found;
  };
  const off = stateNamed('off');

  for (const scheme of /** @type {const} */ (['dark', 'light'])) {
    const other = scheme === 'dark' ? 'light' : 'dark';
    const themed = await themeContext(scheme, null);
    const page = await openState(off, themed);
    const what = `system ${scheme}`;

    // Default: the system decides, with no class on <html>.
    let seen = await expectTheme(page, scheme, `${what}, nothing saved`);
    check(seen.className === '' && seen.stored === null, `${what}: no class and nothing saved yet`, JSON.stringify(seen));
    check(
      (await toggleIn(page).evaluate((element) => Math.round(element.getBoundingClientRect().width))) === 40 &&
        (await toggleIn(page).evaluate((element) => Math.round(element.getBoundingClientRect().height))) === 40,
      `${what}: the toggle is a 40 px target`,
      '40 x 40',
    );
    const header = await page.evaluate(() => {
      const browser = /** @type {any} */ (globalThis);
      const badge = [...browser.document.querySelectorAll('header [data-slot="badge"]')].at(0);
      const toggle = browser.document.querySelector('header button[aria-label^="Switch to"]');
      return {
        badge: badge?.textContent ?? null,
        sameRow: badge !== undefined && toggle !== null && Math.abs(badge.getBoundingClientRect().top + badge.getBoundingClientRect().height / 2 - (toggle.getBoundingClientRect().top + toggle.getBoundingClientRect().height / 2)) < 2,
        after: badge !== undefined && toggle !== null && badge.getBoundingClientRect().right <= toggle.getBoundingClientRect().left + 1,
      };
    });
    check(header.badge === 'On for this site' && header.sameRow && header.after, `${what}: the toggle sits next to the site badge`, JSON.stringify(header));

    // A click sets the opposite of what is showing, and keeps it.
    await toggleIn(page).click();
    await waitForTheme(page, other, `${what}, click`);
    seen = await expectTheme(page, other, `${what}, after a click`);
    check(seen.className === other && seen.stored === other, `${what}: the click set and saved ${other}`, JSON.stringify(seen));
    // The panel over the video reads the same key from chrome.storage.local,
    // because a content script cannot see the popup's localStorage.
    const mirrored = await page.evaluate(async (key) => (await /** @type {any} */ (globalThis).chrome.storage.local.get(key))[key] ?? null, THEME_KEY);
    check(mirrored === other, `${what}: the click also saved ${other} where the panel reads it`, mirrored);

    // The choice survives a reload, against the system setting.
    await page.reload({ waitUntil: 'load' });
    await waitForRoot(page);
    seen = await expectTheme(page, other, `${what}, reloaded`);
    check(seen.className === other, `${what}: the saved ${other} beats the system after a reload`, seen.className);

    // Keyboard: focus, Enter, then Space.
    await toggleIn(page).focus();
    await page.keyboard.press('Enter');
    await waitForTheme(page, scheme, `${what}, Enter`);
    seen = await expectTheme(page, scheme, `${what}, after Enter`);
    check(seen.className === scheme && seen.stored === scheme, `${what}: Enter set and saved ${scheme}`, JSON.stringify(seen));
    await page.keyboard.press('Space');
    await waitForTheme(page, other, `${what}, Space`);
    seen = await expectTheme(page, other, `${what}, after Space`);
    check(seen.className === other && seen.stored === other, `${what}: Space set and saved ${other}`, JSON.stringify(seen));
    const mirroredAgain = await page.evaluate(async (key) => (await /** @type {any} */ (globalThis).chrome.storage.local.get(key))[key] ?? null, THEME_KEY);
    check(mirroredAgain === other, `${what}: the panel's copy follows every press`, mirroredAgain);
    const focused = await page.evaluate(() => /** @type {any} */ (globalThis).document.activeElement?.getAttribute('aria-label') ?? null);
    check(focused === `Switch to ${scheme} mode`, `${what}: focus stays on the toggle`, focused);

    const violations = await page.evaluate(() => /** @type {any} */ (globalThis).__kara.cspViolations);
    check(violations.length === 0, `${what}: no CSP violation events`, JSON.stringify(violations));
    await page.close();
    await themed.close();

    // A saved choice that disagrees with the system, and a saved value that
    // is nonsense. The first must win; the second must be ignored.
    const forced = await themeContext(scheme, other);
    const forcedPage = await openState(off, forced);
    seen = await expectTheme(forcedPage, other, `system ${scheme}, saved ${other}`);
    // A choice saved before the panel could follow it is copied across when
    // the popup opens.
    await forcedPage.waitForFunction(async (key) => (await /** @type {any} */ (globalThis).chrome.storage.local.get(key))[key] !== undefined, THEME_KEY, { timeout: 2000 }).catch(() => undefined);
    const copied = await forcedPage.evaluate(async (key) => (await /** @type {any} */ (globalThis).chrome.storage.local.get(key))[key] ?? null, THEME_KEY);
    check(copied === other, `system ${scheme}, saved ${other}: opening the popup copies it where the panel reads it`, copied);
    check(seen.className === other, `system ${scheme}, saved ${other}: the saved choice wins`, seen.className);

    // No flash: the class was set by the script in <head>, before the body
    // existed and before the first paint.
    const changes = /** @type {{ className: string, bodyExists: boolean, at: number }[]} */ (
      await forcedPage.evaluate(() => /** @type {any} */ (globalThis).__classChanges)
    );
    const paint = await forcedPage.evaluate(() => /** @type {any} */ (globalThis).performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null);
    check(
      changes.length >= 1 && changes[0]?.className === other && changes[0]?.bodyExists === false,
      `system ${scheme}, saved ${other}: the class is set before the body exists`,
      JSON.stringify(changes),
    );
    check(
      paint === null || (changes[0]?.at ?? Infinity) < paint,
      `system ${scheme}, saved ${other}: the class is set before first paint`,
      `class at ${String(changes[0]?.at)} ms, paint at ${String(paint)} ms`,
    );
    await forcedPage.close();
    await forced.close();

    const bad = await themeContext(scheme, 'purple');
    const badPage = await openState(off, bad);
    seen = await expectTheme(badPage, scheme, `system ${scheme}, saved nonsense`);
    check(seen.className === '', `system ${scheme}: a saved nonsense value is ignored`, seen.className);
    await badPage.close();
    await bad.close();
  }

  // The script is a same-origin classic file the page's policy allows.
  {
    const themed = await themeContext('light', 'dark');
    const page = await themed.newPage();
    /** @type {{ status: number, type: string | undefined }[]} */
    const served = [];
    page.on('response', (response) => {
      if (response.url() === `${origin}/theme-init.js`) {
        served.push({ status: response.status(), type: response.headers()['content-type'] });
      }
    });
    await page.goto(`${origin}/popup.html`, { waitUntil: 'load' });
    check(
      served.length === 1 && served[0]?.status === 200 && /javascript/u.test(served[0]?.type ?? ''),
      'theme-init.js is served once, as JavaScript',
      JSON.stringify(served),
    );
    const bytes = await page.evaluate(async () => (await (await fetch('/theme-init.js')).text()).length);
    check(bytes < 1500, 'theme-init.js is tiny', bytes);
    await page.close();

    // The studio tab loads it too, so it opens in the saved theme.
    const studio = await themed.newPage();
    await studio.addInitScript(installChrome, fixtureFor(off));
    await studio.goto(`${origin}/studio.html`, { waitUntil: 'load' });
    const studioClass = await studio.evaluate(() => /** @type {any} */ (globalThis).document.documentElement.className);
    check(studioClass === 'dark', 'studio.html opens in the saved theme', studioClass);
    await studio.close();
    await themed.close();
  }

  // Both themes, photographed: every state at the popup's own size, and three
  // of them at a phone and a desktop width.
  for (const theme of /** @type {const} */ (['light', 'dark'])) {
    const photographed = await themeContext(theme, theme);
    for (const state of STATES) {
      const page = await openState(state, photographed);
      await page.screenshot({
        path: join(shotDir, `popup-${state.name}-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      await expectTheme(page, theme, `${state.name} ${theme}`);
      const pairs = await page.evaluate(() => {
        const browser = /** @type {any} */ (globalThis);
        const style = (/** @type {any} */ element) => browser.getComputedStyle(element);
        // Any CSS colour, as the sRGB triple it paints over the page ground.
        const canvas = browser.document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const paint = canvas.getContext('2d');
        const ground = style(browser.document.body).backgroundColor;
        const flat = (/** @type {string} */ colour) => {
          paint.fillStyle = ground;
          paint.fillRect(0, 0, 1, 1);
          paint.fillStyle = colour;
          paint.fillRect(0, 0, 1, 1);
          const [red, green, blue] = paint.getImageData(0, 0, 1, 1).data;
          return `rgb(${String(red)}, ${String(green)}, ${String(blue)})`;
        };
        const rows = [['body text', browser.document.body, browser.document.body]];
        const muted = browser.document.querySelector('.text-muted-foreground');
        if (muted !== null) {
          rows.push(['muted text', muted, browser.document.body]);
        }
        const primary = browser.document.querySelector('button[data-slot="button"].bg-primary:not([disabled])');
        if (primary !== null) {
          rows.push(['primary label', primary, primary]);
        }
        return rows.map(([name, text, under]) => [name, flat(style(text).color), flat(style(under).backgroundColor)]);
      });
      for (const [name, foreground, background] of pairs) {
        const ratio = contrast(foreground, background);
        check(ratio >= 4.5, `${state.name} ${theme}: ${name} clears 4.5:1`, ratio.toFixed(2));
      }
      await page.close();
    }
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1280, height: 800 },
    ]) {
      const wide = await themeContext(theme, theme, viewport);
      for (const state of ['not-video', 'live', 'advanced'].map(stateNamed)) {
        const page = await openState(state, wide);
        const path = join(shotDir, `popup-${state.name}-${theme}-${String(viewport.width)}x${String(viewport.height)}.png`);
        await page.screenshot({ path, animations: 'disabled' });
        await page.close();
      }
      await wide.close();
    }
    await photographed.close();
  }

  check(consoleErrors.length === 0, 'no console errors', JSON.stringify(consoleErrors));
  check(pageErrors.length === 0, 'no page errors', JSON.stringify(pageErrors));
  check(foreignRequests.length === 0, 'no request left the popup origin', JSON.stringify(foreignRequests));
  check(failedRequests.length === 0, 'no request failed', JSON.stringify(failedRequests));

  console.log('stable edition');
  build('stable', stableDist);
  const stableHtml = await readFile(join(stableDist, 'popup.html'), 'utf8');
  const reachable = new Set();
  /** @param {string} file */
  const visit = async (file) => {
    if (reachable.has(file) || !existsSync(file)) {
      return;
    }
    reachable.add(file);
    const text = await readFile(file, 'utf8');
    for (const match of text.matchAll(/from"([^"]+)"/gu)) {
      const target = match[1];
      if (target !== undefined && target.startsWith('.')) {
        await visit(join(dirname(file), target));
      }
    }
  };
  for (const match of stableHtml.matchAll(/(?:src|href)="([^"]+)"/gu)) {
    const asset = match[1];
    if (asset !== undefined && (asset.endsWith('.js') || asset.endsWith('.css'))) {
      await visit(join(stableDist, asset.replace(/^\//u, '')));
    }
  }
  const forbidden = ['Duet', 'Pitch practice', 'Score history', 'Duet helper'];
  const found = [];
  for (const file of reachable) {
    const text = await readFile(file, 'utf8');
    for (const word of forbidden) {
      if (text.includes(word)) {
        found.push(`${relative(stableDist, file)}: ${word}`);
      }
    }
  }
  check(found.length === 0, 'the stable popup carries none of the beta words', JSON.stringify(found));
  let stableBytes = 0;
  for (const file of reachable) {
    stableBytes += (await readFile(file)).byteLength;
  }
  check(stableBytes > 0, 'the stable popup chunks are counted', stableBytes);

  const popupHtml = await readFile(join(dist, 'popup.html'), 'utf8');
  const fullReachable = new Set();
  /** @param {string} file */
  const visitFull = async (file) => {
    if (fullReachable.has(file) || !existsSync(file)) {
      return;
    }
    fullReachable.add(file);
    const text = await readFile(file, 'utf8');
    for (const match of text.matchAll(/from"([^"]+)"/gu)) {
      const target = match[1];
      if (target !== undefined && target.startsWith('.')) {
        await visitFull(join(dirname(file), target));
      }
    }
  };
  for (const match of popupHtml.matchAll(/(?:src|href)="([^"]+)"/gu)) {
    const asset = match[1];
    if (asset !== undefined) {
      await visitFull(join(dist, asset.replace(/^\//u, '')));
    }
  }
  let fullBytes = 0;
  const sizes = [];
  for (const file of fullReachable) {
    const bytes = (await readFile(file)).byteLength;
    fullBytes += bytes;
    sizes.push({ file: relative(dist, file), bytes, sha: hash(await readFile(file)).slice(0, 12) });
  }
  // The note is not a beta feature: both editions carry the same sentence.
  const NOTE = 'If you want to use Kara on other music streaming platforms, get the music first and then upload it into Kara Studio.';
  /** @param {Set<string>} files */
  const carriesNote = async (files) => {
    for (const file of files) {
      if ((await readFile(file, 'utf8')).includes(NOTE)) {
        return true;
      }
    }
    return false;
  };
  check(await carriesNote(reachable), 'the stable popup carries the other-platforms note', 'yes');
  check(await carriesNote(fullReachable), 'the full popup carries the other-platforms note', 'yes');
  await writeFile(join(shotDir, 'bundle.json'), `${JSON.stringify({ fullBytes, stableBytes, sizes }, null, 2)}\n`);
  console.log(`popup bundle: ${(fullBytes / 1000).toFixed(1)} kB full, ${(stableBytes / 1000).toFixed(1)} kB stable`);
  console.log(`screenshots: ${relative(repoRoot, shotDir)}`);

  await context.close();
  await new Promise((resolve) => {
    server.close(() => {
      resolve(undefined);
    });
  });
} finally {
  await browser.close();
}
