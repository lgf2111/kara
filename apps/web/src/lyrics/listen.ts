/**
 * Getting the vocal stem into the shape the lyrics model listens to.
 *
 * The model hears 16 kHz mono, one frame of output per 320 samples (20 ms),
 * and its attention grows with the square of what it is given, so a song is
 * fed to it in windows of about twenty seconds. Each window carries a second
 * of audio either side that is heard but not kept, so no frame is scored at
 * the cut, and the frames that are kept from consecutive windows meet exactly.
 */

/** What the model listens at. */
export const MODEL_RATE = 16_000;
/** Samples per output frame. */
export const FRAME_SAMPLES = 320;
/** The audio a window keeps frames for. */
export const WINDOW_SAMPLES = 20 * MODEL_RATE;
/** The audio heard either side of it. */
export const CONTEXT_SAMPLES = MODEL_RATE;

/**
 * Resamples mono audio with a windowed-sinc low-pass, so nothing above the new
 * Nyquist folds back in as noise the model would try to read as letters.
 */
export function resample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) {
    return input.slice();
  }
  const ratio = fromRate / toRate;
  const length = Math.floor(input.length / ratio);
  const output = new Float32Array(length);
  // The cutoff sits a little under the lower Nyquist, in input samples.
  const cutoff = (0.9 * Math.min(1, toRate / fromRate)) / 2;
  const half = 8;
  const reach = Math.ceil(half / (2 * cutoff));
  for (let index = 0; index < length; index += 1) {
    const centre = index * ratio;
    const from = Math.max(0, Math.ceil(centre - reach));
    const to = Math.min(input.length - 1, Math.floor(centre + reach));
    let sum = 0;
    let weight = 0;
    for (let at = from; at <= to; at += 1) {
      const offset = at - centre;
      const x = 2 * cutoff * offset;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      // A Hann window over the kernel's reach.
      const window = 0.5 + 0.5 * Math.cos((Math.PI * offset) / (reach + 1));
      const tap = sinc * window;
      sum += (input[at] ?? 0) * tap;
      weight += tap;
    }
    output[index] = weight === 0 ? 0 : sum / weight;
  }
  return output;
}

/** Zero mean and unit variance, which is what the model was trained on. */
export function normalise(input: Float32Array): Float32Array {
  let mean = 0;
  for (const value of input) {
    mean += value;
  }
  mean /= input.length || 1;
  let variance = 0;
  for (const value of input) {
    variance += (value - mean) ** 2;
  }
  const scale = 1 / Math.sqrt(variance / (input.length || 1) + 1e-7);
  const output = new Float32Array(input.length);
  for (let index = 0; index < input.length; index += 1) {
    output[index] = ((input[index] ?? 0) - mean) * scale;
  }
  return output;
}

/** One window: the audio heard, and which of its frames are kept. */
export interface Window {
  /** The first and one-past-last sample heard. */
  readonly from: number;
  readonly to: number;
  /** The song's frame number of the window's first output frame. */
  readonly firstFrame: number;
  /** The song's frames this window is the one to keep. */
  readonly keepFrom: number;
  readonly keepTo: number;
}

/** The song's frame count for this many samples. */
export const frameCount = (samples: number): number => Math.floor(samples / FRAME_SAMPLES);

export function planWindows(samples: number): readonly Window[] {
  const total = frameCount(samples);
  const windows: Window[] = [];
  for (let start = 0; start < total * FRAME_SAMPLES; start += WINDOW_SAMPLES) {
    const from = Math.max(0, start - CONTEXT_SAMPLES);
    const to = Math.min(samples, start + WINDOW_SAMPLES + CONTEXT_SAMPLES);
    windows.push({
      from,
      to,
      firstFrame: from / FRAME_SAMPLES,
      keepFrom: start / FRAME_SAMPLES,
      keepTo: Math.min(total, (start + WINDOW_SAMPLES) / FRAME_SAMPLES),
    });
  }
  return windows;
}

/**
 * Copies a window's kept frames into the song's table. `scores` is the
 * model's output for the window, `frames` rows of `classes`.
 */
export function keepFrames(
  table: Float32Array,
  classes: number,
  window: Window,
  scores: Float32Array,
  frames: number,
): void {
  for (let frame = window.keepFrom; frame < window.keepTo; frame += 1) {
    const local = Math.min(frames - 1, frame - window.firstFrame);
    if (local < 0) {
      continue;
    }
    table.set(scores.subarray(local * classes, (local + 1) * classes), frame * classes);
  }
}
