import { describe, expect, it } from 'vitest';

import { helperSeparator, offersStems } from '../src/offscreen/helper-stems.ts';
import type { SeparatorEvent } from '../src/separation/messages.ts';

const STEMS_URL = 'http://127.0.0.1:8787/stems?u=https%3A%2F%2Fvideo.example.test%2Fa';

describe('offersStems', () => {
  it('is false for a 404 or no answer, and true while the helper works', async () => {
    expect(await offersStems(STEMS_URL, async () => new Response('', { status: 404 }))).toBe(false);
    expect(await offersStems(STEMS_URL, () => Promise.reject(new Error('refused')))).toBe(false);
    expect(await offersStems(STEMS_URL, async () => new Response('', { status: 202 }))).toBe(true);
  });
});

describe('helperSeparator', () => {
  /** A helper that is busy twice, then serves each stem as its name, length `stemFrames`. */
  function run(stemFrames: number, mixFrames: number): Promise<SeparatorEvent[]> {
    const asked: string[] = [];
    let polls = 0;
    const fetcher = async (url: string): Promise<Response> => {
      asked.push(url);
      if (!url.includes('&stem=')) {
        polls += 1;
        return new Response('', { status: polls < 3 ? 202 : 200 });
      }
      return new Response(new TextEncoder().encode(url.split('&stem=')[1]));
    };
    const decode = async (bytes: ArrayBuffer): Promise<[Float32Array, Float32Array]> => {
      const tag = new TextDecoder().decode(bytes).length;
      return [new Float32Array(stemFrames).fill(tag), new Float32Array(stemFrames).fill(-tag)];
    };
    const worker = helperSeparator(STEMS_URL, fetcher, async () => undefined, decode);
    const events: SeparatorEvent[] = [];
    return new Promise((resolve) => {
      worker.addEventListener('message', (event) => {
        const data = (event as MessageEvent<SeparatorEvent>).data;
        events.push(data);
        if (data.type === 'ready') {
          worker.postMessage({ type: 'chunk', startSample: 0, left: new Float32Array(mixFrames), right: new Float32Array(mixFrames) });
          worker.postMessage({ type: 'flush' });
        }
        if (data.type === 'done' || data.type === 'failed') {
          expect(asked.slice(-4)).toEqual(['drums', 'bass', 'other', 'vocals'].map((s) => `${STEMS_URL}&stem=${s}`));
          resolve(events);
        }
      });
      worker.postMessage({ type: 'init', weightsBase: '', runtimePath: '', sampleRate: 44_100 });
    });
  }

  it('waits for the helper, then tiles the mix with eight-channel blocks', async () => {
    const mixFrames = 400_000;
    const events = await run(mixFrames - 10, mixFrames);
    const blocks = events.filter((event) => event.type === 'block');
    expect(events.at(-1)).toEqual({ type: 'done', samples: mixFrames });
    expect(blocks.reduce((sum, block) => sum + block.frames, 0)).toBe(mixFrames);
    let next = 0;
    for (const block of blocks) {
      expect(block.startSample).toBe(next);
      expect(block.channels).toHaveLength(8);
      next += block.frames;
    }
    const last = blocks.at(-1);
    // drums is tag 5 on the left, -5 on the right; vocals is 6; the short tail is silence.
    expect(last?.channels[0]?.[0]).toBe(5);
    expect(last?.channels[1]?.[0]).toBe(-5);
    expect(last?.channels[6]?.[0]).toBe(6);
    expect(last?.channels[6]?.at(-1)).toBe(0);
  });

  it('fails in plain words when the helper refuses', async () => {
    const worker = helperSeparator(STEMS_URL, async () => new Response('', { status: 500 }));
    const failed = await new Promise<SeparatorEvent>((resolve) => {
      worker.addEventListener('message', (event) => {
        const data = (event as MessageEvent<SeparatorEvent>).data;
        if (data.type === 'failed') {
          resolve(data);
        }
      });
      worker.postMessage({ type: 'init', weightsBase: '', runtimePath: '', sampleRate: 44_100 });
    });
    expect(failed).toEqual({ type: 'failed', reason: 'Your audio helper could not separate this song (500)' });
  });

  it('stops requesting stems when closed during a decode', async () => {
    let finishDecode!: (value: [Float32Array, Float32Array]) => void;
    const requested: string[] = [];
    const worker = helperSeparator(
      STEMS_URL,
      async (url) => {
        requested.push(url);
        return new Response('', { status: url.includes('&stem=') ? 200 : 200 });
      },
      async () => undefined,
      () => new Promise((resolve) => { finishDecode = resolve; }),
    );
    worker.postMessage({ type: 'init', weightsBase: '', runtimePath: '', sampleRate: 44_100 });
    while (finishDecode === undefined) await new Promise((resolve) => setTimeout(resolve, 0));
    worker.postMessage({ type: 'close' });
    finishDecode([new Float32Array(1), new Float32Array(1)]);
    await Promise.resolve();
    await Promise.resolve();
    expect(requested.filter((url) => url.includes('&stem='))).toHaveLength(1);
  });
});
