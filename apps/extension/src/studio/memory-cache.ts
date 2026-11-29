import { STEMS, type Stem } from '../audio/stems.ts';
import type { CachedEntry, CachedStems } from '../cache/entry.ts';
import type { StemCacheStore } from '../offscreen/stem-cache-session.ts';
import type { StemWriter } from '../cache/store.ts';

/**
 * The stems of the one song on screen, kept in this tab's memory.
 *
 * The extension keeps separated stems in OPFS as Opus so a song it has seen
 * before opens at once, and the website does the same when it can (see
 * history.ts). Not every browser can offer that cache: OPFS writes and an
 * Opus encoder are not a given, and this store is the website's answer when
 * they are missing. What the page does need from a cache is
 * the one thing the engine reads it for, which is the stems to mix a file from
 * when someone presses Download. So this is a store with that and nothing
 * more: one song, as 16-bit samples (half the memory of the floats the player
 * holds, and the file is 16-bit anyway), gone when the tab is.
 *
 * Opening the same file again finds it here and skips the separation, which is
 * the cache doing the only other thing it is for.
 */

const SCALE = 32767;

interface Held {
  entry: CachedEntry;
  readonly stems: Readonly<
    Record<Stem, { readonly left: Int16Array; readonly right: Int16Array }>
  >;
}

const toInt16 = (value: number): number =>
  Math.max(-32768, Math.min(32767, Math.round(value * SCALE)));

function toFloat(source: Int16Array): Float32Array {
  const out = new Float32Array(source.length);
  for (let index = 0; index < source.length; index += 1) {
    out[index] = (source[index] ?? 0) / SCALE;
  }
  return out;
}

export function createMemoryStemStore(): StemCacheStore {
  let held: Held | null = null;

  return {
    findEntry: (query) => {
      const entry = held?.entry;
      return Promise.resolve(
        entry !== undefined &&
          entry.videoId === query.videoId &&
          entry.modelVersion === query.modelVersion &&
          entry.formatVersion === query.formatVersion &&
          entry.sampleRate === query.sampleRate
          ? entry
          : null,
      );
    },

    readCachedStems: (key) => {
      if (held === null || held.entry.key !== key) {
        return Promise.resolve(null);
      }
      const stems = Object.fromEntries(
        STEMS.map((stem) => [
          stem,
          { left: toFloat(held!.stems[stem].left), right: toFloat(held!.stems[stem].right) },
        ]),
      ) as unknown as CachedStems['stems'];
      return Promise.resolve({
        key,
        sampleRate: held.entry.sampleRate,
        frames: held.entry.durationFrames,
        stems,
      });
    },

    createStemWriter: (options) => {
      // One song at a time: starting another lets go of the last.
      held = null;
      const stems = Object.fromEntries(
        STEMS.map((stem) => [
          stem,
          {
            left: new Int16Array(options.durationFrames),
            right: new Int16Array(options.durationFrames),
          },
        ]),
      ) as unknown as Held['stems'];
      let finished = false;
      const writer: StemWriter = {
        append: (stem, startSample, left, right) => {
          const target = stems[stem];
          for (let frame = 0; frame < left.length; frame += 1) {
            target.left[startSample + frame] = toInt16(left[frame] ?? 0);
            target.right[startSample + frame] = toInt16(right[frame] ?? 0);
          }
          return Promise.resolve();
        },
        finish: () => {
          const now = Date.now();
          const entry: CachedEntry = {
            key: options.key,
            videoId: options.videoId,
            title: options.title,
            artist: options.artist,
            durationFrames: options.durationFrames,
            sampleRate: options.sampleRate,
            modelVersion: options.modelVersion,
            formatVersion: options.formatVersion,
            bytes: options.durationFrames * STEMS.length * 4,
            createdAt: now,
            lastUsedAt: now,
            playCount: 0,
            complete: true,
          };
          held = { entry, stems };
          finished = true;
          return Promise.resolve(entry);
        },
        abort: () => {
          if (!finished) {
            held = null;
          }
          return Promise.resolve();
        },
      };
      return Promise.resolve(writer);
    },

    saveAnalysis: (key, facts) => {
      if (held === null || held.entry.key !== key) {
        return Promise.resolve(false);
      }
      held.entry = { ...held.entry, analysis: facts };
      return Promise.resolve(true);
    },
    savePracticeNotes: () => Promise.resolve(false),
    markPlayed: () => Promise.resolve(),
    removeConflicts: () => Promise.resolve(0),
    hasCachedDuet: () => Promise.resolve(false),
    readCachedDuet: () => Promise.resolve(null),
    writeCachedDuet: () => Promise.reject(new Error('Duet is not part of the website.')),
  };
}
