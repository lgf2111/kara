import { describe, expect, it } from 'vitest';

import { STEMS } from '../src/audio/stems.ts';
import { createMemoryStemStore } from '../src/studio/memory-cache.ts';

const QUERY = { videoId: 'file-1', modelVersion: 'm', formatVersion: 2, sampleRate: 44100 };
const OPTIONS = {
  key: 'k',
  videoId: 'file-1',
  title: 'song',
  artist: '',
  durationFrames: 6,
  modelVersion: 'm',
  formatVersion: 2,
  sampleRate: 44100,
};

describe('the studio memory stem store', () => {
  it('hands back what was written, to the precision of a 16-bit file', async () => {
    const store = createMemoryStemStore();
    expect(await store.findEntry(QUERY)).toBeNull();

    const writer = await store.createStemWriter(OPTIONS);
    for (const [index, stem] of STEMS.entries()) {
      const level = (index + 1) / 10;
      await writer.append(stem, 0, new Float32Array(3).fill(level), new Float32Array(3).fill(-level));
      await writer.append(stem, 3, new Float32Array(3).fill(level), new Float32Array(3).fill(-level));
    }
    const entry = await writer.finish();

    expect(await store.findEntry(QUERY)).toBe(entry);
    expect(await store.findEntry({ ...QUERY, videoId: 'other' })).toBeNull();
    const stems = await store.readCachedStems(entry.key);
    expect(stems?.frames).toBe(6);
    expect(stems?.stems.bass.left[5]).toBeCloseTo(0.2, 4);
    expect(stems?.stems.vocals.right[0]).toBeCloseTo(-0.4, 4);
  });

  it('keeps one song: starting another lets go of the first', async () => {
    const store = createMemoryStemStore();
    const first = await store.createStemWriter(OPTIONS);
    const entry = await first.finish();
    await store.createStemWriter({ ...OPTIONS, key: 'k2', videoId: 'file-2' });

    expect(await store.readCachedStems(entry.key)).toBeNull();
    expect(await store.findEntry(QUERY)).toBeNull();
  });

  it('forgets a song whose write was abandoned', async () => {
    const store = createMemoryStemStore();
    const writer = await store.createStemWriter(OPTIONS);
    await writer.abort();
    expect(await store.findEntry(QUERY)).toBeNull();
  });
});
