import { describe, expect, it } from 'vitest';

import { downloadName, encodeWavStereo, mixBacking, peakOf } from '../src/audio/export.ts';
import { DEFAULT_MIX, withMute, withSolo, withStem } from '../src/audio/stems.ts';

const channel = (values: readonly number[]): Float32Array => new Float32Array(values);

/** Four stems of a known, different constant, so the arithmetic is visible. */
const stems = {
  drums: { left: channel([0.1, 0.1]), right: channel([0.1, 0.1]) },
  bass: { left: channel([0.2, 0.2]), right: channel([0.2, 0.2]) },
  other: { left: channel([0.3, 0.3]), right: channel([0.3, 0.3]) },
  vocals: { left: channel([0.4, 0.4]), right: channel([0.4, 0.4]) },
};

describe('mixBacking', () => {
  it('drops the guide by default, whatever its level says', () => {
    const mix = withStem(DEFAULT_MIX, 'vocals', 1);
    const out = mixBacking(stems, mix);

    expect(out.left[0]).toBeCloseTo(0.6, 6);
  });

  it('keeps the guide when it is asked for and switched on', () => {
    // The default mix has the guide muted, so asking for vocals is only half
    // of it: the switch has to be on too, exactly as it would be on screen.
    const mix = withMute(withStem(DEFAULT_MIX, 'vocals', 1), 'vocals', false);
    const out = mixBacking(stems, mix, true);

    expect(out.left[0]).toBeCloseTo(1, 6);
  });

  it('mixes at the levels on the sliders', () => {
    const mix = withStem(DEFAULT_MIX, 'drums', 0.5);
    const out = mixBacking(stems, mix);

    expect(out.left[0]).toBeCloseTo(0.55, 6);
    expect(out.right[0]).toBeCloseTo(0.55, 6);
  });

  it('leaves a muted stem out of the file', () => {
    const mix = withMute(DEFAULT_MIX, 'other', true);

    expect(mixBacking(stems, mix).left[0]).toBeCloseTo(0.3, 6);
  });

  it('saves only the soloed stem when one is soloed', () => {
    const mix = withSolo(DEFAULT_MIX, 'bass', true);

    expect(mixBacking(stems, mix).left[0]).toBeCloseTo(0.2, 6);
  });
});

describe('encodeWavStereo', () => {
  const read = (blob: Blob): Promise<DataView> =>
    blob.arrayBuffer().then((buffer) => new DataView(buffer));

  it('writes a stereo 16-bit header the file players understand', async () => {
    const view = await read(encodeWavStereo({ left: channel([0, 0]), right: channel([0, 0]) }, 44_100));
    const text = (offset: number, length: number): string =>
      Array.from({ length }, (_, i) => String.fromCharCode(view.getUint8(offset + i))).join('');

    expect(text(0, 4)).toBe('RIFF');
    expect(text(8, 4)).toBe('WAVE');
    expect(text(12, 4)).toBe('fmt ');
    expect(view.getUint16(22, true)).toBe(2); // channels
    expect(view.getUint32(24, true)).toBe(44_100);
    expect(view.getUint16(34, true)).toBe(16); // bits
    expect(text(36, 4)).toBe('data');
  });

  it('writes samples exactly, and both channels in order', async () => {
    const blob = encodeWavStereo(
      { left: channel([0.5, -0.5]), right: channel([0.25, -0.25]) },
      44_100,
    );
    const view = await read(blob);

    expect(view.getInt16(44, true)).toBe(Math.round(0.5 * 0x7fff));
    expect(view.getInt16(46, true)).toBe(Math.round(0.25 * 0x7fff));
    expect(view.getInt16(48, true)).toBe(Math.round(-0.5 * 0x8000));
    expect(view.getInt16(50, true)).toBe(Math.round(-0.25 * 0x8000));
  });

  it('is exactly as long as its input', async () => {
    const blob = encodeWavStereo({ left: channel([0, 0, 0]), right: channel([0, 0, 0]) }, 44_100);

    expect(blob.size).toBe(44 + 3 * 4);
  });

  it('turns a sum that went over full scale down rather than clipping it', async () => {
    const blob = encodeWavStereo({ left: channel([2, 1]), right: channel([2, 1]) }, 44_100);
    const view = await read(blob);
    const peak = Math.max(
      Math.abs(view.getInt16(44, true)),
      Math.abs(view.getInt16(46, true)),
      Math.abs(view.getInt16(50, true)),
    );

    // A unity peak: 2:1 is scaled by a half, so the loud sample lands at 1.0.
    expect(peak).toBe(0x7fff);
    expect(view.getInt16(48, true)).toBe(Math.round(0.5 * 0x7fff));
  });
});

describe('peakOf', () => {
  it('is the loudest sample either channel, not the sum', () => {
    expect(peakOf({ left: channel([0.1, -0.9]), right: channel([0.3, 0.2]) })).toBeCloseTo(0.9, 6);
  });

  it('is nought for silence', () => {
    expect(peakOf({ left: channel([0]), right: channel([0]) })).toBe(0);
  });
});

describe('downloadName', () => {
  it('says which key the file is in, because two keys are two files', () => {
    expect(downloadName('Yesterday', -2)).toBe('Yesterday (Kara, -2 semitones).wav');
    expect(downloadName('Yesterday', 1)).toBe('Yesterday (Kara, +1 semitones).wav');
    expect(downloadName('Yesterday', 0)).toBe('Yesterday (Kara, original key).wav');
    expect(downloadName('Yesterday', 0, { speed: 0.9 })).toBe('Yesterday (Kara, original key, 90% speed).wav');
    expect(downloadName('Yesterday', -1, { stem: 'drums' })).toBe('Yesterday (Kara, drums, -1 semitones).wav');
    expect(downloadName('', 0, { stem: 'bass' })).toBe('Kara bass (original key).wav');
  });

  it('strips what a file system refuses', () => {
    expect(downloadName('AC/DC: Back <in> Black?', -1)).toBe(
      'AC DC Back in Black (Kara, -1 semitones).wav',
    );
  });

  it('still names a file for a video with no title, without saying Kara twice', () => {
    expect(downloadName('   ', 0)).toBe('Kara backing (original key).wav');
    expect(downloadName('', -2)).toBe('Kara backing (-2 semitones).wav');
  });
});
