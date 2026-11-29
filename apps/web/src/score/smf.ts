/**
 * A Standard MIDI File, read into plain data: the notes of each track in
 * seconds, the tempo map they were timed with, and the lyric events a karaoke
 * file carries. Nothing here plays anything or touches the page.
 *
 * Formats 0 and 1 are read (format 2 is read as format 1), with running
 * status, every tempo change, and note-on with velocity 0 as a note-off. A
 * format 0 file keeps all its parts in one track, told apart by channel, so
 * its channels become tracks of their own. A file that is malformed, cut
 * short, or too big is refused with a plain message rather than half read.
 */

import type { PracticeNote } from '../../../extension/src/audio/practice.ts';

/** The largest file read. A score of a whole song is a few tens of kilobytes. */
export const MAX_MIDI_BYTES = 2 * 1024 * 1024;
/** The most notes read from one file. */
export const MAX_MIDI_NOTES = 60_000;
/** The most tracks read from one file. */
export const MAX_MIDI_TRACKS = 64;
/** The most lyric and text events kept. */
export const MAX_MIDI_LYRICS = 5000;

/** A sung or played note, in the seconds of the score's own clock. */
export interface ScoreNote extends Pick<PracticeNote, 'start' | 'end' | 'midi'> {
  /** 1 to 127. */
  readonly velocity: number;
}

export interface MidiTrack {
  /** Where the track is in the file, counted from 0. A format 0 channel gets its own number. */
  readonly index: number;
  /** The track's name, or a stand-in such as "Channel 2". */
  readonly name: string;
  /** The MIDI channels its notes are on, counted from 0. */
  readonly channels: readonly number[];
  /** True when the notes are on the percussion channel. */
  readonly drums: boolean;
  /** In order of start. */
  readonly notes: readonly ScoreNote[];
}

export interface MidiLyricEvent {
  readonly time: number;
  readonly text: string;
  /** "lyric" is meta event 5, "text" is meta event 1. */
  readonly kind: 'lyric' | 'text';
}

export interface MidiScore {
  readonly format: 0 | 1 | 2;
  /** Ticks per quarter note, or 0 when the file counts in frames of a second. */
  readonly ticksPerQuarter: number;
  /** Every tempo from the first one, with the second it starts. Always at least one. */
  readonly tempos: readonly { readonly time: number; readonly bpm: number }[];
  readonly timeSignatures: readonly { readonly time: number; readonly numerator: number; readonly denominator: number }[];
  readonly tracks: readonly MidiTrack[];
  readonly lyrics: readonly MidiLyricEvent[];
  /** Seconds to the last note or event. */
  readonly duration: number;
}

/** Why a file was refused, in words for the person who picked it. */
export class MidiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MidiError';
  }
}

const NOT_MIDI = 'This does not look like a MIDI file.';
const CUT_SHORT = 'This MIDI file is cut short or damaged.';

interface RawNote {
  startTick: number;
  endTick: number;
  midi: number;
  velocity: number;
  channel: number;
}

interface RawTrack {
  name: string | null;
  notes: RawNote[];
  endTick: number;
}

interface RawText {
  tick: number;
  text: string;
  kind: 'lyric' | 'text';
}

const ascii = (bytes: Uint8Array, at: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(at, at + length));

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('latin1').decode(bytes);
  }
}

/** Where the MIDI data starts: at the start of the file, or inside a RIFF wrapper. */
function dataStart(bytes: Uint8Array): number {
  if (ascii(bytes, 0, 4) !== 'RIFF') {
    return 0;
  }
  let at = 12;
  while (at + 8 <= bytes.length) {
    const size = new DataView(bytes.buffer, bytes.byteOffset + at + 4, 4).getUint32(0, true);
    if (ascii(bytes, at, 4) === 'data') {
      return at + 8;
    }
    at += 8 + size + (size % 2);
  }
  throw new MidiError(NOT_MIDI);
}

/** The ticks of a tempo map as seconds: segments in order of tick. */
interface TempoSegment {
  readonly tick: number;
  readonly seconds: number;
  readonly microsPerQuarter: number;
}

function secondsAt(segments: readonly TempoSegment[], tick: number, ticksPerSecondFixed: number, ticksPerQuarter: number): number {
  if (ticksPerSecondFixed > 0) {
    return tick / ticksPerSecondFixed;
  }
  let low = 0;
  let high = segments.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((segments[middle]?.tick ?? 0) <= tick) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  const segment = segments[low];
  if (segment === undefined) {
    return 0;
  }
  return segment.seconds + ((tick - segment.tick) * segment.microsPerQuarter) / (ticksPerQuarter * 1_000_000);
}

export function parseMidi(input: Uint8Array): MidiScore {
  if (input.length > MAX_MIDI_BYTES) {
    throw new MidiError(`This file is too big for a MIDI score (more than ${String(MAX_MIDI_BYTES / (1024 * 1024))} MB).`);
  }
  const base = dataStart(input);
  const bytes = input.subarray(base);
  if (bytes.length < 14 || ascii(bytes, 0, 4) !== 'MThd') {
    throw new MidiError(NOT_MIDI);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = view.getUint32(4);
  const format = view.getUint16(8);
  const trackCount = view.getUint16(10);
  const division = view.getUint16(12);
  if (headerLength < 6 || format > 2) {
    throw new MidiError(NOT_MIDI);
  }
  if (trackCount === 0) {
    throw new MidiError('This MIDI file has no tracks.');
  }
  if (trackCount > MAX_MIDI_TRACKS) {
    throw new MidiError(`This MIDI file has too many tracks (more than ${String(MAX_MIDI_TRACKS)}).`);
  }
  let ticksPerQuarter = 0;
  let ticksPerSecondFixed = 0;
  if ((division & 0x8000) === 0) {
    ticksPerQuarter = division;
    if (ticksPerQuarter === 0) {
      throw new MidiError(NOT_MIDI);
    }
  } else {
    const frames = 256 - (division >> 8);
    const perFrame = division & 0xff;
    ticksPerSecondFixed = (frames === 29 ? 29.97 : frames) * perFrame;
    if (ticksPerSecondFixed <= 0) {
      throw new MidiError(NOT_MIDI);
    }
  }

  const raws: RawTrack[] = [];
  const tempoEvents: { tick: number; microsPerQuarter: number }[] = [];
  const signatureEvents: { tick: number; numerator: number; denominator: number }[] = [];
  const texts: RawText[] = [];
  let noteTotal = 0;
  let at = 8 + headerLength;
  while (raws.length < trackCount) {
    if (at + 8 > bytes.length) {
      throw new MidiError(CUT_SHORT);
    }
    const kind = ascii(bytes, at, 4);
    const length = view.getUint32(at + 4);
    const from = at + 8;
    const to = from + length;
    if (to > bytes.length) {
      throw new MidiError(CUT_SHORT);
    }
    at = to;
    if (kind !== 'MTrk') {
      continue;
    }
    const track: RawTrack = { name: null, notes: [], endTick: 0 };
    const open = new Map<number, RawNote[]>();
    let position = from;
    let tick = 0;
    let status = 0;
    const readByte = (): number => {
      if (position >= to) {
        throw new MidiError(CUT_SHORT);
      }
      return bytes[position++] ?? 0;
    };
    const readVlq = (): number => {
      let value = 0;
      for (let step = 0; step < 4; step += 1) {
        const byte = readByte();
        value = value * 128 + (byte & 0x7f);
        if ((byte & 0x80) === 0) {
          return value;
        }
      }
      throw new MidiError(CUT_SHORT);
    };
    const close = (channel: number, midi: number, atTick: number): void => {
      const key = channel * 128 + midi;
      const stack = open.get(key);
      const note = stack?.shift();
      if (note !== undefined) {
        note.endTick = atTick;
        if (stack?.length === 0) {
          open.delete(key);
        }
      }
    };
    while (position < to) {
      tick += readVlq();
      let first = readByte();
      if (first < 0x80) {
        if (status === 0) {
          throw new MidiError(CUT_SHORT);
        }
        position -= 1;
        first = status;
      } else if (first < 0xf0) {
        status = first;
      }
      if (first === 0xff) {
        const type = readByte();
        const size = readVlq();
        if (position + size > to) {
          throw new MidiError(CUT_SHORT);
        }
        const data = bytes.subarray(position, position + size);
        position += size;
        if (type === 0x2f) {
          break;
        }
        if (type === 0x03 && track.name === null) {
          track.name = decodeText(data).replace(/\0/gu, '').trim();
        } else if (type === 0x51 && size === 3) {
          const microsPerQuarter = ((data[0] ?? 0) << 16) | ((data[1] ?? 0) << 8) | (data[2] ?? 0);
          if (microsPerQuarter > 0) {
            tempoEvents.push({ tick, microsPerQuarter });
          }
        } else if (type === 0x58 && size >= 2) {
          signatureEvents.push({ tick, numerator: data[0] ?? 4, denominator: 2 ** (data[1] ?? 2) });
        } else if ((type === 0x05 || type === 0x01) && texts.length < MAX_MIDI_LYRICS) {
          texts.push({ tick, text: decodeText(data), kind: type === 0x05 ? 'lyric' : 'text' });
        }
      } else if (first === 0xf0 || first === 0xf7) {
        const size = readVlq();
        if (position + size > to) {
          throw new MidiError(CUT_SHORT);
        }
        position += size;
      } else if (first >= 0xf1) {
        // System common and real-time bytes do not belong in a file; skip the byte.
        continue;
      } else {
        const channel = first & 0x0f;
        const kindBits = first & 0xf0;
        const one = readByte();
        const two = kindBits === 0xc0 || kindBits === 0xd0 ? 0 : readByte();
        if ((one | two) & 0x80) {
          throw new MidiError(NOT_MIDI);
        }
        if (kindBits === 0x90 && two > 0) {
          noteTotal += 1;
          if (noteTotal > MAX_MIDI_NOTES) {
            throw new MidiError(`This MIDI file has too many notes (more than ${String(MAX_MIDI_NOTES)}).`);
          }
          // A note struck again before it ended ends where the new one starts.
          const key = channel * 128 + one;
          const already = open.get(key);
          if (already !== undefined && already.length > 0) {
            close(channel, one, tick);
          }
          const note: RawNote = { startTick: tick, endTick: -1, midi: one, velocity: two, channel };
          track.notes.push(note);
          open.set(key, [...(open.get(key) ?? []), note]);
        } else if (kindBits === 0x80 || kindBits === 0x90) {
          close(channel, one, tick);
        }
      }
    }
    track.endTick = tick;
    for (const note of track.notes) {
      if (note.endTick < 0) {
        note.endTick = tick;
      }
    }
    raws.push(track);
  }

  const sorted = tempoEvents.sort((left, right) => left.tick - right.tick);
  const segments: TempoSegment[] = [{ tick: 0, seconds: 0, microsPerQuarter: 500_000 }];
  if (ticksPerQuarter > 0) {
    for (const event of sorted) {
      const last = segments.at(-1) as TempoSegment;
      const seconds = secondsAt(segments, event.tick, 0, ticksPerQuarter);
      if (event.tick === last.tick) {
        segments[segments.length - 1] = { tick: event.tick, seconds: last.seconds, microsPerQuarter: event.microsPerQuarter };
      } else {
        segments.push({ tick: event.tick, seconds, microsPerQuarter: event.microsPerQuarter });
      }
    }
  }
  const seconds = (tick: number): number => secondsAt(segments, tick, ticksPerSecondFixed, ticksPerQuarter);
  const tempos =
    ticksPerQuarter > 0
      ? segments.map((segment) => ({ time: segment.seconds, bpm: 60_000_000 / segment.microsPerQuarter }))
      : [{ time: 0, bpm: 120 }];

  const tracks: MidiTrack[] = [];
  const addTrack = (name: string, notes: readonly RawNote[]): void => {
    const channels = [...new Set(notes.map((note) => note.channel))].sort((left, right) => left - right);
    const built = notes
      .map((note) => ({
        start: seconds(note.startTick),
        end: seconds(note.endTick),
        midi: note.midi,
        velocity: note.velocity,
      }))
      .filter((note) => note.end > note.start)
      .sort((left, right) => left.start - right.start || left.midi - right.midi);
    tracks.push({
      index: tracks.length,
      name,
      channels,
      drums: channels.length > 0 && channels.every((channel) => channel === 9),
      notes: built,
    });
  };
  raws.forEach((raw, number) => {
    const fallback = `Track ${String(number + 1)}`;
    const channels = new Set(raw.notes.map((note) => note.channel));
    if (format === 0 && channels.size > 1) {
      for (const channel of [...channels].sort((left, right) => left - right)) {
        const label = `Channel ${String(channel + 1)}`;
        addTrack(raw.name === null || raw.name === '' ? label : `${raw.name} (${label.toLowerCase()})`, raw.notes.filter((note) => note.channel === channel));
      }
    } else {
      addTrack(raw.name === null || raw.name === '' ? fallback : raw.name, raw.notes);
    }
  });

  const lastNote = Math.max(0, ...tracks.flatMap((track) => track.notes.map((note) => note.end)));
  const lastTick = Math.max(0, ...raws.map((raw) => raw.endTick));
  return {
    format: format as 0 | 1 | 2,
    ticksPerQuarter,
    tempos,
    timeSignatures: signatureEvents
      .sort((left, right) => left.tick - right.tick)
      .map((event) => ({ time: seconds(event.tick), numerator: event.numerator, denominator: event.denominator })),
    tracks,
    lyrics: texts
      .sort((left, right) => left.tick - right.tick)
      .map((event) => ({ time: seconds(event.tick), text: event.text, kind: event.kind })),
    duration: Math.max(lastNote, seconds(lastTick)),
  };
}
