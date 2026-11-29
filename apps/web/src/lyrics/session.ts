/**
 * The page's side of timing lyrics: getting the lyrics model onto this device
 * when it is asked for, handing the vocal stem and the lines to the worker,
 * and turning what comes back into the lines the card shows.
 *
 * The card talks to the running studio and the list of saved songs only
 * through {@link LyricsConnection}, which web.ts builds, so the card can be
 * started before the studio is and knows nothing about the engine.
 */

import type { ReadySong, StudioHandle } from '../../../extension/src/studio/core.ts';
import type { Backend } from '../separation/protocol.ts';
import {
  describeWeights,
  ensureWeights,
  type WeightsModel,
  type WeightsProgress,
  type WeightsSummary,
} from '../studio/weights.ts';
import type { LyricsWorkerMessage, TimeLyricsRequest } from './messages.ts';
import type { ScoreStore } from '../score/store.ts';
import { decodeLyrics, encodeLyrics } from './store.ts';
import { namesFor } from './singers.ts';
import { lyricsLanguage, parseLyrics, type LyricsLanguage } from './text.ts';
import { timeLines, type SongLyrics } from './timeline.ts';

/** Where the lyrics models live on this origin: the English one, and the Mandarin one. */
export const LYRICS_WEIGHTS = '/weights/lyrics-align';
export const LYRICS_MODEL: WeightsModel = { manifest: 'lyrics_manifest.json', name: 'lyrics model' };
const MANDARIN_WEIGHTS = '/weights/lyrics-zh';
const MANDARIN_MODEL: WeightsModel = { manifest: 'lyrics_manifest.json', name: 'Mandarin lyrics model' };
const MODELS: Readonly<Record<LyricsLanguage, { readonly weights: string; readonly model: WeightsModel }>> = {
  english: { weights: LYRICS_WEIGHTS, model: LYRICS_MODEL },
  mandarin: { weights: MANDARIN_WEIGHTS, model: MANDARIN_MODEL },
};
/** Where onnxruntime's wasm is, the same files the separation uses. */
const RUNTIME_PATH = '/spike-ort/';

/** What the running studio and the song list give the lyrics card. */
export interface LyricsConnection {
  /** False when this browser keeps no songs, so lyrics cannot be kept either. */
  readonly keeps: boolean;
  onSong(listener: (song: ReadySong | null) => void): () => void;
  position(): number;
  playing(): boolean;
  /** Plays or pauses the song. */
  setPlaying(playing: boolean): void;
  seek(seconds: number): void;
  /** How fast the song plays, keeping its key; see the studio's setRate. */
  setRate(rate: number): void;
  /** The key setting, in semitones from the song's own. */
  key(): number;
  /** Scales the vocals stem, 0 to 1, on top of the Vocals knob; see the studio's setVocalsGate. */
  setVocalsGate(gate: number): void;
  vocals(): { readonly samples: Float32Array; readonly sampleRate: number } | null;
  /** The two-voice split with the local helper; see the studio's startDuet. */
  readonly duet: Pick<StudioHandle, 'startDuet' | 'setDuetMix' | 'clearDuet' | 'onDuet'>;
  /** The lyrics kept with a song, or null. */
  load(songId: string): Promise<SongLyrics | null>;
  /** Keeps lyrics with a song, or removes them with null. False when they were not kept. */
  save(songId: string, lyrics: SongLyrics | null): Promise<boolean>;
  /** Imported scores, kept on this device beside the songs. */
  readonly scores: ScoreStore;
  /** A lyrics model's size and whether it is here, or null when this site has none. */
  describeModel(language: LyricsLanguage): Promise<WeightsSummary | null>;
  /** What the lyrics model should run on in this browser. */
  backend(): Promise<Backend>;
}

/** Where a timing run has got to, for the card's progress bar. */
export type TimingProgress =
  | { readonly stage: 'download'; readonly progress: WeightsProgress }
  | { readonly stage: 'load' }
  | { readonly stage: 'listen'; readonly fraction: number }
  | { readonly stage: 'rough' };

/** The language a lyrics model is made for that these lyrics are mostly in, or null. */
export const modelLanguage = (text: string): LyricsLanguage | null => lyricsLanguage(parseLyrics(text));

/** The song list's half of the connection: lyrics in and out of a song's note. */
export function lyricsStore(history: {
  lyrics(songId: string): Promise<unknown>;
  setLyrics(songId: string, lyrics: unknown): Promise<boolean>;
}): Pick<LyricsConnection, 'load' | 'save'> {
  return {
    load: async (songId) => decodeLyrics(await history.lyrics(songId).catch(() => null)),
    save: (songId, lyrics) =>
      history.setLyrics(songId, lyrics === null ? null : encodeLyrics(lyrics)).catch(() => false),
  };
}

/** A model's size and whether it is kept, asked of this site. */
export const describeLyricsModel = (language: LyricsLanguage = 'english'): Promise<WeightsSummary | null> =>
  describeWeights(MODELS[language].weights, MODELS[language].model).catch(() => null);

/**
 * Times pasted lyrics against the song on screen. With `useModel`, the lyrics
 * model is fetched if it is not here yet, and lines are matched to the voice;
 * without it, the lines are spread over the singing (rough timing).
 */
export async function timeLyrics(
  connection: LyricsConnection,
  text: string,
  useModel: boolean,
  onProgress: (progress: TimingProgress) => void,
): Promise<SongLyrics> {
  const lines = parseLyrics(text);
  if (lines.length === 0) {
    throw new Error('Paste at least one line of lyrics.');
  }
  const vocal = connection.vocals();
  if (vocal === null) {
    throw new Error('The vocal is still being separated. Try again when the song is ready.');
  }
  const language = useModel ? modelLanguage(text) : null;
  const model = language !== null;
  if (language !== null) {
    await ensureWeights(
      MODELS[language].weights,
      (progress) => {
        onProgress({ stage: 'download', progress });
      },
      undefined,
      MODELS[language].model,
    );
    onProgress({ stage: 'load' });
  } else {
    onProgress({ stage: 'rough' });
  }
  const backend = model ? await connection.backend() : 'wasm';
  const duration = vocal.samples.length / vocal.sampleRate;

  const worker = new Worker(new URL('./lyrics.worker.ts', import.meta.url), { type: 'module' });
  try {
    const result = await new Promise<Extract<LyricsWorkerMessage, { type: 'done' }>>(
      (resolve, reject) => {
        worker.addEventListener('message', (event: MessageEvent<LyricsWorkerMessage>) => {
          const message = event.data;
          if (message.type === 'progress') {
            onProgress(
              message.stage === 'load'
                ? { stage: 'load' }
                : { stage: 'listen', fraction: message.fraction },
            );
          } else if (message.type === 'done') {
            resolve(message);
          } else {
            reject(new Error(message.reason));
          }
        });
        worker.addEventListener('error', () => {
          reject(new Error('The lyrics could not be timed in this browser.'));
        });
        const request: TimeLyricsRequest = {
          type: 'time',
          samples: vocal.samples,
          sampleRate: vocal.sampleRate,
          lines,
          model:
            language === null
              ? null
              : { weightsBase: MODELS[language].weights, runtimePath: RUNTIME_PATH, backend, language },
        };
        worker.postMessage(request, [vocal.samples.buffer]);
      },
    );
    return {
      text,
      method: result.aligned === null ? 'rough' : 'aligned',
      lines: timeLines(lines, result.aligned, result.rough, result.phrases, duration),
      ...(namesFor(text) === 'mf' ? { names: 'mf' as const } : {}),
    };
  } finally {
    worker.terminate();
  }
}
