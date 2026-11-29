/**
 * Lining Chinese lyrics up with the singing: the front end for the Mandarin
 * lyrics model, which hears characters rather than letters.
 *
 * Its output classes are about four thousand common (simplified) characters,
 * the blank, and two markers. Each sung character of a pasted line is looked
 * up in that list, after traditional forms are folded to simplified ones. A
 * character the model does not have (a rare one, a Latin syllable inside a
 * line, a number) is not placed on its own; it takes a time between the
 * characters around it. The alignment itself is the same as for English
 * letters, in `ctc.ts`.
 *
 * Four thousand classes for twenty minutes of frames would not fit in memory,
 * so a window's scores are cut down to the characters the lyrics use, the
 * blank, and one column that holds the best of all the others, which is all
 * the alignment ever asks for.
 */

import { singUnits } from '../score/chars.ts';
import { alignSpelling, BLANK, type AlignedLine, type Emissions, type Spelling } from './ctc.ts';
import { SIMPLIFIED, TRADITIONAL } from './simplified.ts';
import type { LyricLine } from './text.ts';

/** The model's characters by output class, as the manifest lists them. */
export type Tokens = readonly string[];

const FOLD = new Map<string, string>([...TRADITIONAL].map((from, at) => [from, SIMPLIFIED[at] ?? from]));

/** The model's class for each one-character token. */
export function classesOf(tokens: Tokens): ReadonlyMap<string, number> {
  const classes = new Map<string, number>();
  tokens.forEach((token, id) => {
    if ([...token].length === 1 && id !== BLANK) {
      classes.set(token, id);
    }
  });
  return classes;
}

/** The first Chinese character of a sung piece, as the model writes it. */
function soundOf(piece: string, classes: ReadonlyMap<string, number>): number | undefined {
  for (const character of piece) {
    if (/\p{Script=Han}/u.test(character)) {
      return classes.get(character) ?? classes.get(FOLD.get(character) ?? character);
    }
  }
  return undefined;
}

/** The shortest and longest a character is taken to last, in seconds, for the end of a line. */
const CHARACTER_MIN = 0.2;
const CHARACTER_MAX = 0.6;

/** What the alignment needs to know about the pasted lines. */
export interface MandarinPlan {
  /** The model's class numbers the lyrics use, in the order of the table's columns after the blank. */
  readonly keep: Int32Array;
  readonly spelling: Spelling;
  /** Each line's sung pieces, and the symbol each one is, or -1 when the model has no class for it. */
  readonly units: readonly (readonly { readonly text: string; readonly symbol: number }[])[];
}

export function planMandarin(lines: readonly LyricLine[], classes: ReadonlyMap<string, number>): MandarinPlan {
  const keep: number[] = [];
  const column = new Map<number, number>();
  // As in `spell`: -1 stands for singing that is not in the text.
  const symbols: number[] = [-1];
  const owner: number[] = [-1];
  const units = lines.map((line, index) => {
    const pieces = singUnits(line.text).map((unit) => {
      const id = soundOf(unit.text, classes);
      if (id === undefined) {
        return { text: unit.text, symbol: -1 };
      }
      let at = column.get(id);
      if (at === undefined) {
        keep.push(id);
        at = keep.length;
        column.set(id, at);
      }
      symbols.push(at);
      owner.push(index);
      return { text: unit.text, symbol: symbols.length - 1 };
    });
    if (pieces.some((piece) => piece.symbol >= 0)) {
      symbols.push(-1);
      owner.push(-1);
    }
    return pieces;
  });
  return {
    keep: Int32Array.from(keep),
    spelling: { symbols: Int32Array.from(symbols), owner: Int32Array.from(owner) },
    units,
  };
}

/**
 * Cuts rows of log probabilities down to the blank, the `keep` classes, and a
 * last column holding the best of every class that is not the blank.
 */
export function compactRows(scores: Float32Array, classes: number, keep: Int32Array): Float32Array {
  const rows = Math.floor(scores.length / classes);
  const width = keep.length + 2;
  const out = new Float32Array(rows * width);
  for (let row = 0; row < rows; row += 1) {
    const from = row * classes;
    let best = -Infinity;
    for (let k = 0; k < classes; k += 1) {
      if (k !== BLANK) {
        best = Math.max(best, scores[from + k] ?? -Infinity);
      }
    }
    out[row * width] = scores[from + BLANK] ?? -Infinity;
    keep.forEach((id, at) => {
      out[row * width + 1 + at] = scores[from + id] ?? -Infinity;
    });
    out[row * width + width - 1] = best;
  }
  return out;
}

/**
 * The lines placed over the compacted scores, each with where its characters
 * start. A piece the model has no class for is spread between the pieces
 * around it. Null when the text cannot be laid over this audio.
 */
export function alignMandarin(
  emissions: Emissions,
  plan: MandarinPlan,
  lineCount: number,
): readonly AlignedLine[] | null {
  const placed = alignSpelling(emissions, plan.spelling, lineCount);
  if (placed === null) {
    return null;
  }
  const { frameSeconds } = placed.emissions;
  // The first frame each symbol was on.
  const first = new Float64Array(plan.spelling.symbols.length).fill(-1);
  placed.path.forEach((state, frame) => {
    if (state % 2 === 1) {
      const symbol = (state - 1) >> 1;
      if ((first[symbol] ?? 0) < 0) {
        first[symbol] = frame * frameSeconds;
      }
    }
  });
  return placed.lines.map((line, index) => {
    const pieces = plan.units[index] ?? [];
    if (!line.found || pieces.length === 0) {
      return line;
    }
    const starts = pieces.map((piece) => (piece.symbol >= 0 ? (first[piece.symbol] ?? -1) : -1));
    // Unplaced pieces share the time between their placed neighbours.
    for (let at = 0; at < starts.length; at += 1) {
      if ((starts[at] ?? 0) >= 0) {
        continue;
      }
      let end = at;
      while (end < starts.length && (starts[end] ?? 0) < 0) {
        end += 1;
      }
      const from = at === 0 ? line.start : (starts[at - 1] ?? line.start);
      const to = end === starts.length ? Math.max(from, line.end) : (starts[end] ?? from);
      // Pieces before the first placed one begin with the line; the others
      // sit between the piece before them and the one after.
      for (let fill = at; fill < end; fill += 1) {
        starts[fill] =
          at === 0 ? from + ((to - from) * fill) / end : from + ((to - from) * (fill - at + 1)) / (end - at + 1);
      }
      at = end;
    }
    // Sung over music, the model's characters are faint, so the line's own end
    // (where they stop being clearly heard) can fall well before its last
    // character. The line lasts at least until that one has been sung.
    const gaps = starts.slice(1).map((start, at) => start - (starts[at] ?? start)).sort((a, b) => a - b);
    const step = Math.min(CHARACTER_MAX, Math.max(CHARACTER_MIN, gaps[Math.floor(gaps.length / 2)] ?? CHARACTER_MIN));
    return {
      ...line,
      end: Math.max(line.end, (starts.at(-1) ?? line.start) + step),
      units: pieces.map((piece, at) => ({ text: piece.text, start: starts[at] ?? line.start })),
    };
  });
}
