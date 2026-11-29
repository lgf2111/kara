import {
  createOpusStemCodec,
  OPUS_BITRATE,
  OPUS_CODEC_ID,
  OPUS_CODEC_RATE,
} from '../cache/codec.ts';
import { CACHE_FORMAT_VERSION, type CachedEntry } from '../cache/entry.ts';
import { createOpfsCacheMetadata } from '../cache/metadata-opfs.ts';
import { createOpfsCacheFiles } from '../cache/opfs.ts';
import { createStemCache, type StemCache } from '../cache/store.ts';
import type { StemCacheStore } from '../offscreen/stem-cache-session.ts';
import { SAMPLE_RATE, SEPARATION_MODEL_VERSION } from '../separation/model.ts';
import { createMemoryStemStore } from './memory-cache.ts';

/**
 * The website's list of songs already separated, kept on the visitor's device.
 *
 * The stems themselves live in the extension's own stem cache (OPFS, Opus),
 * the same code and the same format, on this site's origin instead of the
 * extension's. This module adds only what a list of songs needs on top of it:
 * a cap, oldest out first, and a small note per song the cache has no field
 * for (the file's full name and the picture of the waveform).
 *
 * When the browser cannot write OPFS or has no Opus encoder, the studio keeps
 * working as it did before there was a list: one song in this tab's memory,
 * separated again next time. `persistent` says which of the two this is, so
 * the page can say so.
 */

/** The most songs the list keeps. */
export const HISTORY_SONG_LIMIT = 20;

/**
 * The most bytes the list keeps. A four-minute song is about 15 MB as Opus,
 * so twenty ordinary songs fit well inside this; a few very long ones do not.
 */
export const HISTORY_BYTE_LIMIT = 500_000_000;

/** Where the per-song notes are kept. */
export const HISTORY_NOTES_KEY = 'kara.studio.songs';

/** One row of the list. */
export interface HistorySong {
  readonly key: string;
  /** The id a file of the same content is saved under. */
  readonly songId: string;
  /** The file name without its extension. */
  readonly title: string;
  /** The file name as it was picked. */
  readonly fileName: string;
  readonly seconds: number;
  /** What the four stems take on this device. */
  readonly bytes: number;
  /** Epoch milliseconds. */
  readonly addedAt: number;
}

export interface HistoryListing {
  /** Newest first. */
  readonly songs: readonly HistorySong[];
  readonly bytes: number;
}

/** What the cache has no field for, kept per entry key. */
export interface HistoryNote {
  readonly fileName: string;
  /** The waveform's peaks, one byte each, base64. Empty when there were none. */
  readonly peaks: string;
  /**
   * The song's timed lyrics, when the person added some: plain JSON whose
   * shape the lyrics card owns and checks. It lives in the note so it goes
   * when the song goes.
   */
  readonly lyrics?: unknown;
}

/** Where the notes live: localStorage on the page, a map in a test. */
export interface HistoryNotes {
  read(): Readonly<Record<string, HistoryNote>>;
  write(notes: Readonly<Record<string, HistoryNote>>): void;
}

export interface SongHistory {
  /** False when the songs are only held in this tab's memory. */
  readonly persistent: boolean;
  readonly songLimit: number;
  readonly byteLimit: number;
  /** What the engine reads and writes the stems through. */
  readonly cache: StemCacheStore;
  /** Tidies what an interrupted write or an older version left behind. */
  prepare(): Promise<void>;
  list(): Promise<HistoryListing>;
  /** True when a file with this id opens without separating. */
  has(songId: string): Promise<boolean>;
  find(key: string): Promise<HistorySong | null>;
  /**
   * Records the note for a song the engine has just saved or found, then
   * drops the oldest songs until the list is inside its caps. Returns what
   * was dropped, so the page can say so.
   */
  remember(
    songId: string,
    details: { readonly fileName: string; readonly peaks: Float32Array | null },
  ): Promise<readonly HistorySong[]>;
  /** The waveform picture saved with a song, or null. */
  peaks(key: string): Float32Array | null;
  /** The lyrics kept with a song, as they were stored, or null. */
  lyrics(songId: string): Promise<unknown>;
  /**
   * Keeps lyrics with a saved song, or removes them with null. False when the
   * song is not kept on this device, or the browser refused the write.
   */
  setLyrics(songId: string, lyrics: unknown): Promise<boolean>;
  remove(key: string): Promise<void>;
  clear(): Promise<void>;
}

export interface SongHistoryOptions {
  /** The stem cache to keep songs in, or null for this tab's memory only. */
  readonly cache: StemCache | null;
  readonly notes: HistoryNotes;
  readonly songLimit?: number;
  readonly byteLimit?: number;
  /**
   * Kept beside the songs and removed with them: told which songs remain
   * after any removal, and told to empty itself with the list.
   */
  readonly scores?: {
    keepOnly(songIds: readonly string[]): Promise<void>;
    clear(): Promise<void>;
  };
}

/** Peaks as bytes: a picture needs 256 heights, not a float each. */
export function encodePeaks(peaks: Float32Array | null): string {
  if (peaks === null || peaks.length === 0) {
    return '';
  }
  let loudest = 0;
  for (const peak of peaks) {
    loudest = Math.max(loudest, Number.isFinite(peak) ? peak : 0);
  }
  const scale = loudest > 0 ? 255 / loudest : 0;
  let text = '';
  for (const peak of peaks) {
    const safe = Number.isFinite(peak) ? Math.max(0, peak) : 0;
    text += String.fromCharCode(Math.min(255, Math.round(safe * scale)));
  }
  return btoa(text);
}

export function decodePeaks(encoded: string): Float32Array | null {
  if (encoded === '') {
    return null;
  }
  try {
    const text = atob(encoded);
    const peaks = new Float32Array(text.length);
    for (let index = 0; index < text.length; index += 1) {
      peaks[index] = text.charCodeAt(index) / 255;
    }
    return peaks;
  } catch {
    return null;
  }
}

/** The notes in localStorage. A page that cannot write there still works. */
export function localStorageNotes(storage: Storage = localStorage): HistoryNotes {
  return {
    read: () => {
      try {
        const parsed: unknown = JSON.parse(storage.getItem(HISTORY_NOTES_KEY) ?? '{}');
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return {};
        }
        const notes: Record<string, HistoryNote> = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          const record =
            typeof value === 'object' && value !== null
              ? (value as Record<string, unknown>)
              : {};
          if (typeof record['fileName'] === 'string' && typeof record['peaks'] === 'string') {
            const lyrics = record['lyrics'];
            notes[key] =
              typeof lyrics === 'object' && lyrics !== null
                ? { fileName: record['fileName'], peaks: record['peaks'], lyrics }
                : { fileName: record['fileName'], peaks: record['peaks'] };
          }
        }
        return notes;
      } catch {
        return {};
      }
    },
    write: (notes) => {
      try {
        if (Object.keys(notes).length === 0) {
          storage.removeItem(HISTORY_NOTES_KEY);
        } else {
          storage.setItem(HISTORY_NOTES_KEY, JSON.stringify(notes));
        }
      } catch {
        // The notes are the name and the picture; a song without them still opens.
      }
    },
  };
}

/** True when the entry was written by the model and format this build reads. */
const current = (entry: CachedEntry): boolean =>
  entry.modelVersion === SEPARATION_MODEL_VERSION && entry.formatVersion === CACHE_FORMAT_VERSION;

export function createSongHistory(options: SongHistoryOptions): SongHistory {
  const songLimit = Math.max(1, options.songLimit ?? HISTORY_SONG_LIMIT);
  const byteLimit = Math.max(1, options.byteLimit ?? HISTORY_BYTE_LIMIT);
  const notes = options.notes;
  const stems = options.cache;
  const cache: StemCacheStore = stems ?? createMemoryStemStore();

  const query = (songId: string) => ({
    videoId: songId,
    modelVersion: SEPARATION_MODEL_VERSION,
    formatVersion: CACHE_FORMAT_VERSION,
    sampleRate: SAMPLE_RATE,
  });

  const songOf = (entry: CachedEntry, all: Readonly<Record<string, HistoryNote>>): HistorySong => ({
    key: entry.key,
    songId: entry.videoId,
    title: entry.title === '' ? entry.videoId : entry.title,
    fileName: all[entry.key]?.fileName ?? entry.title,
    seconds: entry.durationFrames / entry.sampleRate,
    bytes: entry.bytes,
    addedAt: entry.createdAt,
  });

  const entries = async (): Promise<readonly CachedEntry[]> =>
    stems === null ? [] : (await stems.listEntries()).filter(current);

  /** Drops what is kept beside a song once the song is gone. Never a reason to fail. */
  const tidyScores = async (): Promise<void> => {
    if (stems === null || options.scores === undefined) {
      return;
    }
    try {
      await options.scores.keepOnly((await list()).songs.map((song) => song.songId));
    } catch {
      // The score is a convenience; the list is what matters.
    }
  };

  const forget = (keys: readonly string[]): void => {
    const all = { ...notes.read() };
    let changed = false;
    for (const key of keys) {
      if (key in all) {
        delete all[key];
        changed = true;
      }
    }
    if (changed) {
      notes.write(all);
    }
  };

  const list = async (): Promise<HistoryListing> => {
    const all = notes.read();
    const songs = (await entries())
      .map((entry) => songOf(entry, all))
      .sort((left, right) => right.addedAt - left.addedAt || left.key.localeCompare(right.key));
    return { songs, bytes: songs.reduce((sum, song) => sum + song.bytes, 0) };
  };

  return {
    persistent: stems !== null,
    songLimit,
    byteLimit,
    cache,

    prepare: async () => {
      if (stems === null) {
        return;
      }
      await stems.cleanupInterruptedWrites();
      // An entry from another model or format can never be opened by this
      // build, so it would only take room and a row.
      for (const entry of await stems.listEntries()) {
        if (!current(entry)) {
          await stems.removeEntry(entry.key);
        }
      }
      // Notes whose song is gone are dropped with it.
      const keys = new Set((await stems.listEntries()).map((entry) => entry.key));
      forget(Object.keys(notes.read()).filter((key) => !keys.has(key)));
      await tidyScores();
    },

    list,

    has: async (songId) => (await cache.findEntry(query(songId)).catch(() => null)) !== null,

    find: async (key) => (await list()).songs.find((song) => song.key === key) ?? null,

    remember: async (songId, details) => {
      if (stems === null) {
        return [];
      }
      const entry = await stems.findEntry(query(songId));
      if (entry === null) {
        return [];
      }
      // A song found again keeps the name it was first saved with, so the row
      // and the mixer agree; a picture it lacked is added.
      const all = notes.read();
      const previous = all[entry.key];
      const fresh = encodePeaks(details.peaks);
      notes.write({
        ...all,
        [entry.key]: {
          ...previous,
          fileName: previous?.fileName ?? details.fileName,
          peaks: previous === undefined || previous.peaks === '' ? fresh : previous.peaks,
        },
      });
      // Oldest added first, never the song that was just saved.
      const { songs, bytes } = await list();
      const oldestFirst = [...songs].reverse().filter((song) => song.key !== entry.key);
      const dropped: HistorySong[] = [];
      let count = songs.length;
      let total = bytes;
      for (const song of oldestFirst) {
        if (count <= songLimit && total <= byteLimit) {
          break;
        }
        await stems.removeEntry(song.key);
        dropped.push(song);
        count -= 1;
        total -= song.bytes;
      }
      forget(dropped.map((song) => song.key));
      if (dropped.length > 0) {
        await tidyScores();
      }
      return dropped;
    },

    peaks: (key) => decodePeaks(notes.read()[key]?.peaks ?? ''),

    lyrics: async (songId) => {
      if (stems === null) {
        return null;
      }
      const entry = await stems.findEntry(query(songId)).catch(() => null);
      return entry === null ? null : (notes.read()[entry.key]?.lyrics ?? null);
    },

    setLyrics: async (songId, lyrics) => {
      if (stems === null) {
        return false;
      }
      const entry = await stems.findEntry(query(songId)).catch(() => null);
      if (entry === null) {
        return false;
      }
      const all = notes.read();
      const note = all[entry.key];
      const rest = { fileName: note?.fileName ?? entry.title, peaks: note?.peaks ?? '' };
      notes.write({
        ...all,
        [entry.key]: lyrics === null || lyrics === undefined ? rest : { ...rest, lyrics },
      });
      // localStorage can refuse a write when it is full; the note says what stuck.
      const stored = notes.read()[entry.key]?.lyrics;
      return lyrics === null || lyrics === undefined
        ? stored === undefined
        : JSON.stringify(stored) === JSON.stringify(lyrics);
    },

    remove: async (key) => {
      if (stems !== null) {
        await stems.removeEntry(key);
      }
      forget([key]);
      await tidyScores();
    },

    clear: async () => {
      if (stems !== null) {
        await stems.clearCache();
      }
      notes.write({});
      await options.scores?.clear();
    },
  };
}

/**
 * Whether this browser can keep songs: OPFS that takes a write from the page,
 * and an Opus encoder and decoder. Either missing is the memory-only studio.
 */
export async function canKeepSongs(): Promise<boolean> {
  try {
    if (typeof navigator.storage?.getDirectory !== 'function') {
      return false;
    }
    const root = await navigator.storage.getDirectory();
    const probe = await root.getFileHandle('kara-probe', { create: true });
    // A browser that offers OPFS only to workers fails here, on the page.
    if (typeof probe.createWritable !== 'function') {
      await root.removeEntry('kara-probe').catch(() => undefined);
      return false;
    }
    const stream = await probe.createWritable();
    await stream.write(new Uint8Array([1]));
    await stream.close();
    await root.removeEntry('kara-probe');
    if (typeof AudioEncoder === 'undefined' || typeof AudioDecoder === 'undefined') {
      return false;
    }
    const encoder = await AudioEncoder.isConfigSupported({
      codec: OPUS_CODEC_ID,
      sampleRate: OPUS_CODEC_RATE,
      numberOfChannels: 2,
      bitrate: OPUS_BITRATE,
    });
    const decoder = await AudioDecoder.isConfigSupported({
      codec: OPUS_CODEC_ID,
      sampleRate: OPUS_CODEC_RATE,
      numberOfChannels: 2,
    });
    return encoder.supported === true && decoder.supported === true;
  } catch {
    return false;
  }
}

/** The extension's stem cache, on this page's own origin. */
export function createDeviceStemCache(): StemCache {
  return createStemCache({
    files: createOpfsCacheFiles(),
    metadata: createOpfsCacheMetadata(),
    codec: createOpusStemCodec(),
  });
}

/**
 * The id a file's stems are saved under: a hash of its bytes, so the same song
 * finds its stems under any name, and two different files never share one.
 * The cache bounds an id at 64 characters; 48 hex digits are 192 bits.
 */
export async function contentSongId(file: Blob): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
  let hex = '';
  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return `file-sha256-${hex.slice(0, 48)}`;
}

/** What the page's list hears from the studio. */
export type LibraryEvent =
  | { readonly type: 'saved'; readonly dropped: readonly HistorySong[] }
  | { readonly type: 'lost' };

/** The list's way into a running studio. */
export interface LibraryConnection {
  readonly history: SongHistory;
  open(song: HistorySong): Promise<void>;
  subscribe(listener: (event: LibraryEvent) => void): () => void;
}
