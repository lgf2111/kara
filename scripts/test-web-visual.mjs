#!/usr/bin/env node
// The website, measured in a real browser.
//
// It builds the site, adds the deploy-only files (the weights, the runtime and
// the two worklets), serves the result on loopback, and drives both pages at a
// phone and a desktop width. The studio is taken through every state: the
// empty card, the first visit's model download, separation, the ready mixer and
// a file that cannot be read. The model download and the ready mixer come from
// one real separation of a synthesised 15-second fixture; the error is a real
// decode failure. The no-GPU notice is real too, with navigator.gpu removed
// before the page starts.
//
// The light/dark toggle is driven here too: by click and by keyboard, the choice
// surviving a reload, the system setting emulated both ways and overridden both
// ways, the class set before first paint, and both themes photographed. The
// Studio's wide panel follows the same toggle and the same system setting.
//
// Screenshots and accessibility snapshots go to the gitignored test-results/.
// This is not part of `pnpm run verify`: it needs the Playwright browser, the
// model weights and a few seconds of real Chromium.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const webRoot = join(repoRoot, 'apps/web');
const shotDir = join(repoRoot, 'test-results/web');
const RELEASE_URL =
  'https://github.com/lgf2111/kara/releases/latest/download/kara-stable.zip';
const FIXTURE = join(repoRoot, 'fixtures/generated/tone-15s.wav');
const MODELS = join(repoRoot, 'models/htdemucs-web');

const requireFromWeb = createRequire(join(webRoot, 'package.json'));
const viteBin = join(dirname(requireFromWeb.resolve('vite/package.json')), 'bin/vite.js');

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`test-web-visual: ${message}`);
  process.exit(1);
}

/** @param {boolean} ok @param {string} what @param {unknown} detail */
function check(ok, what, detail) {
  if (!ok) {
    fail(`${what} (measured ${typeof detail === 'object' ? JSON.stringify(detail) : String(detail)})`);
  }
  console.log(`  ok  ${what}: ${typeof detail === 'object' ? JSON.stringify(detail) : String(detail)}`);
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

/** WCAG 2 relative luminance, the same formula as packages/ui/test/contrast.test.ts. */
/** @param {string} foreground @param {string} background */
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

// The build and the files a deployment serves. Test it from the built output:
// the worklets and the weights do not exist in a dev server.
const build = spawnSync(process.execPath, [viteBin, 'build'], {
  cwd: webRoot,
  stdio: 'inherit',
  env: process.env,
});
if (build.status !== 0) {
  fail('the site build failed');
}

const realSeparation = existsSync(MODELS);
if (realSeparation) {
  const prepare = spawnSync(process.execPath, ['scripts/prepare-deploy.mjs'], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
  });
  if (prepare.status !== 0) {
    fail('prepare-deploy.mjs failed');
  }
  if (!existsSync(FIXTURE)) {
    const fixture = spawnSync(process.execPath, ['scripts/spike/make-fixtures.mjs', '15'], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: process.env,
    });
    if (fixture.status !== 0) {
      fail('the synthesised fixture could not be made');
    }
  }
} else {
  console.log(
    'test-web-visual: models/htdemucs-web is missing, so the real model download, working and ready states are skipped',
  );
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
/** @type {string[]} */
const allProblems = [];

const INIT = `
  window.__karaCsp = [];
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__karaCsp.push({ directive: event.violatedDirective, blocked: event.blockedURI });
  });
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
const GPU_ABSENT = `
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: undefined });
`;

/**
 * @typedef {{ console: string[], page: string[], foreign: string[], failed: string[], csp: string[], label: string }} PageProblems
 */

/** @type {WeakMap<import('playwright').Page, PageProblems>} */
const pageProblems = new WeakMap();

/**
 * One page, with the checks every state shares. The listeners stay attached
 * for the page's whole life so a late error is still caught.
 * @param {import('playwright').BrowserContext} context
 * @param {string} label
 */
async function openPage(context, label) {
  const page = await context.newPage();
  /** @type {PageProblems} */
  const problems = { console: [], page: [], foreign: [], failed: [], csp: [], label };
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.console.push(message.text());
    }
  });
  page.on('pageerror', (error) => {
    problems.page.push(error.message);
  });
  page.on('request', (request) => {
    const url = request.url();
    if (/^https?:/u.test(url) && new URL(url).origin !== origin) {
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
async function collectProblems(page) {
  const problems = pageProblems.get(page);
  if (problems === undefined) {
    fail('the page was not opened through openPage');
  }
  const csp = /** @type {unknown[]} */ (await page.evaluate('window.__karaCsp ?? []'));
  check(problems.console.length === 0, `${problems.label}: no console errors`, problems.console);
  check(problems.page.length === 0, `${problems.label}: no uncaught errors`, problems.page);
  check(problems.foreign.length === 0, `${problems.label}: only this origin was requested`, problems.foreign);
  check(problems.failed.length === 0, `${problems.label}: no failed request`, problems.failed);
  check(csp.length === 0, `${problems.label}: no CSP violation`, csp);
  allProblems.push(
    ...problems.console,
    ...problems.page,
    ...problems.foreign,
    ...problems.failed,
    ...csp.map((entry) => JSON.stringify(entry)),
  );
}

/** @param {import('playwright').Page} page */
async function settle(page) {
  await page.evaluate('document.fonts.ready.then(() => true)');
  await page.waitForTimeout(250);
}

/** @param {import('playwright').Page} page @returns {Promise<AxNode[]>} */
async function axSnapshot(page) {
  const client = await page.context().newCDPSession(page);
  try {
    const { nodes } = await client.send('Accessibility.getFullAXTree');
    return nodes
      .filter((node) => node.ignored !== true)
      .map((node) => ({
        role: node.role?.value ?? '',
        name: node.name?.value ?? '',
        level: node.properties?.find((property) => property.name === 'level')?.value?.value ?? null,
        value: node.value?.value ?? null,
      }));
  } finally {
    await client.detach();
  }
}

/** @param {import('playwright').Page} page @param {string} label @param {number} width @param {number} height */
async function screenshot(page, label, width, height) {
  await page.setViewportSize({ width, height });
  await settle(page);
  const path = join(shotDir, `${label}-${String(width)}x${String(height)}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  console.log(`screenshot ${relative(repoRoot, path)}`);
}

/** @param {import('playwright').Page} page @param {string} label @param {number} width @param {number} height */
async function saveAx(page, label, width, height) {
  const ax = await axSnapshot(page);
  const path = join(shotDir, `ax-${label}-${String(width)}x${String(height)}.json`);
  await writeFile(path, `${JSON.stringify(ax, null, 2)}\n`);
  return ax;
}

/** @param {import('playwright').Page} page */
async function pageMetrics(page) {
  return /** @type {{ scrollWidth: number, innerWidth: number, headings: { level: number, text: string }[] }} */ (
    await page.evaluate(`(() => {
      const visible = (element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return box.width > 1 && box.height > 1 && style.display !== 'none' && style.visibility !== 'hidden';
      };
      const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')]
        .filter(visible)
        .map((heading) => ({ level: Number(heading.tagName.slice(1)), text: heading.textContent?.trim() ?? '' }));
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        headings,
      };
    })()`)
  );
}

/** @param {import('playwright').Page} page @param {string} label */
async function headingChecks(page, label) {
  const { headings } = await pageMetrics(page);
  check(headings.filter((heading) => heading.level === 1).length === 1, `${label}: one h1`, headings);
  let previous = 0;
  for (const heading of headings) {
    check(heading.level <= previous + 1, `${label}: no skipped heading level`, headings);
    previous = heading.level;
  }
}

/** @param {import('playwright').Page} page @param {string} label */
async function layoutChecks(page, label) {
  const metrics = await pageMetrics(page);
  check(
    metrics.scrollWidth <= metrics.innerWidth + 1,
    `${label}: no horizontal scroll`,
    `${String(metrics.scrollWidth)} in ${String(metrics.innerWidth)}`,
  );
  await headingChecks(page, label);
}

/** @param {import('playwright').Page} page @param {string} label */
async function targetChecks(page, label) {
  const small = /** @type {{ tag: string, name: string, width: number, height: number }[]} */ (
    await page.evaluate(`(() => {
      const targets = [
        ...document.querySelectorAll(
          'a[href], button, input:not([type="hidden"]), [role="button"], [role="switch"], [tabindex]:not([tabindex="-1"])',
        ),
      ];
      return targets
        .filter((element) => {
          const box = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return (
            box.width > 1 &&
            box.height > 1 &&
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            style.clip === 'auto'
          );
        })
        .map((element) => {
          const box = element.getBoundingClientRect();
          return {
            tag: element.tagName,
            name:
              element.getAttribute('aria-label') ??
              element.textContent?.trim().slice(0, 40) ??
              '',
            width: Math.round(box.width * 10) / 10,
            height: Math.round(box.height * 10) / 10,
          };
        })
        .filter((target) => target.width < 44 || target.height < 44);
    })()`)
  );
  check(small.length === 0, `${label}: every target is at least 44px`, small);
}

/** @param {import('playwright').Page} page @param {string} label */
async function contrastChecks(page, label) {
  const pairs = /** @type {[string, string, string][]} */ (
    await page.evaluate(`(() => {
      const style = (element) => getComputedStyle(element);
      const body = style(document.body);
      const add = (list, name, element, background) => {
        if (element === null) {
          return;
        }
        const elementStyle = style(element);
        list.push([name, elementStyle.color, background ?? elementStyle.backgroundColor]);
      };
      const found = [];
      add(found, 'body text on background', document.body);
      add(found, 'muted text on background', document.querySelector('.hero-lede'), body.backgroundColor);
      const card = document.querySelector('#requirements, .file-card');
      if (card !== null) {
        const muted = card.querySelector('p');
        if (muted !== null) {
          add(found, 'muted text on card', muted, style(card).backgroundColor);
        }
      }
      const cta = [...document.querySelectorAll('a')].find((anchor) =>
        anchor.href.startsWith('https://github.com/lgf2111/kara/releases/'),
      );
      add(found, 'primary label on primary', cta ?? null, undefined);
      add(found, 'destructive text on alert', document.querySelector('#status[data-kind="error"]'));
      add(found, 'notice text on notice', document.querySelector('#notice:not([hidden])'));
      return found;
    })()`)
  );
  for (const [name, foreground, background] of pairs) {
    const ratio = contrast(foreground, background);
    check(ratio >= 4.5, `${label}: ${name} clears 4.5:1`, `${ratio.toFixed(2)}:1`);
  }
}

/**
 * The release link is the first thing after the nav, and the only primary fill
 * on the first screen.
 * @param {import('playwright').Page} page @param {string} label
 */
async function ctaChecks(page, label) {
  const result = /** @type {{
   *   found: boolean,
   *   href?: string,
   *   download?: boolean,
   *   text?: string,
   *   firstAfterNav?: boolean,
   *   afterNavText?: string | null,
   *   primaryFillCount?: number,
   *   onlyCtaIsFilled?: boolean,
   * }} */ (
    await page.evaluate(`(() => {
      const expected = ${JSON.stringify(RELEASE_URL)};
      const cta = [...document.querySelectorAll('a')].find((anchor) => anchor.href === expected);
      if (cta === undefined) {
        return { found: false };
      }
      const visible = (element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return box.width > 1 && box.height > 1 && style.display !== 'none' && style.visibility !== 'hidden';
      };
      const focusable = [
        ...document.querySelectorAll(
          'a[href], button, input:not([type="hidden"]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter(visible);
      const nav = document.querySelector('nav');
      const inNav = focusable.map((element, index) => (nav?.contains(element) ? index : -1)).filter((index) => index >= 0);
      const afterNav = inNav.length === 0 ? null : (focusable[(inNav.at(-1) ?? -1) + 1] ?? null);
      const ctaBackground = getComputedStyle(cta).backgroundColor;
      const filled = [...document.querySelectorAll('*')].filter((element) => {
        const box = element.getBoundingClientRect();
        return visible(element) && box.top < window.innerHeight && getComputedStyle(element).backgroundColor === ctaBackground;
      });
      return {
        found: true,
        href: cta.href,
        download: cta.hasAttribute('download'),
        text: cta.textContent?.trim() ?? '',
        firstAfterNav: afterNav === cta,
        afterNavText: afterNav?.textContent?.trim() ?? null,
        primaryFillCount: filled.length,
        onlyCtaIsFilled: filled.every((element) => element === cta),
      };
    })()`)
  );
  check(result.found, `${label}: the release link exists`, result);
  check(result.href === RELEASE_URL, `${label}: the release URL is exact`, result.href);
  check(result.download === true, `${label}: the release link downloads`, result.download);
  check(result.text === 'Download the extension', `${label}: the link says what it is`, result.text);
  check(
    result.firstAfterNav === true,
    `${label}: the download link is the first target after the nav`,
    result.afterNavText,
  );
  check(
    result.onlyCtaIsFilled === true,
    `${label}: the download link is the only primary fill on the first screen`,
    result.primaryFillCount,
  );
}

/** @param {import('playwright').Page} page @param {string} label */
async function focusRingCheck(page, label) {
  await page.evaluate('window.scrollTo(0, 0)');
  const found = /** @type {{
   *   href: string,
   *   outlineWidth: string,
   *   outlineStyle: string,
   *   boxShadow: string,
   * } | null} */ (
    await (async () => {
      let last = null;
      for (let step = 0; step < 12; step += 1) {
        await page.keyboard.press('Tab');
        last = await page.evaluate(`(() => {
          const expected = ${JSON.stringify(RELEASE_URL)};
          const active = document.activeElement;
          if (!(active instanceof HTMLElement)) {
            return null;
          }
          return {
            href: active instanceof HTMLAnchorElement ? active.href : '',
            expected,
            outlineWidth: getComputedStyle(active).outlineWidth,
            outlineStyle: getComputedStyle(active).outlineStyle,
            boxShadow: getComputedStyle(active).boxShadow,
          };
        })()`);
        if (last?.href === RELEASE_URL) {
          break;
        }
      }
      return last;
    })()
  );
  check(
    found !== null &&
      found.href === RELEASE_URL &&
      (found.boxShadow !== 'none' || (found.outlineStyle !== 'none' && found.outlineWidth !== '0px')),
    `${label}: the primary action has a visible focus ring`,
    found,
  );
}

/** @param {import('playwright').Page} page @param {string} label @param {number} width @param {number} height */
async function capture(page, label, width, height) {
  const suffix = `${label}: ${String(width)}x${String(height)}`;
  await page.setViewportSize({ width, height });
  await settle(page);
  await layoutChecks(page, suffix);
  if (width === 390) {
    await targetChecks(page, suffix);
  }
  await screenshot(page, label, width, height);
  return saveAx(page, label, width, height);
}

const THEME_KEY = 'kara.theme';
const GROUNDS = { light: 'rgb(246, 245, 251)', dark: 'rgb(18, 19, 20)' };

/**
 * Records every change to a class on the document, with whether the body
 * existed yet. A script in <head> runs before the body does, so a change made
 * while `bodyExists` is false was made before anything could paint.
 */
const RECORD_CLASS_CHANGES = `
  window.__classChanges = [];
  new MutationObserver(() => {
    window.__classChanges.push({
      className: document.documentElement.className,
      bodyExists: document.body !== null,
      at: performance.now(),
    });
  }).observe(document, { attributes: true, attributeFilter: ['class'], subtree: true });
`;

/** @param {import('playwright').Page} page */
const themeToggle = (page) => page.getByRole('button', { name: /^Switch to (?:light|dark) mode$/u });

/** @param {import('playwright').Page} page */
async function readTheme(page) {
  return /** @type {{ className: string, colorScheme: string, ground: string, label: string | null, stored: string | null, metas: (string | null)[], token: string }} */ (
    await page.evaluate(`(() => {
      const root = document.documentElement;
      return {
        className: root.className,
        colorScheme: getComputedStyle(root).colorScheme,
        ground: getComputedStyle(document.body).backgroundColor,
        label: document.querySelector('nav button[aria-label^="Switch to"]')?.getAttribute('aria-label') ?? null,
        stored: localStorage.getItem(${JSON.stringify(THEME_KEY)}),
        metas: [...document.querySelectorAll('meta[name="theme-color"]')].map((meta) => meta.getAttribute('content')),
        token: getComputedStyle(root).getPropertyValue('--background').trim(),
      };
    })()`)
  );
}

/** @param {import('playwright').Page} page @param {'light' | 'dark'} theme @param {string} what */
async function waitForTheme(page, theme, what) {
  try {
    await page.waitForFunction(
      `getComputedStyle(document.body).backgroundColor === ${JSON.stringify(GROUNDS[theme])}`,
      undefined,
      { timeout: 3000 },
    );
  } catch {
    check(false, `${what}: the page turns ${theme}`, await readTheme(page));
  }
}

/** @param {import('playwright').Page} page @param {'light' | 'dark'} theme @param {string} what */
async function expectTheme(page, theme, what) {
  const seen = await readTheme(page);
  const other = theme === 'dark' ? 'light' : 'dark';
  check(seen.ground === GROUNDS[theme], `${what}: the page is ${theme}`, seen.ground);
  check(seen.colorScheme === theme, `${what}: color-scheme is ${theme}`, seen.colorScheme);
  check(seen.label === `Switch to ${other} mode`, `${what}: the button names its action`, seen.label);
  check(
    seen.metas.length > 0 && seen.metas.every((content) => content === seen.token),
    `${what}: theme-color follows the page ground`,
    `${JSON.stringify(seen.metas)} = ${seen.token}`,
  );
  return seen;
}

/**
 * A look at the other theme without leaving the state the page is in: press
 * the toggle, photograph and measure at both widths, press it back.
 * @param {import('playwright').Page} page @param {string} label
 * @param {{ cta?: boolean, contrast?: boolean }} [options]
 */
async function photographBothThemes(page, label, options = {}) {
  const size = page.viewportSize() ?? { width: 1280, height: 800 };
  await themeToggle(page).click();
  await waitForTheme(page, 'dark', `${label}, toggled`);
  await expectTheme(page, 'dark', `${label} dark`);
  await capture(page, `${label}-dark`, 1280, 800);
  if (options.cta === true) {
    await ctaChecks(page, `${label} dark`);
  }
  if (options.contrast !== false) {
    await contrastChecks(page, `${label} dark`);
  }
  await capture(page, `${label}-dark`, 390, 844);
  if (options.cta === true) {
    await ctaChecks(page, `${label} dark`);
  }
  await themeToggle(page).click();
  await waitForTheme(page, 'light', `${label}, toggled back`);
  await page.setViewportSize(size);
}

/**
 * The Studio's wide panel, read through its closed root: whether it carries
 * the light class, the card and text it paints, and the page's slot around it.
 * @param {import('playwright').Page} page
 */
async function studioPanel(page) {
  const client = await page.context().newCDPSession(page);
  try {
    const { root } = /** @type {any} */ (await client.send('DOM.getDocument', { depth: -1, pierce: true }));
    /** @param {any} node @param {string} name */
    const attribute = (node, name) => {
      const list = Array.isArray(node.attributes) ? node.attributes : [];
      for (let index = 0; index < list.length; index += 2) {
        if (list[index] === name) {
          return list[index + 1] ?? null;
        }
      }
      return null;
    };
    /** @param {any} node @returns {any} */
    const find = (node) => {
      if (
        (attribute(node, 'class') ?? '').split(' ').includes('panel') &&
        attribute(node, 'data-variant') === 'wide'
      ) {
        return node;
      }
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
        const found = find(child);
        if (found !== null) {
          return found;
        }
      }
      return null;
    };
    const panel = find(root);
    if (panel === null) {
      fail('the studio has no wide panel');
    }
    const resolved = /** @type {any} */ (await client.send('DOM.resolveNode', { nodeId: panel.nodeId }));
    const result = /** @type {any} */ (
      await client.send('Runtime.callFunctionOn', {
        objectId: resolved.object.objectId,
        returnByValue: true,
        functionDeclaration: `function () {
          const vocal = this.querySelector('[role="switch"]');
          const hint = vocal && vocal.querySelector('[id^="kara-vocal-hint-"]');
          return {
            light: this.classList.contains('light'),
            card: getComputedStyle(this).getPropertyValue('--card').trim(),
            scheme: getComputedStyle(this).colorScheme,
            text: getComputedStyle(this).color,
            vocalRow: vocal ? getComputedStyle(vocal).backgroundColor : null,
            vocalText: vocal ? getComputedStyle(vocal).color : null,
            vocalHint: hint ? getComputedStyle(hint).color : null,
            slot: getComputedStyle(document.querySelector('#panelSlot')).backgroundColor,
          };
        }`,
      })
    );
    return /** @type {{ light: boolean, card: string, scheme: string, text: string, vocalRow: string | null, vocalText: string | null, vocalHint: string | null, slot: string }} */ (
      result.result.value
    );
  } finally {
    await client.detach();
  }
}

/**
 * The wide panel follows the site's theme: the toggle both ways, and the system
 * setting both ways once no choice is saved. No reload in between.
 * @param {import('playwright').Page} page @param {string} label
 */
async function studioPanelThemeChecks(page, label) {
  const CARDS = { light: 'rgb(255, 255, 255)', dark: 'rgb(26, 27, 29)' };
  /** @param {'light' | 'dark'} theme @param {string} what */
  const expectPanel = async (theme, what) => {
    let seen = await studioPanel(page);
    for (let tries = 0; tries < 20 && seen.light !== (theme === 'light'); tries += 1) {
      await page.waitForTimeout(50);
      seen = await studioPanel(page);
    }
    check(seen.light === (theme === 'light'), `${what}: the wide panel is ${theme}`, seen.light ? 'light' : 'dark');
    // The rows fade their colours over 150 ms; measure the settled paint.
    await page.waitForTimeout(400);
    seen = await studioPanel(page);
    check(seen.scheme === theme, `${what}: the panel's color-scheme is ${theme}`, seen.scheme);
    check(seen.slot === CARDS[theme], `${what}: the panel's slot is the ${theme} card`, seen.slot);
    const text = contrast(seen.text, seen.slot);
    check(text >= 4.5, `${what}: the panel's text clears 4.5:1`, text.toFixed(2));
    if (seen.vocalRow !== null && seen.vocalText !== null && seen.vocalHint !== null) {
      const row = contrast(seen.vocalText, seen.vocalRow);
      const hint = contrast(seen.vocalHint, seen.vocalRow);
      check(row >= 4.5, `${what}: the original-track label clears 4.5:1 on its row`, row.toFixed(2));
      check(hint >= 4.5, `${what}: the original-track hint clears 4.5:1 on its row`, hint.toFixed(2));
    }
  };

  await page.setViewportSize({ width: 1280, height: 800 });
  const start = (await readTheme(page)).ground === GROUNDS.dark ? 'dark' : 'light';
  const other = start === 'dark' ? 'light' : 'dark';
  await expectPanel(start, `${label}, ${start}`);
  await page.locator('#panelSlot').screenshot({ path: join(shotDir, `${label}-panel-${start}.png`) });
  await themeToggle(page).click();
  await waitForTheme(page, other, `${label}, toggled`);
  await expectPanel(other, `${label}, toggled to ${other}`);
  await page.locator('#panelSlot').screenshot({ path: join(shotDir, `${label}-panel-${other}.png`) });
  await themeToggle(page).click();
  await waitForTheme(page, start, `${label}, toggled back`);
  await expectPanel(start, `${label}, toggled back to ${start}`);

  // No saved choice: what theme-init.js leaves for a first visit.
  await page.evaluate(
    `localStorage.removeItem(${JSON.stringify(THEME_KEY)}); document.documentElement.classList.remove('light', 'dark');`,
  );
  for (const scheme of /** @type {const} */ (['dark', 'light'])) {
    await page.emulateMedia({ colorScheme: scheme });
    await waitForTheme(page, scheme, `${label}, system ${scheme}`);
    await expectPanel(scheme, `${label}, system ${scheme}`);
  }
  await page.emulateMedia({ colorScheme: null });
}

/**
 * @typedef {{ role: string, name: string, level: number | null, value: string | null }} AxNode
 */

/** @param {AxNode[]} ax @param {string} role @param {string} [name] */
const axHas = (ax, role, name) =>
  ax.some((node) => node.role === role && (name === undefined || node.name === name));
/** @param {AxNode[]} ax @param {string} text */
const axText = (ax, text) => ax.some((node) => node.name.includes(text));

try {
  // The studio, empty, at both widths. A fake adapter keeps the no-GPU notice
  // out of the default state; that notice has a page of its own below.
  const studioContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    hasTouch: true,
    acceptDownloads: true,
  });
  await studioContext.addInitScript({ content: INIT + GPU_PRESENT });
  const studio = await openPage(studioContext, 'studio');
  await studio.goto(`${origin}/`, { waitUntil: 'networkidle' });
  await settle(studio);

  let ax = await capture(studio, 'studio-empty', 1280, 800);
  check(axHas(ax, 'heading', 'Take the vocal out. Sing the song.'), 'studio empty: the h1 is exposed', ax.find((node) => node.role === 'heading'));
  check(axHas(ax, 'button', 'Choose a file'), 'studio empty: the file button is exposed', ax.filter((node) => node.role === 'button').map((node) => node.name));
  await ctaChecks(studio, 'studio empty');
  await contrastChecks(studio, 'studio empty');
  ax = await capture(studio, 'studio-empty', 390, 844);
  check(axHas(ax, 'navigation', 'Kara'), 'studio empty: the nav is a landmark', ax.filter((node) => node.role === 'navigation'));
  await ctaChecks(studio, 'studio empty');
  await focusRingCheck(studio, 'studio empty');
  await photographBothThemes(studio, 'studio-empty', { cta: true });

  if (realSeparation) {
    // Hold the first model piece at the door: sizes.json has already said the
    // total, so the page can be photographed at both widths in the state it
    // shows before the first byte moves. The bytes that follow are real.
    /** @type {() => void} */
    let releaseFirstPiece = () => undefined;
    const firstPiece = new Promise((resolve) => {
      releaseFirstPiece = () => {
        resolve(true);
      };
    });
    let held = false;
    await studio.route('**/weights/htdemucs-web/*', async (route) => {
      if (!held && route.request().url().endsWith('.onnx')) {
        held = true;
        await firstPiece;
      }
      await route.continue();
    });
    await studio.setViewportSize({ width: 1280, height: 800 });
    await studio.locator('#file').setInputFiles(FIXTURE);
    await studio
      .locator('#workingStatus', { hasText: 'Downloading the separation model' })
      .waitFor({ timeout: 60_000 });
    ax = await capture(studio, 'studio-model', 1280, 800);
    check(axText(ax, 'Downloading the separation model'), 'model download: the bytes are announced', ax.filter((node) => node.role === 'status').map((node) => node.name));
    const modelLine = await studio.locator('#workingStatus').textContent();
    check(/ of \d+\.\d MB/u.test(modelLine ?? ''), 'model download: the total is said before the first byte', modelLine);
    await capture(studio, 'studio-model', 390, 844);
    releaseFirstPiece();

    await studio.setViewportSize({ width: 1280, height: 800 });
    await studio
      .locator('#workingStatus', { hasText: /Working…|Removing the vocal/u })
      .waitFor({ timeout: 120_000 });
    ax = await capture(studio, 'studio-working', 1280, 800);
    check(axHas(ax, 'progressbar', 'Getting the song ready'), 'working: the progress bar is exposed', ax.filter((node) => node.role === 'progressbar').map((node) => node.name));
    await capture(studio, 'studio-working', 390, 844);

    await studio.setViewportSize({ width: 1280, height: 800 });
    await studio.waitForSelector('#mixer:not([hidden])', { timeout: 180_000 });
    await studio.waitForTimeout(800);
    ax = await capture(studio, 'studio-ready', 1280, 800);
    check(axHas(ax, 'button', 'Play the mix'), 'ready: the transport is exposed', ax.filter((node) => node.role === 'button').map((node) => node.name));
    check(axHas(ax, 'button', 'Save audio'), 'ready: the panel save action is exposed', ax.filter((node) => node.role === 'button').map((node) => node.name));
    check(axHas(ax, 'switch', 'Play the original track'), 'ready: the original-track switch is exposed', ax.filter((node) => node.role === 'switch').map((node) => node.name));
    for (const name of ['Vocals level', 'Drums level', 'Bass level', 'Other level']) {
      check(axHas(ax, 'slider', name), `ready: ${name} is on screen with no fold`, ax.filter((node) => node.role === 'slider').map((node) => node.name));
    }
    check(!axHas(ax, 'button', 'Backing'), 'ready: Studio has no Backing fold', ax.filter((node) => node.role === 'button').map((node) => node.name));
    check(axHas(ax, 'region', 'Kara karaoke controls'), 'ready: the panel is a region', ax.filter((node) => node.role === 'region').map((node) => node.name));
    await contrastChecks(studio, 'studio ready');
    ax = await capture(studio, 'studio-ready', 390, 844);
    await photographBothThemes(studio, 'studio-ready');
    await studioPanelThemeChecks(studio, 'studio-ready');

    // One real second of playback and one real export, so "ready" is not just
    // a set of visible ids.
    await studio.locator('#play').click();
    await studio.waitForTimeout(1200);
    const playing = /** @type {{ elapsed: string, label: string }} */ (
      await studio.evaluate(`(() => ({
        elapsed: document.querySelector('#elapsed')?.textContent ?? '',
        label: document.querySelector('#play')?.getAttribute('aria-label') ?? '',
      }))()`)
    );
    check(playing.elapsed !== '0:00', 'ready: the clock moved while playing', playing);
    check(playing.label === 'Pause the mix', 'ready: the transport says it is playing', playing.label);
    await studio.locator('#play').click();

    const download = studio.waitForEvent('download', { timeout: 120_000 });
    await studio.evaluate('window.__karaStudio.download()');
    const exported = await download;
    const exportedPath = await exported.path();
    check(
      exported.suggestedFilename().endsWith('.wav'),
      'ready: the export is a WAV',
      exported.suggestedFilename(),
    );
    check(
      exportedPath !== null && statSync(exportedPath).size > 1000,
      'ready: the export has audio in it',
      exportedPath === null ? 'no path' : statSync(exportedPath).size,
    );

    await collectProblems(studio);
  } else {
    console.log('skipped: the real model download, working, ready and export states');
    await collectProblems(studio);
  }
  await studioContext.close();

  // A browser without WebGPU: the page says so before a file is chosen.
  const noGpuContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    hasTouch: true,
  });
  await noGpuContext.addInitScript({ content: INIT + GPU_ABSENT });
  const noGpu = await openPage(noGpuContext, 'studio no GPU');
  await noGpu.goto(`${origin}/`, { waitUntil: 'networkidle' });
  await noGpu
    .locator('#notice', { hasText: 'no WebGPU' })
    .waitFor({ timeout: 15_000 });
  const notice = await noGpu.locator('#notice').textContent();
  check(
    notice ===
      'This browser has no WebGPU, so separating takes several minutes instead of one or two. Chrome 116+ on a desktop is faster.',
    'no GPU: the notice gives the cost in plain words',
    notice,
  );
  ax = await capture(noGpu, 'studio-no-gpu', 1280, 800);
  check(axText(ax, 'no WebGPU'), 'no GPU: the notice is in the accessibility tree', ax.filter((node) => node.role === 'status').map((node) => node.name));
  await capture(noGpu, 'studio-no-gpu', 390, 844);
  await contrastChecks(noGpu, 'studio no GPU');
  await photographBothThemes(noGpu, 'studio-no-gpu');
  await collectProblems(noGpu);
  await noGpuContext.close();

  // A file the browser cannot decode. The model is stubbed out of the way, so
  // this is the decode path, not a missing-weights accident.
  const errorContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    hasTouch: true,
  });
  await errorContext.addInitScript({ content: INIT + GPU_PRESENT });
  const errorPage = await openPage(errorContext, 'studio error');
  await errorPage.route('**/weights/htdemucs-web/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('htdemucs_split_manifest.json')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ pieces: [] }) });
      return;
    }
    if (url.endsWith('sizes.json')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.fulfill({ status: 404, body: '' });
  });
  await errorPage.goto(`${origin}/`, { waitUntil: 'networkidle' });
  await errorPage.locator('#file').setInputFiles({
    name: 'broken.mp3',
    mimeType: 'audio/mpeg',
    buffer: Buffer.from('this is not audio'),
  });
  await errorPage.locator('#status[data-kind="error"]').waitFor({ timeout: 60_000 });
  const failure = /** @type {{ text: string, role: string, actions: string, drop: string }} */ (
    await errorPage.evaluate(`(() => ({
      text: document.querySelector('#status')?.textContent ?? '',
      role: document.querySelector('#status')?.getAttribute('role') ?? '',
      actions: getComputedStyle(document.querySelector('.error-actions')).display,
      drop: getComputedStyle(document.querySelector('#drop')).display,
    }))()`)
  );
  check(failure.role === 'alert', 'error: the reason is an alert', failure);
  check(failure.actions === 'flex', 'error: there is a way to pick another file', failure);
  check(failure.drop === 'none', 'error: the old drop zone does not compete with the alert', failure);
  ax = await capture(errorPage, 'studio-error', 1280, 800);
  check(ax.some((node) => node.role === 'alert'), 'error: the reason is exposed as an alert', ax.filter((node) => node.role === 'alert'));
  check(axText(ax, failure.text.slice(0, 24)), 'error: the alert text is in the accessibility tree', ax.filter((node) => node.role === 'alert').map((node) => node.name));
  await capture(errorPage, 'studio-error', 390, 844);
  await contrastChecks(errorPage, 'studio error');
  await photographBothThemes(errorPage, 'studio-error');
  await collectProblems(errorPage);
  await errorContext.close();

  // The install guide.
  const installContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    hasTouch: true,
  });
  await installContext.addInitScript({ content: INIT });
  const install = await openPage(installContext, 'install');
  await install.goto(`${origin}/extension/`, { waitUntil: 'networkidle' });
  await settle(install);
  ax = await capture(install, 'install', 1280, 800);
  check(axHas(ax, 'heading', 'Get the Kara extension'), 'install: the h1 is exposed', ax.find((node) => node.role === 'heading'));
  check(axHas(ax, 'link', 'Download the extension'), 'install: the download is a link', ax.filter((node) => node.role === 'link').map((node) => node.name));
  await ctaChecks(install, 'install');
  await contrastChecks(install, 'install');
  const requirements = /** @type {{ exists: boolean, text: string }} */ (
    await install.evaluate(`(() => ({
      exists: document.querySelector('#requirements') !== null,
      text: document.querySelector('#requirements')?.textContent ?? '',
    }))()`)
  );
  check(requirements.exists, 'install: the requirements anchor exists for the panel link', requirements.exists);
  check(requirements.text.includes('WebGPU'), 'install: the requirements say WebGPU', requirements.text.slice(0, 60));
  ax = await capture(install, 'install', 390, 844);
  await ctaChecks(install, 'install');
  await focusRingCheck(install, 'install');
  await photographBothThemes(install, 'install', { cta: true });
  await collectProblems(install);
  await installContext.close();

  // The toggle itself, on both pages, against both system settings.
  for (const scheme of /** @type {const} */ (['dark', 'light'])) {
    const other = scheme === 'dark' ? 'light' : 'dark';
    for (const [route, name] of /** @type {const} */ ([
      ['/', 'studio'],
      ['/extension/', 'install'],
    ])) {
      const what = `${name}, system ${scheme}`;
      /** @param {'light' | 'dark'} emulated @param {string | null} saved */
      const themedContext = async (emulated, saved) => {
        const made = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          hasTouch: true,
          colorScheme: emulated,
          storageState: {
            cookies: [],
            origins: saved === null ? [] : [{ origin, localStorage: [{ name: THEME_KEY, value: saved }] }],
          },
        });
        await made.addInitScript({ content: INIT + GPU_PRESENT + RECORD_CLASS_CHANGES });
        return made;
      };

      const context = await themedContext(scheme, null);
      const page = await openPage(context, what);
      /** @type {{ status: number, type: string | undefined }[]} */
      const served = [];
      page.on('response', (response) => {
        if (response.url() === `${origin}/theme-init.js`) {
          served.push({ status: response.status(), type: response.headers()['content-type'] });
        }
      });
      await page.goto(`${origin}${route}`, { waitUntil: 'networkidle' });
      await themeToggle(page).waitFor();
      check(
        served.length === 1 && served[0]?.status === 200 && /javascript/u.test(served[0]?.type ?? ''),
        `${what}: theme-init.js is served once, as JavaScript`,
        served,
      );

      let seen = await expectTheme(page, scheme, `${what}, nothing saved`);
      check(seen.className === '' && seen.stored === null, `${what}: no class and nothing saved yet`, seen);
      const box = await themeToggle(page).boundingBox();
      check(box !== null && box.width >= 44 && box.height >= 44, `${what}: the toggle is a 44 px target`, box);
      const inNav = await page.evaluate(`document.querySelector('nav')?.contains(document.querySelector('button[aria-label^="Switch to"]')) ?? false`);
      check(inNav === true, `${what}: the toggle is in the nav`, inNav);

      await themeToggle(page).click();
      await waitForTheme(page, other, `${what}, click`);
      seen = await expectTheme(page, other, `${what}, after a click`);
      check(seen.className === other && seen.stored === other, `${what}: the click set and saved ${other}`, seen);

      await page.reload({ waitUntil: 'networkidle' });
      await themeToggle(page).waitFor();
      seen = await expectTheme(page, other, `${what}, reloaded`);
      check(seen.className === other, `${what}: the saved ${other} beats the system after a reload`, seen.className);

      await themeToggle(page).focus();
      await page.keyboard.press('Enter');
      await waitForTheme(page, scheme, `${what}, Enter`);
      seen = await expectTheme(page, scheme, `${what}, after Enter`);
      check(seen.className === scheme && seen.stored === scheme, `${what}: Enter set and saved ${scheme}`, seen);
      await page.keyboard.press('Space');
      await waitForTheme(page, other, `${what}, Space`);
      seen = await expectTheme(page, other, `${what}, after Space`);
      check(seen.className === other && seen.stored === other, `${what}: Space set and saved ${other}`, seen);
      const focused = await page.evaluate(`document.activeElement?.getAttribute('aria-label') ?? null`);
      check(focused === `Switch to ${scheme} mode`, `${what}: focus stays on the toggle`, focused);
      await collectProblems(page);
      await context.close();

      // A saved choice against the system: it wins, and it was applied before
      // the body existed, so before anything could paint.
      const forced = await themedContext(scheme, other);
      const forcedPage = await openPage(forced, `${what}, saved ${other}`);
      await forcedPage.goto(`${origin}${route}`, { waitUntil: 'networkidle' });
      await themeToggle(forcedPage).waitFor();
      seen = await expectTheme(forcedPage, other, `${what}, saved ${other}`);
      check(seen.className === other, `${what}, saved ${other}: the saved choice wins`, seen.className);
      const changes = /** @type {{ className: string, bodyExists: boolean, at: number }[]} */ (
        await forcedPage.evaluate('window.__classChanges')
      );
      const paint = /** @type {number | null} */ (
        await forcedPage.evaluate(`performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null`)
      );
      check(
        changes.length >= 1 && changes[0]?.className === other && changes[0]?.bodyExists === false,
        `${what}, saved ${other}: the class is set before the body exists`,
        changes,
      );
      check(
        paint === null || (changes[0]?.at ?? Infinity) < paint,
        `${what}, saved ${other}: the class is set before first paint`,
        `class at ${String(changes[0]?.at)} ms, paint at ${String(paint)} ms`,
      );
      await collectProblems(forcedPage);
      await forced.close();

      const bad = await themedContext(scheme, 'purple');
      const badPage = await openPage(bad, `${what}, saved nonsense`);
      await badPage.goto(`${origin}${route}`, { waitUntil: 'networkidle' });
      await themeToggle(badPage).waitFor();
      seen = await expectTheme(badPage, scheme, `${what}, saved nonsense`);
      check(seen.className === '', `${what}: a saved nonsense value is ignored`, seen.className);
      await collectProblems(badPage);
      await bad.close();
    }
  }

  check(allProblems.length === 0, 'the whole run is quiet', allProblems);
  console.log(`test-web-visual: ok, screenshots and AX snapshots in ${relative(repoRoot, shotDir)}`);
} finally {
  await browser.close();
  await new Promise((resolve) => {
    server.httpServer.close(resolve);
  });
}
