import { createReadStream, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

import { themeInit } from '../../packages/ui/src/theme-init-plugin.ts';
import { headersForPattern, parseHeadersFile } from './src/security-headers.ts';

const headersFile = fileURLToPath(new URL('./public/_headers', import.meta.url));
const production = headersForPattern(parseHeadersFile(readFileSync(headersFile, 'utf8')), '/*');
const themeFile = fileURLToPath(new URL('../../packages/ui/src/theme.css', import.meta.url));

/**
 * The browser chrome takes the page's own ground.
 *
 * The colours live in the token file, not in hand-written meta tags, so a
 * theme change cannot leave the address bar on the old value. They are read
 * when the config loads and written into every HTML page at build time (and in
 * dev), which is why neither shell contains a literal. There is one tag per
 * system scheme, so the bar is right before any script runs; the theme toggle
 * rewrites them once the person has chosen.
 */
function themeColour(): Plugin {
  return {
    name: 'kara-theme-colour',
    transformIndexHtml: {
      order: 'pre',
      handler() {
        const css = readFileSync(themeFile, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
        const schemes = [
          ['light', /:root\s*,\s*\.light\s*\{([^}]*)\}/u],
          ['dark', /\.dark\s*,\s*:host\s*\{([^}]*)\}/u],
        ] as const;
        return schemes.map(([scheme, selector]) => {
          const block = selector.exec(css);
          const background = /--background\s*:\s*(#[0-9a-f]{6})\s*;/iu.exec(block?.[1] ?? '');
          if (background === null) {
            throw new Error(`packages/ui/src/theme.css has no ${scheme} --background`);
          }
          return {
            tag: 'meta',
            attrs: {
              name: 'theme-color',
              content: background[1] ?? '',
              media: `(prefers-color-scheme: ${scheme})`,
            },
            injectTo: 'head-prepend' as const,
          };
        });
      },
    },
  };
}

// The dev server injects inline scripts for hot reload, which the production
// Content-Security-Policy forbids, so dev gets the isolation headers only.
// `vite preview` serves the built output and gets the full production set.
const isolationOnly = Object.fromEntries(
  Object.entries(production).filter(([name]) => name.toLowerCase().startsWith('cross-origin-')),
);

const CONTENT_TYPES = new Map([
  ['.json', 'application/json'],
  ['.onnx', 'application/octet-stream'],
  ['.wasm', 'application/wasm'],
  ['.mjs', 'text/javascript'],
  ['.js', 'text/javascript'],
  ['.jsep', 'application/octet-stream'],
  ['.wav', 'audio/wav'],
  ['.traineddata', 'application/octet-stream'],
]);

/** Size of a regular file, or null for anything else. */
function fileSize(path: string): number | null {
  try {
    const stats = statSync(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

/**
 * Serves one directory read-only under a URL prefix, for the dev server only.
 * Nothing here reaches the production build, and the spike loads every byte
 * from its own origin, so the production CSP needs no weights exception.
 */
function serveDirectory(prefix: string, root: string): Plugin {
  return {
    name: `kara-serve-${prefix.replaceAll('/', '')}`,
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(prefix, (request, response, next) => {
        const relative = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/').replace(/^\/+/u, '');
        if (relative === '' || relative.includes('..')) {
          next();
          return;
        }
        const path = `${root}/${relative}`;
        const size = fileSize(path);
        if (size === null) {
          next();
          return;
        }
        const extension = path.slice(path.lastIndexOf('.'));
        response.setHeader('content-type', CONTENT_TYPES.get(extension) ?? 'application/octet-stream');
        response.setHeader('content-length', String(size));
        response.setHeader('cache-control', 'no-cache');
        // The page is cross-origin isolated, and onnxruntime-web loads its
        // emscripten glue as a nested worker script. Chrome then requires the
        // response itself to assert COEP and CORP, reporting
        // CoepFrameResourceNeedsCoepHeader otherwise. Without these the fetch
        // is blocked, InferenceSession.create never settles, and the renderer
        // sits idle forever instead of raising an error.
        response.setHeader('cross-origin-embedder-policy', 'require-corp');
        response.setHeader('cross-origin-resource-policy', 'cross-origin');
        response.setHeader('access-control-allow-origin', '*');
        createReadStream(path).pipe(response);
      });
    },
  };
}

const require = createRequire(import.meta.url);
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const ortDist = require.resolve('onnxruntime-web').replace(/\/[^/]+$/u, '');

export default defineConfig({
  // The studio page runs the extension's panel and engine, which have an
  // edition switch: this is the edition with no Duet helper and no Practice,
  // so nothing on the page has a code path to anywhere but this origin.
  define: { __KARA_STABLE__: 'true' },
  plugins: [
    themeColour(),
    themeInit(),
    react(),
    tailwindcss(),
    // Weights live at a same-origin path, which is the arrangement M1 chose:
    // production will serve /weights/* from R2 behind the same host, so no CSP
    // exception is ever needed. In dev it comes from the gitignored models/.
    serveDirectory('/weights', `${repoRoot}models`),
    serveDirectory('/spike-ort', ortDist),
  ],
  server: { headers: isolationOnly },
  preview: { headers: production },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // The studio, the install page and the YouTube guide are the whole site.
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        extension: fileURLToPath(new URL('./extension/index.html', import.meta.url)),
        youtube: fileURLToPath(new URL('./youtube/index.html', import.meta.url)),
      },
    },
  },
});
