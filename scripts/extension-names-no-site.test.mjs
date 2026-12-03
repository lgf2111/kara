// The extension and everything built from it name no video site: the site
// guides live on the website. This sits outside apps/extension so that the
// folder itself holds no such word, not even in this check.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const extension = fileURLToPath(new URL('../apps/extension', import.meta.url));
const NAMES = /youtube|youtu\.be|googlevideo|ytimg|innertube|visionos/iu;

// A GitHub-edition build (`--youtube`) names its site on purpose; the guard is
// for the source and the Web Store build.
const githubBuild = existsSync(join(extension, 'dist', 'site-rule.js'));

/** @param {string} directory @returns {string[]} */
function filesUnder(directory) {
  return readdirSync(directory).flatMap((name) => {
    if (name === 'node_modules' || (githubBuild && name === 'dist')) {
      return [];
    }
    const path = join(directory, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe('the extension', () => {
  it('names no video site in its source, tests, pages or build', () => {
    const hits = filesUnder(extension)
      .filter((path) => /\.(?:ts|tsx|js|mjs|json|html|css|md|txt)$/u.test(path))
      .filter((path) => NAMES.test(readFileSync(path, 'utf8')))
      .map((path) => relative(extension, path));
    expect(hits).toEqual([]);
  });
});
