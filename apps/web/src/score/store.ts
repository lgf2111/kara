/**
 * An imported score as it is kept with a song: in IndexedDB on this device,
 * one record per song id, never in localStorage and never sent anywhere. It
 * goes when its song goes (the song list tells the store), and with Clear all.
 *
 * Reading is strict: a record that is not exactly this shape is no score.
 *
 * Version 1, a plain object:
 *
 *   { v: 1, name, duration,
 *     tracks: [{ i, n, d: 0 | 1, notes: [start, end, midi, velocity, ...] }],
 *     a: <track index | null>, b: <track index | null>, names: "ab" | "mf",
 *     m?: { s: [score seconds], t: [song seconds] }, f?: <shift seconds>,
 *     q?: { l: "good" | "check", r: <rate>, k: <semitones>, w: [from, to, ...] } }
 */

import type { PartNames } from '../lyrics/singers.ts';
import type { FitLevel } from './fit.ts';
import { MAX_MIDI_NOTES, MAX_MIDI_TRACKS, type ScoreNote } from './smf.ts';
import { offsetMap, shiftMap, validMap, type TimeMap } from './timemap.ts';

export const SCORE_FORMAT = 1;

/** A track kept with the score: the notes, no more. */
export interface KeptTrack {
  readonly index: number;
  readonly name: string;
  readonly drums: boolean;
  readonly notes: readonly ScoreNote[];
}

export interface KeptFit {
  readonly level: Exclude<FitLevel, 'poor'>;
  readonly rate: number;
  readonly transpose: number;
  /** Stretches of the score, in its seconds, that did not fit. */
  readonly weak: readonly (readonly [number, number])[];
}

export interface SongScore {
  /** The file's name, for the row. */
  readonly name: string;
  readonly duration: number;
  readonly tracks: readonly KeptTrack[];
  /** Track index of each part, or null. */
  readonly a: number | null;
  readonly b: number | null;
  readonly names: PartNames;
  /** The score clock to the song clock; null until a start is tapped or a fit is run. */
  readonly map: TimeMap | null;
  /** Seconds added on top of the map by the nudge buttons. */
  readonly shift: number;
  readonly fit: KeptFit | null;
}

/** The map in use: the stored one, or none at all, moved by the shift. */
export const effectiveMap = (score: SongScore): TimeMap => shiftMap(score.map ?? offsetMap(0), score.shift);

/** The notes of a part, or none. */
export const partNotes = (score: SongScore, part: 'a' | 'b'): readonly ScoreNote[] => {
  const index = score[part];
  return index === null ? [] : (score.tracks.find((track) => track.index === index)?.notes ?? []);
};

const MAX_SHIFT = 3600;
const MAX_NAME = 200;

export function encodeScore(score: SongScore): Record<string, unknown> {
  const r3 = (value: number): number => Math.round(value * 1000) / 1000;
  return {
    v: SCORE_FORMAT,
    name: score.name.slice(0, MAX_NAME),
    duration: r3(score.duration),
    tracks: score.tracks.map((track) => ({
      i: track.index,
      n: track.name,
      d: track.drums ? 1 : 0,
      notes: track.notes.flatMap((note) => [r3(note.start), r3(note.end), note.midi, note.velocity]),
    })),
    a: score.a,
    b: score.b,
    names: score.names,
    ...(score.map === null ? {} : { m: { s: score.map.score.map(r3), t: score.map.song.map(r3) } }),
    ...(score.shift === 0 ? {} : { f: r3(score.shift) }),
    ...(score.fit === null ? {} : { q: { l: score.fit.level, r: r3(score.fit.rate), k: score.fit.transpose, w: score.fit.weak.flatMap(([from, to]) => [r3(from), r3(to)]) } }),
  };
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const index = (value: unknown): value is number | null => value === null || (Number.isInteger(value) && (value as number) >= 0);

export function decodeScore(value: unknown): SongScore | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { v, name, duration, tracks, a, b, names, m, f, q } = value as Record<string, unknown>;
  if (
    v !== SCORE_FORMAT ||
    typeof name !== 'string' ||
    !finite(duration) ||
    duration < 0 ||
    !Array.isArray(tracks) ||
    tracks.length > MAX_MIDI_TRACKS ||
    !index(a) ||
    !index(b) ||
    (names !== 'ab' && names !== 'mf') ||
    (f !== undefined && (!finite(f) || Math.abs(f) > MAX_SHIFT))
  ) {
    return null;
  }
  let total = 0;
  const kept: KeptTrack[] = [];
  for (const raw of tracks as unknown[]) {
    if (typeof raw !== 'object' || raw === null) {
      return null;
    }
    const track = raw as Record<string, unknown>;
    const flat = track['notes'];
    if (!Number.isInteger(track['i']) || typeof track['n'] !== 'string' || (track['d'] !== 0 && track['d'] !== 1) || !Array.isArray(flat) || flat.length % 4 !== 0) {
      return null;
    }
    total += flat.length / 4;
    if (total > MAX_MIDI_NOTES) {
      return null;
    }
    const notes: ScoreNote[] = [];
    for (let at = 0; at < flat.length; at += 4) {
      const [start, end, midi, velocity] = flat.slice(at, at + 4) as unknown[];
      if (!finite(start) || !finite(end) || !finite(midi) || !finite(velocity) || start < 0 || end < start || midi < 0 || midi > 127) {
        return null;
      }
      notes.push({ start, end, midi, velocity });
    }
    kept.push({ index: track['i'] as number, name: track['n'], drums: track['d'] === 1, notes });
  }
  let map: TimeMap | null = null;
  if (m !== undefined) {
    const { s, t } = (m ?? {}) as Record<string, unknown>;
    if (!Array.isArray(s) || !Array.isArray(t) || !s.every(finite) || !t.every(finite)) {
      return null;
    }
    map = { score: s as number[], song: t as number[] };
    if (!validMap(map)) {
      return null;
    }
  }
  let fit: KeptFit | null = null;
  if (q !== undefined) {
    const { l, r, k, w } = (q ?? {}) as Record<string, unknown>;
    if ((l !== 'good' && l !== 'check') || !finite(r) || !finite(k) || !Array.isArray(w) || w.length % 2 !== 0 || !w.every(finite)) {
      return null;
    }
    const weak: [number, number][] = [];
    for (let at = 0; at < w.length; at += 2) {
      weak.push([w[at] as number, w[at + 1] as number]);
    }
    fit = { level: l, rate: r, transpose: k, weak };
  }
  return { name, duration, tracks: kept, a, b, names, map, shift: f ?? 0, fit };
}

/** Where scores are kept. Every method fails quietly: a score is a convenience. */
export interface ScoreStore {
  load(songId: string): Promise<SongScore | null>;
  /** Keeps a score with a song, or removes it with null. False when it was not kept. */
  save(songId: string, score: SongScore | null): Promise<boolean>;
  /** Drops the scores of songs that are no longer in the list. */
  keepOnly(songIds: readonly string[]): Promise<void>;
  clear(): Promise<void>;
}

/** Scores held in this tab's memory, for a browser with no IndexedDB and for tests. */
export function createMemoryScoreStore(): ScoreStore & { readonly records: Map<string, unknown> } {
  const records = new Map<string, unknown>();
  return {
    records,
    load: (songId) => Promise.resolve(decodeScore(records.get(songId))),
    save: (songId, score) => {
      if (score === null) {
        records.delete(songId);
      } else {
        records.set(songId, structuredClone(encodeScore(score)));
      }
      return Promise.resolve(true);
    },
    keepOnly: (songIds) => {
      for (const key of [...records.keys()]) {
        if (!songIds.includes(key)) {
          records.delete(key);
        }
      }
      return Promise.resolve();
    },
    clear: () => {
      records.clear();
      return Promise.resolve();
    },
  };
}

const DB_NAME = 'kara-scores';
const STORE = 'scores';

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('IndexedDB failed'));
    });
  });

const finished = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.addEventListener('complete', () => {
      resolve();
    });
    const fail = (): void => {
      reject(transaction.error ?? new Error('IndexedDB failed'));
    };
    transaction.addEventListener('error', fail);
    transaction.addEventListener('abort', fail);
  });

/** Scores in IndexedDB: one record per song id. */
export function createIndexedDbScoreStore(factory: IDBFactory | undefined = globalThis.indexedDB as IDBFactory | undefined): ScoreStore {
  let opened: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    if (factory === undefined) {
      return Promise.reject(new Error('No IndexedDB'));
    }
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DB_NAME, 1);
      request.addEventListener('upgradeneeded', () => {
        request.result.createObjectStore(STORE);
      });
      request.addEventListener('success', () => {
        resolve(request.result);
      });
      request.addEventListener('error', () => {
        opened = null;
        reject(request.error ?? new Error('IndexedDB failed'));
      });
    });
    return opened;
  };
  const objects = async (mode: IDBTransactionMode): Promise<{ store: IDBObjectStore; transaction: IDBTransaction }> => {
    const transaction = (await open()).transaction(STORE, mode);
    return { store: transaction.objectStore(STORE), transaction };
  };
  return {
    load: async (songId) => {
      try {
        const { store } = await objects('readonly');
        return decodeScore(await done(store.get(songId)));
      } catch {
        return null;
      }
    },
    save: async (songId, score) => {
      try {
        const { store, transaction } = await objects('readwrite');
        if (score === null) {
          store.delete(songId);
        } else {
          store.put(encodeScore(score), songId);
        }
        await finished(transaction);
        return true;
      } catch {
        return false;
      }
    },
    keepOnly: async (songIds) => {
      try {
        const { store, transaction } = await objects('readwrite');
        const keys = await done(store.getAllKeys());
        for (const key of keys) {
          if (typeof key !== 'string' || !songIds.includes(key)) {
            store.delete(key);
          }
        }
        await finished(transaction);
      } catch {
        // Nothing to tidy, or nowhere to tidy it.
      }
    },
    clear: async () => {
      try {
        const { store, transaction } = await objects('readwrite');
        store.clear();
        await finished(transaction);
      } catch {
        // As above.
      }
    },
  };
}
