/** Tiny Standard MIDI Files built byte by byte, so no real score is ever a fixture. */

export const vlq = (value: number): number[] => {
  const out = [value & 0x7f];
  let rest = value >> 7;
  while (rest > 0) {
    out.unshift((rest & 0x7f) | 0x80);
    rest >>= 7;
  }
  return out;
};

const u32 = (value: number): number[] => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const u16 = (value: number): number[] => [(value >> 8) & 255, value & 255];
const text = (value: string): number[] => [...new TextEncoder().encode(value)];

/** One event: its delta in ticks and its bytes. */
export interface Ev {
  readonly delta: number;
  readonly bytes: readonly number[];
}

export const on = (delta: number, channel: number, key: number, velocity = 80): Ev => ({ delta, bytes: [0x90 | channel, key, velocity] });
export const off = (delta: number, channel: number, key: number): Ev => ({ delta, bytes: [0x80 | channel, key, 0] });
/** A note-on with no status byte: running status. */
export const running = (delta: number, key: number, velocity: number): Ev => ({ delta, bytes: [key, velocity] });
export const meta = (delta: number, type: number, data: readonly number[]): Ev => ({ delta, bytes: [0xff, type, ...vlq(data.length), ...data] });
export const name = (value: string): Ev => meta(0, 0x03, text(value));
export const tempo = (delta: number, microsPerQuarter: number): Ev =>
  meta(delta, 0x51, [(microsPerQuarter >> 16) & 255, (microsPerQuarter >> 8) & 255, microsPerQuarter & 255]);
export const lyric = (delta: number, value: string): Ev => meta(delta, 0x05, text(value));
export const words = (delta: number, value: string): Ev => meta(delta, 0x01, text(value));
export const signature = (delta: number, numerator: number, power: number): Ev => meta(delta, 0x58, [numerator, power, 24, 8]);

export const track = (events: readonly Ev[], end = true): number[] => {
  const body = events.flatMap((event) => [...vlq(event.delta), ...event.bytes]);
  if (end) {
    body.push(0, 0xff, 0x2f, 0);
  }
  return [...text('MTrk'), ...u32(body.length), ...body];
};

export const midiFile = (format: number, division: number, tracks: readonly (readonly number[])[]): Uint8Array =>
  Uint8Array.from([...text('MThd'), ...u32(6), ...u16(format), ...u16(tracks.length), ...u16(division), ...tracks.flat()]);

/** A single-voice track from [start tick, length ticks, key] triples. */
export const melody = (title: string, channel: number, notes: readonly (readonly [number, number, number])[]): number[] => {
  const events: Ev[] = [name(title)];
  let clock = 0;
  for (const [start, length, key] of notes) {
    events.push(on(start - clock, channel, key), off(length, channel, key));
    clock = start + length;
  }
  return track(events);
};
