import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const panelSource = readFileSync(
  new URL('../src/content/panel.ts', import.meta.url),
  'utf8',
);
const panelSheet = readFileSync(
  new URL('../src/ui/panel.tw.css', import.meta.url),
  'utf8',
);

describe('the panel source', () => {
  it('carries no hard-coded colour in its code', () => {
    expect(panelSource).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
  });

  it('carries no hard-coded colour in its sheet', () => {
    expect(panelSheet).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
  });

  it('does not keep the old stylesheet beside the Tailwind one', () => {
    expect(panelSource).not.toContain('panel.css');
  });

  it('links the unsupported state to the real install guide', () => {
    expect(panelSource).toContain("'https://kara.leeguanfeng.com/extension/#requirements'");
  });

  it('keeps the content bundle free of a framework', () => {
    expect(panelSource).not.toMatch(/\bfrom ['"]react/iu);
  });
});
