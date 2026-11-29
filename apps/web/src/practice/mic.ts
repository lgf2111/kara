/**
 * The microphone for practice: opened on this page, read once a frame for
 * its level and pitch, and never connected to the speakers or recorded. The
 * contract (one channel, echo cancellation and noise suppression on, no
 * automatic gain) and the pitch detector are the extension's own.
 */

import { MIC_CONSTRAINTS, stopMicrophone } from '../../../extension/src/audio/microphone.ts';
import {
  detectPitch,
  downsampleForPitch,
  PITCH_CLARITY,
  PITCH_MAX_HZ,
  PITCH_MIN_HZ,
} from '../../../extension/src/audio/pitch.ts';

/** Why the microphone could not be opened, in the screen's own terms. */
export type MicProblem = 'denied' | 'missing' | 'failed';

export class MicError extends Error {
  constructor(readonly problem: MicProblem) {
    super(problem);
  }
}

export interface MicReading {
  /** 0 to 1, for the meter: roughly -60 dB to -10 dB. */
  readonly level: number;
  /** Fractional MIDI, or null when there is no clear pitch. */
  readonly midi: number | null;
}

export interface PracticeMic {
  read(): MicReading;
  close(): void;
}

const ANALYSIS_RATE = 16_000;
const WINDOW = 4096;

function problemOf(cause: unknown): MicProblem {
  const name = typeof cause === 'object' && cause !== null && 'name' in cause ? String((cause as { name?: unknown }).name) : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'denied';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'missing';
  }
  return 'failed';
}

/** True when this site already has the microphone, so it can open without a prompt. */
export async function micAllowed(): Promise<boolean> {
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    return status.state === 'granted';
  } catch {
    return false;
  }
}

/** Opens the microphone. `onLost` is called if it goes away later (unplugged, or taken). */
export async function openMic(onLost: () => void): Promise<PracticeMic> {
  if (navigator.mediaDevices?.getUserMedia === undefined) {
    throw new MicError('missing');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: MIC_CONSTRAINTS, video: false });
  } catch (cause) {
    throw new MicError(problemOf(cause));
  }
  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = WINDOW;
  analyser.smoothingTimeConstant = 0;
  source.connect(analyser);
  const buffer = new Float32Array(WINDOW);
  let closed = false;
  const lost = (): void => {
    if (!closed) {
      onLost();
    }
  };
  for (const track of stream.getAudioTracks()) {
    track.addEventListener('ended', lost);
  }
  void context.resume().catch(() => undefined);
  return {
    read() {
      if (closed) {
        return { level: 0, midi: null };
      }
      analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      for (const sample of buffer) {
        sum += sample * sample;
      }
      const rms = Math.sqrt(sum / buffer.length);
      const decibels = rms > 0 ? 20 * Math.log10(rms) : -100;
      const level = Math.min(1, Math.max(0, (decibels + 60) / 50));
      const low = downsampleForPitch(buffer, context.sampleRate, ANALYSIS_RATE);
      const reading = detectPitch(low, ANALYSIS_RATE, { minHz: PITCH_MIN_HZ, maxHz: PITCH_MAX_HZ, minClarity: PITCH_CLARITY });
      return { level, midi: reading.midi };
    },
    close() {
      if (closed) {
        return;
      }
      closed = true;
      for (const track of stream.getAudioTracks()) {
        track.removeEventListener('ended', lost);
      }
      source.disconnect();
      stopMicrophone(stream);
      void context.close().catch(() => undefined);
    },
  };
}
