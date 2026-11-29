import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const web = fileURLToPath(new URL('..', import.meta.url));
const source = join(web, 'src');
const RELEASE_URL =
  'https://github.com/lgf2111/kara/releases/latest/download/kara-stable.zip';

function filesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist') {
      return [];
    }
    const path = join(directory, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

const sourceFiles = filesUnder(source).filter((path) => /\.(?:ts|tsx|css)$/u.test(path));

describe('the site source', () => {
  it('keeps colour values in the shared theme, not in a page file', () => {
    for (const file of sourceFiles) {
      const text = readFileSync(file, 'utf8');
      const found = text.match(/#[0-9a-f]{3,8}\b/giu) ?? [];
      expect(found, `${relative(web, file)}: ${found.join(', ')}`).toEqual([]);
    }
  });

  it('writes the release URL in exactly one place', () => {
    const hits = sourceFiles.flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return text.includes(RELEASE_URL) ? [relative(web, file)] : [];
    });
    expect(hits).toEqual([join('src', 'components', 'DownloadCta.tsx')]);
    expect(readFileSync(join(source, 'components', 'DownloadCta.tsx'), 'utf8')).toContain(
      RELEASE_URL,
    );
  });

  it('leaves the browser chrome colour to the theme plugin', () => {
    for (const page of [join(web, 'index.html'), join(web, 'extension', 'index.html'), join(web, 'youtube', 'index.html')]) {
      const html = readFileSync(page, 'utf8');
      expect(html, page).not.toContain('theme-color');
      expect(html, page).toContain('<div id="root"></div>');
    }
  });

  it('does not carry the old background hex anywhere on the site', () => {
    const oldBackground = ['#1b11', '16'].join('');
    const siteFiles = filesUnder(web).filter((path) =>
      /\.(?:html|ts|tsx|css|json|svg|md|mjs|txt)$/u.test(path),
    );
    const hits = siteFiles.filter((path) => readFileSync(path, 'utf8').includes(oldBackground));
    expect(hits).toEqual([]);
  });

  it('says the other-platforms note in exactly two places: the Studio card and the popup', () => {
    const repo = join(web, '..', '..');
    const roots = ['apps/web/src', 'apps/web/index.html', 'apps/web/extension', 'apps/extension/src'];
    const files = roots.flatMap((root) => {
      const path = join(repo, root);
      return statSync(path).isDirectory() ? filesUnder(path) : [path];
    });
    const users = files
      .filter((path) => /\.(?:ts|tsx|html)$/u.test(path))
      .filter((path) => {
        const text = readFileSync(path, 'utf8');
        return text.includes('OTHER_PLATFORMS_NOTE') || /streaming platforms/iu.test(text);
      })
      .map((path) => relative(repo, path))
      .sort();
    expect(users).toEqual([
      'apps/extension/src/popup/App.tsx',
      'apps/extension/src/popup/popup-view.ts',
      'apps/web/src/StudioPage.tsx',
    ]);
    const install = readFileSync(join(source, 'InstallPage.tsx'), 'utf8');
    expect(install).not.toMatch(/streaming|spotify|deezer|apple music/iu);
  });
});
