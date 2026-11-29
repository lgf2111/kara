/** The page's side of the score fit: hands the vocals and the lead part to the worker. */

import type { FitResult } from './fit.ts';
import type { ScoreNote } from './smf.ts';

export interface FitRequest {
  readonly notes: readonly ScoreNote[];
  readonly samples: Float32Array;
  readonly sampleRate: number;
}

export type FitReply =
  | { readonly type: 'progress'; readonly fraction: number }
  | { readonly type: 'done'; readonly result: FitResult }
  | { readonly type: 'error'; readonly reason: string };

/** Fits the notes to the vocals; the samples are given to the worker, so pass a copy. Aborting stops the worker. */
export function fitInWorker(request: FitRequest, onProgress: (fraction: number) => void, signal?: AbortSignal): Promise<FitResult> {
  const worker = new Worker(new URL('./fit.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<FitResult>((resolve, reject) => {
    signal?.addEventListener('abort', () => {
      reject(new DOMException('The fit was stopped.', 'AbortError'));
    });
    worker.addEventListener('message', (event: MessageEvent<FitReply>) => {
      const reply = event.data;
      if (reply.type === 'progress') {
        onProgress(reply.fraction);
      } else if (reply.type === 'done') {
        resolve(reply.result);
      } else {
        reject(new Error(reply.reason));
      }
    });
    worker.addEventListener('error', () => {
      reject(new Error('The score could not be fitted in this browser.'));
    });
    worker.postMessage(request, [request.samples.buffer]);
  }).finally(() => {
    worker.terminate();
  });
}
