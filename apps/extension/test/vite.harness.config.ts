import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

import { panelShadowCss } from '../shadow-css.ts';

/**
 * The harness is built with the same two plugins the content build uses, so
 * its stylesheet goes through the same Tailwind compile and the same
 * shadow-root fixes. It is never part of the extension; the visual test script
 * builds it outside the repository and serves it for one run, while the
 * screenshots go to the gitignored `test-results/`.
 */
function here(path: string): string {
  return fileURLToPath(new URL(path, import.meta.url));
}

export default defineConfig({
  root: here('..'),
  base: './',
  // The harness needs no icons, fonts or fixtures; only its own bundle.
  publicDir: false,
  plugins: [tailwindcss(), panelShadowCss()],
  build: {
    target: 'es2022',
    outDir: join(tmpdir(), 'kara-panel-harness'),
    emptyOutDir: true,
    rollupOptions: { input: here('panel-harness.html') },
  },
});
