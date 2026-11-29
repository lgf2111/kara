import { parseChoice, THEME_KEY, type ThemeChoice } from '@kara/ui/theme-mode';

/**
 * The light/dark choice, in `chrome.storage.local`.
 *
 * The popup keeps its choice in its own localStorage, which is what lets
 * theme-init.js paint the popup in the right theme before any script runs. A
 * content script cannot read the popup's localStorage, so the popup also
 * writes the same value under the same key here, and the panel over the video
 * reads it. Local rather than sync, like the localStorage it mirrors: the
 * choice belongs to this screen, not to every machine somebody signs in to.
 *
 * No value means no choice, and the panel follows the system setting. A read
 * that fails means the same thing, so a broken storage never stops the panel.
 */

export async function readTheme(): Promise<ThemeChoice | null> {
  try {
    return parseChoice((await chrome.storage.local.get(THEME_KEY))[THEME_KEY]);
  } catch {
    return null;
  }
}

export async function writeTheme(choice: ThemeChoice): Promise<void> {
  await chrome.storage.local.set({ [THEME_KEY]: choice });
}

/** Calls back whenever the choice changes, so an open panel repaints at once. */
export function watchTheme(onChange: (choice: ThemeChoice | null) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ): void => {
    if (area === 'local' && Object.hasOwn(changes, THEME_KEY)) {
      onChange(parseChoice(changes[THEME_KEY]?.newValue));
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => {
    chrome.storage.onChanged.removeListener(listener);
  };
}
