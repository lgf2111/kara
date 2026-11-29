import { readFileSync } from 'node:fs';

import ts from 'typescript';

/**
 * Emits `/theme-init.js`, the script that puts the saved light/dark class on
 * <html> before the first paint.
 *
 * Both CSPs allow `script-src 'self'` and nothing inline, so the script is a
 * file, and it has to be a classic one that blocks the parser: a module would
 * be deferred until after the page has painted in the wrong theme. A bundler
 * entry would split the logic it shares with the toggle into a chunk, and a
 * classic script cannot import. So the file is made here, from theme-mode.ts
 * itself: transpiled, `export` dropped, wrapped in a function, and ended with
 * the one call. There is no second copy of the logic to drift.
 */

export const THEME_INIT_FILE = 'theme-init.js';

const MODE_SOURCE = new URL('./theme-mode.ts', import.meta.url);

/** The script's text. */
export function themeInitSource(): string {
  const { outputText } = ts.transpileModule(readFileSync(MODE_SOURCE, 'utf8'), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      removeComments: true,
    },
  });
  const body = outputText.replace(/^export\s+/gmu, '').trim();
  return `(function () {\n${body}\napplyChoice(document.documentElement, getChoice());\n})();\n`;
}

interface ServerLike {
  readonly middlewares: {
    use(
      path: string,
      handler: (
        request: unknown,
        response: { setHeader(name: string, value: string): void; end(body: string): void },
      ) => void,
    ): unknown;
  };
}

/** A Vite plugin, typed by shape so this package needs no dependency on Vite. */
export function themeInit() {
  return {
    name: 'kara-theme-init',
    configureServer(server: ServerLike): void {
      server.middlewares.use(`/${THEME_INIT_FILE}`, (_request, response) => {
        response.setHeader('content-type', 'text/javascript');
        response.end(themeInitSource());
      });
    },
    generateBundle(this: {
      emitFile(file: { type: 'asset'; fileName: string; source: string }): string;
    }): void {
      this.emitFile({ type: 'asset', fileName: THEME_INIT_FILE, source: themeInitSource() });
    },
  };
}
