/**
 * The popup's small window onto the stem cache.
 *
 * The engine's store lives under `cache/`, but pulling that whole module into
 * the popup would also pull in the duet sidecar and its code, which the stable
 * edition must not carry. The popup only needs two facts: how many bytes the
 * index says are saved, and how to remove the cache root. This file reads the
 * same `kara-cache/index.json` the engine writes and removes the same
 * directory, without importing the engine.
 */

const CACHE_DIRECTORY = 'kara-cache';
const CACHE_INDEX = 'index.json';
const CACHE_INDEX_TEMP = 'index.json.tmp';
/** The same self-imposed limit the engine's store uses. */
const CACHE_LIMIT_BYTES = 1024 * 1024 * 1024;

export interface PopupCacheUsage {
  readonly bytes: number;
  readonly count: number;
  readonly limitBytes: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function entriesOf(text: string): readonly unknown[] {
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed;
    }
    if (isRecord(parsed) && parsed['version'] === 2 && Array.isArray(parsed['entries'])) {
      return parsed['entries'] as readonly unknown[];
    }
  } catch {
    // A damaged index is an empty cache as far as a readout is concerned.
  }
  return [];
}

async function indexText(name: string): Promise<string | null> {
  const root = await navigator.storage.getDirectory();
  let directory: FileSystemDirectoryHandle;
  try {
    directory = await root.getDirectoryHandle(CACHE_DIRECTORY);
  } catch {
    return null;
  }
  try {
    const handle = await directory.getFileHandle(name);
    return await (await handle.getFile()).text();
  } catch {
    return null;
  }
}

export async function readStemCacheUsage(): Promise<PopupCacheUsage> {
  let entries: readonly unknown[] = [];
  const main = await indexText(CACHE_INDEX);
  if (main !== null) {
    entries = entriesOf(main);
  }
  if (entries.length === 0) {
    const temp = await indexText(CACHE_INDEX_TEMP);
    if (temp !== null) {
      entries = entriesOf(temp);
    }
  }
  let bytes = 0;
  let count = 0;
  for (const item of entries) {
    if (!isRecord(item) || item['complete'] !== true) {
      continue;
    }
    const size = item['bytes'];
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
      continue;
    }
    bytes += Math.floor(size);
    count += 1;
  }
  return { bytes, count, limitBytes: CACHE_LIMIT_BYTES };
}

export async function clearStemCache(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  try {
    await root.removeEntry(CACHE_DIRECTORY, { recursive: true });
  } catch {
    // A missing directory is already clear; a held one is retried next time.
  }
}
