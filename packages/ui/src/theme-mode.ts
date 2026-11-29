/*
 * The light/dark choice. A person who has not chosen gets the system setting
 * (theme.css does that on its own, with no class). A person who has chosen
 * gets `light` or `dark` on <html>, remembered in localStorage.
 *
 * The in-page panel cannot read the popup's localStorage, so the extension
 * mirrors the same value under the same key in chrome.storage.local
 * (apps/extension/src/theme-store.ts) and reads it with `parseChoice`.
 *
 * This file is also the no-flash script. theme-init-plugin.ts turns it into
 * /theme-init.js, which runs in <head> before the first paint. That script has
 * no imports, so this file imports nothing, and every top-level declaration is
 * a function or a constant.
 */

export const THEME_KEY = 'kara.theme';

export type ThemeChoice = 'light' | 'dark';

type ReadableStorage = Pick<Storage, 'getItem'> | null;
type WritableStorage = Pick<Storage, 'setItem'> | null;
type ClassRoot = { readonly classList: Pick<DOMTokenList, 'add' | 'remove' | 'contains'> };

/** localStorage, or null where the browser refuses to hand it over. */
function pageStorage(): Storage | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

/** A stored value as a choice. Anything but `light` or `dark` means no choice. */
export function parseChoice(value: unknown): ThemeChoice | null {
  return value === 'light' || value === 'dark' ? value : null;
}

/** The saved choice. Anything else, or storage that throws, means no choice. */
export function getChoice(storage: ReadableStorage = pageStorage()): ThemeChoice | null {
  try {
    return parseChoice(storage?.getItem(THEME_KEY));
  } catch {
    return null;
  }
}

/** Remembers a choice. False when the browser would not keep it. */
export function setChoice(choice: ThemeChoice, storage: WritableStorage = pageStorage()): boolean {
  try {
    storage?.setItem(THEME_KEY, choice);
    return storage !== null;
  } catch {
    return false;
  }
}

/** Puts the choice on the root element; null leaves the system setting in charge. */
export function applyChoice(root: ClassRoot, choice: ThemeChoice | null): void {
  root.classList.remove('light', 'dark');
  if (choice !== null) {
    root.classList.add(choice);
  }
}

/** The theme on screen: the root's class when it has one, else the system's. */
export function currentTheme(root: ClassRoot, systemDark: boolean): ThemeChoice {
  if (root.classList.contains('dark')) {
    return 'dark';
  }
  if (root.classList.contains('light')) {
    return 'light';
  }
  return systemDark ? 'dark' : 'light';
}
