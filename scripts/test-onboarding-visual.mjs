#!/usr/bin/env node
// The audio-source page, and the website's setup guide, in a real browser.
//
// It builds the stable extension pages, serves them with the extension page
// policy and opens `onboarding.html` with a fake `chrome`, then drives:
//
// - the first view: the helper chosen and marked recommended;
// - the helper flow against a fake helper on loopback: Test connected, a dead
//   port unreachable, a web address refused, and Save asking for exactly the
//   helper's address before storing it;
// - My own sources: the warning, the steps while "Allow user scripts" is off,
//   Check again once it is on, a bad pattern refused, a rule saved and
//   registered in the page world, switched off, exported and deleted;
// - the grant window the panel opens, asking for the host and its subdomains.
//
// Every view is photographed at 1280 and 390 wide, light and dark, into the
// gitignored test-results/sources/, and so is the website's guide page.
//
//   node scripts/test-onboarding-visual.mjs
//
// Not part of `pnpm run verify`: it needs Playwright's Chromium.
import { spawnSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {import('playwright').Page} Page */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const extension = join(repoRoot, 'apps/extension');
const web = join(repoRoot, 'apps/web');
const pagesDir = join(tmpdir(), 'kara-onboarding-pages');
const webDir = join(tmpdir(), 'kara-onboarding-web');
const shotDir = join(repoRoot, 'test-results/sources');
const CSP = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'";
const WIDTHS = [1280, 390];
const SCHEMES = /** @type {const} */ (['light', 'dark']);

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`test-onboarding-visual: ${message}`);
  process.exit(1);
}

/** @param {boolean} ok @param {string} what @param {unknown} detail */
function check(ok, what, detail) {
  if (!ok) {
    fail(`${what} (measured ${String(detail)})`);
  }
  console.log(`  ok  ${what}: ${String(detail)}`);
}

/** @param {string} root @param {string} outDir @param {Record<string, string>} env */
function viteBuild(root, outDir, env) {
  const vite = join(dirname(createRequire(join(root, 'package.json')).resolve('vite/package.json')), 'bin/vite.js');
  const result = spawnSync(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) {
    fail(`the build in ${relative(repoRoot, root)} failed`);
  }
}

viteBuild(extension, pagesDir, { KARA_EXT_TARGET: 'pages', KARA_EXT_EDITION: 'stable', KARA_EXT_LOCALHOST: '0' });
viteBuild(web, webDir, {});

const TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
]);

/** Serves one directory on loopback; `index.html` for a folder. */
/** @param {string} root @param {string | null} policy */
async function serveDir(root, policy) {
  const server = createServer((request, response) => {
    void (async () => {
      const pathname = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/');
      let file = join(root, normalize(pathname).replace(/^[/\\]+/u, ''));
      if (pathname.endsWith('/')) {
        file = join(file, 'index.html');
      }
      if (file !== root && !file.startsWith(`${root}${sep}`)) {
        response.statusCode = 403;
        response.end();
        return;
      }
      try {
        const body = await readFile(file);
        response.setHeader('content-type', TYPES.get(extname(file)) ?? 'application/octet-stream');
        if (policy !== null) {
          response.setHeader('content-security-policy', policy);
        }
        response.end(body);
      } catch {
        response.statusCode = pathname === '/favicon.ico' ? 204 : 404;
        response.end();
      }
    })();
  });
  return listen(server);
}

/** @param {import('node:http').Server} server @returns {Promise<string>} */
async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve(undefined);
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    fail('a server did not get a port');
  }
  return `http://127.0.0.1:${String(address.port)}`;
}

const pagesOrigin = await serveDir(pagesDir, CSP);
const webOrigin = await serveDir(webDir, null);

// The fake helper: only what the page asks of it, with the CORS a real one sends.
/** @type {string[]} */
const helperAsked = [];
const helperServer = createServer((request, response) => {
  helperAsked.push(request.url ?? '');
  response.setHeader('access-control-allow-origin', pagesOrigin);
  response.statusCode = request.url === '/health' ? 200 : 404;
  response.end(request.url === '/health' ? 'ok' : '');
});
const helperOrigin = await listen(helperServer);
// A port that was open a moment ago and is not now: nothing answers it.
const deadServer = createServer();
const deadOrigin = await listen(deadServer);
await new Promise((resolve) => {
  deadServer.close(resolve);
});

/**
 * The fake `chrome`, installed before the page's scripts. Calls are recorded
 * on `window.__calls` so the run can check what was asked.
 * @param {{ userScriptsOn: boolean }} fixture
 */
function installChrome(fixture) {
  const page = /** @type {any} */ (globalThis);
  /** @type {Record<string, unknown>} */
  const local = {};
  /** @type {Set<(changes: any, area: string) => void>} */
  const listeners = new Set();
  /** @type {any[]} */
  const calls = [];
  page.__calls = calls;
  page.__userScriptsOn = fixture.userScriptsOn;
  /** @type {any[]} */
  let registered = [];
  const area = {
    /** @param {string | string[] | null} key */
    get: async (key) => {
      const keys = key === null ? Object.keys(local) : Array.isArray(key) ? key : [key];
      return Object.fromEntries(keys.filter((name) => Object.hasOwn(local, name)).map((name) => [name, local[name]]));
    },
    /** @param {Record<string, unknown>} patch */
    set: async (patch) => {
      Object.assign(local, structuredClone(patch));
      const changes = Object.fromEntries(Object.entries(patch).map(([name, value]) => [name, { newValue: value }]));
      for (const listener of listeners) {
        listener(changes, 'local');
      }
    },
    remove: async () => undefined,
  };
  page.chrome = {
    runtime: {
      id: 'abcdefghijklmnopabcdefghijklmnop',
      /** @param {string} path */
      getURL: (path) => `${page.location.origin}/${path}`,
      sendMessage: async () => undefined,
    },
    storage: {
      local: area,
      onChanged: {
        /** @param {any} listener */
        addListener: (listener) => listeners.add(listener),
        /** @param {any} listener */
        removeListener: (listener) => listeners.delete(listener),
      },
    },
    permissions: {
      /** @param {unknown} asked */
      request: async (asked) => {
        calls.push({ request: asked });
        return true;
      },
      contains: async () => true,
    },
    userScripts: {
      getScripts: async () => {
        if (!page.__userScriptsOn) {
          throw new Error('user scripts are off');
        }
        return registered;
      },
      unregister: async () => {
        if (!page.__userScriptsOn) {
          throw new Error('user scripts are off');
        }
        registered = [];
      },
      /** @param {any[]} scripts */
      register: async (scripts) => {
        registered = scripts;
        calls.push({ register: scripts.map((script) => ({ id: script.id, world: script.world, matches: script.matches })) });
      },
    },
    tabs: {
      /** @param {{ url: string }} options */
      create: async (options) => {
        calls.push({ tab: options.url });
        return { id: 1 };
      },
    },
  };
  page.__local = local;
}

await mkdir(shotDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
/** @type {string[]} */
const errors = [];
/** @type {string[]} */
const violations = [];

/**
 * @param {string} url
 * @param {{ width: number, scheme: 'light' | 'dark', userScriptsOn?: boolean, fake?: boolean }} options
 * @returns {Promise<Page>}
 */
async function open(url, options) {
  const context = await browser.newContext({
    viewport: { width: options.width, height: 900 },
    colorScheme: options.scheme,
    reducedMotion: 'reduce',
    acceptDownloads: true,
  });
  const page = await context.newPage();
  if (options.fake !== false) {
    await page.addInitScript(installChrome, { userScriptsOn: options.userScriptsOn ?? false });
  }
  // Strings, because they run in the page, which this Node script has no types for.
  await page.addInitScript(`document.addEventListener('securitypolicyviolation', (event) => {
    console.error('csp: ' + event.violatedDirective + ' ' + event.blockedURI);
  });`);
  page.on('console', (message) => {
    if (message.type() === 'error') {
      (message.text().startsWith('csp:') ? violations : errors).push(`${url}: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => {
    errors.push(`${url}: ${error.message}`);
  });
  await page.goto(url, { waitUntil: 'load' });
  return page;
}

/** @param {Page} page @param {string} name */
async function shoot(page, name) {
  const width = page.viewportSize()?.width ?? 0;
  const overflow = Number(await page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'));
  check(overflow <= 0, `${name}: no horizontal scroll at ${String(width)}`, overflow);
  const scheme = String(await page.evaluate(`matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'`));
  const background = String(await page.evaluate('getComputedStyle(document.body).backgroundColor'));
  const dark = /^rgba?\((\d+)/u.exec(background)?.[1] ?? '255';
  check((Number(dark) < 128) === (scheme === 'dark'), `${name}: the ${scheme} theme is painted`, background);
  const path = join(shotDir, `${name}-${String(width)}-${scheme}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
}

/** @param {Page} page @returns {Promise<any[]>} */
const callsOf = (page) => page.evaluate(() => /** @type {any} */ (globalThis).__calls);
/** @param {Page} page @param {string} text */
const status = (page, text) => page.getByRole('status').filter({ hasText: text }).waitFor({ timeout: 5000 });

console.log('first view and the helper');
{
  const page = await open(`${pagesOrigin}/onboarding.html`, { width: 1280, scheme: 'light' });
  await page.getByRole('heading', { name: 'How should Kara get the audio?' }).waitFor();
  const helper = page.getByRole('checkbox', { name: /Local helper/u });
  check(await helper.isChecked(), 'the helper is chosen first', 'checked');
  check(!(await page.getByRole('checkbox', { name: /My own sources/u }).isChecked()), 'rules start off', 'unchecked');
  check(await page.getByText('Recommended').isVisible(), 'the helper is marked Recommended', 'visible');
  check(await page.getByText(pagesOrigin, { exact: true }).isVisible(), 'the extension address is shown to copy', pagesOrigin);
  const address = page.getByLabel('The address your helper listens on');
  check((await address.inputValue()) === 'http://127.0.0.1:8787', 'the default address is loopback 8787', await address.inputValue());

  await address.fill(helperOrigin);
  await page.getByRole('button', { name: 'Test' }).click();
  await status(page, 'Connected. Your helper answered.');
  check(helperAsked.includes('/health'), 'Test asked the helper for /health', helperAsked.join(' '));

  await address.fill(deadOrigin);
  await page.getByRole('button', { name: 'Test' }).click();
  await status(page, 'Not reachable.');
  check(true, 'a dead port is reported not reachable', deadOrigin);

  await address.fill('http://helper.example.test:8787');
  await page.getByRole('button', { name: 'Test' }).click();
  await status(page, 'That address is not allowed.');
  check(true, 'a web address is refused before any request', 'refused');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('alert').filter({ hasText: 'not allowed' }).waitFor();
  check((await callsOf(page)).length === 0, 'Save with a web address asks Chrome for nothing', JSON.stringify(await callsOf(page)));

  await address.fill(helperOrigin);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Saved. Open a video').waitFor();
  const calls = await callsOf(page);
  check(
    JSON.stringify(calls) === JSON.stringify([{ request: { origins: ["http://127.0.0.1/*"] } }]),
    'Save asks for loopback only, any port',
    JSON.stringify(calls),
  );
  const stored = await page.evaluate(() => JSON.stringify(/** @type {any} */ (globalThis).__local));
  check(stored.includes(`"helper":"${helperOrigin}"`) && stored.includes('"done":true'), 'the choice is stored', stored);
  await page.context().close();
}

console.log('my own sources');
{
  const page = await open(`${pagesOrigin}/onboarding.html`, { width: 1280, scheme: 'light' });
  await page.getByRole('checkbox', { name: /My own sources/u }).check();
  await page.getByText('Only add code you trust').waitFor();
  check(true, 'the warning about running code is shown', 'visible');
  await page.getByText('Turn on user scripts for Kara').waitFor();
  check(await page.getByText('Allow user scripts').isVisible(), 'the steps name the Allow user scripts toggle', 'visible');
  await page.getByRole('button', { name: 'Open extension settings' }).click();
  const opened = (await callsOf(page)).find((call) => call.tab !== undefined)?.tab;
  check(opened === 'chrome://extensions/?id=abcdefghijklmnopabcdefghijklmnop', 'the settings button opens Kara’s own details', opened);

  await page.evaluate(() => {
    /** @type {any} */ (globalThis).__userScriptsOn = true;
  });
  await page.getByRole('button', { name: 'Check again' }).click();
  await page.getByText('Turn on user scripts for Kara').waitFor({ state: 'detached' });
  check(true, 'Check again hides the steps once the toggle is on', 'hidden');

  await page.getByLabel('Name').fill('Test site');
  await page.getByLabel('Pages it is for, one pattern per line').fill('not a pattern');
  await page.getByLabel(/Its code/u).fill("kara.report({ url: 'https://media.example.test/a.m4a' });");
  await page.getByRole('button', { name: 'Save rule' }).click();
  await status(page, 'is not a page pattern');
  check(true, 'a bad pattern is refused', 'refused');

  await page.getByLabel('Pages it is for, one pattern per line').fill('https://video.example.test/*');
  await page.getByRole('button', { name: 'Save rule' }).click();
  await status(page, 'Saved "Test site".');
  let calls = await callsOf(page);
  check(
    calls.some((call) => JSON.stringify(call.request) === JSON.stringify({ permissions: ['userScripts'] })),
    'the first save asks for user scripts',
    JSON.stringify(calls),
  );
  const register = calls.findLast((call) => call.register !== undefined)?.register;
  check(
    register?.length === 1 && register[0].world === 'MAIN' && register[0].matches[0] === 'https://video.example.test/*',
    'the rule is registered in the page world on its pattern',
    JSON.stringify(register),
  );
  const list = page.getByRole('list', { name: 'Your rules' });
  check((await list.getByRole('listitem').count()) === 1, 'the rule is listed', 1);
  await shoot(page, 'sources-rule');

  await page.getByRole('switch', { name: 'Use Test site' }).click();
  await page.waitForFunction(() => JSON.stringify(/** @type {any} */ (globalThis).__local).includes('"enabled":false'));
  calls = await callsOf(page);
  check(calls.findLast((call) => call.register !== undefined)?.register.length === 1, 'switching off registers nothing new', 'unchanged');
  check(true, 'the rule is stored switched off', 'enabled false');

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export rules' }).click();
  const file = await download;
  const exported = await readFile(/** @type {string} */ (await file.path()), 'utf8');
  check(file.suggestedFilename() === 'kara-rules.json' && exported.includes('Test site'), 'Export saves the rules as JSON', file.suggestedFilename());

  await page.getByRole('button', { name: 'Delete' }).click();
  await list.waitFor({ state: 'detached' });
  const left = await page.evaluate(() => JSON.stringify(/** @type {any} */ (globalThis).__local['kara.rules']));
  check(left === '[]', 'Delete removes the stored rule', left);
  await page.context().close();
}

console.log('the grant window');
{
  const page = await open(`${pagesOrigin}/onboarding.html?grant=${encodeURIComponent('https://r3---node.media.example.test')}`, {
    width: 390,
    scheme: 'light',
  });
  await page.getByRole('heading', { name: 'Let Kara read audio from example.test?' }).waitFor();
  check(true, 'the grant names the host it asks for', 'example.test');
  await page.getByRole('button', { name: 'Allow' }).click();
  await page.waitForFunction(() => /** @type {any} */ (globalThis).__calls.length > 0);
  const calls = await callsOf(page);
  check(
    JSON.stringify(calls) === JSON.stringify([{ request: { origins: ['https://*.example.test/*'] } }]),
    'Allow asks for that host and its subdomains',
    JSON.stringify(calls),
  );
  await page.context().close();
}

console.log('screenshots');
for (const width of WIDTHS) {
  for (const scheme of SCHEMES) {
    const setup = await open(`${pagesOrigin}/onboarding.html`, { width, scheme });
    await setup.getByRole('heading', { name: 'How should Kara get the audio?' }).waitFor();
    await shoot(setup, 'onboarding-helper');
    await setup.getByRole('checkbox', { name: /My own sources/u }).check();
    await setup.getByText('Turn on user scripts for Kara').waitFor();
    await shoot(setup, 'onboarding-sources');
    await setup.context().close();

    const grant = await open(`${pagesOrigin}/onboarding.html?grant=${encodeURIComponent('https://media.example.test')}`, { width, scheme });
    await grant.getByRole('button', { name: 'Allow' }).waitFor();
    await shoot(grant, 'grant');
    await grant.context().close();

    const guide = await open(`${webOrigin}/youtube/`, { width, scheme, fake: false });
    await guide.getByRole('heading', { level: 1 }).waitFor();
    check((await guide.getByRole('link', { name: /Download kara-/u }).count()) === 2, `guide ${String(width)} ${scheme}: both downloads`, 2);
    await shoot(guide, 'web-guide');
    await guide.context().close();
  }
}

// The dead-port Test is the one refused connection this run makes on purpose.
const refused = errors.filter((error) => error.endsWith("net::ERR_CONNECTION_REFUSED"));
check(refused.length === 1, "only the dead-port Test was refused", refused.length);
check(errors.length === refused.length, "no other console or page errors", JSON.stringify(errors));
check(violations.length === 0, 'no CSP violations', JSON.stringify(violations));
await browser.close();
helperServer.close();
console.log(`screenshots: ${relative(repoRoot, shotDir)}`);
process.exit(0);
