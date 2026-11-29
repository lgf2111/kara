import { isSongId } from './protocol.ts';
import { parseHelperBase } from './source.ts';

/**
 * How the person said the audio gets in, in `chrome.storage.local`.
 *
 * `done` is whether the first-run page has been finished; `helper` is the
 * loopback address of their own helper program, or null. With no helper the
 * audio comes from the person's own source rules, or a file they choose.
 */
export interface SourceSetting {
  readonly done: boolean;
  readonly helper: string | null;
}

export const SOURCE_KEY = 'kara.source';

export const NO_SOURCE: SourceSetting = { done: false, helper: null };

/** A stored value, trusted for nothing: an address must still pass the check. */
export function normaliseSource(value: unknown): SourceSetting {
  if (typeof value !== 'object' || value === null) {
    return NO_SOURCE;
  }
  const stored = value as { done?: unknown; helper?: unknown };
  return {
    done: stored.done === true,
    helper: typeof stored.helper === 'string' ? parseHelperBase(stored.helper) : null,
  };
}

export async function readSource(): Promise<SourceSetting> {
  try {
    const stored = await chrome.storage.local.get(SOURCE_KEY);
    return normaliseSource(stored[SOURCE_KEY]);
  } catch {
    return NO_SOURCE;
  }
}

export async function writeSource(setting: SourceSetting): Promise<void> {
  await chrome.storage.local.set({ [SOURCE_KEY]: normaliseSource(setting) });
}

/** Calls back whenever the setting changes, so an open panel follows it. */
export function watchSource(onChange: (setting: SourceSetting) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ): void => {
    if (area === 'local' && Object.hasOwn(changes, SOURCE_KEY)) {
      onChange(normaliseSource(changes[SOURCE_KEY]?.newValue));
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => {
    chrome.storage.onChanged.removeListener(listener);
  };
}

/**
 * Which file a page was played from, so coming back to it plays the stems
 * already cached for that file. Keyed by the page key; the duration is the
 * file's, for the length warning.
 */
export const PAGES_KEY = 'kara.pages';

/** Enough for a long history without the map growing without end. */
const PAGES_LIMIT = 500;

export interface PageMemory {
  readonly songId: string;
  readonly duration: number | null;
}

function pagesOf(value: unknown): Record<string, PageMemory> {
  return typeof value === 'object' && value !== null ? (value as Record<string, PageMemory>) : {};
}

export async function readPageMemory(page: string): Promise<PageMemory | null> {
  try {
    const stored = pagesOf((await chrome.storage.local.get(PAGES_KEY))[PAGES_KEY])[page];
    if (stored === undefined || !isSongId(stored.songId)) {
      return null;
    }
    return {
      songId: stored.songId,
      duration: typeof stored.duration === 'number' && Number.isFinite(stored.duration)
        ? stored.duration
        : null,
    };
  } catch {
    return null;
  }
}

export async function rememberPage(page: string, memory: PageMemory): Promise<void> {
  const pages = pagesOf((await chrome.storage.local.get(PAGES_KEY))[PAGES_KEY]);
  const rest = { ...pages };
  delete rest[page];
  // Newest last, so the oldest page is the one that falls off.
  const kept = Object.entries(rest).slice(-(PAGES_LIMIT - 1));
  await chrome.storage.local.set({ [PAGES_KEY]: { ...Object.fromEntries(kept), [page]: memory } });
}
