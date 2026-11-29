import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { DARK_VALUES, LIGHT_VALUES } from '../src/tokens.ts';

/**
 * WCAG 2 relative luminance, from the sRGB values. Exported from this file only:
 * the contrast checks in later phases should call it from here rather than keep
 * a second copy of the formula.
 */
export function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function luminance(color: string): number {
  const [red, green, blue] = channels(color).map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
}

function channels(color: string): readonly [number, number, number] {
  const match = /^#([0-9a-f]{6})$/iu.exec(color.trim());
  if (match === null) {
    throw new Error(`expected a six-digit hex colour, got ${JSON.stringify(color)}`);
  }
  const value = Number.parseInt(match[1] ?? '', 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

const themeCss = readFileSync(new URL('../src/theme.css', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//gu, '');

/** The declarations of one selector block, with no aliases resolved yet. */
function block(selector: string, css: string = themeCss): ReadonlyMap<string, string> {
  const escaped = selector
    .split(',')
    .map((part) => part.trim().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('\\s*,\\s*');
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'u').exec(css);
  if (match === null) {
    throw new Error(`theme.css has no ${selector} block`);
  }
  const found = new Map<string, string>();
  for (const declaration of (match[1] ?? '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/gu)) {
    found.set(declaration[1] ?? '', (declaration[2] ?? '').trim());
  }
  return found;
}

function resolve(
  declarations: ReadonlyMap<string, string>,
  name: string,
  trail: readonly string[] = [],
): string {
  if (trail.includes(name)) {
    throw new Error(`circular alias in theme.css: ${[...trail, name].join(' -> ')}`);
  }
  const value = declarations.get(name);
  if (value === undefined) {
    throw new Error(`theme.css does not define ${name}`);
  }
  const alias = /^var\(\s*(--[\w-]+)\s*\)$/u.exec(value);
  if (alias === null) {
    return value;
  }
  return resolve(declarations, alias[1] ?? '', [...trail, name]);
}

const lightBlock = block(':root, .light');
const darkBlock = block('.dark, :host');
// The page's system-dark copy of Graphite, kept in lockstep with :host and
// .dark so a page and the panel can never drift apart.
const systemDarkStart = themeCss.search(/@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)/u);
if (systemDarkStart === -1) {
  throw new Error('theme.css has no prefers-color-scheme: dark block');
}
const systemDarkBlock = block(':root:not(.light)', themeCss.slice(systemDarkStart));
const light = (name: string): string => resolve(lightBlock, name);
const dark = (name: string): string => resolve(darkBlock, name);

const SHARED_TOKENS = [
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--primary',
  '--primary-foreground',
  '--secondary',
  '--secondary-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--destructive',
  '--border',
  '--input',
  '--ring',
  '--success',
  '--radius',
] as const;

interface Pair {
  readonly id: string;
  readonly foreground: string;
  readonly background: string;
  readonly needs: number;
}

interface TablePair extends Pair {
  readonly measured: number;
}

interface AllowedFailure {
  readonly ratio: number;
  readonly why: string;
}

describe('theme.css', () => {
  it('defines every role the shared recipes use, in every palette', () => {
    for (const name of SHARED_TOKENS) {
      expect(lightBlock.has(name), `light ${name}`).toBe(true);
      expect(darkBlock.has(name), `dark ${name}`).toBe(true);
      expect(systemDarkBlock.has(name), `system dark ${name}`).toBe(true);
    }
  });

  it('keeps the light TS mirror equal to :root', () => {
    for (const [name, value] of Object.entries(LIGHT_VALUES)) {
      expect(light(name), `${name} in :root`).toBe(value);
    }
  });

  it('keeps the dark TS mirror equal to :host/.dark', () => {
    for (const [name, value] of Object.entries(DARK_VALUES)) {
      expect(dark(name), `${name} in :host`).toBe(value);
    }
  });

  it('keeps the system-dark :root equal to :host/.dark', () => {
    for (const [name, value] of Object.entries(DARK_VALUES)) {
      expect(resolve(systemDarkBlock, name), `${name} in prefers-color-scheme: dark`).toBe(value);
    }
  });
});

/**
 * Every pair in docs/redesign/palette-lilac.md, measured from the values now in
 * theme.css rather than from a second copy of the palette. The `measured`
 * column is the document's promise; a theme edit that moves a pair has to
 * update the document and this table together.
 */
const PALETTE_PAIRS: readonly TablePair[] = [
  {
    id: 'light body text on background',
    foreground: light('--foreground'),
    background: light('--background'),
    needs: 4.5,
    measured: 15.74,
  },
  {
    id: 'light body text on card',
    foreground: light('--foreground'),
    background: light('--card'),
    needs: 4.5,
    measured: 17.06,
  },
  {
    id: 'light muted text on background',
    foreground: light('--muted-foreground'),
    background: light('--background'),
    needs: 4.5,
    measured: 6.2,
  },
  {
    id: 'light muted text on card',
    foreground: light('--muted-foreground'),
    background: light('--card'),
    needs: 4.5,
    measured: 6.72,
  },
  {
    id: 'light primary label on primary',
    foreground: light('--primary-foreground'),
    background: light('--primary'),
    needs: 4.5,
    measured: 6.74,
  },
  {
    id: 'light primary against background',
    foreground: light('--primary'),
    background: light('--background'),
    needs: 3,
    measured: 6.22,
  },
  {
    id: 'light primary against card',
    foreground: light('--primary'),
    background: light('--card'),
    needs: 3,
    measured: 6.74,
  },
  {
    id: 'light text on secondary',
    foreground: light('--secondary-foreground'),
    background: light('--secondary'),
    needs: 4.5,
    measured: 14.22,
  },
  {
    id: 'light destructive on card',
    foreground: light('--destructive'),
    background: light('--card'),
    needs: 4.5,
    measured: 5.69,
  },
  {
    id: 'light success on card',
    foreground: light('--success'),
    background: light('--card'),
    needs: 3,
    measured: 5.37,
  },
  {
    id: 'light input border on card',
    foreground: light('--input'),
    background: light('--card'),
    needs: 3,
    measured: 3.5,
  },
  {
    id: 'dark body text on background',
    foreground: dark('--foreground'),
    background: dark('--background'),
    needs: 4.5,
    measured: 15.9,
  },
  {
    id: 'dark body text on card',
    foreground: dark('--foreground'),
    background: dark('--card'),
    needs: 4.5,
    measured: 14.73,
  },
  {
    id: 'dark muted text on background',
    foreground: dark('--muted-foreground'),
    background: dark('--background'),
    needs: 4.5,
    measured: 7.48,
  },
  {
    id: 'dark muted text on card',
    foreground: dark('--muted-foreground'),
    background: dark('--card'),
    needs: 4.5,
    measured: 6.93,
  },
  {
    id: 'dark muted text on muted',
    foreground: dark('--muted-foreground'),
    background: dark('--muted'),
    needs: 4.5,
    measured: 6.42,
  },
  {
    id: 'dark primary label on primary',
    foreground: dark('--primary-foreground'),
    background: dark('--primary'),
    needs: 4.5,
    measured: 16.2,
  },
  {
    id: 'dark primary against background',
    foreground: dark('--primary'),
    background: dark('--background'),
    needs: 3,
    measured: 16.48,
  },
  {
    id: 'dark primary against card',
    foreground: dark('--primary'),
    background: dark('--card'),
    needs: 3,
    measured: 15.27,
  },
  {
    id: 'dark text on secondary',
    foreground: dark('--secondary-foreground'),
    background: dark('--secondary'),
    needs: 4.5,
    measured: 12.8,
  },
  {
    id: 'dark text on accent',
    foreground: dark('--accent-foreground'),
    background: dark('--accent'),
    needs: 4.5,
    measured: 11.95,
  },
  {
    id: 'dark destructive on card',
    foreground: dark('--destructive'),
    background: dark('--card'),
    needs: 4.5,
    measured: 6.83,
  },
  {
    id: 'dark success on card',
    foreground: dark('--success'),
    background: dark('--card'),
    needs: 3,
    measured: 9.15,
  },
  {
    id: 'dark input border on card',
    foreground: dark('--input'),
    background: dark('--card'),
    needs: 3,
    measured: 1.66,
  },
];

/**
 * palette-lilac.md carries one exception in its own footnote: the dark input
 * border is 1.66:1 by choice, and it is only a decorative field edge because
 * the field's label and the M/S letters carry the meaning. Keep that exception
 * visible here; do not lower the row, and do not accept another.
 */
const PALETTE_ALLOW_LIST: Readonly<Record<string, AllowedFailure>> = {
  'dark input border on card': {
    ratio: 1.66,
    why: 'the dark input is a decorative field edge; labels carry the meaning',
  },
};

describe('the palette contrast table', () => {
  for (const pair of PALETTE_PAIRS) {
    it(`${pair.id} matches the document`, () => {
      const ratio = contrastRatio(pair.foreground, pair.background);
      expect(ratio, `${pair.id} has moved from the table value`).toBeCloseTo(pair.measured, 2);

      const allowed = PALETTE_ALLOW_LIST[pair.id];
      if (allowed !== undefined) {
        expect(ratio, `${pair.id} has moved; re-measure its allow-list entry`).toBeCloseTo(
          allowed.ratio,
          2,
        );
        expect(ratio, `${pair.id} now passes; remove its allow-list entry`).toBeLessThan(pair.needs);
        return;
      }

      expect(
        ratio,
        `${pair.id}: ${pair.foreground} on ${pair.background} is ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(pair.needs);
    });
  }
});

/** `foreground` at `alpha` over `background`, composited as the browser does. */
function over(foreground: string, alpha: number, background: string): string {
  const top = channels(foreground);
  const bottom = channels(background);
  return `#${top
    .map((value, index) => Math.round(value * alpha + (bottom[index] ?? 0) * (1 - alpha)))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')}`;
}

/** Whichever of the two colours stands out more from `ground`. */
function stronger(first: string, second: string, ground: string): string {
  return contrastRatio(first, ground) >= contrastRatio(second, ground) ? first : second;
}

const WHITE_FRAME = '#ffffff';
const BLACK_FRAME = '#000000';

/**
 * The pairs the in-page panel actually draws, in one theme. The panel follows
 * the popup's light/dark choice, so every pair is measured in both palettes.
 * The focus ring is the shared 55% in Graphite and full strength in Lilac,
 * where panel.tw.css lifts it because 55% is under 3:1 on the white card. The
 * card's edge is the input border; over a video, the card has to stand apart
 * from the brightest and the darkest frame by its edge or by its fill.
 */
function panelPairs(theme: 'light' | 'dark', token: (name: string) => string): readonly Pair[] {
  const card = token('--card');
  const ring = theme === 'light' ? token('--ring') : over(token('--ring'), 0.55, card);
  const pair = (id: string, foreground: string, background: string, needs: number): Pair => ({
    id: `${theme} panel: ${id}`,
    foreground,
    background,
    needs,
  });
  return [
    pair('body text on the card', token('--card-foreground'), card, 4.5),
    pair('muted text on the card', token('--muted-foreground'), card, 4.5),
    pair('text on an outline button', token('--foreground'), token('--background'), 4.5),
    pair('muted text in an alert', token('--muted-foreground'), token('--background'), 4.5),
    pair('destructive text in an alert', token('--destructive'), token('--background'), 4.5),
    pair('destructive "off" level on the card', token('--destructive'), card, 4.5),
    pair('primary text on an outline row', token('--primary'), token('--background'), 4.5),
    pair('original-track label on its tinted row', token('--accent-foreground'), token('--accent'), 4.5),
    pair('original-track hint on its tinted row', token('--muted-foreground'), token('--accent'), 4.5),
    pair('knob readout on the card', token('--foreground'), card, 4.5),
    pair('knob filled arc on the card', token('--primary'), card, 3),
    pair('knob groove on the card', token('--input'), card, 3),
    pair('primary label on primary', token('--primary-foreground'), token('--primary'), 4.5),
    pair('pressed M label on the destructive fill', card, token('--destructive'), 4.5),
    pair('pressed S label on the primary fill', token('--primary-foreground'), token('--primary'), 4.5),
    pair('secondary label on secondary', token('--secondary-foreground'), token('--secondary'), 4.5),
    pair('live dot on the card', token('--success'), card, 3),
    pair('focus ring on the card', ring, card, 3),
    pair('slider thumb edge on the card', token('--ring'), card, 3),
    pair('slider fill on the card', token('--primary'), card, 3),
    pair('slider fill against its track', token('--primary'), token('--muted'), 3),
    pair('unfilled slider track on the card', token('--muted'), card, 3),
    pair('progress fill against its track', token('--primary'), token('--muted'), 3),
    pair('M/S face edge on the card', token('--input'), card, 3),
    pair('switch thumb on the checked track', token('--background'), token('--primary'), 3),
    pair('switch thumb on the unchecked track', token('--background'), token('--input'), 3),
    pair('unchecked switch track on the tinted row', token('--input'), token('--accent'), 3),
    pair('card edge on a white frame', stronger(token('--input'), card, WHITE_FRAME), WHITE_FRAME, 3),
    pair('card edge on a black frame', stronger(token('--input'), card, BLACK_FRAME), BLACK_FRAME, 3),
  ];
}

/**
 * The panel pairs that are under their line, each with its reason. As with the
 * palette's list, an entry that starts passing has to be removed, and a pair
 * that moves has to be re-measured here.
 */
const PANEL_ALLOW_LIST: Readonly<Record<string, AllowedFailure>> = {
  'light panel: unfilled slider track on the card': {
    ratio: 1.16,
    why: 'the groove only; the fill, the thumb edge and the number beside it carry the level',
  },
  'dark panel: unfilled slider track on the card': {
    ratio: 1.08,
    why: 'the groove only; the fill, the thumb edge and the number beside it carry the level',
  },
  'dark panel: knob groove on the card': {
    ratio: 1.66,
    why: "the palette's own dark input exception; the filled arc and the number carry the level",
  },
  'dark panel: M/S face edge on the card': {
    ratio: 1.66,
    why: "the palette's own dark input exception; the M and S letters carry the control",
  },
  'dark panel: switch thumb on the unchecked track': {
    ratio: 1.79,
    why: "the thumb's position and the row's words say on or off; Graphite as signed off",
  },
  'dark panel: unchecked switch track on the tinted row': {
    ratio: 1.34,
    why: "the thumb's position and the row's words say on or off; Graphite as signed off",
  },
  'light panel: unchecked switch track on the tinted row': {
    ratio: 2.82,
    why: "the thumb stands 3.22:1 on the track, and the row's words say on or off",
  },
  'dark panel: card edge on a black frame': {
    ratio: 2.02,
    why: 'Graphite on black video: the edge is the dark input border, and the shadow is lost on black',
  },
};

describe('the panel contrast pairs, in both themes', () => {
  const pairs = [...panelPairs('light', light), ...panelPairs('dark', dark)];

  it('names every allow-list entry among the pairs', () => {
    const ids = new Set(pairs.map((pair) => pair.id));
    for (const id of Object.keys(PANEL_ALLOW_LIST)) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  for (const pair of pairs) {
    it(`${pair.id} clears ${String(pair.needs)}:1`, () => {
      const ratio = contrastRatio(pair.foreground, pair.background);
      const allowed = PANEL_ALLOW_LIST[pair.id];
      if (allowed !== undefined) {
        expect(ratio, `${pair.id} has moved; re-measure its allow-list entry`).toBeCloseTo(
          allowed.ratio,
          2,
        );
        expect(ratio, `${pair.id} now passes; remove its allow-list entry`).toBeLessThan(pair.needs);
        return;
      }
      expect(
        ratio,
        `${pair.id}: ${pair.foreground} on ${pair.background} is ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(pair.needs);
    });
  }
});
