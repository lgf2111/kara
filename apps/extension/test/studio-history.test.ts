import { describe, expect, it } from 'vitest';

import { STEMS } from '../src/audio/stems.ts';
import { CACHE_FORMAT_VERSION, cacheKey } from '../src/cache/entry.ts';
import { createStemCache } from '../src/cache/store.ts';
import { StemCacheSession } from '../src/offscreen/stem-cache-session.ts';
import { SAMPLE_RATE, SEPARATION_MODEL_VERSION } from '../src/separation/model.ts';
import {
  contentSongId,
  createSongHistory,
  decodePeaks,
  encodePeaks,
  HISTORY_BYTE_LIMIT,
  HISTORY_NOTES_KEY,
  HISTORY_SONG_LIMIT,
  localStorageNotes,
  type HistoryNote,
  type HistoryNotes,
  type SongHistory,
} from '../src/studio/history.ts';
import { FakeCacheFiles, FakeCodec, FakeMetadata } from './cache-fakes.ts';

const DAY = 24 * 60 * 60 * 1000;

/** The notes' stand-in: what localStorage would hold, as a plain object. */
class FakeNotes implements HistoryNotes {
  value: Record<string, HistoryNote> = {};
  read(): Readonly<Record<string, HistoryNote>> {
    return structuredClone(this.value);
  }
  write(notes: Readonly<Record<string, HistoryNote>>): void {
    this.value = structuredClone({ ...notes });
  }
}

interface Rig {
  readonly history: SongHistory;
  readonly files: FakeCacheFiles;
  readonly notes: FakeNotes;
  /** Moves the store's clock, so each song is added at a different time. */
  tick(ms?: number): void;
}

function rig(options: { songLimit?: number; byteLimit?: number } = {}): Rig {
  let now = 1_800_000_000_000;
  const files = new FakeCacheFiles();
  const notes = new FakeNotes();
  const cache = createStemCache({
    files,
    metadata: new FakeMetadata(),
    codec: new FakeCodec(),
    now: () => now,
  });
  return {
    history: createSongHistory({ cache, notes, ...options }),
    files,
    notes,
    tick: (ms = DAY) => {
      now += ms;
    },
  };
}

/**
 * One song through the same session the engine runs: look it up, and on a
 * miss write every stem and finish. Returns whether it was a hit, which is
 * the whole point of the list.
 */
async function play(history: SongHistory, songId: string, frames = 900): Promise<'hit' | 'miss'> {
  const session = new StemCacheSession({
    cache: history.cache,
    videoId: songId,
    modelVersion: SEPARATION_MODEL_VERSION,
    sampleRate: SAMPLE_RATE,
    title: songId.replace('file-', 'Song '),
    artist: '',
    onStatus: () => undefined,
  });
  const start = await session.start();
  if (start.kind === 'hit') {
    return 'hit';
  }
  session.beginWrite(frames);
  const block = Array.from({ length: STEMS.length * 2 }, () => new Float32Array(frames).fill(0.25));
  session.appendBlock(0, block);
  expect(await session.finish()).not.toBeNull();
  return 'miss';
}

const peaksOf = (...values: number[]): Float32Array => Float32Array.from(values);

describe('the studio song history', () => {
  it('lists nothing at first and says it keeps songs on this device', async () => {
    const { history } = rig();
    expect(history.persistent).toBe(true);
    expect(await history.list()).toEqual({ songs: [], bytes: 0 });
    expect(history.songLimit).toBe(HISTORY_SONG_LIMIT);
    expect(history.byteLimit).toBe(HISTORY_BYTE_LIMIT);
  });

  it('adds a separated song with its name, length, size and date', async () => {
    const { history } = rig();
    expect(await play(history, 'file-a')).toBe('miss');
    expect(await history.remember('file-a', { fileName: 'Song a.mp3', peaks: peaksOf(0.5, 1) })).toEqual([]);

    const { songs, bytes } = await history.list();
    expect(songs).toHaveLength(1);
    const song = songs[0];
    expect(song?.songId).toBe('file-a');
    expect(song?.title).toBe('Song a');
    expect(song?.fileName).toBe('Song a.mp3');
    expect(song?.seconds).toBeCloseTo(900 / SAMPLE_RATE, 6);
    expect(song?.bytes).toBeGreaterThan(0);
    expect(bytes).toBe(song?.bytes);
    expect(song?.addedAt).toBe(1_800_000_000_000);
    expect(song?.key).toBe(
      cacheKey('file-a', CACHE_FORMAT_VERSION, SEPARATION_MODEL_VERSION, SAMPLE_RATE, 900),
    );
    const peaks = history.peaks(song?.key ?? '');
    expect(peaks?.length).toBe(2);
    expect(peaks?.[1]).toBe(1);
    expect(peaks?.[0]).toBeCloseTo(0.5, 2);
  });

  it('opens the same song again without separating it', async () => {
    const { history, files } = rig();
    expect(await history.has('file-a')).toBe(false);
    expect(await play(history, 'file-a')).toBe('miss');
    expect(files.begins).toBe(1);

    expect(await history.has('file-a')).toBe(true);
    expect(await play(history, 'file-a')).toBe('hit');
    // A hit writes nothing: the stems on the device are read back as they are.
    expect(files.begins).toBe(1);
    expect(await history.has('file-b')).toBe(false);
  });

  it('keeps the first name of a song found again under another name, and adds a missing picture', async () => {
    const { history } = rig();
    await play(history, 'file-a');
    await history.remember('file-a', { fileName: 'first.mp3', peaks: null });
    expect(await play(history, 'file-a')).toBe('hit');
    await history.remember('file-a', { fileName: 'renamed.mp3', peaks: peaksOf(1) });

    const song = (await history.list()).songs[0];
    expect(song?.fileName).toBe('first.mp3');
    expect(history.peaks(song?.key ?? '')?.[0]).toBe(1);
    expect((await history.list()).songs).toHaveLength(1);
  });

  it('lists the newest first and finds a song by its key', async () => {
    const { history, tick } = rig();
    for (const id of ['file-a', 'file-b', 'file-c']) {
      await play(history, id);
      await history.remember(id, { fileName: `${id}.wav`, peaks: null });
      tick();
    }
    const { songs } = await history.list();
    expect(songs.map((song) => song.songId)).toEqual(['file-c', 'file-b', 'file-a']);
    expect(await history.find(songs[1]?.key ?? '')).toEqual(songs[1]);
    expect(await history.find('nothing')).toBeNull();
  });

  it('removes one song, its stems and its note', async () => {
    const { history, files, notes, tick } = rig();
    await play(history, 'file-a');
    await history.remember('file-a', { fileName: 'a.wav', peaks: peaksOf(1) });
    tick();
    await play(history, 'file-b');
    await history.remember('file-b', { fileName: 'b.wav', peaks: peaksOf(1) });

    const a = (await history.list()).songs.find((song) => song.songId === 'file-a');
    await history.remove(a?.key ?? '');

    expect((await history.list()).songs.map((song) => song.songId)).toEqual(['file-b']);
    expect(files.entries.has(a?.key ?? '')).toBe(false);
    expect(Object.keys(notes.value)).toHaveLength(1);
    expect(await history.has('file-a')).toBe(false);
    expect(await play(history, 'file-a')).toBe('miss');
  });

  it('clears every song and every note', async () => {
    const { history, files, notes } = rig();
    await play(history, 'file-a');
    await history.remember('file-a', { fileName: 'a.wav', peaks: peaksOf(1) });
    await play(history, 'file-b');
    await history.remember('file-b', { fileName: 'b.wav', peaks: null });

    await history.clear();

    expect(await history.list()).toEqual({ songs: [], bytes: 0 });
    expect(files.entries.size).toBe(0);
    expect(notes.value).toEqual({});
    expect(await history.has('file-a')).toBe(false);
  });

  it('drops the oldest songs first once there are more than the song cap', async () => {
    const { history, tick } = rig({ songLimit: 3 });
    const dropped: string[] = [];
    for (const id of ['file-1', 'file-2', 'file-3', 'file-4', 'file-5']) {
      await play(history, id);
      dropped.push(
        ...(await history.remember(id, { fileName: `${id}.wav`, peaks: null })).map(
          (song) => song.songId,
        ),
      );
      tick();
    }
    expect(dropped).toEqual(['file-1', 'file-2']);
    expect((await history.list()).songs.map((song) => song.songId)).toEqual([
      'file-5',
      'file-4',
      'file-3',
    ]);
    expect(await history.has('file-1')).toBe(false);
  });

  it('goes by when a song was added, not when it was last opened', async () => {
    const { history, tick } = rig({ songLimit: 2 });
    await play(history, 'file-1');
    await history.remember('file-1', { fileName: '1.wav', peaks: null });
    tick();
    await play(history, 'file-2');
    await history.remember('file-2', { fileName: '2.wav', peaks: null });
    tick();
    // Opening the oldest again does not make it new.
    expect(await play(history, 'file-1')).toBe('hit');
    await history.remember('file-1', { fileName: '1.wav', peaks: null });
    tick();
    await play(history, 'file-3');
    const dropped = await history.remember('file-3', { fileName: '3.wav', peaks: null });
    expect(dropped.map((song) => song.songId)).toEqual(['file-1']);
  });

  it('drops the oldest songs first once the bytes are over the size cap', async () => {
    const probe = rig();
    await play(probe.history, 'file-x');
    const one = (await probe.history.list()).bytes;

    const { history, tick } = rig({ byteLimit: one * 2 + 1 });
    for (const id of ['file-1', 'file-2', 'file-3']) {
      await play(history, id);
      await history.remember(id, { fileName: `${id}.wav`, peaks: null });
      tick();
    }
    const listing = await history.list();
    expect(listing.songs.map((song) => song.songId)).toEqual(['file-3', 'file-2']);
    expect(listing.bytes).toBeLessThanOrEqual(one * 2 + 1);
  });

  it('never drops the song that was just saved, even when it alone is over the cap', async () => {
    const { history, tick } = rig({ byteLimit: 1 });
    await play(history, 'file-1');
    await history.remember('file-1', { fileName: '1.wav', peaks: null });
    tick();
    await play(history, 'file-2');
    const dropped = await history.remember('file-2', { fileName: '2.wav', peaks: null });
    expect(dropped.map((song) => song.songId)).toEqual(['file-1']);
    expect((await history.list()).songs.map((song) => song.songId)).toEqual(['file-2']);
  });

  it('tidies entries an older model or format left, and notes with no song', async () => {
    const { history, files, notes } = rig();
    await play(history, 'file-a');
    const stale = history.cache.createStemWriter({
      key: cacheKey('file-old', CACHE_FORMAT_VERSION, 'an-older-model', SAMPLE_RATE, 10),
      videoId: 'file-old',
      title: 'Old',
      artist: '',
      durationFrames: 10,
      sampleRate: SAMPLE_RATE,
      modelVersion: 'an-older-model',
      formatVersion: CACHE_FORMAT_VERSION,
    });
    const writer = await stale;
    for (const stem of STEMS) {
      await writer.append(stem, 0, new Float32Array(10), new Float32Array(10));
    }
    await writer.finish();
    notes.value = { gone: { fileName: 'gone.wav', peaks: '' } };
    expect(files.entries.size).toBe(2);

    await history.prepare();

    expect(files.entries.size).toBe(1);
    expect(notes.value).toEqual({});
    expect((await history.list()).songs.map((song) => song.songId)).toEqual(['file-a']);
  });
});

describe('lyrics kept with a song', () => {
  const LYRICS = { v: 1, text: 'one', method: 'rough', lines: [{ t: 'one', s: 0, a: 1, b: 2, o: 1, u: 0 }] };

  it('are kept in the song’s note, read back, and survive the song being found again', async () => {
    const { history } = rig();
    await play(history, 'file-a');
    await history.remember('file-a', { fileName: 'a.wav', peaks: peaksOf(1) });
    expect(await history.lyrics('file-a')).toBeNull();
    expect(await history.setLyrics('file-a', LYRICS)).toBe(true);
    expect(await history.lyrics('file-a')).toEqual(LYRICS);

    expect(await play(history, 'file-a')).toBe('hit');
    await history.remember('file-a', { fileName: 'renamed.wav', peaks: null });
    expect(await history.lyrics('file-a')).toEqual(LYRICS);
    const song = (await history.list()).songs[0];
    expect(history.peaks(song?.key ?? '')?.[0]).toBe(1);
  });

  it('are removed on their own, and with the song', async () => {
    const { history, notes } = rig();
    await play(history, 'file-a');
    await history.remember('file-a', { fileName: 'a.wav', peaks: null });
    await history.setLyrics('file-a', LYRICS);
    expect(await history.setLyrics('file-a', null)).toBe(true);
    expect(await history.lyrics('file-a')).toBeNull();
    expect(Object.values(notes.value)[0]).toEqual({ fileName: 'a.wav', peaks: '' });

    await history.setLyrics('file-a', LYRICS);
    const song = (await history.list()).songs[0];
    await history.remove(song?.key ?? '');
    expect(notes.value).toEqual({});
    expect(await history.lyrics('file-a')).toBeNull();
  });

  it('go when the list is cleared', async () => {
    const { history, notes } = rig();
    await play(history, 'file-a');
    await history.setLyrics('file-a', LYRICS);
    await history.clear();
    expect(notes.value).toEqual({});
  });

  it('are not kept for a song that is not saved, or in the memory fallback', async () => {
    const { history } = rig();
    expect(await history.setLyrics('file-z', LYRICS)).toBe(false);
    const memory = createSongHistory({ cache: null, notes: new FakeNotes() });
    await play(memory, 'file-a');
    expect(await memory.setLyrics('file-a', LYRICS)).toBe(false);
    expect(await memory.lyrics('file-a')).toBeNull();
  });

  it('round-trip through localStorage, and a refused write is reported', async () => {
    const store = new Map<string, string>();
    let full = false;
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (full) {
          throw new Error('QuotaExceededError');
        }
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    } as unknown as Storage;
    const cache = createStemCache({ files: new FakeCacheFiles(), metadata: new FakeMetadata(), codec: new FakeCodec() });
    const history = createSongHistory({ cache, notes: localStorageNotes(storage) });
    await play(history, 'file-a');
    await history.remember('file-a', { fileName: 'a.wav', peaks: null });
    expect(await history.setLyrics('file-a', LYRICS)).toBe(true);
    expect(Object.values(JSON.parse(store.get(HISTORY_NOTES_KEY) ?? '{}'))).toEqual([
      { fileName: 'a.wav', peaks: '', lyrics: LYRICS },
    ]);
    expect(await history.lyrics('file-a')).toEqual(LYRICS);
    full = true;
    expect(await history.setLyrics('file-a', { ...LYRICS, text: 'two' })).toBe(false);
    expect(await history.lyrics('file-a')).toEqual(LYRICS);
  });
});

describe('the memory fallback', () => {
  it('says it keeps nothing, lists nothing, and still reopens the song on screen', async () => {
    const notes = new FakeNotes();
    const history = createSongHistory({ cache: null, notes });
    expect(history.persistent).toBe(false);

    expect(await play(history, 'file-a')).toBe('miss');
    expect(await history.remember('file-a', { fileName: 'a.wav', peaks: peaksOf(1) })).toEqual([]);
    expect(await history.list()).toEqual({ songs: [], bytes: 0 });
    expect(notes.value).toEqual({});

    // The tab still has the one song in memory, as the studio always did.
    expect(await history.has('file-a')).toBe(true);
    expect(await play(history, 'file-a')).toBe('hit');

    await history.clear();
    await history.remove('anything');
    await history.prepare();
  });

  it('keeps one song only, as before there was a list', async () => {
    const history = createSongHistory({ cache: null, notes: new FakeNotes() });
    await play(history, 'file-a');
    await play(history, 'file-b');
    expect(await history.has('file-a')).toBe(false);
    expect(await history.has('file-b')).toBe(true);
  });
});

describe('a song’s id', () => {
  it('is the same for the same bytes under any name, and different for other bytes', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const first = await contentSongId(new File([bytes], 'one.mp3'));
    const renamed = await contentSongId(new File([bytes], 'two.wav'));
    const other = await contentSongId(new File([new Uint8Array([1, 2, 3, 5])], 'one.mp3'));
    expect(first).toBe(renamed);
    expect(first).not.toBe(other);
    expect(first).toMatch(/^file-sha256-[0-9a-f]{48}$/u);
    // The cache refuses an id longer than this.
    expect(first.length).toBeLessThanOrEqual(64);
  });
});

describe('the waveform note', () => {
  it('keeps the shape of the peaks in a byte each', () => {
    const decoded = decodePeaks(encodePeaks(peaksOf(0, 0.25, 0.5, 1)));
    expect(Array.from(decoded ?? [])).toEqual([0, 64 / 255, 128 / 255, 1].map((value) => Math.fround(value)));
    expect(decodePeaks(encodePeaks(null))).toBeNull();
    expect(decodePeaks('not base64!')).toBeNull();
  });
});
