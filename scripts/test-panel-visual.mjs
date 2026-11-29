#!/usr/bin/env node
// The panel, measured in a real browser.
//
// It builds a harness with the same Tailwind compile and the same two
// shadow-root fixes the content build uses, serves it on loopback for one run,
// and checks the things the pipeline exists to guarantee: pixel sizes under a
// 10px root, the Tailwind custom properties, the tokens, the accessibility
// tree of every state, the keyboard staying inside the panel, the targets, the
// CSP and the network. Every state is also photographed and measured in both
// themes, light and dark, and the live panel is shown following a change to
// the stored choice and to the system scheme without a remount.
//
//   node scripts/test-panel-visual.mjs             # assert and screenshot
//   node scripts/test-panel-visual.mjs --baseline  # also save the reference
//
// Screenshots and AX snapshots go to the gitignored `test-results/`. The
// screenshot comparison is only run when a `--baseline` run has already left
// its images there; a machine without a baseline still runs every other
// assertion.
//
// This is deliberately not part of `pnpm run verify`: it needs the Playwright
// browser download and a few seconds of real Chromium, and `verify` is the
// fast, offline gate for the rest of the repository.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const extension = join(repoRoot, 'apps/extension');
// Outside the repository: a generated bundle is not reviewed source, and it
// has no business in a lint or typecheck pass.
const harnessDir = join(tmpdir(), 'kara-panel-harness');
const baseline = process.argv.includes('--baseline');
const shotDir = join(repoRoot, baseline ? 'test-results/panel-baseline' : 'test-results/panel-latest');
const referenceDir = join(repoRoot, 'test-results/panel-baseline');

const requireFromExtension = createRequire(join(extension, 'package.json'));
const viteBin = join(dirname(requireFromExtension.resolve('vite/package.json')), 'bin/vite.js');

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`test-panel-visual: ${message}`);
  process.exit(1);
}

/** @param {boolean} ok @param {string} what @param {unknown} detail */
function check(ok, what, detail) {
  if (!ok) {
    fail(`${what} (measured ${String(detail)})`);
  }
  console.log(`  ok  ${what}: ${String(detail)}`);
}

/** A hex colour from the theme as the rgb string computed styles return. */
/** @param {string} hex */
function computedColour(hex) {
  const value = hex.replace('#', '');
  const n = Number.parseInt(value, 16);
  return `rgb(${String((n >> 16) & 255)}, ${String((n >> 8) & 255)}, ${String(n & 255)})`;
}

/** @param {string | Buffer} value */
function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

// The build goes through the harness config, not the extension config: it
// needs the content target's Tailwind plugin and nothing else from the build.
const build = spawnSync(
  process.execPath,
  [viteBin, 'build', '--config', join(extension, 'test/vite.harness.config.ts')],
  { cwd: extension, stdio: 'inherit', env: process.env },
);
if (build.status !== 0) {
  fail('the harness build failed');
}

const TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
]);

/**
 * @param {IncomingMessage} request
 * @param {ServerResponse} response
 */
async function serve(request, response) {
  const pathname = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/');
  // Chrome asks for this on any page. A 204 is not a failed request and does
  // not pollute the console with a 404.
  if (pathname === '/favicon.ico') {
    response.statusCode = 204;
    response.end();
    return;
  }
  const relative = normalize(pathname).replace(/^[/\\]+/u, '');
  const file = join(harnessDir, relative);
  if (!file.startsWith(`${harnessDir}${sep}`)) {
    response.statusCode = 403;
    response.end();
    return;
  }
  try {
    const body = await readFile(file);
    response.setHeader('content-type', TYPES.get(extname(file)) ?? 'application/octet-stream');
    response.end(body);
  } catch {
    response.statusCode = 404;
    response.end();
  }
}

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

await mkdir(shotDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1280, height: 1000 },
  // The panel's transitions are not what this run measures, and disabling
  // them makes the screenshots reproducible.
  reducedMotion: 'reduce',
});
await context.addInitScript({
  content: `
    window.__pageKeydowns = 0;
    window.__pageWheels = 0;
    document.addEventListener('keydown', () => { window.__pageKeydowns += 1; });
    document.addEventListener('wheel', () => { window.__pageWheels += 1; }, { passive: true });
    window.addEventListener('wheel', () => { window.__pageWheels += 1; }, { passive: true });
    window.addEventListener('keydown', () => { window.__pageKeydowns += 1; });
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations.push({ directive: event.violatedDirective, uri: event.blockedURI });
    });
  `,
});

const STATES = [
  'off',
  'preparing',
  'live-separating',
  'live',
  'paused',
  'error',
  'unsupported',
  'needs-access',
  'helper-problem',
  'no-audio',
  'file',
];
const PLAYERS = ['640x360', '854x480', '693x390'];
// The plan's three plus the windowed and small-theater sizes below them. Every
// state is mounted at all five, for the clip audits.
const FIT_PLAYERS = ['854x480', '693x390', '640x360', '560x315', '480x270'];
const LIVE_STATES = new Set(['live-separating', 'live', 'paused']);
// The press and guide states live on a taller stage: their whole point is the
// row below the fold of a short player, and a screenshot of a scrolled-away
// row is not evidence.
const MIX_STATES = [
  'mix-guide-on',
  'mix-guide-off',
  'mix-drums-solo',
  'mix-bass-other',
  'mix-original',
];
const MIX_PLAYER = '854x720';
// The switch at the top of the panel: on plays the song as released.
const ORIGINAL_TRACK = 'Play the original track';

const page = await context.newPage();
/** @type {string[]} */
const consoleErrors = [];
/** @type {string[]} */
const pageErrors = [];
/** @type {string[]} */
const foreignRequests = [];
/** @type {string[]} */
const failedRequests = [];
page.on('console', (message) => {
  if (message.type() === 'error') {
    consoleErrors.push(message.text());
  }
});
page.on('pageerror', (error) => {
  pageErrors.push(error.message);
});
page.on('request', (request) => {
  if (!request.url().startsWith(origin)) {
    foreignRequests.push(request.url());
  }
});
page.on('requestfailed', (request) => {
  failedRequests.push(`${request.url()} ${request.failure()?.errorText ?? ''}`);
});

/**
 * Everything the test needs from the DevTools protocol. A closed shadow root
 * cannot be reached from page JS, but the protocol's flattened tree can.
 * @param {import('playwright').Page} target
 */
async function attach(target) {
  const client = await target.context().newCDPSession(target);

  /** @returns {Promise<any>} */
  async function tree() {
    return (await client.send('DOM.getDocument', { depth: -1, pierce: true })).root;
  }

  /** @param {any} node @param {string} name @returns {string | null} */
  const attribute = (node, name) => {
    const attributes = Array.isArray(node.attributes) ? node.attributes : [];
    for (let index = 0; index < attributes.length; index += 2) {
      if (attributes[index] === name) {
        return attributes[index + 1] ?? null;
      }
    }
    return null;
  };

  /** @param {any} node @param {(value: any) => boolean} predicate @returns {any} */
  const find = (node, predicate) => {
    if (node === null || node === undefined) {
      return null;
    }
    if (predicate(node)) {
      return node;
    }
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
      const found = find(child, predicate);
      if (found !== null) {
        return found;
      }
    }
    return null;
  };

  /** @param {any} node @param {(value: any) => boolean} predicate @param {any[]} [out] */
  const findAll = (node, predicate, out = []) => {
    if (node === null || node === undefined) {
      return out;
    }
    if (predicate(node)) {
      out.push(node);
    }
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
      findAll(child, predicate, out);
    }
    return out;
  };

  /** @param {any} node @param {string} declaration @returns {Promise<any>} */
  const callOn = async (node, declaration) => {
    const resolved = /** @type {any} */ (await client.send('DOM.resolveNode', { nodeId: node.nodeId }));
    return client.send('Runtime.callFunctionOn', {
      objectId: resolved.object.objectId,
      functionDeclaration: declaration,
      returnByValue: true,
    });
  };

  /** @param {any} node @param {string} declaration @returns {Promise<any>} */
  const valueOn = async (node, declaration) => {
    const result = await callOn(node, declaration);
    return result.result?.value;
  };

  /** @param {any} root @returns {Set<number>} */
  const backendIds = (root) => {
    const ids = new Set();
    /** @param {any} node */
    const walk = (node) => {
      if (node === null || node === undefined) {
        return;
      }
      if (typeof node.backendNodeId === 'number') {
        ids.add(node.backendNodeId);
      }
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
        walk(child);
      }
    };
    walk(root);
    return ids;
  };

  /** @returns {Promise<any[]>} */
  async function axTree() {
    return (await client.send('Accessibility.getFullAXTree')).nodes;
  }

  return { target, client, tree, find, findAll, callOn, valueOn, attribute, backendIds, axTree };
}

/** @param {any[]} nodes @param {number[]} ids */
function axIn(nodes, ids) {
  const wanted = new Set(ids);
  return nodes.filter((node) => node.ignored !== true && wanted.has(node.backendDOMNodeId));
}

/** @param {any} node */
const axRole = (node) => node.role?.value ?? '';
/** @param {any} node */
const axName = (node) => node.name?.value ?? '';
/** @param {any} node @param {string} name */
const axProperty = (node, name) =>
  /** @type {any[]} */ (node.properties ?? []).find((property) => property.name === name)?.value
    ?.value;
/** @param {any} node @returns {any} The current value, however Chrome exposes it. */
const axValue = (node) => node.value?.value ?? axProperty(node, 'valuenow');
/** @param {any} node @returns {string} The accessible description, if any. */
const axDescription = (node) => node.description?.value ?? '';

/** @param {any[]} nodes @param {string} role @param {string} name */
const axFind = (nodes, role, name) =>
  nodes.find((node) => axRole(node) === role && axName(node) === name) ?? null;

/** @param {any[]} nodes @param {string} name */
const axHasText = (nodes, name) => nodes.some((node) => axName(node) === name);

/**
 * Open a disclosure inside a named panel. The panel root is closed, so the
 * click goes through the protocol's node handle.
 * @param {Awaited<ReturnType<typeof attach>>} cdp
 * @param {string} state
 * @param {string} player
 * @param {string} prefix
 */
async function openDisclosure(cdp, state, player, prefix) {
  const root = await cdp.tree();
  const host = cdp.find(
    root,
    (node) =>
      cdp.attribute(node, 'data-harness-state') === state &&
      cdp.attribute(node, 'data-harness-player') === player,
  );
  if (host === null) {
    fail(`no ${state} ${player} panel`);
  }
  const toggle = cdp.find(
    host,
    (node) =>
      node.nodeName === 'BUTTON' &&
      (cdp.attribute(node, 'aria-controls') ?? '').startsWith(`kara-${prefix}-`),
  );
  if (toggle === null) {
    fail(`no ${prefix} disclosure in ${state} ${player}`);
  }
  await cdp.callOn(toggle, 'function () { this.click(); }');
}

/**
 * Scroll the panel's middle band to the bottom, for the expanded Advanced
 * screenshot and the short-player header check. The header and the footer are
 * outside it and must not move.
 * @param {Awaited<ReturnType<typeof attach>>} cdp
 * @param {string} state
 * @param {string} player
 * @param {number | null} [top]
 */
async function scrollPanel(cdp, state, player, top = null) {
  const root = await cdp.tree();
  const host = cdp.find(
    root,
    (node) =>
      cdp.attribute(node, 'data-harness-state') === state &&
      cdp.attribute(node, 'data-harness-player') === player,
  );
  if (host === null) {
    fail(`no ${state} ${player} panel to scroll`);
  }
  const middle = cdp.find(
    host,
    (node) => (cdp.attribute(node, 'class') ?? '').split(' ').includes('panel-middle'),
  );
  if (middle === null) {
    fail(`no ${state} ${player} panel middle to scroll`);
  }
  const scrolled = await cdp.valueOn(
    middle,
    top === null
      ? 'function () { this.scrollTop = this.scrollHeight; return this.scrollTop; }'
      : `function () { this.scrollTop = ${String(top)}; return this.scrollTop; }`,
  );
  return Number(scrolled);
}

/**
 * Measure one element inside a named panel.
 * @param {Awaited<ReturnType<typeof attach>>} cdp
 * @param {string} state
 * @param {string} player
 * @param {(node: any) => boolean} predicate
 */
async function measureIn(cdp, state, player, predicate) {
  const root = await cdp.tree();
  const host = cdp.find(
    root,
    (node) =>
      cdp.attribute(node, 'data-harness-state') === state &&
      cdp.attribute(node, 'data-harness-player') === player,
  );
  if (host === null) {
    fail(`no ${state} ${player} panel`);
  }
  const element = cdp.find(host, predicate);
  if (element === null) {
    fail(`no measured element in ${state} ${player}`);
  }
  const box = await cdp.valueOn(element, 'function () { const r = this.getBoundingClientRect(); return { w: r.width, h: r.height }; }');
  return { w: Number(box.w), h: Number(box.h) };
}

/**
 * One element's rectangle inside a named panel, in page pixels, so two
 * elements can be compared without leaving the closed root.
 * @param {Awaited<ReturnType<typeof attach>>} cdp
 * @param {string} state
 * @param {string} player
 * @param {(node: any) => boolean} predicate
 */
async function rectIn(cdp, state, player, predicate) {
  const root = await cdp.tree();
  const host = cdp.find(
    root,
    (node) =>
      cdp.attribute(node, 'data-harness-state') === state &&
      cdp.attribute(node, 'data-harness-player') === player,
  );
  if (host === null) {
    fail(`no ${state} ${player} panel`);
  }
  const element = cdp.find(host, predicate);
  if (element === null) {
    fail(`no measured element in ${state} ${player}`);
  }
  const box = await cdp.valueOn(
    element,
    'function () { const r = this.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }',
  );
  return {
    left: Number(box.left),
    top: Number(box.top),
    right: Number(box.right),
    bottom: Number(box.bottom),
    width: Number(box.width),
    height: Number(box.height),
  };
}

/**
 * Where the short-player mixer's parts sit, in one read.
 * @param {Awaited<ReturnType<typeof attach>>} cdp
 * @param {string} state
 * @param {string} player
 */
async function mixerGeometry(cdp, state, player) {
  const root = await cdp.tree();
  const host = cdp.find(
    root,
    (node) =>
      cdp.attribute(node, 'data-harness-state') === state &&
      cdp.attribute(node, 'data-harness-player') === player,
  );
  if (host === null) {
    fail(`no ${state} ${player} panel for the mixer geometry`);
  }
  const panel = cdp.find(host, (node) => (cdp.attribute(node, 'class') ?? '').split(' ').includes('panel'));
  if (panel === null) {
    fail(`no ${state} ${player} panel element`);
  }
  return await cdp.valueOn(
    panel,
    `function () {
      const box = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
      const middle = this.querySelector('.panel-middle');
      const vocal = this.querySelector('[role="switch"]');
      const byLabel = (label) => this.querySelector('[aria-label="' + label + '"]');
      return {
        panel: box(this),
        middle: box(middle),
        middleScrolls: middle.scrollHeight > middle.clientHeight + 1,
        vocal: box(vocal),
        vocalInMiddle: middle.contains(vocal),
        stop: box(byLabel('Stop')),
        key: box(byLabel('Raise the key by one semitone')),
        save: box(byLabel('Save audio')),
        reset: box(this.querySelector('[title="Every level back to its default, nothing muted or soloed"]')),
        knobs: box(this.querySelector('.stems')),
        knobsInMiddle: middle.contains(this.querySelector('.stems')),
      };
    }`,
  );
}

/**
 * The knob row of one panel: each column's knob, name and M and S boxes, in
 * the order they are drawn.
 * @param {Awaited<ReturnType<typeof attach>>} cdp
 * @param {string} state
 * @param {string} player
 */
async function knobLayout(cdp, state, player) {
  const root = await cdp.tree();
  const host = cdp.find(
    root,
    (node) =>
      cdp.attribute(node, 'data-harness-state') === state &&
      cdp.attribute(node, 'data-harness-player') === player,
  );
  if (host === null) {
    fail(`no ${state} ${player} panel for the knob layout`);
  }
  const stems = cdp.find(host, (node) => (cdp.attribute(node, 'class') ?? '').split(' ').includes('stems'));
  if (stems === null) {
    fail(`no knob row in ${state} ${player}`);
  }
  return await cdp.valueOn(
    stems,
    `function () {
      const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
      const columns = [...this.querySelectorAll(':scope > .stem-row')].filter((el) => el.getClientRects().length > 0).map((column) => {
        const knob = column.querySelector('[role="slider"]');
        const name = knob.nextElementSibling;
        const [mute, solo] = column.querySelectorAll('.panel-toggle');
        return { label: name.textContent, knob: box(knob), name: box(name), mute: box(mute), solo: box(solo) };
      });
      return { names: columns.map((column) => column.label), columns };
    }`,
  );
}

/**
 * Everything a clip audit needs, read from inside one panel in a single call.
 *
 * Every control and row is checked against every ancestor that clips its
 * overflow, up through the closed root, the host and the player stage. A box
 * that straddles a clip edge is a half-hidden row. A box wholly outside a clip
 * that does not scroll is a hidden control. A box wholly outside a scroller is
 * a row that is scrolled away, which is not a clipped row.
 * @param {Awaited<ReturnType<typeof attach>>} cdp
 * @param {string} state
 * @param {string} player
 */
async function auditPanel(cdp, state, player) {
  const root = await cdp.tree();
  const host = cdp.find(
    root,
    (node) =>
      cdp.attribute(node, 'data-harness-state') === state &&
      cdp.attribute(node, 'data-harness-player') === player,
  );
  if (host === null) {
    fail(`no ${state} ${player} panel to audit`);
  }
  const panel = cdp.find(host, (node) => (cdp.attribute(node, 'class') ?? '').split(' ').includes('panel'));
  if (panel === null) {
    fail(`no ${state} ${player} panel element to audit`);
  }
  return await cdp.valueOn(
    panel,
    `function () {
      const TOL = 0.51;
      const panel = this;
      const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
      const shown = (el) => el.getClientRects().length > 0;
      const parentOf = (el) => el.parentElement || (el.getRootNode() && el.getRootNode().host) || null;
      const clips = (el) => { const s = getComputedStyle(el); return s.overflowX !== 'visible' || s.overflowY !== 'visible'; };
      const scrolls = (el) => {
        const s = getComputedStyle(el);
        const y = s.overflowY === 'auto' || s.overflowY === 'scroll';
        const x = s.overflowX === 'auto' || s.overflowX === 'scroll';
        return (y && el.scrollHeight > el.clientHeight + 1) || (x && el.scrollWidth > el.clientWidth + 1);
      };
      const name = (el) => (el.getAttribute('aria-label') || el.getAttribute('title') || el.className || el.tagName).toString().slice(0, 60);
      const violations = [];
      const audited = [...panel.querySelectorAll('button, input, a[href], [role="switch"], [role="slider"], [role="progressbar"], .stem-row, .key-row, .panel-footer, .panel-header, .tail')].filter(shown);
      audited.push(panel);
      for (const el of audited) {
        const box = rect(el);
        for (let up = parentOf(el); up !== null; up = parentOf(up)) {
          if (up.nodeType !== 1 || !clips(up)) { continue; }
          const r = up.getBoundingClientRect();
          const clip = { left: r.left + up.clientLeft, top: r.top + up.clientTop, right: r.left + up.clientLeft + up.clientWidth, bottom: r.top + up.clientTop + up.clientHeight };
          const inside = box.left >= clip.left - TOL && box.right <= clip.right + TOL && box.top >= clip.top - TOL && box.bottom <= clip.bottom + TOL;
          const outside = box.right <= clip.left + TOL || box.left >= clip.right - TOL || box.bottom <= clip.top + TOL || box.top >= clip.bottom - TOL;
          if (inside) { continue; }
          // Scrolled wholly out of view is not clipped, and what is not in view
          // has nothing further out to be cut by.
          if (outside && scrolls(up)) { break; }
          violations.push({ el: name(el), clipper: name(up), box, clip, kind: outside ? 'hidden' : 'cut' });
        }
      }
      const middle = panel.querySelector('.panel-middle');
      const vocal = panel.querySelector('[role="switch"]');
      const guide = panel.querySelector('.stems .stem-row');
      const stop = panel.querySelector('[aria-label="Stop"]');
      const tail = panel.querySelector('.tail');
      const tailText = panel.querySelector('.tail-text');
      const player = (() => { let el = panel; while (el && !(el.classList && el.classList.contains('stage'))) { el = parentOf(el); } return el; })();
      const stage = player ? rect(player) : null;
      const inPanel = (el) => { if (!el || !shown(el)) { return false; } const b = rect(el); const p = rect(panel); return b.top >= p.top - TOL && b.bottom <= p.bottom + TOL && b.left >= p.left - TOL && b.right <= p.right + TOL; };
      const middleBox = middle && shown(middle) ? rect(middle) : null;
      const scrollers = [...panel.querySelectorAll('.panel-middle')].filter((el) => shown(el) && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY)).map(name);
      return {
        violations,
        panel: rect(panel),
        stage,
        vocalVisible: inPanel(vocal),
        guideVisible: inPanel(guide),
        stopVisible: inPanel(stop),
        tailShown: tail ? shown(tail) : false,
        tailTextShown: tailText ? shown(tailText) : false,
        scrollers,
        middleShown: middleBox !== null,
        fit: panel.dataset.fit || '',
        knobs: [...panel.querySelectorAll('.stems [role="slider"]')].filter(shown).map(inPanel),
        toggles: [...panel.querySelectorAll('.stems .panel-toggle')].filter(shown).map(inPanel),
        knobsInMiddle: !!(middle && panel.querySelector('.stems') && middle.contains(panel.querySelector('.stems'))),
        backingToggles: [...panel.querySelectorAll('[aria-controls^="kara-backing-"]')].length,
        guideInMiddle: !!(middle && guide && middle.contains(guide)),
        vocalInMiddle: !!(middle && vocal && middle.contains(vocal)),
      };
    }`,
  );
}

/**
 * One computed style from an element inside a named panel.
 * @param {Awaited<ReturnType<typeof attach>>} cdp
 * @param {string} state
 * @param {string} player
 * @param {(node: any) => boolean} predicate
 * @param {string} property
 */
async function styleIn(cdp, state, player, predicate, property) {
  const root = await cdp.tree();
  const host = cdp.find(
    root,
    (node) =>
      cdp.attribute(node, 'data-harness-state') === state &&
      cdp.attribute(node, 'data-harness-player') === player,
  );
  if (host === null) {
    fail(`no ${state} ${player} panel`);
  }
  const element = cdp.find(host, predicate);
  if (element === null) {
    fail(`no styled element in ${state} ${player}`);
  }
  return cdp.valueOn(
    element,
    `function () { return getComputedStyle(this).getPropertyValue('${property}'); }`,
  );
}

/**
 * A knob's opacity, its dial's and its readout, so a test can tell the faded
 * dial from the "off" word that must stay readable.
 * @param {Awaited<ReturnType<typeof attach>>} cdp
 * @param {string} state
 * @param {string} player
 * @param {string} name
 */
async function dialOpacity(cdp, state, player, name) {
  const root = await cdp.tree();
  const host = cdp.find(
    root,
    (node) =>
      cdp.attribute(node, 'data-harness-state') === state &&
      cdp.attribute(node, 'data-harness-player') === player,
  );
  const knob = host === null ? null : cdp.find(host, (node) => cdp.attribute(node, 'aria-label') === name);
  if (knob === null) {
    fail(`no ${name} knob in ${state} ${player}`);
  }
  const seen = /** @type {{ knob: string; dial: string; text: string }} */ (
    await cdp.valueOn(
      knob,
      'function () { return { knob: getComputedStyle(this).opacity, dial: getComputedStyle(this.querySelector("svg")).opacity, text: this.textContent }; }',
    )
  );
  return { knob: Number(seen.knob), dial: Number(seen.dial), text: seen.text };
}

/** @param {number} got @param {number} wanted @param {string} what */
function near(got, wanted, what) {
  check(Math.abs(got - wanted) < 0.01, what, `${String(got)}px`);
}

try {
  await page.goto(`${origin}/test/panel-harness.html`, { waitUntil: 'load' });
  await page.waitForFunction('window.__panelHarness && window.__panelHarness.ready === true');
  await page.evaluate('document.fonts.ready.then(() => true)');
  await page.mouse.move(1, 1);
  await page.waitForTimeout(500);

  const measured = /** @type {any} */ (await page.evaluate('window.__panelHarness.measure()'));

  console.log('measurements');
  check(measured.htmlFontSize === '10px', 'the page root is 10px', measured.htmlFontSize);
  near(measured.primary.height, 40, 'h-10 button is 40px');
  near(measured.icon.height, 36, 'size-9 icon button is 36px');
  check(
    typeof measured.ringShadow === 'string' &&
      measured.ringShadow !== 'none' &&
      measured.ringShadow !== '',
    'ring box-shadow resolves',
    measured.ringShadow,
  );
  check(measured.ringFocused === true, 'the ring element has focus', measured.ringFocused);
  check(
    typeof measured.shadowShadow === 'string' &&
      measured.shadowShadow !== 'none' &&
      measured.shadowShadow !== '',
    'shadow box-shadow resolves',
    measured.shadowShadow,
  );

  await page.mouse.move(
    measured.primary.x + measured.primary.width / 2,
    measured.primary.y + measured.primary.height / 2,
  );
  await page.mouse.down();
  await page.waitForTimeout(250);
  const pressedTranslate = await page.evaluate('window.__panelHarness.activeTranslate()');
  await page.mouse.up();
  check(
    typeof pressedTranslate === 'string' &&
      pressedTranslate !== 'none' &&
      pressedTranslate.includes('1px'),
    'active:translate-y-px produces a translate',
    pressedTranslate,
  );
  await page.mouse.move(1, 1);

  const expectedPrimary = computedColour(String(measured.primaryToken));
  check(measured.primaryToken === '#f1f1f2', 'the theme carries the Graphite primary', measured.primaryToken);
  check(
    measured.primaryBackground === expectedPrimary,
    'the primary button uses --primary',
    `${String(measured.primaryBackground)} = ${expectedPrimary}`,
  );
  near(measured.sliderHeight, 36, 'the slider has a 36px hit height');
  near(measured.progressHeight, 4, 'the progress bar is 4px');
  near(measured.toggleHeight, 36, 'the toggle is 36px');

  const cdp = await attach(page);

  // Screenshots before the interaction so the states are the ones a person
  // sees before opening anything, and so a visual difference can still be
  // looked at even when one of the later assertions fails.
  /** @type {Record<string, { w: number; h: number }>} */
  const panelBoxes = {};
  for (const state of STATES) {
    for (const player of PLAYERS) {
      const stage = page.locator(`.stage[data-state="${state}"][data-player="${player}"]`);
      const box = await measureIn(cdp, state, player, (node) =>
        (cdp.attribute(node, 'class') ?? '').split(' ').includes('panel'),
      );
      panelBoxes[`${state}-${player}`] = box;
      check(Math.abs(box.w - 288) < 0.01, `${state} ${player}: the panel is 288px wide`, `${String(box.w)}px`);
      await stage.screenshot({
        path: join(shotDir, `panel-${state}-${player}.png`),
        animations: 'disabled',
      });
    }
  }
  await writeFile(join(shotDir, 'panel-boxes.json'), `${JSON.stringify(panelBoxes, null, 2)}\n`);

  // No row cut at any size, in any state. Each of the five sizes is audited
  // for every state; the live state while the rest of the song separates (the
  // tail line showing) is the tallest. The whole desk is on screen at every
  // size: the switch, all four knobs and all eight M and S buttons.
  console.log('no clipped row');
  /** @type {Record<string, any>} */
  const fitTable = {};
  /**
   * @param {string} player
   * @param {any} a
   * @param {string} at
   */
  const assertWhole = (player, a, at) => {
    const playerHeight = Number(player.split('x')[1]);
    check(
      a.violations.length === 0,
      `${at}: no control or row is cut or hidden by an ancestor's overflow clip`,
      a.violations.length === 0 ? 'none' : JSON.stringify(a.violations[0]),
    );
    check(
      a.panel.height <= playerHeight - 24 + 0.01,
      `${at}: the panel is at most the player height minus 24px`,
      `${String(a.panel.height)}px of ${String(playerHeight)}px`,
    );
    check(
      a.stage !== null && a.panel.top >= a.stage.top - 0.01 && a.panel.bottom <= a.stage.bottom + 0.01,
      `${at}: the panel is wholly inside the player`,
      `${String(a.panel.top - a.stage.top)}px from the top, ${String(a.stage.bottom - a.panel.bottom)}px from the bottom`,
    );
  };
  for (const state of STATES) {
    for (const player of FIT_PLAYERS) {
      const a = await auditPanel(cdp, state, player);
      const at = `${state} ${player}`;
      assertWhole(player, a, at);
      check(a.scrollers.length === 0, `${at}: the Advanced drawer is closed, so there is no scroller`, a.scrollers.join(',') || 'none');
      if (LIVE_STATES.has(state)) {
        check(a.vocalVisible, `${at}: the original-track switch is fully visible`, a.vocalVisible);
        check(a.guideVisible, `${at}: the Vocals knob column is fully visible`, a.guideVisible);
        check(a.stopVisible, `${at}: Stop is fully visible`, a.stopVisible);
        check(a.vocalInMiddle === false && a.guideInMiddle === false && a.knobsInMiddle === false, `${at}: the switch and the knobs are not in a scroller`, 'pinned');
        check(a.knobs.length === 4 && a.knobs.every(Boolean), `${at}: all four knobs are fully visible`, JSON.stringify(a.knobs));
        check(a.toggles.length === 8 && a.toggles.every(Boolean), `${at}: all eight M and S buttons are fully visible`, JSON.stringify(a.toggles));
        check(a.backingToggles === 0, `${at}: there is no Backing fold`, a.backingToggles);
      }
      if (state === 'live-separating') {
        check(a.tailShown, `${at}: the tail line is showing`, a.tailShown);
        fitTable[player] = {
          panel: a.panel.height,
          knobs: a.knobs.filter(Boolean).length,
          toggles: a.toggles.filter(Boolean).length,
          fit: a.fit,
          tailText: a.tailTextShown,
        };
        await page.locator(`.stage[data-state="live-separating"][data-player="${player}"]`).screenshot({
          path: join(shotDir, `fit-live-separating-${player}.png`),
          animations: 'disabled',
        });
      }
    }
  }
  console.log('fit table (live while separating)');
  console.table(fitTable);
  await writeFile(join(shotDir, 'fit-table.json'), `${JSON.stringify(fitTable, null, 2)}\n`);

  /** @param {string} key @returns {{ w: number; h: number }} */
  const measuredPanel = (key) => {
    const box = panelBoxes[key];
    if (box === undefined) {
      fail(`no measured panel for ${key}`);
    }
    return box;
  };
  /** @param {string} player @returns {{ width: number; height: number }} */
  const playerSize = (player) => {
    const [width, height] = player.split('x').map(Number);
    if (width === undefined || height === undefined) {
      fail(`bad player size ${player}`);
    }
    return { width, height };
  };

  console.log('panel height and coverage');
  /** @type {Record<string, { player: string; live: number; covered: number }>} */
  const coverage = {};
  for (const player of PLAYERS) {
    const { width: playerWidth, height: playerHeight } = playerSize(player);
    const liveBox = measuredPanel(`live-${player}`);
    // The whole desk, all four stems, under the same soft cap the panel
    // keeps: 60% of the player, never less than 270px.
    check(
      liveBox.h <= Math.max(270, playerHeight * 0.6) + 0.01,
      `live ${player}: the panel is at most 60% of the player, or 270px`,
      `${String(liveBox.h)}px`,
    );
    for (const state of ['off', 'preparing', 'unsupported', 'error', 'needs-access', 'helper-problem', 'no-audio', 'file']) {
      const box = measuredPanel(`${state}-${player}`);
      check(
        box.h <= liveBox.h + 0.51,
        `${state} ${player}: no taller than the live panel`,
        `${String(box.h)}px vs ${String(liveBox.h)}px`,
      );
    }
    const covered = (liveBox.w * liveBox.h) / (playerWidth * playerHeight);
    check(
      covered < 0.35,
      `live ${player}: the panel covers under 35% of the player`,
      `${(covered * 100).toFixed(1)}%`,
    );
    coverage[player] = { player, live: liveBox.h, covered };
    console.log(`  coverage ${player}: ${String(liveBox.h)}px (${(covered * 100).toFixed(1)}%)`);
  }
  await writeFile(join(shotDir, 'coverage.json'), `${JSON.stringify(coverage, null, 2)}\n`);

  const livePanelBox = await rectIn(cdp, 'live', '854x480', (node) =>
    (cdp.attribute(node, 'class') ?? '').split(' ').includes('panel'),
  );
  const liveKeyBox = await rectIn(cdp, 'live', '854x480', (node) =>
    (cdp.attribute(node, 'class') ?? '').split(' ').includes('key-group'),
  );
  check(
    liveKeyBox.top >= livePanelBox.top && liveKeyBox.bottom <= livePanelBox.bottom,
    'the key row is fully visible in a 480px player',
    `${String(liveKeyBox.top)}-${String(liveKeyBox.bottom)} in ${String(livePanelBox.top)}-${String(livePanelBox.bottom)}`,
  );

  // The knob row: four columns left to right, each a knob, its name under it
  // and its M and S under that, side by side.
  console.log('knob row');
  for (const player of FIT_PLAYERS) {
    const layout = /** @type {any} */ (await knobLayout(cdp, 'live', player));
    const at = `live ${player}`;
    check(
      JSON.stringify(layout.names) === JSON.stringify(['Vocals', 'Drums', 'Bass', 'Other']),
      `${at}: the knobs run Vocals, Drums, Bass, Other`,
      layout.names.join(', '),
    );
    check(
      layout.columns.every((/** @type {any} */ c, /** @type {number} */ i, /** @type {any[]} */ all) => i === 0 || c.knob.left >= all[i - 1].knob.right),
      `${at}: the knobs are left to right in one row`,
      layout.columns.map((/** @type {any} */ c) => Math.round(c.knob.left)).join(', '),
    );
    check(
      layout.columns.every((/** @type {any} */ c) => Math.abs(c.knob.top - layout.columns[0].knob.top) < 0.51),
      `${at}: the knobs share one line`,
      layout.columns.map((/** @type {any} */ c) => Math.round(c.knob.top)).join(', '),
    );
    for (const column of layout.columns) {
      check(
        column.name.top >= column.knob.bottom - 0.51 && column.mute.top >= column.name.bottom - 0.51,
        `${at} ${String(column.label)}: the name is under the knob and M under the name`,
        `${String(column.knob.bottom)} / ${String(column.name.top)}-${String(column.name.bottom)} / ${String(column.mute.top)}`,
      );
      check(
        Math.abs(column.mute.top - column.solo.top) < 0.51 && column.mute.right <= column.solo.left + 0.51,
        `${at} ${String(column.label)}: M and S sit side by side`,
        `${String(column.mute.left)}-${String(column.mute.right)} | ${String(column.solo.left)}-${String(column.solo.right)}`,
      );
      check(
        column.mute.width >= 32 && column.mute.height >= 32 && column.solo.width >= 32 && column.solo.height >= 32,
        `${at} ${String(column.label)}: M and S are at least 32px each way`,
        `${column.mute.width.toFixed(2)}x${column.mute.height.toFixed(2)}`,
      );
      check(
        column.knob.width >= 32 && column.knob.height >= 32,
        `${at} ${String(column.label)}: the knob is at least 32px`,
        `${String(column.knob.width)}px`,
      );
    }
  }

  // The press states and the guide reading.
  for (const state of MIX_STATES) {
    const stage = page.locator(`.stage[data-state="${state}"][data-player="${MIX_PLAYER}"]`);
    await stage.screenshot({
      path: join(shotDir, `panel-${state}.png`),
      animations: 'disabled',
    });
  }

  for (const name of ['advanced', 'advanced-active']) {
    await openDisclosure(cdp, name, '640x360', 'advanced');
    await openDisclosure(cdp, name, '640x360', 'advanced-mic');
    await scrollPanel(cdp, name, '640x360');
  }
  await page.waitForTimeout(100);

  // The Advanced drawer open on a short player: it is the one thing that
  // scrolls. The header, the switch, the knobs, the key row and the footer are
  // pinned and whole at every scroll stop, walked from the top to the end.
  console.log('advanced drawer open');
  const advancedToggle = cdp.find(
    await cdp.tree(),
    (node) =>
      node.nodeName === 'BUTTON' &&
      (cdp.attribute(node, 'aria-controls') ?? '').startsWith('kara-advanced-') &&
      !(cdp.attribute(node, 'aria-controls') ?? '').startsWith('kara-advanced-mic-') &&
      cdp.attribute(node, 'aria-expanded') === 'true',
  );
  if (advancedToggle === null) {
    fail('no open Advanced toggle for the chevron check');
  }
  const chevronRotation = await cdp.valueOn(
    advancedToggle,
    'function () { const spans = this.querySelectorAll("span"); const style = getComputedStyle(spans[spans.length - 1]); return `${style.rotate} ${style.transform}`; }',
  );
  check(
    typeof chevronRotation === 'string' &&
      (chevronRotation.includes('90') || chevronRotation.includes('matrix(0') || chevronRotation.includes('matrix(-0')),
    'the Advanced chevron turns when the body opens',
    chevronRotation,
  );
  for (const top of [0, 44, 88, 132, 100000]) {
    await scrollPanel(cdp, 'advanced', '640x360', top);
    await page.waitForTimeout(50);
    const g = await mixerGeometry(cdp, 'advanced', '640x360');
    const at = `advanced 640x360 at ${String(top)}`;
    check(g.middleScrolls === true, `${at}: the drawer really scrolls`, g.middleScrolls);
    check(g.panel.bottom - g.panel.top <= 360 - 24 + 0.01, `${at}: the panel stays 24px short of the player`, `${String(g.panel.bottom - g.panel.top)}px`);
    check(g.vocalInMiddle === false && g.knobsInMiddle === false, `${at}: the switch and the knobs are pinned outside the scroller`, 'pinned');
    for (const name of ['stop', 'vocal', 'knobs', 'key', 'save', 'reset']) {
      check(
        g[name].top >= g.panel.top - 0.51 && g[name].bottom <= g.panel.bottom + 0.51,
        `${at}: ${name} is wholly inside the panel`,
        `${String(g[name].top)}-${String(g[name].bottom)}`,
      );
    }
    check(
      g.knobs.bottom <= g.middle.top + 0.51 && g.middle.bottom <= g.key.top + 0.51,
      `${at}: the pinned bands do not overlap the scroller`,
      `${String(g.middle.top)}-${String(g.middle.bottom)}`,
    );
    // A drawer control may straddle the scroller's edge mid-scroll; nothing
    // may be cut by any other clip.
    const a = await auditPanel(cdp, 'advanced', '640x360');
    const outside = a.violations.filter((/** @type {any} */ v) => !String(v.clipper).includes('panel-middle'));
    check(
      outside.length === 0,
      `${at}: nothing outside the drawer's scroller is cut`,
      outside.length === 0 ? 'none' : JSON.stringify(outside[0]),
    );
  }
  await scrollPanel(cdp, 'advanced', '640x360');
  await page.waitForTimeout(50);

  await page.locator('.stage[data-state="advanced"]').screenshot({
    path: join(shotDir, 'panel-advanced-640x360.png'),
    animations: 'disabled',
  });
  await page.locator('.stage[data-state="advanced-active"]').screenshot({
    path: join(shotDir, 'panel-advanced-active-640x360.png'),
    animations: 'disabled',
  });
  await page.locator('#proof-slot').screenshot({
    path: join(shotDir, 'proof-root.png'),
    animations: 'disabled',
  });
  await page.screenshot({
    path: join(shotDir, 'harness-full.png'),
    fullPage: true,
    animations: 'disabled',
  });

  if (!baseline && existsSync(referenceDir)) {
    console.log('screenshot comparison');
    for (const state of STATES) {
      for (const player of PLAYERS) {
        const name = `panel-${state}-${player}.png`;
        const reference = join(referenceDir, name);
        if (!existsSync(reference)) {
          fail(`the baseline has no ${name}`);
        }
        const [wanted, actual] = await Promise.all([
          readFile(reference),
          readFile(join(shotDir, name)),
        ]);
        check(hash(wanted) === hash(actual), `${name} is pixel-identical`, hash(actual).slice(0, 12));
      }
    }
  }

  // The AX tree is the only view of a closed root a test can trust. It is
  // fetched once and each panel is the subtree whose backend nodes it holds.
  const axNodes = await cdp.axTree();
  const root = await cdp.tree();
  await writeFile(join(shotDir, 'ax-full.json'), `${JSON.stringify(axNodes, null, 2)}\n`);

  console.log('accessibility tree');
  for (const state of STATES) {
    for (const player of PLAYERS) {
      const host = cdp.find(
        root,
        (node) =>
          cdp.attribute(node, 'data-harness-state') === state &&
          cdp.attribute(node, 'data-harness-player') === player,
      );
      if (host === null) {
        fail(`no ${state} ${player} panel in the document tree`);
      }
      const nodes = axIn(axNodes, [...cdp.backendIds(host)]);
      await writeFile(
        join(shotDir, `ax-${state}-${player}.json`),
        `${JSON.stringify(nodes, null, 2)}\n`,
      );

      const label = `${state} ${player}`;
      const vocal = axFind(nodes, 'switch', ORIGINAL_TRACK);
      const stop = axFind(nodes, 'button', 'Stop');
      const retry = axFind(nodes, 'button', 'Try again');
      const guide = axFind(nodes, 'link', 'How to turn on WebGPU');
      const sliders = nodes.filter((node) => axRole(node) === 'slider');
      const progress = nodes.filter((node) => axRole(node) === 'progressbar');

      if (state === 'off') {
        check(axFind(nodes, 'button', 'Start karaoke') !== null, `${label}: Start karaoke is present`, 'yes');
        check(vocal === null, `${label}: no original-track switch`, 'none');
        check(stop === null, `${label}: no Stop`, 'none');
        check(retry === null, `${label}: no Try again`, 'none');
        check(guide === null, `${label}: no WebGPU link`, 'none');
        check(sliders.length === 0, `${label}: no sliders`, sliders.length);
        check(progress.length === 0, `${label}: no progressbar`, progress.length);
        continue;
      }

      if (state === 'preparing') {
        check(axHasText(nodes, 'Preparing'), `${label}: badge says Preparing`, 'yes');
        const bar = progress.find((node) => axName(node) === 'Getting karaoke ready');
        check(bar !== undefined, `${label}: the preparing progressbar is present`, 'yes');
        check(Number(axValue(bar)) === 31, `${label}: the bar is at 31%`, axValue(bar));
        check(stop !== null, `${label}: Stop is present`, 'yes');
        check(vocal === null, `${label}: no original-track switch yet`, 'none');
        check(sliders.length === 0, `${label}: no sliders yet`, sliders.length);
        check(retry === null, `${label}: no Try again`, 'none');
        continue;
      }

      if (state === 'error') {
        check(axHasText(nodes, 'Stopped'), `${label}: badge says Stopped`, 'yes');
        check(retry !== null, `${label}: Try again is present`, 'yes');
        check(stop === null, `${label}: no Stop`, 'none');
        check(vocal === null, `${label}: no original-track switch`, 'none');
        check(guide === null, `${label}: no WebGPU link`, 'none');
        continue;
      }

      // The error kinds that offer their own way out, under the same Stopped badge.
      /** @type {Record<string, string[]>} */
      const exits = {
        'needs-access': ['Allow access to example.test'],
        'helper-problem': ['Audio source', 'Use a file'],
        'no-audio': ['Use a file'],
      };
      const ownExits = exits[state];
      if (ownExits !== undefined) {
        check(axHasText(nodes, 'Stopped'), `${label}: badge says Stopped`, 'yes');
        for (const name of ownExits) {
          check(axFind(nodes, 'button', name) !== null, `${label}: ${name} is present`, 'yes');
        }
        for (const name of ['Allow access to example.test', 'Audio source', 'Use a file']) {
          if (!ownExits.includes(name)) {
            check(axFind(nodes, 'button', name) === null, `${label}: no ${name}`, 'none');
          }
        }
        check(stop === null, `${label}: no Stop`, 'none');
        check(vocal === null, `${label}: no original-track switch`, 'none');
        continue;
      }

      if (state === 'file') {
        check(axHasText(nodes, 'Choose the audio for this video'), `${label}: asks for the file`, 'yes');
        check(axFind(nodes, 'button', 'Choose the file') !== null, `${label}: Choose the file is present`, 'yes');
        check(axFind(nodes, 'button', 'Start karaoke') === null, `${label}: no Start karaoke`, 'none');
        check(stop === null, `${label}: no Stop`, 'none');
        check(vocal === null, `${label}: no original-track switch`, 'none');
        continue;
      }

      if (state === 'unsupported') {
        check(axHasText(nodes, 'Not available'), `${label}: badge says Not available`, 'yes');
        check(guide !== null, `${label}: the WebGPU link is present`, 'yes');
        check(retry === null, `${label}: no Try again`, 'none');
        check(stop === null, `${label}: no Stop`, 'none');
        check(vocal === null, `${label}: no original-track switch`, 'none');
        continue;
      }

      // Live, live while separating, and paused share the mixer.
      check(axHasText(nodes, 'Live'), `${label}: badge says Live`, 'yes');
      check(vocal !== null, `${label}: the original-track switch is present`, 'yes');
      // Off while singing along, which is what Start leaves on screen.
      check(
        vocal !== null && axProperty(vocal, 'checked') !== true && axProperty(vocal, 'checked') !== 'true',
        `${label}: the original-track switch is off`,
        vocal === null ? 'missing' : axProperty(vocal, 'checked'),
      );
      check(stop !== null, `${label}: Stop is present`, 'yes');
      check(sliders.length === 4, `${label}: four stem sliders`, sliders.length);
      for (const name of ['Vocals level', 'Drums level', 'Bass level', 'Other level']) {
        const slider = axFind(nodes, 'slider', name);
        check(slider !== null, `${label}: ${name} is a slider`, 'yes');
        const value = slider === null ? null : axValue(slider);
        check(Number(value) === 100, `${label}: ${name} reads 100`, value);
      }
      const guideSlider = axFind(nodes, 'slider', 'Vocals level');
      check(
        axFind(nodes, 'group', 'Vocals: off') !== null,
        `${label}: the vocal row is named Vocals and says it is off`,
        'yes',
      );
      check(
        guideSlider !== null && axDescription(guideSlider).includes('silent'),
        `${label}: the vocals slider explains that it is silent`,
        guideSlider === null ? 'missing' : axDescription(guideSlider),
      );
      const muteVocals = axFind(nodes, 'button', 'Unmute vocals');
      const muteDrums = axFind(nodes, 'button', 'Mute drums');
      const soloBass = axFind(nodes, 'button', 'Solo bass');
      check(
        muteVocals !== null && (axProperty(muteVocals, 'pressed') === true || axProperty(muteVocals, 'pressed') === 'true'),
        `${label}: the vocal mute is pressed and offers Unmute vocals`,
        muteVocals === null ? 'missing' : axProperty(muteVocals, 'pressed'),
      );
      check(
        muteDrums !== null && axProperty(muteDrums, 'pressed') !== true,
        `${label}: Mute drums is not pressed`,
        muteDrums === null ? 'missing' : axProperty(muteDrums, 'pressed'),
      );
      check(
        soloBass !== null && axProperty(soloBass, 'pressed') !== true,
        `${label}: Solo bass is not pressed in the default mix`,
        soloBass === null ? 'missing' : axProperty(soloBass, 'pressed'),
      );
      check(axFind(nodes, 'button', 'Backing') === null, `${label}: there is no Backing fold`, 'none');
      for (const name of ['Vocals: off', 'Drums', 'Bass', 'Other']) {
        check(axFind(nodes, 'group', name) !== null, `${label}: the ${name} stem is on screen`, 'yes');
      }
      for (const slider of sliders) {
        check(
          axProperty(slider, 'valuemin') === 0 && axProperty(slider, 'valuemax') === 100,
          `${label}: ${axName(slider)} runs 0 to 100`,
          `${String(axProperty(slider, 'valuemin'))}-${String(axProperty(slider, 'valuemax'))}`,
        );
      }
      if (state === 'live-separating') {
        const tail = progress.find((node) => axName(node) === 'Rest of the song separating');
        check(tail !== undefined, `${label}: the tail progressbar is present`, 'yes');
        check(Number(axValue(tail)) === 72, `${label}: the tail is at 72%`, axValue(tail));
      } else {
        check(progress.length === 0, `${label}: no progressbar when not separating`, progress.length);
      }
    }
  }

  // The press states and the vocal row's two readings. These panels are on
  // the tall stage, so the row that carries the press is in the shot.
  console.log('mixer states');
  for (const state of MIX_STATES) {
    const host = cdp.find(
      root,
      (node) =>
        cdp.attribute(node, 'data-harness-state') === state &&
        cdp.attribute(node, 'data-harness-player') === MIX_PLAYER,
    );
    if (host === null) {
      fail(`no ${state} ${MIX_PLAYER} panel in the document tree`);
    }
    const nodes = axIn(axNodes, [...cdp.backendIds(host)]);
    await writeFile(join(shotDir, `ax-${state}.json`), `${JSON.stringify(nodes, null, 2)}\n`);

    const vocal = axFind(nodes, 'switch', ORIGINAL_TRACK);
    const sliders = nodes.filter((node) => axRole(node) === 'slider');
    check(sliders.length === 4, `${state}: four stem sliders`, sliders.length);
    for (const slider of sliders) {
      check(Number(axValue(slider)) === 100, `${state}: ${axName(slider)} reads 100`, axValue(slider));
    }
    check(vocal !== null, `${state}: the original-track switch is present`, 'yes');

    const checked =
      vocal !== null && (axProperty(vocal, 'checked') === true || axProperty(vocal, 'checked') === 'true');
    if (state === 'mix-original') {
      check(checked, `${state}: the original-track switch is on`, checked);
      check(axFind(nodes, 'slider', 'Vocals level') !== null, `${state}: the row is Vocals level`, 'yes');
      check(
        nodes.every((node) => !axName(node).includes('Guide')),
        `${state}: nothing is named Guide`,
        nodes.map(axName).filter((name) => name.includes('Guide')),
      );
      check(axFind(nodes, 'group', 'Vocals') !== null, `${state}: the row is named Vocals`, 'yes');
      check(
        axFind(nodes, 'group', 'Vocals: off') === null,
        `${state}: no off/on name while the video’s vocal plays`,
        'none',
      );
      const vocalsSlider = axFind(nodes, 'slider', 'Vocals level');
      check(
        vocalsSlider !== null && axDescription(vocalsSlider) === '',
        `${state}: no guide description in the original mode`,
        vocalsSlider === null ? 'missing' : axDescription(vocalsSlider),
      );
    } else {
      check(!checked, `${state}: the original-track switch is off`, checked);
      const guideSlider = axFind(nodes, 'slider', 'Vocals level');
      check(guideSlider !== null, `${state}: the row is Vocals level`, 'yes');
      check(
        nodes.every((node) => !axName(node).includes('Guide')),
        `${state}: nothing is named Guide`,
        nodes.map(axName).filter((name) => name.includes('Guide')),
      );
      check(
        axFind(nodes, 'group', state === 'mix-guide-on' ? 'Vocals: on' : 'Vocals: off') !== null,
        `${state}: the Vocals row name matches its switch`,
        'yes',
      );
      check(
        guideSlider !== null &&
          axDescription(guideSlider) ===
            (state === 'mix-guide-on'
              ? 'The vocals play over the backing.'
              : 'The vocals are silent. M brings them back.'),
        `${state}: the vocals slider explains its switch`,
        guideSlider === null ? 'missing' : axDescription(guideSlider),
      );
    }

    const muteVocals = axFind(
      nodes,
      'button',
      state === 'mix-guide-on' ? 'Mute vocals' : 'Unmute vocals',
    );
    if (state === 'mix-guide-on') {
      check(
        muteVocals !== null && axProperty(muteVocals, 'pressed') !== true,
        `${state}: nothing is pressed on the clean desk`,
        muteVocals === null ? 'missing' : axProperty(muteVocals, 'pressed'),
      );
    } else {
      check(
        muteVocals !== null && (axProperty(muteVocals, 'pressed') === true || axProperty(muteVocals, 'pressed') === 'true'),
        `${state}: the vocal mute is pressed and offers Unmute vocals`,
        muteVocals === null ? 'missing' : axProperty(muteVocals, 'pressed'),
      );
    }

    if (state === 'mix-drums-solo') {
      const soloDrums = axFind(nodes, 'button', 'Solo drums');
      check(
        soloDrums !== null && (axProperty(soloDrums, 'pressed') === true || axProperty(soloDrums, 'pressed') === 'true'),
        `${state}: Solo drums is pressed`,
        soloDrums === null ? 'missing' : axProperty(soloDrums, 'pressed'),
      );
      check(
        (await styleIn(cdp, state, MIX_PLAYER, (node) => cdp.attribute(node, 'data-face') === 'Solo drums', 'background-color')) ===
          computedColour('#f1f1f2'),
        `${state}: the pressed Solo is filled with primary`,
        await styleIn(cdp, state, MIX_PLAYER, (node) => cdp.attribute(node, 'data-face') === 'Solo drums', 'background-color'),
      );
      check(
        (await styleIn(cdp, state, MIX_PLAYER, (node) => cdp.attribute(node, 'data-face') === 'Solo drums', 'color')) ===
          computedColour('#141516'),
        `${state}: the pressed Solo uses the primary label`,
        await styleIn(cdp, state, MIX_PLAYER, (node) => cdp.attribute(node, 'data-face') === 'Solo drums', 'color'),
      );
      check(
        Math.abs(
          Number(
            await styleIn(
              cdp,
              state,
              MIX_PLAYER,
              (node) =>
                node.nodeName === 'DIV' &&
                cdp.attribute(node, 'role') === 'group' &&
                cdp.attribute(node, 'aria-label') === 'Drums',
              'opacity',
            ),
          ) - 1,
        ) < 0.01,
        `${state}: the soloed row stays at full strength`,
        await styleIn(
          cdp,
          state,
          MIX_PLAYER,
          (node) =>
            node.nodeName === 'DIV' &&
            cdp.attribute(node, 'role') === 'group' &&
            cdp.attribute(node, 'aria-label') === 'Drums',
          'opacity',
        ),
      );
      check(
        Math.abs(
          Number(
            await styleIn(
              cdp,
              state,
              MIX_PLAYER,
              (node) =>
                node.nodeName === 'DIV' &&
                cdp.attribute(node, 'role') === 'group' &&
                cdp.attribute(node, 'aria-label') === 'Bass',
              'opacity',
            ),
          ) - 0.6,
        ) < 0.01,
        `${state}: the other rows dim to 60%`,
        await styleIn(
          cdp,
          state,
          MIX_PLAYER,
          (node) =>
            node.nodeName === 'DIV' &&
            cdp.attribute(node, 'role') === 'group' &&
            cdp.attribute(node, 'aria-label') === 'Bass',
          'opacity',
        ),
      );
      check(
        (await styleIn(
          cdp,
          state,
          MIX_PLAYER,
          (node) => cdp.attribute(node, 'aria-label') === 'Mute bass',
          'pointer-events',
        )) !== 'none',
        `${state}: the dimmed rows are still operable`,
        await styleIn(
          cdp,
          state,
          MIX_PLAYER,
          (node) => cdp.attribute(node, 'aria-label') === 'Mute bass',
          'pointer-events',
        ),
      );
      check(
        Math.abs(
          Number(
            await styleIn(
              cdp,
              state,
              MIX_PLAYER,
              (node) =>
                node.nodeName === 'DIV' &&
                cdp.attribute(node, 'role') === 'group' &&
                cdp.attribute(node, 'aria-label') === 'Vocals: off',
              'opacity',
            ),
          ) - 0.6,
        ) < 0.01,
        `${state}: the vocal row dims with the rest`,
        await styleIn(
          cdp,
          state,
          MIX_PLAYER,
          (node) =>
            node.nodeName === 'DIV' &&
            cdp.attribute(node, 'role') === 'group' &&
            cdp.attribute(node, 'aria-label') === 'Vocals: off',
          'opacity',
        ),
      );
    }

    if (state === 'mix-bass-other') {
      const muteBass = axFind(nodes, 'button', 'Mute bass');
      const soloOther = axFind(nodes, 'button', 'Solo other');
      check(
        muteBass !== null && (axProperty(muteBass, 'pressed') === true || axProperty(muteBass, 'pressed') === 'true'),
        `${state}: Mute bass is pressed`,
        muteBass === null ? 'missing' : axProperty(muteBass, 'pressed'),
      );
      check(
        soloOther !== null && (axProperty(soloOther, 'pressed') === true || axProperty(soloOther, 'pressed') === 'true'),
        `${state}: Solo other is pressed`,
        soloOther === null ? 'missing' : axProperty(soloOther, 'pressed'),
      );
      check(
        (await styleIn(cdp, state, MIX_PLAYER, (node) => cdp.attribute(node, 'data-face') === 'Mute bass', 'background-color')) ===
          computedColour('#ff7a7a'),
        `${state}: the pressed Mute is filled with destructive`,
        await styleIn(cdp, state, MIX_PLAYER, (node) => cdp.attribute(node, 'data-face') === 'Mute bass', 'background-color'),
      );
      check(
        (await styleIn(cdp, state, MIX_PLAYER, (node) => cdp.attribute(node, 'data-face') === 'Mute bass', 'color')) ===
          computedColour('#1a1b1d'),
        `${state}: the pressed Mute uses the dark card label`,
        await styleIn(cdp, state, MIX_PLAYER, (node) => cdp.attribute(node, 'data-face') === 'Mute bass', 'color'),
      );
      // The knob's dial fades; its "off" word stays at full strength.
      const bassDial = await dialOpacity(cdp, state, MIX_PLAYER, 'Bass level');
      check(Math.abs(bassDial.dial - 0.5) < 0.01, `${state}: the muted knob’s dial is dimmed`, bassDial.dial);
      check(Math.abs(bassDial.knob - 1) < 0.01 && bassDial.text === 'off', `${state}: the muted knob says off at full strength`, JSON.stringify(bassDial));
    }
  }

  // The guide row's readout: off while the guide is muted, a level when the
  // video's own vocal is what plays.
  /** @param {string} state @param {string} label */
  const readRow = async (state, label) => {
    const fresh = await cdp.tree();
    const host = cdp.find(
      fresh,
      (node) =>
        cdp.attribute(node, 'data-harness-state') === state &&
        cdp.attribute(node, 'data-harness-player') === MIX_PLAYER,
    );
    if (host === null) {
      fail(`no ${state} panel for the readout check`);
    }
    const row = cdp.find(
      host,
      (node) =>
        node.nodeName === 'DIV' &&
        cdp.attribute(node, 'role') === 'group' &&
        cdp.attribute(node, 'aria-label') === label,
    );
    if (row === null) {
      fail(`no ${label} row`);
    }
    return cdp.valueOn(row, 'function () { return this.textContent; }');
  };
  const offText = String(await readRow('mix-guide-off', 'Vocals: off'));
  const onText = String(await readRow('mix-guide-on', 'Vocals: on'));
  const originalText = String(await readRow('mix-original', 'Vocals'));
  check(
    offText.includes('off') && offText.includes('Vocals') && !offText.includes('Guide'),
    'the muted Vocals row still says Vocals, and its readout says off',
    offText,
  );
  check(
    onText.includes('100') && !onText.includes('off'),
    'the unmuted Vocals row shows its level',
    onText,
  );
  check(!originalText.includes('off'), 'the original row keeps a normal level', originalText);

  // Targets, measured through the protocol because the root is closed. The
  // M/S face is 32 px; the button itself is 36 px, and the pointer check
  // below proves the two pixels around the face still belong to Mute.
  console.log('targets');
  await page.locator('.stage[data-state="live"][data-player="640x360"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(50);
  // Under a knob M and S share the column, half each: the row is the card's
  // 262px measure plus 8px each side, less three 4px gutters, so a toggle is
  // (262 + 16 - 12) / 8 = 33.25px wide and 36px tall, around a 30px face.
  near((await measureIn(cdp, 'live', '640x360', (node) => cdp.attribute(node, 'data-face') === 'Mute drums')).w, 30, 'Mute’s face is 30px wide');
  near((await measureIn(cdp, 'live', '640x360', (node) => cdp.attribute(node, 'data-face') === 'Mute drums')).h, 30, 'Mute’s face is 30px tall');
  near((await measureIn(cdp, 'live', '640x360', (node) => cdp.attribute(node, 'data-face') === 'Solo drums')).w, 30, 'Solo’s face is 30px wide');
  near((await measureIn(cdp, 'live', '640x360', (node) => cdp.attribute(node, 'data-face') === 'Solo drums')).h, 30, 'Solo’s face is 30px tall');
  near((await measureIn(cdp, 'live', '640x360', (node) => cdp.attribute(node, 'aria-label') === 'Mute drums')).w, 33.25, 'Mute’s hit box is 33.25px wide');
  near((await measureIn(cdp, 'live', '640x360', (node) => cdp.attribute(node, 'aria-label') === 'Mute drums')).h, 36, 'Mute’s hit box is 36px tall');
  near((await measureIn(cdp, 'live', '640x360', (node) => cdp.attribute(node, 'aria-label') === 'Drums level')).h, 32, 'a knob is 32px at the tighter spacing');
  near((await measureIn(cdp, 'live', '854x480', (node) => cdp.attribute(node, 'aria-label') === 'Drums level')).h, 40, 'a knob is 40px with room');
  near((await measureIn(cdp, 'live', '854x480', (node) => cdp.attribute(node, 'aria-label') === 'Drums level')).w, 40, 'a knob is round, 40px wide');
  const muteHit = await (async () => {
    const fresh = await cdp.tree();
    const host = cdp.find(
      fresh,
      (node) =>
        cdp.attribute(node, 'data-harness-state') === 'live' &&
        cdp.attribute(node, 'data-harness-player') === '640x360',
    );
    const hit = cdp.find(host, (node) => cdp.attribute(node, 'data-hit') === 'Mute drums');
    if (hit === null) {
      fail('no Mute drums hit box');
    }
    const box = await cdp.valueOn(
      hit,
      'function () { const r = this.getBoundingClientRect(); return { w: r.width, h: r.height }; }',
    );
    const before = await cdp.valueOn(
      hit,
      'function () { return this.getAttribute("aria-pressed"); }',
    );
    await cdp.callOn(
      hit,
      'function () { const r = this.getBoundingClientRect(); this.getRootNode().elementFromPoint(r.left + 1, r.top + r.height / 2).click(); }',
    );
    const pressed = await cdp.valueOn(
      hit,
      'function () { return this.getAttribute("aria-pressed"); }',
    );
    await cdp.callOn(hit, 'function () { this.click(); }');
    const restored = await cdp.valueOn(
      hit,
      'function () { return this.getAttribute("aria-pressed"); }',
    );
    return { w: Number(box.w), h: Number(box.h), before, pressed, restored };
  })();
  near(muteHit.w, 33.25, 'Mute’s hit box is 33.25px wide');
  near(muteHit.h, 36, 'Mute’s hit box is 36px tall');
  check(
    muteHit.before === 'false' && muteHit.pressed === 'true' && muteHit.restored === 'false',
    'a click in the hit box padding reaches the 30px Mute face',
    `${String(muteHit.before)} -> ${String(muteHit.pressed)} -> ${String(muteHit.restored)}`,
  );
  near(
    (await measureIn(
      cdp,
      'advanced',
      '640x360',
      (node) => (cdp.attribute(node, 'aria-controls') ?? '').startsWith('kara-advanced-') && node.nodeName === 'BUTTON',
    )).h,
    32,
    'the Advanced disclosure is 32px tall',
  );
  near((await measureIn(cdp, 'live', '854x480', (node) => cdp.attribute(node, 'role') === 'switch')).h, 44, 'the original-track row is 44px with room');
  near((await measureIn(cdp, 'live', '640x360', (node) => cdp.attribute(node, 'role') === 'switch')).h, 36, 'the original-track row is 36px at the tighter spacing');
  near(
    (await measureIn(cdp, 'live', '640x360', (node) => cdp.attribute(node, 'aria-label') === 'Lower the key by one semitone')).h,
    36,
    'a key button is 36px tall',
  );
  near(
    (await measureIn(cdp, 'live', '640x360', (node) => cdp.attribute(node, 'aria-label') === 'Lower the key by one semitone')).w,
    32,
    'a key button is 32px wide',
  );
  near((await measureIn(cdp, 'off', '640x360', (node) => cdp.attribute(node, 'aria-label') === 'Start karaoke')).h, 48, 'Start karaoke is 48px');
  near((await measureIn(cdp, 'error', '640x360', (node) => cdp.attribute(node, 'aria-label') === 'Try again')).h, 40, 'Try again is 40px');

  // The footer shares the panel's 12 px edges: Save audio is a 40 px
  // flex-1 row, Reset sits beside it, and the switch, key stepper and footer
  // all line up on the same measure; the knob row reaches a little past it.
  console.log('footer alignment');
  const livePanel = await rectIn(cdp, 'live', '854x480', (node) =>
    (cdp.attribute(node, 'class') ?? '').split(' ').includes('panel'),
  );
  const vocalSwitch = await rectIn(
    cdp,
    'live',
    '854x480',
    (node) => cdp.attribute(node, 'role') === 'switch',
  );
  const saveButton = await rectIn(
    cdp,
    'live',
    '854x480',
    (node) => cdp.attribute(node, 'aria-label') === 'Save audio',
  );
  const resetButton = await rectIn(
    cdp,
    'live',
    '854x480',
    (node) => cdp.attribute(node, 'title') === 'Every level back to its default, nothing muted or soloed',
  );
  const keyGroupBox = await rectIn(cdp, 'live', '854x480', (node) =>
    (cdp.attribute(node, 'class') ?? '').split(' ').includes('key-group'),
  );
  const originalButton = await rectIn(
    cdp,
    'live',
    '854x480',
    (node) => cdp.attribute(node, 'title') === 'Back to the original key',
  );
  const knobRow = await rectIn(cdp, 'live', '854x480', (node) =>
    (cdp.attribute(node, 'class') ?? '').split(' ').includes('stems'),
  );
  near(saveButton.height, 40, 'Save audio is 40px tall');
  check(
    Math.abs(saveButton.left - vocalSwitch.left) < 0.51,
    'Save audio starts on the original-track row’s left edge',
    `${String(saveButton.left)} vs ${String(vocalSwitch.left)}`,
  );
  check(
    Math.abs((saveButton.top + saveButton.bottom) / 2 - (resetButton.top + resetButton.bottom) / 2) < 0.51,
    'Save audio and Reset share one footer line',
    `${String(saveButton.top)}-${String(saveButton.bottom)} vs ${String(resetButton.top)}-${String(resetButton.bottom)}`,
  );
  check(
    saveButton.right < resetButton.left && saveButton.width > resetButton.width,
    'Save audio takes the free width and Reset stays a ghost beside it',
    `${String(saveButton.width)}px + ${String(resetButton.width)}px`,
  );
  for (const edge of ['left', 'right']) {
    const property = `padding-${edge}`;
    const value = await styleIn(
      cdp,
      'live',
      '854x480',
      (node) => (cdp.attribute(node, 'class') ?? '').split(' ').includes('panel'),
      property,
    );
    check(value === '12px', `the panel’s ${edge} padding is 12px`, value);
  }
  check(
    Math.abs(livePanel.right - resetButton.right - 13) < 0.51,
    'Reset ends on the panel’s right padding inside its border',
    livePanel.right - resetButton.right,
  );
  check(
    Math.abs(keyGroupBox.left - vocalSwitch.left) < 0.51,
    'the key stepper starts on the same left edge',
    `${String(keyGroupBox.left)} vs ${String(vocalSwitch.left)}`,
  );
  check(
    Math.abs((keyGroupBox.top + keyGroupBox.bottom) / 2 - (originalButton.top + originalButton.bottom) / 2) < 0.51,
    'Original sits on the key stepper’s row',
    `${String(keyGroupBox.top)}-${String(keyGroupBox.bottom)} vs ${String(originalButton.top)}-${String(originalButton.bottom)}`,
  );
  check(
    Math.abs(vocalSwitch.left - knobRow.left - 8) < 0.51 && Math.abs(livePanel.right - knobRow.right - 5) < 0.51,
    'the knob row reaches 8px past the 12px edges on both sides',
    `${String(vocalSwitch.left - knobRow.left)}px left, ${String(livePanel.right - knobRow.right)}px from the right border edge`,
  );
  const separatingReset = await rectIn(
    cdp,
    'live-separating',
    '854x480',
    (node) => cdp.attribute(node, 'title') === 'Every level back to its default, nothing muted or soloed',
  );
  const separatingTail = await rectIn(cdp, 'live-separating', '854x480', (node) =>
    (cdp.attribute(node, 'class') ?? '').split(' ').includes('tail'),
  );
  // The tallest live state takes a tighter step, so the gap is read from the
  // footer band rather than assumed: the tail is the band's next line, one
  // band gap under Save audio.
  const separatingSave = await rectIn(cdp, 'live-separating', '854x480', (node) => cdp.attribute(node, 'aria-label') === 'Save audio');
  const bandGap = Number.parseFloat(
    await styleIn(cdp, 'live-separating', '854x480', (node) => (cdp.attribute(node, 'class') ?? '').split(' ').includes('panel-bottom'), 'row-gap'),
  );
  check(
    Math.abs(separatingTail.top - separatingSave.bottom - bandGap) < 0.51 && separatingTail.top > separatingReset.bottom,
    'the progress tail sits in the footer, one band gap under Save audio and below Reset',
    `${String(separatingTail.top - separatingSave.bottom)}px, gap ${String(bandGap)}px`,
  );
  check(
    separatingTail.height <= 20,
    'the tail is one thin line',
    `${String(separatingTail.height)}px`,
  );

  // The keyboard path. A knob takes the arrows, Page Up and Down, Home and
  // End as a slider does; the two brackets belong to the panel. Neither may
  // reach the page.
  console.log('keyboard');
  const liveRoot = await cdp.tree();
  const liveHost = cdp.find(
    liveRoot,
    (node) =>
      cdp.attribute(node, 'data-harness-state') === 'live' &&
      cdp.attribute(node, 'data-harness-player') === '640x360',
  );
  if (liveHost === null) {
    fail('no live panel for the keyboard check');
  }
  const vocalsSlider = cdp.find(
    liveHost,
    (node) => cdp.attribute(node, 'role') === 'slider' && cdp.attribute(node, 'aria-label') === 'Vocals level',
  );
  if (vocalsSlider === null) {
    fail('no Vocals knob for the keyboard check');
  }
  const knobValue = async () =>
    Number(await cdp.valueOn(vocalsSlider, 'function () { return this.getAttribute("aria-valuenow"); }'));
  await cdp.callOn(vocalsSlider, 'function () { this.focus(); }');
  const focusCheck = /** @type {any} */ (
    await cdp.callOn(vocalsSlider, 'function () { return this.getRootNode().activeElement === this; }')
  );
  check(focusCheck.result.value === true, 'the Vocals knob has focus', focusCheck.result.value);
  await page.evaluate('window.__panelHarness.resetEvents()');
  for (const [key, wanted] of /** @type {[string, number][]} */ ([
    ['Home', 0],
    ['ArrowUp', 1],
    ['PageUp', 11],
    ['ArrowRight', 12],
    ['ArrowDown', 11],
    ['ArrowLeft', 10],
    ['PageDown', 0],
    ['ArrowDown', 0],
    ['End', 100],
    ['ArrowUp', 100],
    ['PageDown', 90],
  ])) {
    await page.keyboard.press(key);
    const now = await knobValue();
    check(now === wanted, `${key} moves the knob to ${String(wanted)}`, now);
  }
  for (const key of ['Space', '[', ']']) {
    await page.keyboard.press(key);
  }
  await page.waitForTimeout(100);
  const events = /** @type {{ mix: number; key: number }} */ (
    await page.evaluate('window.__panelHarness.panelEvents')
  );
  const pageKeydowns = await page.evaluate('window.__pageKeydowns');
  check(pageKeydowns === 0, 'no page keydown listener heard the panel keys', pageKeydowns);
  check(events.mix >= 8, 'every knob step fired onMix', events.mix);
  check(events.key > 0, 'the brackets fired onKey', events.key);
  const secondsAfter = events.key;
  await page.keyboard.press('[');
  await page.waitForTimeout(50);
  const afterBracket = /** @type {{ key: number }} */ (
    await page.evaluate('window.__panelHarness.panelEvents')
  );
  check(afterBracket.key === secondsAfter + 1, 'the bracket shortcut still steps the key', afterBracket.key);
  // A report that arrives while the knob has focus does not move it.
  check((await knobValue()) === 90, 'the focused knob keeps the level the keys left', await knobValue());

  // The wheel over a knob: up raises, down lowers, the page does not scroll
  // and no page wheel listener hears it. The Drums knob is used, unfocused,
  // because the wheel works by hover alone.
  console.log('wheel and drag');
  await page.locator('.stage[data-state="live"][data-player="854x480"]').scrollIntoViewIfNeeded();
  await page.mouse.move(1, 1);
  const drumsKnob = await rectIn(cdp, 'live', '854x480', (node) =>
    cdp.attribute(node, 'role') === 'slider' && cdp.attribute(node, 'aria-label') === 'Drums level',
  );
  const drumsValue = async () => {
    const fresh = await cdp.tree();
    const host = cdp.find(
      fresh,
      (node) =>
        cdp.attribute(node, 'data-harness-state') === 'live' &&
        cdp.attribute(node, 'data-harness-player') === '854x480',
    );
    const knob = host === null ? null : cdp.find(host, (node) => cdp.attribute(node, 'aria-label') === 'Drums level');
    if (knob === null) {
      fail('no Drums knob for the wheel check');
    }
    return Number(await cdp.valueOn(knob, 'function () { return this.getAttribute("aria-valuenow"); }'));
  };
  const scrollBefore = await page.evaluate('window.scrollY');
  await page.evaluate('window.__panelHarness.resetEvents(); window.__pageWheels = 0;');
  await page.mouse.move(drumsKnob.left + drumsKnob.width / 2, drumsKnob.top + drumsKnob.height / 2);
  const startDrums = await drumsValue();
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(100);
  const afterDown = await drumsValue();
  check(afterDown === startDrums - 10, 'a wheel notch down lowers the knob by 10', `${String(startDrums)} -> ${String(afterDown)}`);
  for (let index = 0; index < 4; index += 1) {
    await page.mouse.wheel(0, -15);
  }
  await page.waitForTimeout(100);
  const afterUp = await drumsValue();
  check(afterUp === afterDown + 6, 'small trackpad steps up add up to 6 points', `${String(afterDown)} -> ${String(afterUp)}`);
  const scrollAfter = await page.evaluate('window.scrollY');
  const pageWheels = await page.evaluate('window.__pageWheels');
  const wheelEvents = /** @type {{ mix: number }} */ (await page.evaluate('window.__panelHarness.panelEvents'));
  check(scrollAfter === scrollBefore, 'the page did not scroll under the knob', `${String(scrollBefore)} -> ${String(scrollAfter)}`);
  check(pageWheels === 0, 'no page wheel listener heard the knob', pageWheels);
  check(wheelEvents.mix >= 2, 'the wheel fired onMix', wheelEvents.mix);
  // Off the knob the wheel is the page's again.
  await page.mouse.move(drumsKnob.left + 400, drumsKnob.top);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(150);
  check((await page.evaluate('window.scrollY')) !== scrollAfter, 'outside the panel the wheel still scrolls the page', await page.evaluate('window.scrollY'));
  await page.evaluate(`window.scrollTo(0, ${String(scrollBefore)})`);
  await page.waitForTimeout(50);

  // A vertical drag: up raises, down lowers, 120px is the whole range.
  const dragKnob = await rectIn(cdp, 'live', '854x480', (node) =>
    cdp.attribute(node, 'role') === 'slider' && cdp.attribute(node, 'aria-label') === 'Drums level',
  );
  const centre = { x: dragKnob.left + dragKnob.width / 2, y: dragKnob.top + dragKnob.height / 2 };
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x, centre.y + 60, { steps: 6 });
  const midDrag = await drumsValue();
  await page.mouse.move(centre.x + 30, centre.y - 300, { steps: 6 });
  await page.mouse.up();
  const afterDrag = await drumsValue();
  check(midDrag === afterUp - 50, 'dragging 60px down lowers the knob by 50', `${String(afterUp)} -> ${String(midDrag)}`);
  check(afterDrag === 100, 'dragging far up stops at 100', afterDrag);
  check((await page.evaluate('window.__pageKeydowns')) === 0, 'the drag sent nothing to the page', 'none');
  await page.mouse.move(1, 1);

  // Tab order inside the panel. Start at Stop and walk forward until focus
  // leaves the closed root.
  const tabRoot = await cdp.tree();
  const tabHost = cdp.find(
    tabRoot,
    (node) =>
      cdp.attribute(node, 'data-harness-state') === 'live' &&
      cdp.attribute(node, 'data-harness-player') === '640x360',
  );
  const stopButton = cdp.find(
    tabHost,
    (node) => node.nodeName === 'BUTTON' && cdp.attribute(node, 'aria-label') === 'Stop',
  );
  if (stopButton === null) {
    fail('no Stop button for the tab-order check');
  }
  await cdp.callOn(stopButton, 'function () { this.focus(); }');
  /** @type {string[]} */
  const order = [];
  for (let index = 0; index < 24; index += 1) {
    await page.keyboard.press('Tab');
    const descriptor = /** @type {any} */ (
      await cdp.callOn(
        stopButton,
        `function () {
          const active = this.getRootNode().activeElement;
          if (active === null) return null;
          return active.getAttribute('aria-label') ?? active.textContent?.trim().slice(0, 40) ?? '';
        }`,
      )
    );
    const value = descriptor.result.value;
    if (value === null || value === undefined || value === '') {
      break;
    }
    order.push(String(value));
  }
  check(order[0] === ORIGINAL_TRACK, 'Tab reaches the original-track switch after Stop', order[0]);
  check(order[1] === 'Vocals level', 'Tab reaches the Vocals knob next', order[1]);
  // The live desk starts with the vocals muted, so the mute offers Unmute.
  check(order[2] === 'Unmute vocals' && order[3] === 'Solo vocals', 'the vocals switches follow their knob', order.slice(2, 4).join(', '));
  check(!order.includes('Backing'), 'there is no Backing disclosure to Tab to', order.includes('Backing'));
  const keyOrder = order.slice(order.indexOf('Lower the key by one semitone'));
  check(
    JSON.stringify(keyOrder.slice(0, 3)) ===
      JSON.stringify(['Lower the key by one semitone', 'Raise the key by one semitone', 'Original']),
    'Tab walks the key stepper and Original on one row',
    keyOrder.slice(0, 3).join(', '),
  );
  const fromDrums = order.slice(order.indexOf('Drums level'));
  const mixerOrder = [
    'Drums level',
    'Mute drums',
    'Solo drums',
    'Bass level',
    'Mute bass',
    'Solo bass',
    'Other level',
    'Mute other',
    'Solo other',
    'Lower the key by one semitone',
    'Raise the key by one semitone',
    'Original',
    'Save audio',
    'Reset',
  ];
  check(
    JSON.stringify(fromDrums.slice(0, mixerOrder.length)) === JSON.stringify(mixerOrder),
    'Tab walks the knobs, key row and footer in order',
    fromDrums.join(', '),
  );
  check(order.at(-2) === 'Save audio' && order.at(-1) === 'Reset', 'Tab ends at the footer', order.slice(-2).join(', '));

  // The same panel under a 16px document root must be the same pixels.
  console.log('root font size');
  const sixteen = await context.newPage();
  await sixteen.goto(`${origin}/test/panel-harness.html?font=16`, { waitUntil: 'load' });
  await sixteen.waitForFunction('window.__panelHarness && window.__panelHarness.ready === true');
  const sixteenCdp = await attach(sixteen);
  await sixteen.waitForTimeout(100);
  const sixteenMute = await measureIn(sixteenCdp, 'live', '640x360', (node) => sixteenCdp.attribute(node, 'aria-label') === 'Mute drums');
  const sixteenVocal = await measureIn(sixteenCdp, 'live', '854x480', (node) => sixteenCdp.attribute(node, 'role') === 'switch');
  const sixteenKnob = await measureIn(sixteenCdp, 'live', '854x480', (node) => sixteenCdp.attribute(node, 'aria-label') === 'Drums level');
  const sixteenKey = await measureIn(sixteenCdp, 'live', '640x360', (node) => sixteenCdp.attribute(node, 'aria-label') === 'Lower the key by one semitone');
  const sixteenStart = await measureIn(sixteenCdp, 'off', '640x360', (node) => sixteenCdp.attribute(node, 'aria-label') === 'Start karaoke');
  const ten = await sixteen.evaluate('window.__panelHarness.measure()');
  check(ten.htmlFontSize === '16px', 'the comparison page root is 16px', ten.htmlFontSize);
  near(sixteenMute.w, 33.25, 'Mute stays 33.25px wide under a 16px root');
  near(sixteenMute.h, 36, 'Mute stays 36px tall under a 16px root');
  near(sixteenVocal.h, 44, 'the original-track row stays 44px under a 16px root');
  near(sixteenKnob.h, 40, 'a knob stays 40px under a 16px root');
  near(sixteenKey.h, 36, 'key buttons stay 36px under a 16px root');
  near(sixteenStart.h, 48, 'Start stays 48px under a 16px root');
  await sixteen.close();

  // Every handler in PanelHandlers must still fire from a visible control.
  console.log('handlers');
  /** @param {string} state @param {string} name */
  const clickByName = async (state, name) => {
    const documentRoot = await cdp.tree();
    const host = cdp.find(
      documentRoot,
      (node) =>
        cdp.attribute(node, 'data-harness-state') === state &&
        cdp.attribute(node, 'data-harness-player') === '640x360',
    );
    if (host === null) {
      fail(`no ${state} panel for the handler check`);
    }
    let target = null;
    for (const candidate of cdp.findAll(host, (node) => node.nodeName === 'BUTTON')) {
      if (cdp.attribute(candidate, 'aria-label') === name) {
        target = candidate;
        break;
      }
      const text = await cdp.valueOn(candidate, 'function () { return this.textContent.trim(); }');
      if (text === name) {
        target = candidate;
        break;
      }
    }
    if (target === null) {
      fail(`no button ${name} in ${state}`);
    }
    await cdp.callOn(target, 'function () { this.click(); }');
    await page.waitForTimeout(30);
  };
  await page.evaluate('window.__panelHarness.resetEvents()');
  await clickByName('advanced', 'Stop');
  await clickByName('advanced', ORIGINAL_TRACK);
  await clickByName('advanced', 'Mute drums');
  await clickByName('advanced', 'Lower the key by one semitone');
  await clickByName('advanced', 'Save audio');
  await clickByName('advanced', 'Start duet (beta)');
  await clickByName('advanced', 'Start pitch practice');
  await clickByName('advanced', 'Record');
  await clickByName('advanced-active', 'Monitor the microphone in the speakers');
  await clickByName('advanced-active', 'Mute voice 1');
  await clickByName('advanced-active', 'Swap');
  await clickByName('advanced-active', 'Fix line');
  await clickByName('advanced-active', 'This is Voice 1');
  await clickByName('advanced-active', 'Single vocal');
  await clickByName('advanced-active', 'Stop pitch practice');
  await clickByName('advanced-active', 'Stop recording');
  const handlerEvents = /** @type {Record<string, number>} */ (
    await page.evaluate('window.__panelHarness.panelEvents')
  );
  for (const name of [
    'toggle',
    'mode',
    'mix',
    'key',
    'download',
    'duetStart',
    'duetMix',
    'duetSwap',
    'duetAnchor',
    'duetClear',
    'practiceStart',
    'practiceStop',
    'micFx',
    'recordStart',
    'recordStop',
  ]) {
    check(
      (handlerEvents[name] ?? 0) > 0,
      `on${name.charAt(0).toUpperCase()}${name.slice(1)} fires from a visible control`,
      handlerEvents[name] ?? 0,
    );
  }

  // Both themes. The panel follows the popup's light/dark choice, so every
  // state is photographed and measured in Lilac and in Graphite, its AX tree
  // is the same in both, the live panel repaints when the stored choice
  // changes, and "system" follows the emulated colour scheme.
  console.log('both themes');
  const palettes = /** @type {{ light: Record<string, string>, dark: Record<string, string> }} */ (
    await page.evaluate('window.__panelHarness.palettes')
  );
  const THEME_STATES = STATES;
  const THEME_PLAYERS = ['640x360', '854x480', '693x390'];

  /** @param {import('playwright').Page} target */
  const watchProblems = (target) => {
    target.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text());
      }
    });
    target.on('pageerror', (error) => {
      pageErrors.push(error.message);
    });
    target.on('request', (request) => {
      if (!request.url().startsWith(origin)) {
        foreignRequests.push(request.url());
      }
    });
  };

  /**
   * @param {import('playwright').BrowserContext} themeContext
   * @param {string} query
   */
  const openHarness = async (themeContext, query) => {
    const opened = await themeContext.newPage();
    watchProblems(opened);
    await opened.goto(`${origin}/test/panel-harness.html?${query}`, { waitUntil: 'load' });
    await opened.waitForFunction('window.__panelHarness && window.__panelHarness.ready === true');
    await opened.mouse.move(1, 1);
    await opened.waitForTimeout(200);
    return opened;
  };

  /** @param {'light' | 'dark'} scheme */
  const schemeContext = (scheme) =>
    browser.newContext({ viewport: { width: 1280, height: 1000 }, reducedMotion: 'reduce', colorScheme: scheme });

  /** Every rgb or rgba value as [r, g, b, a], from what the canvas resolved. */
  /** @param {number[]} colour @param {number[]} ground */
  const composite = (colour, ground) => {
    const alpha = (colour[3] ?? 255) / 255;
    return [0, 1, 2].map((index) => (colour[index] ?? 0) * alpha + (ground[index] ?? 0) * (1 - alpha));
  };
  /** @param {number[]} colour */
  const luminanceOf = (colour) => {
    const [red, green, blue] = colour.slice(0, 3).map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
  };
  /** @param {number[]} first @param {number[]} second */
  const ratioOf = (first, second) => {
    const a = luminanceOf(first);
    const b = luminanceOf(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  /** @param {string} hex */
  const hexChannels = (hex) => {
    const n = Number.parseInt(hex.replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
  };

  /**
   * One panel's painted colours, resolved to RGBA by a 1x1 canvas so that
   * oklab, color-mix and rgb all come back the same way. Runs on the panel's
   * root element inside the closed root.
   */
  const PROBE = `function () {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = (colour) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = '#000';
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    const style = (el, property) => (el === null ? null : rgba(getComputedStyle(el)[property]));
    const q = (selector) => this.querySelector(selector);
    const vocal = q('[role="switch"]');
    const hint = vocal === null ? null : vocal.querySelector('[id^="kara-vocal-hint-"]');
    const muteFace = q('[aria-label="Unmute vocals"] .panel-toggle-face');
    const vocalsValue = q('[aria-label="Vocals level"]')?.closest('.stem-row')?.querySelector('.tabular-nums') ?? null;
    const dot = q('.bg-success');
    const bar = q('[role="progressbar"]');
    const barFill = bar === null ? null : bar.querySelector('span');
    const tokens = {};
    for (const name of ['--card', '--foreground', '--muted-foreground', '--primary', '--muted', '--ring', '--input', '--destructive', '--success', '--accent']) {
      tokens[name] = getComputedStyle(this).getPropertyValue(name).trim();
    }
    let ring = null;
    if (vocal !== null && vocal.getClientRects().length > 0) {
      vocal.focus();
      const layers = getComputedStyle(vocal).boxShadow.split(/,(?![^(]*\\))/u).map((layer) => layer.trim());
      const ringLayer = layers.find((layer) => / 0px 0px 0px 3px$/u.test(layer)) ?? null;
      ring = { visible: vocal.matches(':focus-visible'), colour: ringLayer === null ? null : rgba(ringLayer.replace(/ 0px 0px 0px 3px$/u, '')) };
      vocal.blur();
    }
    // The knobs: the filled arc and the readout against the card, and the
    // focus ring a keyboard user sees on one.
    const knob = q('[role="slider"][aria-label="Drums level"]');
    let knobRing = null;
    if (knob !== null && knob.getClientRects().length > 0) {
      knob.focus();
      const layers = getComputedStyle(knob).boxShadow.split(/,(?![^(]*\\))/u).map((layer) => layer.trim());
      const ringLayer = layers.find((layer) => / 0px 0px 0px 3px$/u.test(layer)) ?? null;
      knobRing = ringLayer === null ? null : rgba(ringLayer.replace(/ 0px 0px 0px 3px$/u, ''));
      knob.blur();
    }
    const arcs = knob === null ? [] : [...knob.querySelectorAll('path')];
    const alert = q('.border-destructive\\\\/50');
    return {
      light: this.classList.contains('light'),
      scheme: getComputedStyle(this).colorScheme,
      tokens,
      card: style(this, 'backgroundColor'),
      text: style(this, 'color'),
      edge: style(this, 'borderTopColor'),
      shadow: getComputedStyle(this).boxShadow,
      vocalRow: style(vocal, 'backgroundColor'),
      vocalText: style(vocal, 'color'),
      vocalHint: style(hint, 'color'),
      muteFace: style(muteFace, 'backgroundColor'),
      muteText: style(muteFace, 'color'),
      offValue: vocalsValue !== null && vocalsValue.textContent === 'off' ? style(vocalsValue, 'color') : null,
      dot: style(dot, 'backgroundColor'),
      barTrack: style(bar, 'backgroundColor'),
      barFill: style(barFill, 'backgroundColor'),
      alertGround: style(alert, 'backgroundColor'),
      alertGlyph: alert === null ? null : style(alert.querySelector('.text-destructive'), 'color'),
      alertText: style(alert, 'color'),
      ring,
      knobArc: arcs[1] ? style(arcs[1], 'stroke') : null,
      knobTrack: arcs[0] ? style(arcs[0], 'stroke') : null,
      knobText: knob === null ? null : style(knob, 'color'),
      knobRing,
    };
  }`;

  /**
   * @param {Awaited<ReturnType<typeof attach>>} themeCdp
   * @param {string} state
   * @param {string} player
   */
  const probe = async (themeCdp, state, player) => {
    const root = await themeCdp.tree();
    const host = themeCdp.find(
      root,
      (node) =>
        themeCdp.attribute(node, 'data-harness-state') === state &&
        themeCdp.attribute(node, 'data-harness-player') === player,
    );
    if (host === null) {
      fail(`no ${state} ${player} panel to probe`);
    }
    const panelNode = themeCdp.find(host, (node) => (themeCdp.attribute(node, 'class') ?? '').split(' ').includes('panel'));
    if (panelNode === null) {
      fail(`no ${state} ${player} panel element to probe`);
    }
    return { node: panelNode, seen: /** @type {any} */ (await themeCdp.valueOn(panelNode, PROBE)) };
  };

  /**
   * The AX tree of one panel, reduced to what a person hears: role, name,
   * value, description and the states a control carries.
   * @param {any[]} nodes
   */
  const axShape = (nodes) =>
    JSON.stringify(
      nodes.map((node) => ({
        role: axRole(node),
        name: axName(node),
        value: axValue(node) ?? null,
        description: axDescription(node),
        states: ['checked', 'pressed', 'expanded', 'disabled', 'hidden']
          .map((name) => [name, axProperty(node, name) ?? null])
          .filter(([, value]) => value !== null),
      })),
    );

  /** @type {{ light: Record<string, string>, dark: Record<string, string> }} */
  const axByTheme = { light: {}, dark: {} };

  for (const theme of /** @type {const} */ (['light', 'dark'])) {
    // The other scheme on the system, so a forced theme that leaked to the
    // system setting would show up as the wrong colours.
    const themeContext = await schemeContext(theme === 'light' ? 'dark' : 'light');
    const themed = await openHarness(themeContext, `theme=${theme}`);
    const themeCdp = await attach(themed);
    const values = palettes[theme];
    const card = hexChannels(values['--card'] ?? '');

    for (const state of THEME_STATES) {
      for (const player of THEME_PLAYERS) {
        const at = `${theme} ${state} ${player}`;
        await themed.locator(`.stage[data-state="${state}"][data-player="${player}"]`).screenshot({
          path: join(shotDir, `panel-${state}-${player}-${theme}.png`),
          animations: 'disabled',
        });
        const { seen } = await probe(themeCdp, state, player);
        check(seen.light === (theme === 'light'), `${at}: the panel is in the ${theme} theme`, seen.light ? 'light' : 'dark');
        check(seen.scheme === theme, `${at}: color-scheme is ${theme}`, seen.scheme);
        for (const [name, painted] of Object.entries(seen.tokens)) {
          // The minifier writes #ffffff as #fff; the colour is the same.
          const long = String(painted).replace(/^#(\w)(\w)(\w)$/u, '#$1$1$2$2$3$3');
          check(long === values[name], `${at}: ${name} is the ${theme} token`, painted);
        }
        check(
          JSON.stringify(seen.card) === JSON.stringify(card),
          `${at}: the card is the solid ${theme} card`,
          JSON.stringify(seen.card),
        );
        check(seen.shadow !== 'none' && seen.shadow.includes('25px 50px'), `${at}: the card keeps its shadow`, seen.shadow);
        check(
          JSON.stringify(seen.edge) === JSON.stringify(hexChannels(values['--input'] ?? '')),
          `${at}: the card's edge is the input border`,
          JSON.stringify(seen.edge),
        );
        const textRatio = ratioOf(seen.text, seen.card);
        check(textRatio >= 4.5, `${at}: body text clears 4.5:1 on the card`, textRatio.toFixed(2));
        // Over a video the card has to stand apart from the brightest and the
        // darkest frame, by its fill or by its edge.
        for (const [frameName, frame] of /** @type {[string, number[]][]} */ ([['white', [255, 255, 255, 255]], ['black', [0, 0, 0, 255]]])) {
          const apart = Math.max(ratioOf(seen.card, frame), ratioOf(seen.edge, frame));
          if (theme === 'dark' && frameName === 'black') {
            // The one allowed pair, as in contrast.test.ts: Graphite on black.
            check(Math.abs(apart - 2.02) < 0.01, `${at}: the edge on a black frame is the allowed 2.02:1`, apart.toFixed(2));
          } else {
            check(apart >= 3, `${at}: the card stands apart from a ${frameName} frame`, apart.toFixed(2));
          }
        }
        if (seen.dot !== null && LIVE_STATES.has(state)) {
          const dotRatio = ratioOf(seen.dot, seen.card);
          check(dotRatio >= 3, `${at}: the live dot clears 3:1`, dotRatio.toFixed(2));
        }
        if (seen.vocalRow !== null && LIVE_STATES.has(state)) {
          const row = composite(seen.vocalRow, seen.card);
          const label = ratioOf(seen.vocalText, row);
          const hint = ratioOf(seen.vocalHint, row);
          check(label >= 4.5, `${at}: the original-track label clears 4.5:1 on its tinted row`, label.toFixed(2));
          check(hint >= 4.5, `${at}: the original-track hint clears 4.5:1 on its tinted row`, hint.toFixed(2));
          const mute = ratioOf(seen.muteText, composite(seen.muteFace, seen.card));
          check(mute >= 4.5, `${at}: the pressed M label clears 4.5:1 on its fill`, mute.toFixed(2));
          if (seen.offValue !== null) {
            const off = ratioOf(seen.offValue, seen.card);
            check(off >= 4.5, `${at}: the destructive "off" level clears 4.5:1`, off.toFixed(2));
          }
          if (seen.ring !== null) {
            check(seen.ring.visible === true, `${at}: the focused original-track row is :focus-visible`, seen.ring.visible);
            check(seen.ring.colour !== null, `${at}: the focus ring is drawn`, JSON.stringify(seen.ring.colour));
            const ring = ratioOf(composite(seen.ring.colour, seen.card), seen.card);
            check(ring >= 3, `${at}: the focus ring clears 3:1 on the card`, ring.toFixed(2));
          }
        }
        if (seen.knobArc !== null && LIVE_STATES.has(state)) {
          const arc = ratioOf(seen.knobArc, seen.card);
          const readout = ratioOf(seen.knobText, seen.card);
          check(arc >= 3, `${at}: the knob's filled arc clears 3:1 on the card`, arc.toFixed(2));
          check(readout >= 4.5, `${at}: the knob's readout clears 4.5:1 on the card`, readout.toFixed(2));
          const track = ratioOf(seen.knobTrack, seen.card);
          // The groove is the input border, the same allowed 1.66:1 in Graphite.
          check(theme === 'light' ? track >= 3 : Math.abs(track - 1.66) < 0.01, `${at}: the knob's groove is the input border`, track.toFixed(2));
          check(seen.knobRing !== null, `${at}: a focused knob draws its ring`, JSON.stringify(seen.knobRing));
          const knobRing = ratioOf(composite(seen.knobRing, seen.card), seen.card);
          check(knobRing >= 3, `${at}: the knob's focus ring clears 3:1 on the card`, knobRing.toFixed(2));
        }
        if (seen.barFill !== null && seen.barTrack !== null) {
          const bar = ratioOf(composite(seen.barFill, seen.card), composite(seen.barTrack, seen.card));
          check(bar >= 3, `${at}: the progress fill clears 3:1 on its track`, bar.toFixed(2));
        }
        if (seen.alertGlyph !== null && seen.alertGround !== null) {
          const ground = composite(seen.alertGround, seen.card);
          const glyph = ratioOf(seen.alertGlyph, ground);
          const words = ratioOf(seen.alertText, ground);
          check(glyph >= 3, `${at}: the alert's destructive glyph clears 3:1`, glyph.toFixed(2));
          check(words >= 4.5, `${at}: the alert's words clear 4.5:1`, words.toFixed(2));
        }
      }
    }

    // The press states on the tall stage: the solo fill and the muted knob
    // say the same thing in both themes.
    for (const state of MIX_STATES) {
      await themed.locator(`.stage[data-state="${state}"][data-player="${MIX_PLAYER}"]`).screenshot({
        path: join(shotDir, `panel-${state}-${theme}.png`),
        animations: 'disabled',
      });
    }
    const soloed = await probe(themeCdp, 'mix-drums-solo', MIX_PLAYER);
    const solo = /** @type {any} */ (
      await themeCdp.valueOn(
        soloed.node,
        `function () {
          const face = this.querySelector('[aria-pressed="true"][aria-label*="drums" i] .panel-toggle-face');
          if (face === null) { return null; }
          const s = getComputedStyle(face);
          return { fill: s.backgroundColor, label: s.color };
        }`,
      )
    );
    check(solo !== null, `${theme}: the pressed S face is found`, JSON.stringify(solo));
    const soloFill = solo.fill === `rgb(${hexChannels(values['--primary'] ?? '').slice(0, 3).join(', ')})`;
    check(soloFill, `${theme}: the pressed S face is the primary fill`, solo.fill);

    // The Advanced drawer, open, at both player sizes.
    for (const player of ['640x360', '854x480']) {
      await openDisclosure(themeCdp, 'advanced', player, 'advanced');
      await openDisclosure(themeCdp, 'advanced', player, 'advanced-mic');
      await scrollPanel(themeCdp, 'advanced', player);
    }
    await themed.waitForTimeout(100);
    for (const player of ['640x360', '854x480']) {
      await themed.locator(`.stage[data-state="advanced"][data-player="${player}"]`).screenshot({
        path: join(shotDir, `panel-advanced-${player}-${theme}.png`),
        animations: 'disabled',
      });
      const { seen } = await probe(themeCdp, 'advanced', player);
      check(seen.light === (theme === 'light'), `${theme} advanced ${player}: the drawer is in the ${theme} theme`, seen.light ? 'light' : 'dark');
    }

    // The accessibility tree of every state, which has to be the same tree in
    // both themes: a theme is paint, never structure.
    const themeAx = await themeCdp.axTree();
    const themeRoot = await themeCdp.tree();
    for (const state of [...THEME_STATES, 'advanced']) {
      for (const player of state === 'advanced' ? ['640x360'] : THEME_PLAYERS) {
        const host = themeCdp.find(
          themeRoot,
          (node) =>
            themeCdp.attribute(node, 'data-harness-state') === state &&
            themeCdp.attribute(node, 'data-harness-player') === player,
        );
        if (host === null) {
          fail(`no ${theme} ${state} ${player} panel in the document tree`);
        }
        axByTheme[theme][`${state}-${player}`] = axShape(axIn(themeAx, [...themeCdp.backendIds(host)]));
      }
    }
    const cspInTheme = /** @type {any[]} */ (await themed.evaluate('window.__cspViolations ?? []'));
    check(cspInTheme.length === 0, `${theme}: no CSP violation events`, JSON.stringify(cspInTheme));
    await themeContext.close();
  }

  // The default run's own trees, Graphite as before, are the reference.
  const defaultAx = await cdp.axTree();
  const defaultRoot = await cdp.tree();
  for (const key of Object.keys(axByTheme.dark)) {
    const cut = key.lastIndexOf('-');
    const state = key.slice(0, cut);
    const player = key.slice(cut + 1);
    const host = cdp.find(
      defaultRoot,
      (node) =>
        cdp.attribute(node, 'data-harness-state') === state &&
        cdp.attribute(node, 'data-harness-player') === player,
    );
    if (host === null) {
      fail(`no default ${state} ${player} panel to compare`);
    }
    // The default page has already been clicked through; the comparison is
    // between the two fresh theme pages, and each against the default for the
    // states the earlier checks left untouched.
    check(
      axByTheme.light[key] === axByTheme.dark[key],
      `${state} ${player}: the AX tree is the same in light and dark`,
      `${String(axByTheme.light[key]?.length)} chars`,
    );
    if (THEME_STATES.includes(state) && !['live', 'live-separating', 'paused'].includes(state)) {
      check(
        axShape(axIn(defaultAx, [...cdp.backendIds(host)])) === axByTheme.dark[key],
        `${state} ${player}: the AX tree is the one the Graphite checks asserted`,
        'same',
      );
    }
  }

  // System: no choice saved, so the panel follows the emulated scheme, and
  // repaints when the scheme changes under it.
  for (const scheme of /** @type {const} */ (['light', 'dark'])) {
    const systemContext = await schemeContext(scheme);
    const system = await openHarness(systemContext, 'theme=system');
    const systemCdp = await attach(system);
    for (const state of THEME_STATES) {
      const { seen } = await probe(systemCdp, state, '640x360');
      check(seen.light === (scheme === 'light'), `system ${scheme}, ${state}: the panel is ${scheme}`, seen.light ? 'light' : 'dark');
      check(
        JSON.stringify(seen.card) === JSON.stringify(hexChannels(palettes[scheme]['--card'] ?? '')),
        `system ${scheme}, ${state}: the card is the ${scheme} card`,
        JSON.stringify(seen.card),
      );
    }
    const other = scheme === 'light' ? 'dark' : 'light';
    await system.emulateMedia({ colorScheme: other });
    await system.waitForTimeout(100);
    const { seen: flipped } = await probe(systemCdp, 'live', '640x360');
    check(flipped.light === (other === 'light'), `system ${scheme} then ${other}: the open panel repaints`, flipped.light ? 'light' : 'dark');
    await system.locator('.stage[data-state="live"][data-player="640x360"]').screenshot({
      path: join(shotDir, `panel-live-640x360-system-${scheme}.png`),
      animations: 'disabled',
    });
    await systemContext.close();
  }

  // The stored choice, live: the same mounted panel goes light, dark, then
  // back to the system, with no remount and no frame in the wrong theme.
  for (const [stored, scheme, wanted] of /** @type {const} */ ([
    ['light', 'dark', 'light'],
    ['dark', 'light', 'dark'],
    [null, 'light', 'light'],
    [null, 'dark', 'dark'],
  ])) {
    const liveContext = await schemeContext(scheme);
    const live = await openHarness(liveContext, stored === null ? 'theme=system' : `theme=system&stored=${stored}`);
    const first = /** @type {any} */ (await live.evaluate('window.__panelHarness.firstPaint'));
    const label = `stored ${String(stored)}, system ${scheme}`;
    check(first.light === (wanted === 'light'), `${label}: the first paint is ${wanted}`, first.light ? 'light' : 'dark');
    check(
      first.card === computedColour(palettes[wanted]['--card'] ?? ''),
      `${label}: the first paint's card is the ${wanted} card`,
      first.card,
    );
    await liveContext.close();
  }

  const liveContext = await schemeContext('light');
  const live = await openHarness(liveContext, 'theme=system&stored=dark');
  const liveCdp = await attach(live);
  const before = await probe(liveCdp, 'theme-live', '640x360');
  /**
   * @param {'light' | 'dark' | null} choice
   * @param {'light' | 'dark'} wanted
   * @param {string} what
   */
  const flip = async (choice, wanted, what) => {
    await live.evaluate(`window.__panelHarness.storeTheme(${JSON.stringify(choice)})`);
    await live.waitForFunction(
      `window.__panelHarness.liveTheme().card === ${JSON.stringify(computedColour(palettes[wanted]['--card'] ?? ''))}`,
      undefined,
      { timeout: 2000 },
    ).catch(() => undefined);
    const now = /** @type {any} */ (await live.evaluate('window.__panelHarness.liveTheme()'));
    check(now.light === (wanted === 'light'), `${what}: the mounted panel is ${wanted}`, now.light ? 'light' : 'dark');
    check(now.card === computedColour(palettes[wanted]['--card'] ?? ''), `${what}: its card is the ${wanted} card`, now.card);
    check(now.sameCard === true, `${what}: the same panel element, not a remount`, now.sameCard);
    const after = await probe(liveCdp, 'theme-live', '640x360');
    check(after.node.backendNodeId === before.node.backendNodeId, `${what}: the same DOM node`, after.node.backendNodeId);
    await live.locator('.stage[data-state="theme-live"]').screenshot({
      path: join(shotDir, `panel-theme-live-${what.replace(/[^a-z]+/gu, '-')}.png`),
      animations: 'disabled',
    });
  };
  check(before.seen.light === false, 'stored dark: the live panel starts dark', before.seen.light ? 'light' : 'dark');
  await flip('light', 'light', 'stored light');
  await flip('dark', 'dark', 'stored dark');
  await flip(null, 'light', 'system light');
  await live.emulateMedia({ colorScheme: 'dark' });
  await live.waitForTimeout(100);
  const systemDark = /** @type {any} */ (await live.evaluate('window.__panelHarness.liveTheme()'));
  check(systemDark.light === false && systemDark.sameCard === true, 'system, then the scheme turns dark: the same panel repaints dark', systemDark.light ? 'light' : 'dark');
  await flip('light', 'light', 'stored light again');
  await liveContext.close();

  const cspViolations = /** @type {any[]} */ (await page.evaluate('window.__cspViolations'));
  check(cspViolations.length === 0, 'no CSP violation events', JSON.stringify(cspViolations));
  check(consoleErrors.length === 0, 'no console errors', JSON.stringify(consoleErrors));
  check(pageErrors.length === 0, 'no page errors', JSON.stringify(pageErrors));
  check(foreignRequests.length === 0, 'no request left the harness origin', JSON.stringify(foreignRequests));
  check(failedRequests.length === 0, 'no request failed', JSON.stringify(failedRequests));

  console.log(
    `screenshots: ${shotDir.replace(`${repoRoot}/`, '')}` +
      `${baseline ? '' : existsSync(referenceDir) ? ' (compared to the baseline)' : ' (no baseline on this machine)'}`,
  );
} finally {
  await browser.close();
  await new Promise((resolve) => {
    server.close(() => {
      resolve(undefined);
    });
  });
}
