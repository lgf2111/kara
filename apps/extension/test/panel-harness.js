/* global CSSStyleSheet, Element, document, getComputedStyle, URLSearchParams, window */
import {
  buttonVariants,
  cn,
  switchClasses,
} from '@kara/ui/recipes';
import { panelToggleVariants, progressClasses, sliderClasses } from '@kara/ui/panel-recipes';
import { DARK_VALUES, LIGHT_VALUES } from '@kara/ui/tokens';

import { DEFAULT_DUET_MIX } from '../src/audio/duet.ts';
import { DEFAULT_MIC_FX } from '../src/audio/mic-fx.ts';
import { DEFAULT_MIX, withMute, withSolo } from '../src/audio/stems.ts';
import { panelView } from '../src/content/panel-view.ts';
import { mountPanel } from '../src/content/panel.ts';
import { readTheme, watchTheme, writeTheme } from '../src/theme-store.ts';
import panelTwCss from './panel-proof.tw.css?inline';
import { report, separating } from './report.ts';

/**
 * The panel's proof page.
 *
 * Two things are mounted. First, a closed root built the same way the panel
 * builds its own — a constructed stylesheet compiled from `panel.tw.css`,
 * adopted, never a link — holding one example of each shadcn recipe. Second,
 * the real panel for every state it has, at the two player sizes the plan
 * names. The page's root font size is 10px, as some sites set it, unless the caller
 * asks for `?font=16` to prove the panel does not follow it.
 *
 * Every panel takes the light/dark choice in `?theme=`: `light`, `dark`, or
 * `system` for no choice. With no parameter it is `dark`, the Graphite run the
 * rest of the visual test was written against. One more panel, `theme-live`,
 * reads its choice the way the content script does, from chrome.storage.local
 * (faked here, seeded by `?stored=`), and follows every change to it.
 */

const params = new URLSearchParams(window.location.search);
if (params.get('font') === '16') {
  document.documentElement.style.fontSize = '16px';
}
const themeParam = params.get('theme') ?? 'dark';
/** @type {'light' | 'dark' | null} */
const THEME = themeParam === 'light' || themeParam === 'dark' ? themeParam : null;

const STATES = /** @type {const} */ ([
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
]);
const PLAYERS = /** @type {const} */ ([
  [640, 360],
  [854, 480],
  [693, 390],
]);
/**
 * Windowed and small-theater players, below the three the plan names. Every
 * state is mounted at these too, because no row may be cut at any size.
 */
const SMALL_PLAYERS = /** @type {const} */ ([
  [560, 315],
  [480, 270],
]);

/** @typedef {{ [key: string]: unknown }} Patch */

const LIVE_REPORT = report({
  status: 'ready',
  covered: true,
  mode: 'instrumental',
  semitones: 2,
  mix: DEFAULT_MIX,
});

const PRACTICE_READY = {
  state: 'ready',
  progress: 1,
  notes: [{ start: 0, end: 1, midi: 69, confidence: 0.9 }],
  detail: null,
};

const ANALYSIS_READY = {
  state: 'ready',
  progress: 1,
  facts: {
    key: { tonic: 7, mode: 'major', confidence: 0.8 },
    bpm: 128.4,
    bpmConfidence: 0.7,
    range: { lowMidi: 48, highMidi: 76, confidence: 0.6, frames: 120 },
  },
  detail: null,
};

const DUET_READY = {
  state: 'ready',
  progress: null,
  detail: null,
  mix: DEFAULT_DUET_MIX,
  hasVoices: true,
  lowConfidenceSeconds: null,
  source: 'helper',
};

const MIC_RECORDING = {
  fx: DEFAULT_MIC_FX,
  enabled: true,
  monitor: false,
  error: null,
  recording: {
    state: 'recording',
    startedAtMs: 1,
    seconds: 65,
    filename: 'kara-harness.webm',
    detail: null,
  },
};

const CACHE_HIT = { state: 'hit', bytes: 14_800_000, detail: '14.8 MB from the cache' };

const LIVING_REPORT = report({
  status: 'preparing',
  covered: true,
  prepare: separating(72, 100, 25),
  mode: 'instrumental',
  semitones: 2,
  mix: LIVE_REPORT.mix,
});

/** @type {Record<string, { report?: ReturnType<typeof report> | null; fileFlow?: boolean }>} */
const FIXTURES = {
  off: {},
  preparing: {
    report: report({
      status: 'preparing',
      prepare: separating(31, 100, 60),
    }),
  },
  'live-separating': { report: LIVING_REPORT },
  live: { report: LIVE_REPORT },
  paused: {
    report: report({
      status: 'paused',
      covered: true,
      mode: 'instrumental',
      semitones: 2,
      mix: LIVE_REPORT.mix,
    }),
  },
  error: { report: report({ status: 'error', reason: 'the audio could not be read (403)' }) },
  unsupported: {
    report: report({
      status: 'unsupported',
      reason: 'This computer has no WebGPU adapter with shader-f16.',
    }),
  },
  'needs-access': { report: report({ status: 'error', reason: 'Kara needs access to https://media.example.test' }) },
  'helper-problem': {
    report: report({ status: 'error', reason: 'Your audio helper could not separate this song (500)' }),
  },
  'no-audio': { report: report({ status: 'error', reason: 'No audio for this page' }) },
  file: { fileFlow: true },
};

/**
 * The four desk states the press and row-effect screenshots are about, plus
 * the vocal row's two readings. A taller stage is used for these only, because
 * the press is on a backing row and the player sizes are deliberately short.
 */
const MIX_STATES = /** @type {const} */ ([
  { name: 'mix-guide-on', mode: 'instrumental', mix: withMute(DEFAULT_MIX, 'vocals', false) },
  { name: 'mix-guide-off', mode: 'instrumental', mix: DEFAULT_MIX },
  { name: 'mix-drums-solo', mode: 'instrumental', mix: withSolo(DEFAULT_MIX, 'drums', true) },
  {
    name: 'mix-bass-other',
    mode: 'instrumental',
    mix: withSolo(withMute(DEFAULT_MIX, 'bass', true), 'other', true),
  },
  { name: 'mix-original', mode: 'original', mix: DEFAULT_MIX },
]);

const panelEvents = {
  toggle: 0,
  mode: 0,
  mix: 0,
  key: 0,
  download: 0,
  duetStart: 0,
  duetMix: 0,
  duetSwap: 0,
  duetAnchor: 0,
  duetClear: 0,
  practiceStart: 0,
  practiceStop: 0,
  micFx: 0,
  recordStart: 0,
  recordStop: 0,
};

const handlers = {
  onToggle() {
    panelEvents.toggle += 1;
  },
  onMode() {
    panelEvents.mode += 1;
  },
  onMix() {
    panelEvents.mix += 1;
  },
  onKey() {
    panelEvents.key += 1;
  },
  onDownload() {
    panelEvents.download += 1;
  },
  onDuetStart() {
    panelEvents.duetStart += 1;
  },
  onDuetMix() {
    panelEvents.duetMix += 1;
  },
  onDuetSwap() {
    panelEvents.duetSwap += 1;
  },
  onDuetAnchor() {
    panelEvents.duetAnchor += 1;
  },
  onDuetClear() {
    panelEvents.duetClear += 1;
  },
  onPracticeStart() {
    panelEvents.practiceStart += 1;
  },
  onPracticeStop() {
    panelEvents.practiceStop += 1;
  },
  onMicFx() {
    panelEvents.micFx += 1;
  },
  onRecordStart() {
    panelEvents.recordStart += 1;
  },
  onRecordStop() {
    panelEvents.recordStop += 1;
  },
};

/** @param {string} tag @param {string} [className] @param {string} [text] */
function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className !== undefined) {
    element.className = className;
  }
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
}

// The proof root. It is closed, like the panel's, so the page cannot reach it
// and neither can the test except through the references this module keeps.
const proofSlot = document.querySelector('#proof-slot');
const proofHost = document.createElement('div');
proofSlot.append(proofHost);
const proof = proofHost.attachShadow({ mode: 'closed' });
const sheet = new CSSStyleSheet();
sheet.replaceSync(panelTwCss);
proof.adoptedStyleSheets = [sheet];

const column = document.createElement('div');
column.style.display = 'flex';
column.style.flexDirection = 'column';
column.style.gap = '10px';

const row = document.createElement('div');
row.style.display = 'flex';
row.style.alignItems = 'center';
row.style.gap = '10px';

const primary = make('button', buttonVariants({ variant: 'default', size: 'default' }), 'Start');
primary.type = 'button';

const outline = make('button', buttonVariants({ variant: 'outline', size: 'sm' }), 'Stop');
outline.type = 'button';

const icon = make('button', buttonVariants({ variant: 'ghost', size: 'icon' }));
icon.type = 'button';
icon.setAttribute('aria-label', 'Icon button');

const switchButton = make('button', switchClasses);
switchButton.type = 'button';
switchButton.setAttribute('role', 'switch');
switchButton.setAttribute('aria-checked', 'true');
switchButton.setAttribute('data-checked', '');
switchButton.dataset['state'] = 'checked';
switchButton.setAttribute('aria-label', 'Play the original track');
const thumb = document.createElement('span');
switchButton.append(thumb);

const slider = document.createElement('input');
slider.type = 'range';
slider.className = sliderClasses;
slider.min = '0';
slider.max = '100';
slider.value = '50';
slider.style.setProperty('--kara-fill', '50%');
slider.setAttribute('aria-label', 'Vocals');

const progress = make('div', progressClasses);
progress.setAttribute('role', 'progressbar');
progress.setAttribute('aria-valuenow', '40');
const fill = document.createElement('span');
fill.style.width = '40%';
progress.append(fill);

const toggle = make('button', panelToggleVariants(), 'M');
toggle.type = 'button';
toggle.setAttribute('aria-pressed', 'true');
toggle.setAttribute('aria-label', 'Mute drums');

const ring = make(
  'button',
  cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'ring ring-ring'),
  'Ring',
);
ring.type = 'button';

const shadow = make('div', 'shadow');
shadow.style.width = '64px';
shadow.style.height = '24px';
shadow.setAttribute('aria-hidden', 'true');

row.append(primary, outline, icon, switchButton, toggle, ring, shadow);
column.append(row, slider, progress);
proof.append(column);
ring.focus();

const stages = document.querySelector('#stages');
/** @type {string[]} */
const mounted = [];
/** @type {Record<string, { panel: ReturnType<typeof mountPanel>; stage: HTMLDivElement }>} */
const mountedByName = {};

for (const state of STATES) {
  for (const [width, height] of [...PLAYERS, ...SMALL_PLAYERS]) {
    const stage = make('div', 'stage');
    stage.dataset['state'] = state;
    stage.dataset['player'] = `${String(width)}x${String(height)}`;
    const label = make('span', 'stage-label', `${state} · ${String(width)}×${String(height)}`);
    stage.append(label);
    stages.append(stage);

    const panel = mountPanel(stage, handlers, { theme: THEME });
    panel.host.dataset['harnessState'] = state;
    panel.host.dataset['harnessPlayer'] = `${String(width)}x${String(height)}`;
    const fixture = FIXTURES[state] ?? {};
    panel.update(
      panelView({
        report: fixture.report ?? null,
        showAdvanced: false,
        fileFlow: fixture.fileFlow ?? false,
      }),
    );
    mounted.push(`${state}-${String(width)}`);
    mountedByName[`${state}-${String(width)}`] = { panel, stage };
  }
}

/** The press and guide states, at a stage tall enough to show every row. */
for (const fixture of MIX_STATES) {
  const stage = make('div', 'stage');
  stage.dataset['state'] = fixture.name;
  stage.dataset['player'] = '854x720';
  const label = make('span', 'stage-label', `${fixture.name} · 854×720`);
  stage.append(label);
  stages.append(stage);

  const panel = mountPanel(stage, handlers, { theme: THEME });
  panel.host.dataset['harnessState'] = fixture.name;
  panel.host.dataset['harnessPlayer'] = '854x720';
  panel.update(
    panelView({
      report: report({
        status: 'ready',
        covered: true,
        mode: fixture.mode,
        semitones: 2,
        mix: fixture.mix,
      }),
      showAdvanced: false,
    }),
  );
  mountedByName[`${fixture.name}-854`] = { panel, stage };
}

/** A panel with the Advanced drawer on, for the beta and handler checks. */
function mountAdvanced(name, viewReport, practice, width = 640, height = 360) {
  const player = `${String(width)}x${String(height)}`;
  const stage = make('div', 'stage');
  stage.dataset['state'] = name;
  stage.dataset['player'] = player;
  const label = make('span', 'stage-label', `${name} · ${String(width)}×${String(height)}`);
  stage.append(label);
  stages.append(stage);
  const panel = mountPanel(stage, handlers, { theme: THEME });
  panel.host.dataset['harnessState'] = name;
  panel.host.dataset['harnessPlayer'] = player;
  panel.update(
    panelView({
      report: viewReport,
      practice,
      analysis: ANALYSIS_READY,
      showAdvanced: true,
    }),
  );
  mountedByName[`${name}-${String(width)}`] = { panel, stage };
}

mountAdvanced('advanced', LIVE_REPORT, {
  state: 'off',
  progress: null,
  notes: null,
  detail: null,
});
mountAdvanced(
  'advanced-active',
  report({
    status: 'ready',
    covered: true,
    mode: 'instrumental',
    semitones: 2,
    mix: LIVE_REPORT.mix,
    duet: DUET_READY,
    mic: MIC_RECORDING,
    cache: CACHE_HIT,
  }),
  PRACTICE_READY,
);
// The theme pages photograph the drawer at both player sizes. The default
// page keeps one Advanced panel, which the handler checks find by name alone.
if (params.has('theme')) {
  mountAdvanced(
    'advanced',
    LIVE_REPORT,
    { state: 'off', progress: null, notes: null, detail: null },
    854,
    480,
  );
}

/*
 * chrome.storage.local and its onChanged, as far as theme-store.ts uses them,
 * so the live panel goes through the same read and the same watch as the
 * content script. A write tells every listener, as Chrome does.
 */
/** @type {Record<string, unknown>} */
const storedValues = {};
/** @type {Set<(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void>} */
const storageListeners = new Set();
const storedParam = params.get('stored');
if (storedParam !== null) {
  storedValues['kara.theme'] = storedParam;
}
/** @param {Record<string, unknown>} next */
function storeAndTell(next) {
  /** @type {Record<string, { oldValue?: unknown; newValue?: unknown }>} */
  const changes = {};
  for (const [key, value] of Object.entries(next)) {
    changes[key] = { oldValue: storedValues[key], newValue: value };
    if (value === undefined) {
      delete storedValues[key];
    } else {
      storedValues[key] = value;
    }
  }
  for (const listener of storageListeners) {
    listener(changes, 'local');
  }
}
Object.assign(window, {
  chrome: {
    storage: {
      local: {
        /** @param {string} key */
        get: async (key) => (Object.hasOwn(storedValues, key) ? { [key]: storedValues[key] } : {}),
        /** @param {Record<string, unknown>} patch */
        set: async (patch) => {
          storeAndTell(patch);
        },
      },
      onChanged: {
        addListener: (listener) => storageListeners.add(listener),
        removeListener: (listener) => storageListeners.delete(listener),
      },
    },
  },
});

/*
 * The live panel. Its closed root is caught as it is made, for this one
 * panel, so the harness can say what the card looked like before the first
 * frame: the panel is mounted with the stored choice already read, and has to
 * be in that theme from the start rather than repainting into it.
 */
const liveStage = make('div', 'stage');
liveStage.dataset['state'] = 'theme-live';
liveStage.dataset['player'] = '640x360';
liveStage.append(make('span', 'stage-label', 'theme-live · 640×360'));
stages.append(liveStage);
const storedTheme = await readTheme();
const realAttachShadow = Element.prototype.attachShadow;
/** @type {ShadowRoot | null} */
let liveRoot = null;
Element.prototype.attachShadow = function (init) {
  liveRoot = realAttachShadow.call(this, init);
  return liveRoot;
};
const livePanel = mountPanel(liveStage, handlers, { theme: storedTheme });
Element.prototype.attachShadow = realAttachShadow;
livePanel.host.dataset['harnessState'] = 'theme-live';
livePanel.host.dataset['harnessPlayer'] = '640x360';
const liveCard = () => /** @type {HTMLElement} */ (liveRoot?.querySelector('.panel'));
const firstCard = liveCard();
const firstPaint = {
  light: liveCard().classList.contains('light'),
  card: getComputedStyle(liveCard()).backgroundColor,
};
livePanel.update(panelView({ report: LIVE_REPORT, showAdvanced: false }));
watchTheme((choice) => {
  livePanel.setTheme(choice);
});

/** @param {Element} element */
function boxOf(element) {
  const box = element.getBoundingClientRect();
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}

// The proof root is closed, so the test needs a way to read these; it is the
// harness's own API and never part of the panel.
window.__panelHarness = {
  ready: true,
  states: mounted,
  panelEvents,
  resetEvents() {
    for (const key of Object.keys(panelEvents)) {
      panelEvents[key] = 0;
    }
  },
  measure() {
    const style = getComputedStyle(proofHost);
    return {
      htmlFontSize: getComputedStyle(document.documentElement).fontSize,
      primary: boxOf(primary),
      icon: boxOf(icon),
      ringShadow: getComputedStyle(ring).boxShadow,
      ringFocused: proof.activeElement === ring,
      shadowShadow: getComputedStyle(shadow).boxShadow,
      primaryBackground: getComputedStyle(primary).backgroundColor,
      primaryToken: style.getPropertyValue('--primary').trim(),
      ringToken: style.getPropertyValue('--ring').trim(),
      activeTranslate: getComputedStyle(primary).translate,
      switchBackground: getComputedStyle(switchButton).backgroundColor,
      sliderHeight: boxOf(slider).height,
      progressHeight: boxOf(progress).height,
      toggleHeight: boxOf(toggle).height,
    };
  },
  /** While the primary button is pressed. */
  activeTranslate() {
    return getComputedStyle(primary).translate;
  },
  /** The two palettes, from the same token mirror the unit tests check. */
  palettes: { light: LIGHT_VALUES, dark: DARK_VALUES },
  /** What the live panel looked like before its first frame. */
  firstPaint,
  /** Save a choice the way the popup does; null removes it, which is system. */
  async storeTheme(choice) {
    if (choice === null) {
      storeAndTell({ 'kara.theme': undefined });
    } else {
      await writeTheme(choice);
    }
  },
  /** The live panel now: its class, its card, and that it is the same element. */
  liveTheme() {
    const card = liveCard();
    return {
      light: card.classList.contains('light'),
      card: getComputedStyle(card).backgroundColor,
      sameCard: card === firstCard && livePanel.host.isConnected,
    };
  },
};
