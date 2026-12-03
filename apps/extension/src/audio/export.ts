/**
 * Turning the stems on screen into a file someone can carry away.
 *
 * The singing-room case is the reason this exists: a backing track in a key
 * nobody sells, needed as a file rather than as a browser tab. The extension
 * already has the separated stems and the key, so the export is arithmetic
 * plus one encoder, with no model run and no network.
 *
 * Everything here is pure. The offline stretch and the actual download live in
 * `offscreen/engine.ts`, where the audio context and `chrome.downloads` are.
 */

import { mixGains, type Stem, type StemMix } from './stems.ts';

export interface StereoChannels {
  readonly left: Float32Array;
  readonly right: Float32Array;
}

/** Every stem, as the cache hands them over. */
export type StemChannels = Readonly<Record<Stem, StereoChannels>>;

/**
 * The mixdown the file will contain.
 *
 * Gains come from `mixGains`, so what is saved is what is heard: a muted stem
 * is silent in the file, a solo silences the others, and the sliders carry
 * over. The vocals are dropped unless they are asked for, because the point of
 * the file is a backing track — and a guide left in at 100 would be the one
 * thing nobody wants in a backing.
 */
export function mixBacking(
  stems: StemChannels,
  mix: StemMix,
  includeVocals = false,
): StereoChannels {
  const gains = mixGains(mix);
  const order = ['drums', 'bass', 'other', 'vocals'] as const;
  const frames = stems.drums.left.length;
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);

  order.forEach((stem, index) => {
    const gain = stem === 'vocals' && !includeVocals ? 0 : (gains[index] ?? 0);
    if (gain === 0) {
      return;
    }
    const channels = stems[stem];
    for (let frame = 0; frame < frames; frame += 1) {
      left[frame]! += (channels.left[frame] ?? 0) * gain;
      right[frame]! += (channels.right[frame] ?? 0) * gain;
    }
  });

  return { left, right };
}

/**
 * A 16-bit stereo WAV.
 *
 * Sixteen bits because this is a backing track for a room, not a master:
 * dithering and 24-bit depth would double the file for nothing anyone in that
 * room can hear. Clipping is prevented by scaling the whole file to the peak
 * when the sum of the stems went over full scale — a backing that crackles is
 * worse than one that is 1 dB quieter than the mix it came from.
 */
export function encodeWavStereo(channels: StereoChannels, sampleRate: number): Blob {
  const frames = channels.left.length;
  const peak = peakOf(channels);
  const scale = peak > 1 ? 1 / peak : 1;
  const bytes = new Uint8Array(44 + frames * 4);
  const view = new DataView(bytes.buffer);

  const ascii = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };

  ascii(0, 'RIFF');
  view.setUint32(4, 36 + frames * 4, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true); // byte rate
  view.setUint16(32, 4, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, frames * 4, true);

  for (let frame = 0; frame < frames; frame += 1) {
    const left = clampSample((channels.left[frame] ?? 0) * scale);
    const right = clampSample((channels.right[frame] ?? 0) * scale);
    view.setInt16(44 + frame * 4, toInt16(left), true);
    view.setInt16(46 + frame * 4, toInt16(right), true);
  }

  return new Blob([bytes], { type: 'audio/wav' });
}

/** The loudest sample in either channel, as a positive number. */
export function peakOf(channels: StereoChannels): number {
  let peak = 0;
  for (let frame = 0; frame < channels.left.length; frame += 1) {
    peak = Math.max(peak, Math.abs(channels.left[frame] ?? 0), Math.abs(channels.right[frame] ?? 0));
  }
  return peak;
}

/**
 * The name the file arrives with.
 *
 * The key is in the name because the same song at -2 and at +1 are different
 * files that belong side by side in a folder, and a name that does not say so
 * is a name nobody can tell apart later.
 */
export function downloadName(
  title: string,
  semitones: number,
  extra: { readonly speed?: number; readonly stem?: string } = {},
): string {
  const clean = title
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  const speed = extra.speed ?? 1;
  const shift = [
    semitones === 0 ? 'original key' : `${semitones > 0 ? '+' : ''}${String(semitones)} semitones`,
    ...(speed === 1 ? [] : [`${String(Math.round(speed * 100))}% speed`]),
  ].join(', ');
  // A video with no title gets a name that does not say Kara twice.
  if (clean === '') {
    return `Kara ${extra.stem ?? 'backing'} (${shift}).wav`;
  }
  return `${clean} (Kara, ${extra.stem === undefined ? '' : `${extra.stem}, `}${shift}).wav`;
}

const clampSample = (value: number): number => Math.max(-1, Math.min(1, value));

const toInt16 = (value: number): number =>
  Math.round(value < 0 ? value * 0x8000 : value * 0x7fff);
