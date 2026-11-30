/**
 * Stems separated by the person's own helper instead of in the browser.
 *
 * The helper answers `GET {stemsUrl}` with 202 while it is separating, 200
 * once the four stems are ready and 404 when it does not separate at all.
 * Each stem is then `GET {stemsUrl}&stem=<name>`, an audio file. What comes
 * back is shaped like the separation worker, so the engine's cache, player and
 * analysis take it exactly as they take the model's blocks.
 */

import { decodeStereo } from '../audio/decode.ts';
import { STEMS } from '../audio/stems.ts';
import type { SeparatorCommand, SeparatorEvent } from '../separation/messages.ts';

const POLL_MS = 2000;
/** Four seconds a block at 44.1 kHz; the window is sized so the engine's plan counts these. */
const BLOCK_FRAMES = 176_400;
const WINDOW_SAMPLES = Math.round(BLOCK_FRAMES / 0.75);

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Whether the helper separates: anything but a 404 or no answer says it does. */
export async function offersStems(stemsUrl: string, fetcher: Fetch = fetch): Promise<boolean> {
  try {
    const response = await fetcher(stemsUrl);
    await response.body?.cancel().catch(() => undefined);
    return response.status !== 404;
  } catch {
    return false;
  }
}

/** A stand-in for the separation worker that reads the helper's stems. */
export function helperSeparator(
  stemsUrl: string,
  fetcher: Fetch = fetch,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
  decode: (bytes: ArrayBuffer, sampleRate: number) => Promise<[Float32Array, Float32Array]> = decodeStereo,
): Worker {
  const target = new EventTarget();
  let closed = false;
  const controller = new AbortController();
  let frames = 0;
  let stems: Promise<[Float32Array, Float32Array][]> | null = null;
  const say = (event: SeparatorEvent): void => {
    if (!closed) {
      target.dispatchEvent(new MessageEvent('message', { data: event }));
    }
  };

  async function readStems(sampleRate: number): Promise<[Float32Array, Float32Array][]> {
    say({ type: 'loading', loaded: 0, total: STEMS.length });
    for (;;) {
      if (closed) return [];
      const response = await fetcher(stemsUrl, { signal: controller.signal });
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 200) {
        break;
      }
      if (response.status !== 202) {
        throw new Error(`Your audio helper could not separate this song (${String(response.status)})`);
      }
      if (closed) {
        return [];
      }
      await wait(POLL_MS);
    }
    const out: [Float32Array, Float32Array][] = [];
    for (const stem of STEMS) {
      if (closed) return [];
      const response = await fetcher(`${stemsUrl}&stem=${stem}`, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`Your audio helper did not send the ${stem} (${String(response.status)})`);
      }
      const decoded = await decode(await response.arrayBuffer(), sampleRate);
      if (closed) return [];
      out.push(decoded);
      say({ type: 'loading', loaded: out.length, total: STEMS.length });
    }
    say({
      type: 'ready',
      windowSamples: WINDOW_SAMPLES,
      hopSamples: BLOCK_FRAMES,
      backend: 'helper',
      backendReason: 'separated by your audio helper',
    });
    return out;
  }

  /** The stems cut to the mix's length, in blocks of eight channels. */
  function sendBlocks(channels: [Float32Array, Float32Array][]): void {
    for (let start = 0; start < frames; start += BLOCK_FRAMES) {
      const end = Math.min(frames, start + BLOCK_FRAMES);
      const block = channels.flatMap((pair) =>
        pair.map((side) => {
          // A stem a little shorter than the mix is padded with silence.
          const part = new Float32Array(end - start);
          part.set(side.subarray(start, Math.min(end, side.length)));
          return part;
        }),
      );
      say({ type: 'block', startSample: start, frames: end - start, channels: block, computeMs: 0 });
    }
    say({ type: 'done', samples: frames });
  }

  const fail = (cause: unknown): void => {
    say({ type: 'failed', reason: cause instanceof Error ? cause.message : String(cause) });
  };

  return Object.assign(target, {
    postMessage(command: SeparatorCommand): void {
      switch (command.type) {
        case 'init':
          stems = readStems(command.sampleRate);
          stems.catch(fail);
          return;
        case 'chunk':
          frames = Math.max(frames, command.startSample + command.left.length);
          return;
        case 'flush':
          stems?.then(sendBlocks, () => undefined);
          return;
        case 'close':
          closed = true;
          controller.abort();
          return;
      }
    },
    terminate(): void {
      closed = true;
      controller.abort();
    },
  }) as unknown as Worker;
}
