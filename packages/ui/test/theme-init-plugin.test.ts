import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { THEME_INIT_FILE, themeInit, themeInitSource } from '../src/theme-init-plugin.ts';
import { THEME_KEY } from '../src/theme-mode.ts';

/** Runs the script the way a browser would: a classic script against a fake page. */
function run(storage: unknown): string[] {
  const classes = new Set<string>(['site']);
  const scope = {
    document: {
      documentElement: {
        classList: {
          add: (...names: string[]) => {
            for (const name of names) {
              classes.add(name);
            }
          },
          remove: (...names: string[]) => {
            for (const name of names) {
              classes.delete(name);
            }
          },
          contains: (name: string) => classes.has(name),
        },
      },
    },
    ...(storage === undefined ? {} : { localStorage: storage }),
  };
  runInNewContext(themeInitSource(), scope);
  return [...classes].sort();
}

const saved = (value: string) => ({ getItem: (key: string) => (key === THEME_KEY ? value : null) });

describe('theme-init.js', () => {
  it('is a classic script: no import, no export, no module syntax', () => {
    const source = themeInitSource();
    expect(source).not.toMatch(/^\s*(?:import|export)\b/mu);
    expect(source).not.toMatch(/\bimport\s*[({]/u);
    expect(() => new Function(source)).not.toThrow();
  });

  it('is tiny and carries no comments', () => {
    const source = themeInitSource();
    expect(source.length).toBeLessThan(1500);
    expect(source).not.toContain('/*');
    expect(source).not.toMatch(/^\s*\/\//mu);
  });

  it('sets the saved class on the root', () => {
    expect(run(saved('dark'))).toEqual(['dark', 'site']);
    expect(run(saved('light'))).toEqual(['light', 'site']);
  });

  it('adds nothing when there is no choice or a bad one', () => {
    expect(run({ getItem: () => null })).toEqual(['site']);
    expect(run(saved('purple'))).toEqual(['site']);
  });

  it('adds nothing, and does not throw, when storage throws or is missing', () => {
    expect(
      run({
        getItem: () => {
          throw new Error('denied');
        },
      }),
    ).toEqual(['site']);
    expect(run(undefined)).toEqual(['site']);
  });
});

describe('themeInit plugin', () => {
  it('emits the script as an asset at the site root', () => {
    const emitted: { type: string; fileName: string; source: string }[] = [];
    themeInit().generateBundle.call({
      emitFile: (file) => {
        emitted.push(file);
        return 'id';
      },
    });
    expect(emitted).toEqual([
      { type: 'asset', fileName: THEME_INIT_FILE, source: themeInitSource() },
    ]);
    expect(THEME_INIT_FILE).toBe('theme-init.js');
  });

  it('serves the same script from the dev server', () => {
    let path = '';
    let handler: (request: unknown, response: never) => void = () => undefined;
    themeInit().configureServer({
      middlewares: {
        use: (route, next) => {
          path = route;
          handler = next as typeof handler;
        },
      },
    });
    const sent: string[] = [];
    handler(undefined, {
      setHeader: (name: string, value: string) => sent.push(`${name}: ${value}`),
      end: (body: string) => sent.push(body),
    } as never);
    expect(path).toBe('/theme-init.js');
    expect(sent).toEqual(['content-type: text/javascript', themeInitSource()]);
  });
});

describe('the pages that load it', () => {
  const pages = [
    '../../../apps/web/index.html',
    '../../../apps/web/extension/index.html',
    '../../../apps/extension/popup.html',
    '../../../apps/extension/studio.html',
  ];

  for (const page of pages) {
    it(`${page.replace('../../../', '')} loads it first, as a blocking classic script in <head>`, () => {
      const html = readFileSync(new URL(page, import.meta.url), 'utf8');
      const head = /<head>([\s\S]*?)<\/head>/u.exec(html)?.[1] ?? '';
      const tag = /<script\b[^>]*theme-init\.js[^>]*>/u.exec(head)?.[0] ?? '';
      expect(tag).toContain('src="/theme-init.js"');
      expect(tag).not.toMatch(/\b(?:type="module"|defer|async)\b/u);
      // Nothing that could paint, or load a module, comes before it.
      const before = head.slice(0, head.indexOf(tag));
      expect(before).not.toMatch(/<link\b[^>]*stylesheet|<script\b|<style\b/u);
    });
  }
});
