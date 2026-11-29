/** Runs the score fit off the page, so the page stays responsive while it works. */

import { fitScore } from './fit.ts';
import type { FitReply, FitRequest } from './fit-client.ts';

self.addEventListener('message', (event: MessageEvent<FitRequest>) => {
  const { notes, samples, sampleRate } = event.data;
  let last = 0;
  try {
    const result = fitScore(notes, samples, sampleRate, (fraction) => {
      if (fraction - last >= 0.02) {
        last = fraction;
        const reply: FitReply = { type: 'progress', fraction };
        self.postMessage(reply);
      }
    });
    const reply: FitReply = { type: 'done', result };
    self.postMessage(reply);
  } catch {
    const reply: FitReply = { type: 'error', reason: 'The score could not be fitted in this browser.' };
    self.postMessage(reply);
  }
});
