import { readFileSync, readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const popupDirectory = new URL('../src/popup/', import.meta.url);
const popupSources = readdirSync(popupDirectory)
  .filter((name) => /\.(ts|tsx|css)$/u.test(name))
  .map((name) => ({
    name,
    text: readFileSync(new URL(name, popupDirectory), 'utf8'),
  }));
const dataLayer = readFileSync(new URL('../src/popup.ts', import.meta.url), 'utf8');
const document = readFileSync(new URL('../popup.html', import.meta.url), 'utf8');
const sheet = popupSources.find((file) => file.name === 'popup.css')?.text ?? '';

describe('the popup source', () => {
  it('carries no hard-coded colour in its code or its sheet', () => {
    for (const file of popupSources) {
      expect(file.text, file.name).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
    }
    expect(dataLayer).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
    expect(document).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
  });

  it('is a mount node with no inline style block', () => {
    expect(document).toContain('<div id="root"></div>');
    expect(document).toContain('/src/popup/main.tsx');
    expect(document).not.toMatch(/<style\b/iu);
    expect(document).not.toMatch(/\sstyle=/iu);
    expect(document).toContain('name="theme-color"');
  });

  it('keeps the data layer free of the DOM', () => {
    expect(dataLayer).not.toMatch(/\bdocument\./u);
    expect(dataLayer).not.toMatch(/\bwindow\./u);
  });

  it('imports the shared Tailwind preset and names its own sources', () => {
    expect(sheet).toContain('@import "@kara/ui/tailwind.css"');
    expect(sheet).toContain('@source');
  });

  it('opens Kara Studio at the site rather than the extension page', () => {
    expect(dataLayer).toContain("export const STUDIO_URL = 'https://kara.leeguanfeng.com/'");
    expect(dataLayer).toContain('chrome.tabs.create({ url: STUDIO_URL })');
    for (const file of popupSources) {
      expect(file.text, file.name).not.toContain('studio.html');
    }
  });

  it('keeps the beta sections behind the compile-time edition flag', () => {
    const app = popupSources.find((file) => file.name === 'App.tsx')?.text ?? '';
    expect(app).toContain('STABLE ? null :');
    expect(app).toContain('BetaSections');
  });
});
