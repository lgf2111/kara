/**
 * Timed lyrics written back out as plain LRC text, which {@link parseLrc}
 * reads again: one `[mm:ss.xx]text` line per lyric line, in order.
 */

import type { PartNames, Singer } from './singers.ts';
import type { TimedLine } from './timeline.ts';

/** `mm:ss.xx` for a time in seconds; minutes may pass 59, and a time before zero is zero. */
function clock(seconds: number): string {
  const hundredths = Math.max(0, Math.round(seconds * 100));
  const minutes = Math.floor(hundredths / 6000);
  const rest = hundredths % 6000;
  const whole = Math.floor(rest / 100);
  return `${String(minutes).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(rest % 100).padStart(2, '0')}`;
}

/** The prefix after the timestamp that says who sings: `M:` and `F:` for Male and Female, else `A:` and `B:`. */
function prefix(singer: Singer, names: PartNames): string {
  if (singer === 'both') {
    return 'Both:';
  }
  return names === 'mf' ? (singer === 'A' ? 'M:' : 'F:') : `${singer}:`;
}

/**
 * The lines as LRC text, at the times given (pass the shifted lines so the
 * calibrate offset is in them). Word times stay as `<mm:ss.xx>` tags.
 */
export function formatLrc(lines: readonly TimedLine[], names: PartNames = 'ab'): string {
  return lines
    .map((line) => {
      const who = line.singer === undefined ? '' : `${prefix(line.singer, names)} `;
      const text =
        line.words === undefined || line.words.length === 0
          ? line.text
          : line.words.map((word) => `<${clock(word.start)}>${word.text}`).join('');
      return `[${clock(line.start)}]${who}${text}`.trimEnd();
    })
    .join('\n');
}
