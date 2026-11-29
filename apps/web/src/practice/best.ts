/**
 * The best practice score per song, kept in localStorage on this device under
 * its own key, apart from the song list's notes and the lyrics in them. Only
 * a number and a date per song; nothing is sent anywhere. Every call fails
 * quietly: a best score is a nicety.
 */

export const PRACTICE_BEST_KEY = 'kara.studio.practice';

export interface BestScore {
  /** Out of 100. */
  readonly score: number;
  /** When it was set, in milliseconds since 1970. */
  readonly at: number;
}

/** Just the part of Storage this needs. */
export type BestStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function readAll(storage: BestStorage): Record<string, BestScore> {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(PRACTICE_BEST_KEY) ?? '{}');
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, BestScore> = {};
    for (const [songId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const { s, t } = (value ?? {}) as Record<string, unknown>;
      if (typeof s === 'number' && Number.isFinite(s) && s >= 0 && s <= 100 && typeof t === 'number' && Number.isFinite(t)) {
        out[songId] = { score: Math.round(s), at: t };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeAll(storage: BestStorage, all: Record<string, BestScore>): void {
  try {
    if (Object.keys(all).length === 0) {
      storage.removeItem(PRACTICE_BEST_KEY);
      return;
    }
    storage.setItem(
      PRACTICE_BEST_KEY,
      JSON.stringify(Object.fromEntries(Object.entries(all).map(([songId, best]) => [songId, { s: best.score, t: best.at }]))),
    );
  } catch {
    // Full or refused: the score still showed.
  }
}

export const bestFor = (storage: BestStorage, songId: string): BestScore | null => readAll(storage)[songId] ?? null;

/** Every song's best, for the list of songs. */
export const allBest = (storage: BestStorage): Readonly<Record<string, BestScore>> => readAll(storage);

/**
 * Keeps `score` when it beats the song's best. Says what the best is now,
 * and whether this was it.
 */
export function recordBest(storage: BestStorage, songId: string, score: number, at: number): { readonly best: BestScore; readonly isNew: boolean; readonly previous: BestScore | null } {
  const all = readAll(storage);
  const previous = all[songId] ?? null;
  const rounded = Math.round(Math.min(100, Math.max(0, score)));
  if (previous !== null && previous.score >= rounded) {
    return { best: previous, isNew: false, previous };
  }
  const best = { score: rounded, at };
  writeAll(storage, { ...all, [songId]: best });
  return { best, isNew: true, previous };
}

/** Drops the best scores of songs that are no longer kept. */
export function keepBestOnly(storage: BestStorage, songIds: readonly string[]): void {
  const all = readAll(storage);
  const kept = Object.fromEntries(Object.entries(all).filter(([songId]) => songIds.includes(songId)));
  if (Object.keys(kept).length !== Object.keys(all).length) {
    writeAll(storage, kept);
  }
}

/** The localStorage of this page, or null where it cannot be reached. */
export function pageStorage(): BestStorage | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}
