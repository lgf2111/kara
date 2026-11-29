import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/theme.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//gu,
  '',
);

describe('theme.css and a forced theme', () => {
  it('steps the system-dark block aside for a forced .light', () => {
    const media = css.slice(css.search(/@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)/u));
    expect(media).toMatch(/:root:not\(\.light\)\s*\{/u);
    expect(media).not.toMatch(/(?:^|[\s{])\s*:root\s*\{/u);
  });

  it('puts .dark after :root, so a forced dark beats system light at equal weight', () => {
    expect(css.search(/^:root,\s*\.light\s*\{/mu)).toBeGreaterThanOrEqual(0);
    expect(css.search(/^\.dark,\s*:host\s*\{/mu)).toBeGreaterThan(
      css.search(/^:root,\s*\.light\s*\{/mu),
    );
  });

  it('gives a .light element Lilac, so the panel inside a Graphite :host can wear it', () => {
    // The panel keys on this class; there is no second light palette for it.
    expect(css.match(/--background:\s*#f6f5fb;/gu)).toHaveLength(1);
    expect(css).toMatch(/^:root,\s*\.light\s*\{[^}]*--background:\s*#f6f5fb;/mu);
  });

  it('sets color-scheme with each palette', () => {
    expect(css.match(/^\s*color-scheme:\s*light;/gmu)).toHaveLength(1);
    expect(css.match(/^\s*color-scheme:\s*dark;/gmu)).toHaveLength(2);
  });
});
