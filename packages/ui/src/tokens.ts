/**
 * The literal mirrors the surfaces that cannot read CSS variables need.
 *
 * `theme.css` is the one theme source. The panel reads both palettes from it
 * through the compiled Tailwind sheet; the values below are checked against
 * that file by `contrast.test.ts`.
 */

/** Lilac Daylight, the light theme in docs/redesign/palette-lilac.md. */
export const LIGHT_VALUES = {
  '--background': '#f6f5fb',
  '--foreground': '#1c1930',
  '--card': '#ffffff',
  '--card-foreground': '#1c1930',
  '--popover': '#ffffff',
  '--popover-foreground': '#1c1930',
  '--primary': '#5a3fd6',
  '--primary-foreground': '#ffffff',
  '--secondary': '#ebe9f5',
  '--secondary-foreground': '#1c1930',
  '--muted': '#efedf7',
  '--muted-foreground': '#5d5876',
  '--accent': '#e8e4fb',
  '--accent-foreground': '#1c1930',
  '--destructive': '#c22a3c',
  '--border': '#dcd9e8',
  '--input': '#8a84b0',
  '--ring': '#5a3fd6',
  '--success': '#147a49',
  '--radius': '0.625rem',
} as const;

/** Graphite, the dark theme in docs/redesign/palette-lilac.md. */
export const DARK_VALUES = {
  '--background': '#121314',
  '--foreground': '#ededee',
  '--card': '#1a1b1d',
  '--card-foreground': '#ededee',
  '--popover': '#1a1b1d',
  '--popover-foreground': '#ededee',
  '--primary': '#f1f1f2',
  '--primary-foreground': '#141516',
  '--secondary': '#25272a',
  '--secondary-foreground': '#ededee',
  '--muted': '#202224',
  '--muted-foreground': '#a3a4aa',
  '--accent': '#2a2c30',
  '--accent-foreground': '#ededee',
  '--destructive': '#ff7a7a',
  '--border': '#2e3034',
  '--input': '#3d4045',
  '--ring': '#c9cacf',
  '--success': '#4fd48f',
  '--radius': '0.625rem',
} as const;

export type PanelTokenName = keyof typeof DARK_VALUES;

function declarations(values: Readonly<Record<string, string>>): string {
  return Object.entries(values)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join('\n');
}

/** Graphite as CSS text, for the panel's host. */
export const PANEL_PALETTE = declarations(DARK_VALUES);

/** The light declarations, kept for tests and any future light surface. */
export const LIGHT_PALETTE = declarations(LIGHT_VALUES);

/** Declarations that belong to the panel's host element and to nothing else. */
export const PANEL_HOST_CHROME = `
  transition: opacity 160ms ease;
  color: var(--foreground);
  font: 400 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;`;

/** The shadow root's `:host` rule: Graphite plus the panel's chrome. */
export const panelTokens = `:host {${PANEL_PALETTE}${PANEL_HOST_CHROME}}`;

/**
 * A live custom property, for canvases and other code that cannot use CSS.
 * Reads the element the surface actually lives in; defaults to the document.
 */
export function token(name: string, el: Element = document.documentElement): string {
  const property = name.startsWith('--') ? name : `--${name}`;
  return getComputedStyle(el).getPropertyValue(property).trim();
}
