/// <reference lib="webworker" />
/**
 * The lyrics worker: one song's vocal stem and its pasted lines in, a time for
 * every line out. It runs off the page so the transport and the dials keep
 * answering while it listens.
 *
 * Rough timing needs nothing but the stem. The lyrics model is loaded only
 * when asked for, from Cache Storage where the page put it, and onnxruntime is
 * imported only then, so a rough timing never pays for the runtime. WebGPU is
 * tried when the page says this browser has it; if it fails to start or to
 * run, the same work is done again on WASM.
 *
 * The lyrics and the audio stay in this worker and go back to the page. Its
 * only fetches are the model and the runtime, from this origin.
 */

import type { Backend } from '../separation/protocol.ts';
import { installWeightCache } from '../studio/weights.ts';
import { alignLines, CLASSES, logSoftmaxRows, type AlignedLine, type Emissions } from './ctc.ts';
import {
  FRAME_SAMPLES,
  MODEL_RATE,
  frameCount,
  keepFrames,
  normalise,
  planWindows,
  resample,
} from './listen.ts';
import { alignMandarin, classesOf, compactRows, planMandarin } from './mandarin.ts';
import type { LyricsWorkerMessage, TimeLyricsRequest } from './messages.ts';
import { findPhrases, roughTiming } from './rough.ts';

installWeightCache();

const scope = self as unknown as DedicatedWorkerGlobalScope;
const tell = (message: LyricsWorkerMessage): void => {
  scope.postMessage(message);
};

const MANIFEST = 'lyrics_manifest.json';

interface Manifest {
  readonly bytes: number;
  readonly sha256: string;
  readonly pieces: readonly { readonly file: string }[];
  /** The model's characters by output class, for a model that hears characters. */
  readonly tokens?: readonly string[];
}

/** The model's bytes, joined from its pieces and checked against the manifest. */
async function modelBytes(base: string): Promise<{ bytes: Uint8Array; manifest: Manifest }> {
  const response = await fetch(`${base}/${MANIFEST}`);
  if (!response.ok) {
    throw new Error('The lyrics model is not on this device yet.');
  }
  const manifest = (await response.json()) as Manifest;
  const bytes = new Uint8Array(manifest.bytes);
  let at = 0;
  for (const piece of manifest.pieces) {
    const part = await fetch(`${base}/${piece.file}`);
    if (!part.ok) {
      throw new Error('The lyrics model is not on this device yet.');
    }
    const chunk = new Uint8Array(await part.arrayBuffer());
    if (at + chunk.byteLength > bytes.byteLength) {
      throw new Error('The lyrics model on this device is damaged. Reload the page to fetch it again.');
    }
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (at !== bytes.byteLength || hex !== manifest.sha256) {
    throw new Error('The lyrics model on this device is damaged. Reload the page to fetch it again.');
  }
  return { bytes, manifest };
}

/** What the model scores per frame, and what of it the alignment keeps. */
interface Shape {
  /** The classes the model scores. */
  readonly classes: number;
  /** The columns kept per frame. */
  readonly width: number;
  readonly reduce: (scores: Float32Array) => Float32Array;
}

const ENGLISH: Shape = { classes: CLASSES, width: CLASSES, reduce: (scores) => scores };

/** The model's probabilities for the whole stem, window by window. */
async function listen(
  pcm: Float32Array,
  bytes: Uint8Array,
  backend: Backend,
  runtimePath: string,
  shape: Shape,
): Promise<Emissions> {
  const ort = await import('onnxruntime-web/webgpu');
  const { prepareRuntime } = await import('../separation/segment-runner.ts');
  await prepareRuntime(runtimePath);
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: backend === 'webgpu' ? ['webgpu'] : ['wasm'],
    graphOptimizationLevel: 'all',
    // The runtime reports which nodes it kept on the CPU as a warning, which
    // is expected for this model and not something a person can act on.
    logSeverityLevel: 3,
  });
  try {
    const frames = frameCount(pcm.length);
    const table = new Float32Array(frames * shape.width);
    const windows = planWindows(pcm.length);
    for (const [index, window] of windows.entries()) {
      const input = normalise(pcm.subarray(window.from, window.to));
      const output = await session.run({
        [session.inputNames[0] ?? 'input_values']: new ort.Tensor('float32', input, [1, input.length]),
      });
      const logits = output[session.outputNames[0] ?? 'logits'];
      if (logits === undefined) {
        throw new Error('the lyrics model gave no answer');
      }
      if (Number(logits.dims[2] ?? 0) !== shape.classes) {
        throw new Error('the lyrics model on this device is not the one this page expects');
      }
      const scores = shape.reduce(logSoftmaxRows(Float32Array.from(logits.data as Float32Array), shape.classes));
      keepFrames(table, shape.width, window, scores, Number(logits.dims[1] ?? 0));
      logits.dispose();
      tell({ type: 'progress', stage: 'listen', fraction: (index + 1) / windows.length });
    }
    return { logp: table, frames, classes: shape.width, frameSeconds: FRAME_SAMPLES / MODEL_RATE };
  } finally {
    await session.release();
  }
}

async function time(request: TimeLyricsRequest): Promise<void> {
  const duration = request.samples.length / request.sampleRate;
  const phrases = findPhrases(request.samples, request.sampleRate);
  const rough = roughTiming(request.lines, phrases, duration);
  const model = request.model;
  if (model === null) {
    tell({ type: 'done', aligned: null, rough, phrases, backend: null });
    return;
  }
  tell({ type: 'progress', stage: 'load', fraction: 0 });
  const first = await modelBytes(model.weightsBase);
  // What the text needs of the model: its letters, or the characters it uses.
  let shape = ENGLISH;
  let place = (emissions: Emissions): readonly AlignedLine[] | null => alignLines(emissions, request.lines);
  if (model.language === 'mandarin') {
    const tokens = first.manifest.tokens;
    if (tokens === undefined) {
      throw new Error('The lyrics model on this device is damaged. Reload the page to fetch it again.');
    }
    const plan = planMandarin(request.lines, classesOf(tokens));
    shape = {
      classes: tokens.length,
      width: plan.keep.length + 2,
      reduce: (scores) => compactRows(scores, tokens.length, plan.keep),
    };
    place = (emissions) => alignMandarin(emissions, plan, request.lines.length);
  }
  const pcm = resample(request.samples, request.sampleRate, MODEL_RATE);
  let backend = model.backend;
  let emissions: Emissions;
  try {
    emissions = await listen(pcm, first.bytes, backend, model.runtimePath, shape);
  } catch (cause) {
    if (backend !== 'webgpu') {
      throw cause;
    }
    backend = 'wasm';
    tell({ type: 'progress', stage: 'listen', fraction: 0 });
    // The runtime may have taken the first copy of the bytes with it.
    emissions = await listen(pcm, (await modelBytes(model.weightsBase)).bytes, backend, model.runtimePath, shape);
  }
  tell({ type: 'done', aligned: place(emissions), rough, phrases, backend });
}

scope.addEventListener('message', (event: MessageEvent<TimeLyricsRequest>) => {
  if (event.data.type !== 'time') {
    return;
  }
  time(event.data).catch((cause: unknown) => {
    tell({
      type: 'error',
      reason: cause instanceof Error ? cause.message : 'The lyrics could not be timed.',
    });
  });
});
