/**
 * "My own sources": rules the person writes, that tell Kara where a page's
 * audio is.
 *
 * A rule is a name, the pages it is for (Chrome match patterns), and code the
 * person typed or chose from a file of their own. Kara fetches no rules (the
 * GitHub edition's built-in one is `SITE_RULE` in `manifest.ts`, not here): the
 * code is the person's, kept in `chrome.storage.local`, and
 * run through `chrome.userScripts` in the page itself, only on matching pages.
 * It finds the audio address however it likes and calls
 * `kara.report({ url, mimeType?, contentLength?, title? })`; the panel's
 * script hears that and Kara downloads the address as it would any other.
 */

export const RULES_KEY = 'kara.rules';

export interface Rule {
  readonly id: string;
  readonly name: string;
  readonly matches: readonly string[];
  readonly code: string;
  readonly enabled: boolean;
}

/** Big enough for any reasonable extractor, small enough for storage. */
export const MAX_CODE_LENGTH = 100_000;

/**
 * A Chrome match pattern for web pages: http, https or `*` as the scheme, a
 * host or `*.` host, and a path. Nothing broader such as `<all_urls>`.
 */
export function validPattern(pattern: string): boolean {
  return /^(https?|\*):\/\/(\*|(\*\.)?[a-z0-9.-]+(:\d{1,5})?)\/\S*$/iu.test(pattern);
}

/** The patterns typed one per line, or the first bad one. */
export function parsePatterns(text: string): { matches: string[] } | { bad: string } {
  const matches = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const bad = matches.find((line) => !validPattern(line));
  return bad === undefined ? { matches } : { bad };
}

/** A stored list, trusted for nothing. */
export function normaliseRules(value: unknown): Rule[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item: unknown): Rule[] => {
    if (typeof item !== 'object' || item === null) {
      return [];
    }
    const rule = item as Partial<Record<keyof Rule, unknown>>;
    if (
      typeof rule.id !== 'string' ||
      !/^rule-[a-z0-9-]{1,40}$/u.test(rule.id) ||
      typeof rule.name !== 'string' ||
      typeof rule.code !== 'string' ||
      rule.code.length > MAX_CODE_LENGTH ||
      !Array.isArray(rule.matches)
    ) {
      return [];
    }
    const matches = rule.matches.filter(
      (match): match is string => typeof match === 'string' && validPattern(match),
    );
    return matches.length === 0
      ? []
      : [{ id: rule.id, name: rule.name.slice(0, 80), matches, code: rule.code, enabled: rule.enabled !== false }];
  });
}

/**
 * What runs in the page: `kara.report` wrapped around the person's code.
 * The last report is said again when the panel's script asks, since a rule
 * may run before that script has loaded.
 */
export function ruleScript(code: string): string {
  return `(() => {
  let last = null;
  const post = () => {
    if (last !== null) window.postMessage({ kara: 'kara/1', stream: last }, location.origin);
  };
  window.addEventListener('message', (event) => {
    if (event.source === window && event.data && event.data.kara === 'kara/1' && event.data.request === 'stream') post();
  });
  const kara = Object.freeze({
    report(info) {
      if (info === null || typeof info !== 'object' || typeof info.url !== 'string') return;
      last = {
        url: info.url,
        mimeType: typeof info.mimeType === 'string' ? info.mimeType : undefined,
        contentLength: Number.isFinite(info.contentLength) ? info.contentLength : undefined,
        title: typeof info.title === 'string' ? info.title : undefined,
        page: location.href,
      };
      post();
    },
  });
${code}
})();
`;
}

/** The export file: every rule, as data, so it can be read before it is used again. */
export function exportRules(rules: readonly Rule[]): string {
  return JSON.stringify(
    rules.map(({ name, matches, code, enabled }) => ({ name, matches, code, enabled })),
    null,
    2,
  );
}

export async function readRules(): Promise<Rule[]> {
  return normaliseRules((await chrome.storage.local.get(RULES_KEY))[RULES_KEY]);
}

export async function writeRules(rules: readonly Rule[]): Promise<void> {
  await chrome.storage.local.set({ [RULES_KEY]: rules });
}

/**
 * Whether Chrome will run user scripts: the permission is granted and the
 * person has turned on "Allow user scripts" for Kara. The API throws without
 * the toggle, which is the documented way to tell.
 */
export async function userScriptsReady(): Promise<boolean> {
  try {
    await chrome.userScripts.getScripts();
    return true;
  } catch {
    return false;
  }
}

/** Registers exactly the enabled rules. Throws when user scripts are off. */
export async function syncRules(rules: readonly Rule[]): Promise<void> {
  await chrome.userScripts.unregister();
  const on = rules.filter((rule) => rule.enabled);
  if (on.length > 0) {
    await chrome.userScripts.register(
      on.map((rule) => ({
        id: rule.id,
        matches: [...rule.matches],
        js: [{ code: ruleScript(rule.code) }],
        world: 'MAIN' as const,
        runAt: 'document_start' as const,
      })),
    );
  }
}
