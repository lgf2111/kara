/**
 * One frame of the practice lane on a canvas: the rows, the stretches that
 * are not scored, the note bars and how each was sung, the now line, the
 * person's voice and the words under the notes. Colours are the page's
 * tokens, read by the view; nothing here picks a colour of its own.
 *
 * Colour is never the only cue: a note to come is an outline over a pale
 * fill, a note being held fills from the left, a hit is solid with a tick, a
 * miss is a dashed outline, and a note that is not scored is dotted.
 */

import { layWords, midiToY, rowHeight, timeToX, visibleRange, visibleWindow, type LaneGeometry } from './lane.ts';
import type { LaneNote, NoteLight, Stretch } from './scoring.ts';

export interface LaneColours {
  readonly well: string;
  readonly row: string;
  readonly part: string;
  readonly hit: string;
  readonly miss: string;
  readonly muted: string;
  readonly voice: string;
  readonly ground: string;
  readonly text: string;
}

export interface LaneWord {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** A moment of the person's voice: where it was drawn, or a gap. */
export interface VoicePoint {
  readonly at: number;
  readonly midi: number | null;
  /** In tune with the note being sung at the time. */
  readonly tuned: boolean;
}

export interface LaneScene {
  readonly geometry: LaneGeometry;
  readonly now: number;
  readonly notes: readonly LaneNote[];
  readonly starts: readonly number[];
  readonly longest: number;
  readonly light: (index: number) => NoteLight;
  readonly weak: readonly Stretch[];
  readonly words: readonly LaneWord[];
  readonly wordStarts: readonly number[];
  readonly voice: readonly VoicePoint[];
  readonly colours: LaneColours;
  readonly font: string;
}

const widthCache = new Map<string, number>();

function measure(context: CanvasRenderingContext2D, font: string, text: string): number {
  const key = `${font}|${text}`;
  let width = widthCache.get(key);
  if (width === undefined) {
    width = context.measureText(text).width;
    if (widthCache.size > 4000) {
      widthCache.clear();
    }
    widthCache.set(key, width);
  }
  return width;
}

function bar(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number): void {
  context.beginPath();
  context.roundRect(x, y, Math.max(2, width), height, Math.min(height / 2, 6));
}

/** Draws the scene; returns how many note bars were on screen. */
export function drawLane(context: CanvasRenderingContext2D, scene: LaneScene): number {
  const { geometry, now, colours } = scene;
  const { width, height } = geometry;
  context.clearRect(0, 0, width, height);
  context.fillStyle = colours.well;
  context.fillRect(0, 0, width, height);

  // Faint rows, one per note.
  const row = rowHeight(geometry);
  context.fillStyle = colours.row;
  for (let midi = geometry.low; midi <= geometry.high; midi += 1) {
    const y = Math.round(midiToY(geometry, midi) + row / 2) - 0.5;
    context.globalAlpha = midi % 12 === 0 ? 0.9 : 0.45;
    context.fillRect(0, y, width, 1);
  }
  context.globalAlpha = 1;

  const [from, to] = visibleWindow(geometry, now);

  // Stretches that are not scored: shaded, hatched and labelled.
  for (const [start, end] of scene.weak) {
    if (end < from || start > to) {
      continue;
    }
    const x0 = Math.max(0, timeToX(geometry, now, start));
    const x1 = Math.min(width, timeToX(geometry, now, end));
    context.fillStyle = colours.muted;
    context.globalAlpha = 0.12;
    context.fillRect(x0, 0, x1 - x0, geometry.bottom);
    context.globalAlpha = 0.25;
    context.save();
    context.beginPath();
    context.rect(x0, 0, x1 - x0, geometry.bottom);
    context.clip();
    context.strokeStyle = colours.muted;
    context.lineWidth = 1;
    context.beginPath();
    const phase = (timeToX(geometry, now, start) % 14) - 14;
    for (let x = x0 + phase - geometry.bottom; x < x1; x += 14) {
      context.moveTo(x, geometry.bottom);
      context.lineTo(x + geometry.bottom, 0);
    }
    context.stroke();
    context.restore();
    context.globalAlpha = 1;
    context.fillStyle = colours.text;
    context.font = scene.font;
    context.textBaseline = 'top';
    const label = 'Not scored';
    if (x1 - x0 > measure(context, scene.font, label) + 12) {
      context.fillText(label, x0 + 6, 6);
    }
  }

  // The notes.
  const [first, last] = visibleRange(scene.starts, scene.longest, from, to);
  const barHeight = Math.max(8, Math.min(18, row * 0.8));
  let shown = 0;
  for (let index = first; index < last; index += 1) {
    const note = scene.notes[index];
    if (note === undefined || note.end < from) {
      continue;
    }
    shown += 1;
    const x = timeToX(geometry, now, note.start);
    const w = Math.max(4, (note.end - note.start) * geometry.pxPerSecond - 2);
    const y = midiToY(geometry, note.midi) - barHeight / 2;
    if (note.excluded) {
      context.setLineDash([2, 3]);
      context.strokeStyle = colours.muted;
      context.lineWidth = 1.5;
      bar(context, x, y, w, barHeight);
      context.stroke();
      context.setLineDash([]);
      continue;
    }
    const light = scene.light(index);
    const result = light.result;
    if (result !== null && !result.hit) {
      context.setLineDash([4, 3]);
      context.strokeStyle = colours.miss;
      context.lineWidth = 1.5;
      bar(context, x, y, w, barHeight);
      context.stroke();
      context.setLineDash([]);
      if (light.held > 0) {
        // What was held, as a thin strip along the bottom.
        context.fillStyle = colours.part;
        context.globalAlpha = 0.6;
        bar(context, x, y + barHeight - 4, w * light.held, 4);
        context.fill();
        context.globalAlpha = 1;
      }
      continue;
    }
    if (result !== null) {
      context.fillStyle = colours.hit;
      bar(context, x, y, w, barHeight);
      context.fill();
      if (w > 16) {
        // A tick at the end of a hit bar.
        const cx = x + w - 9;
        const cy = y + barHeight / 2;
        context.strokeStyle = colours.ground;
        context.lineWidth = 2;
        context.lineCap = 'round';
        context.beginPath();
        context.moveTo(cx - 3.5, cy);
        context.lineTo(cx - 1, cy + 2.5);
        context.lineTo(cx + 3.5, cy - 2.5);
        context.stroke();
        context.lineCap = 'butt';
      }
      continue;
    }
    // To come, or being sung: a pale fill, an outline, and what has been held so far.
    context.fillStyle = colours.part;
    context.globalAlpha = 0.22;
    bar(context, x, y, w, barHeight);
    context.fill();
    context.globalAlpha = 1;
    if (light.held > 0) {
      context.save();
      bar(context, x, y, w, barHeight);
      context.clip();
      context.fillStyle = colours.part;
      context.fillRect(x, y, w * light.held, barHeight);
      context.restore();
    }
    context.strokeStyle = colours.part;
    context.lineWidth = 1.5;
    bar(context, x + 0.75, y + 0.75, w - 1.5, barHeight - 1.5);
    context.stroke();
  }

  // The words, along the row under the notes, each at its start.
  context.font = scene.font;
  context.textBaseline = 'middle';
  const [wordFrom, wordTo] = visibleRange(scene.wordStarts, 8, from - 2, to);
  const xs: number[] = [];
  const widths: number[] = [];
  const shownWords: LaneWord[] = [];
  for (let index = wordFrom; index < wordTo; index += 1) {
    const word = scene.words[index];
    if (word === undefined) {
      continue;
    }
    shownWords.push(word);
    xs.push(timeToX(geometry, now, word.start));
    widths.push(measure(context, scene.font, word.text));
  }
  const placed = layWords(xs, widths);
  const lyricsY = geometry.bottom + (height - geometry.bottom) / 2;
  shownWords.forEach((word, index) => {
    const x = placed[index] ?? 0;
    if (x > width || x + (widths[index] ?? 0) < 0) {
      return;
    }
    const singing = word.start <= now && now < word.end;
    context.fillStyle = singing ? colours.voice : colours.text;
    context.globalAlpha = word.end < now ? 0.55 : 1;
    context.fillText(word.text, x, lyricsY);
  });
  context.globalAlpha = 1;

  // The voice: a line through the last moments, broken where there was no pitch.
  context.strokeStyle = colours.voice;
  context.lineWidth = 2.5;
  context.lineJoin = 'round';
  context.beginPath();
  let drawing = false;
  let lastMidi = 0;
  for (const point of scene.voice) {
    if (point.midi === null) {
      drawing = false;
      continue;
    }
    const x = timeToX(geometry, now, point.at);
    const y = midiToY(geometry, point.midi);
    // A leap of more than a fourth is a new note (or a new octave), not a slide: no line across it.
    if (drawing && Math.abs(point.midi - lastMidi) <= 5) {
      context.lineTo(x, y);
    } else {
      context.moveTo(x, y);
      drawing = true;
    }
    lastMidi = point.midi;
  }
  context.globalAlpha = 0.7;
  context.stroke();
  context.globalAlpha = 1;

  // The now line.
  context.fillStyle = colours.voice;
  context.globalAlpha = 0.85;
  context.fillRect(geometry.nowX - 1, 0, 2, geometry.bottom);
  context.globalAlpha = 1;
  context.beginPath();
  context.moveTo(geometry.nowX - 6, 0);
  context.lineTo(geometry.nowX + 6, 0);
  context.lineTo(geometry.nowX, 7);
  context.closePath();
  context.fill();

  // The voice now: a dot on the line, ringed when it is in tune.
  const latest = scene.voice.at(-1);
  if (latest !== undefined && latest.midi !== null && now - latest.at < 0.2) {
    const y = midiToY(geometry, latest.midi);
    if (latest.tuned) {
      context.strokeStyle = colours.hit;
      context.lineWidth = 3;
      context.beginPath();
      context.arc(geometry.nowX, y, 10, 0, Math.PI * 2);
      context.stroke();
    }
    context.fillStyle = colours.voice;
    context.beginPath();
    context.arc(geometry.nowX, y, 6, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = colours.ground;
    context.lineWidth = 2;
    context.stroke();
  }
  return shown;
}
