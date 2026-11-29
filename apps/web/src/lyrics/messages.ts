import type { Backend } from '../separation/protocol.ts';
import type { AlignedLine } from './ctc.ts';
import type { Phrase } from './rough.ts';
import type { LyricLine, LyricsLanguage } from './text.ts';

/** What the page asks the lyrics worker to do with one song's vocal stem. */
export interface TimeLyricsRequest {
  readonly type: 'time';
  /** The vocal stem, mono, transferred. */
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly lines: readonly LyricLine[];
  /** Where the lyrics model is and what runs it, or null for rough timing only. */
  readonly model: {
    readonly weightsBase: string;
    readonly runtimePath: string;
    readonly backend: Backend;
    /** Which model this is: the one that hears English letters or the one that hears Chinese characters. */
    readonly language: LyricsLanguage;
  } | null;
}

export type LyricsWorkerMessage =
  | {
      readonly type: 'progress';
      readonly stage: 'load' | 'listen';
      /** From 0 to 1. */
      readonly fraction: number;
    }
  | {
      readonly type: 'done';
      /** Null when the model was not asked for, or could not lay the text over the song. */
      readonly aligned: readonly AlignedLine[] | null;
      /** Every line's rough timing, used for any line the model did not place. */
      readonly rough: readonly Phrase[];
      /** Where the vocal stem has singing. */
      readonly phrases: readonly Phrase[];
      /** What the model ran on, or null when it did not run. */
      readonly backend: Backend | null;
    }
  | { readonly type: 'error'; readonly reason: string };
