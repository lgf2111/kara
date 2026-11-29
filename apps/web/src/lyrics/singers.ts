/**
 * Who sings a line. A paste may mark it with a short prefix, `M:` `F:` `A:`
 * `B:` `D:` or `Both:` (or the same in brackets, `[M]`), which is read off the
 * front of the line and never shown. M and A are the first part, F and B the
 * second, D and Both the two together.
 *
 * Parts are only ever "A" and "B" in the data. Whether the screen says "Part
 * A" or "Male" is a choice of words ({@link PartNames}), made by which letters
 * the paste used.
 */

export type Singer = 'A' | 'B' | 'both';
export type PartNames = 'ab' | 'mf';

/** What the other part does while it sings alone. */
export type OtherPart = 'on' | 'quieter' | 'off';

/** The person's part and how to treat the other one. */
export interface DuetChoice {
  /** The part the person sings; null when they sing none of it. */
  readonly mine: 'A' | 'B' | null;
  readonly other: OtherPart;
}

export const NO_CHOICE: DuetChoice = { mine: null, other: 'on' };

/** `M:`, `[F]`, `Both:` at the start of a line's text. */
const PREFIX = /^(?:\[\s*(M|F|A|B|D|Both|BOTH)\s*\]|(M|F|A|B|D|Both|BOTH)\s*:)\s*/u;

const SINGERS: Readonly<Record<string, { singer: Singer; names: PartNames | null }>> = {
  M: { singer: 'A', names: 'mf' },
  F: { singer: 'B', names: 'mf' },
  A: { singer: 'A', names: null },
  B: { singer: 'B', names: null },
  D: { singer: 'both', names: null },
  Both: { singer: 'both', names: null },
  BOTH: { singer: 'both', names: null },
};

/** The singer a line's text starts with, and how many characters to drop to hide it. */
export function readPrefix(text: string): { singer: Singer; names: PartNames | null; length: number } | null {
  const found = PREFIX.exec(text);
  const letter = found?.[1] ?? found?.[2];
  const singer = letter === undefined ? undefined : SINGERS[letter];
  return found === null || singer === undefined ? null : { ...singer, length: found[0].length };
}

/** "mf" when the paste marked its parts with M or F, else "ab". */
export function namesFor(text: string): PartNames {
  return text.split(/\r\n|\r|\n/u).some((line) => {
    const prefix = readPrefix(line.replace(/^\s*\[\s*\d[^\]]*\]\s*/gu, '').replace(/^(?:<[^>]*>\s*)+/u, '').trim());
    return prefix?.names === 'mf';
  })
    ? 'mf'
    : 'ab';
}

/** The words for a part on screen: numbered, since a score's track names can be wrong about who sings. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- kept so callers need not change if named parts return
export function partName(singer: Singer, _names: PartNames): string {
  if (singer === 'both') {
    return 'Both';
  }
  return singer === 'A' ? 'Singer 1' : 'Singer 2';
}

/** The next singer in a tap-cycle: none, then A, B, both, and round. */
export function cycleSinger(singer: Singer | undefined): Singer | undefined {
  return singer === undefined ? 'A' : singer === 'A' ? 'B' : singer === 'B' ? 'both' : undefined;
}

/** Whether the lines have any singer at all, which is what makes a song a duet here. */
export const isDuet = (lines: readonly { readonly singer?: Singer | undefined }[]): boolean =>
  lines.some((line) => line.singer !== undefined);

/** The vocals stem, as a multiple of its own setting, while the other part sings alone. */
export const QUIETER = 0.25;

/**
 * How much of the vocals stem is let through while `singer` sings: all of it
 * unless the other part is alone, when it follows the "Other part" choice.
 * The stem is both voices at once, so it can only be lowered per line; while
 * both sing, or nobody is marked, it cannot be split and stays as set.
 */
export function vocalsFactor(singer: Singer | undefined, choice: DuetChoice): number {
  if (choice.mine === null || singer === undefined || singer === 'both' || singer === choice.mine) {
    return 1;
  }
  return choice.other === 'on' ? 1 : choice.other === 'quieter' ? QUIETER : 0;
}
