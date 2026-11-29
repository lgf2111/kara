import { describe, expect, it } from 'vitest';

import { STEMS } from '../src/audio/stems.ts';
import { createStemCache } from '../src/cache/store.ts';
import { StemCacheSession } from '../src/offscreen/stem-cache-session.ts';
import { SAMPLE_RATE, SEPARATION_MODEL_VERSION } from '../src/separation/model.ts';
import { createSongHistory, type HistoryNote, type HistoryNotes } from '../src/studio/history.ts';
import { createMemoryScoreStore } from '../../web/src/score/store.ts';
import { FakeCacheFiles, FakeCodec, FakeMetadata } from './cache-fakes.ts';

class FakeNotes implements HistoryNotes {
  value: Record<string, HistoryNote> = {};
  read(): Readonly<Record<string, HistoryNote>> {
    return structuredClone(this.value);
  }
  write(notes: Readonly<Record<string, HistoryNote>>): void {
    this.value = structuredClone({ ...notes });
  }
}

let now = 1_800_000_000_000;

async function rig(songs: readonly string[], options: { songLimit?: number } = {}) {
  const scores = createMemoryScoreStore();
  const history = createSongHistory({
    cache: createStemCache({ files: new FakeCacheFiles(), metadata: new FakeMetadata(), codec: new FakeCodec(), now: () => now }),
    notes: new FakeNotes(),
    scores,
    ...options,
  });
  for (const songId of songs) {
    now += 86_400_000;
    const session = new StemCacheSession({
      cache: history.cache,
      videoId: songId,
      modelVersion: SEPARATION_MODEL_VERSION,
      sampleRate: SAMPLE_RATE,
      title: songId,
      artist: '',
      onStatus: () => undefined,
    });
    await session.start();
    session.beginWrite(900);
    session.appendBlock(0, Array.from({ length: STEMS.length * 2 }, () => new Float32Array(900).fill(0.25)));
    await session.finish();
    await history.remember(songId, { fileName: `${songId}.mp3`, peaks: null });
    await scores.save(songId, {
      name: 'x.mid',
      duration: 1,
      tracks: [{ index: 0, name: 'T', drums: false, notes: [{ start: 0, end: 1, midi: 60, velocity: 80 }] }],
      a: 0,
      b: null,
      names: 'ab',
      map: null,
      shift: 0,
      fit: null,
    });
  }
  return { history, scores };
}

describe('scores kept beside the songs', () => {
  it('goes with its song when the song is removed, and only then', async () => {
    const { history, scores } = await rig(['file-a', 'file-b']);
    const [first] = (await history.list()).songs;
    await history.remove(first?.key ?? '');
    const left = (await history.list()).songs.map((song) => song.songId);
    expect(left).toHaveLength(1);
    expect([...scores.records.keys()]).toEqual(left);
  });

  it('goes when the oldest song is dropped over the limit', async () => {
    const { scores } = await rig(['file-a', 'file-b', 'file-c'], { songLimit: 2 });
    expect(scores.records.has('file-c')).toBe(true);
    expect(scores.records.size).toBeLessThanOrEqual(2);
  });

  it('is cleared with Clear all', async () => {
    const { history, scores } = await rig(['file-a', 'file-b']);
    await history.clear();
    expect(scores.records.size).toBe(0);
  });

  it('drops a score whose song is gone when the list is tidied', async () => {
    const { history, scores } = await rig(['file-a']);
    await scores.save('file-orphan', (await scores.load('file-a')) as NonNullable<Awaited<ReturnType<typeof scores.load>>>);
    await history.prepare();
    expect([...scores.records.keys()]).toEqual(['file-a']);
  });
});
