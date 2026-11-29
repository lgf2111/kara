import { Minus, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';

import { Button } from '@kara/ui/react/button';
import { Progress } from '@kara/ui/react/progress';

import { parseLrc } from '../lyrics/lrc.ts';
import type { LyricsConnection } from '../lyrics/session.ts';
import { partName } from '../lyrics/singers.ts';
import type { ScoreNote } from '../score/smf.ts';
import { effectiveMap, partNotes, type KeptTrack, type SongScore } from '../score/store.ts';
import { applyMap, offsetMap } from '../score/timemap.ts';

const mmss = (seconds: number): string => {
  const whole = Math.max(0, seconds);
  return `${String(Math.floor(whole / 60))}:${(whole % 60).toFixed(1).padStart(4, '0')}`;
};

const STEPS = [-0.5, -0.1, 0.1, 0.5] as const;

const shiftLabel = (seconds: number): string => {
  const sign = seconds > 0 ? '+' : seconds < 0 ? '−' : '';
  return `Score ${sign}${Math.abs(seconds).toFixed(1)} s`;
};

type Role = 'a' | 'b' | 'none';

/** The piano roll: both parts on the song's clock, the sections that did not fit shaded, the playhead on top. */
function Roll({ connection, score }: { readonly connection: LyricsConnection; readonly score: SongScore }) {
  const head = useRef<HTMLDivElement>(null);
  const map = useMemo(() => effectiveMap(score), [score]);
  const shape = useMemo(() => {
    const parts = (['a', 'b'] as const).map((part) => partNotes(score, part));
    const all = parts.flat();
    if (all.length === 0) {
      return null;
    }
    const low = Math.min(...all.map((note) => note.midi)) - 1;
    const high = Math.max(...all.map((note) => note.midi)) + 1;
    const start = Math.min(0, applyMap(map, Math.min(...all.map((note) => note.start))) - 1);
    const end = applyMap(map, Math.max(...all.map((note) => note.end))) + 1;
    const draw = (notes: readonly ScoreNote[]): string =>
      notes
        .map((note) => {
          const x = applyMap(map, note.start);
          const width = Math.max(0.08, applyMap(map, note.end) - x);
          return `M${x.toFixed(2)} ${String(high - note.midi)}h${width.toFixed(2)}v0.9h-${width.toFixed(2)}z`;
        })
        .join('');
    return { low, high, start, end, a: draw(parts[0] ?? []), b: draw(parts[1] ?? []) };
  }, [score, map]);

  useEffect(() => {
    if (shape === null) {
      return;
    }
    let frame = 0;
    const tick = (): void => {
      const fraction = (connection.position() - shape.start) / (shape.end - shape.start);
      if (head.current !== null) {
        head.current.style.left = `${String(Math.min(100, Math.max(0, fraction * 100)).toFixed(2))}%`;
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [connection, shape]);

  if (shape === null) {
    return <p className="text-[12.5px] text-muted-foreground">Choose Singer 1 or Singer 2 to see the notes.</p>;
  }
  return (
    <div
      className="relative h-24 w-full overflow-hidden rounded-lg border border-border bg-muted"
      data-score-roll
    >
      <svg
        role="img"
        aria-label="The notes of the two parts on the song's timeline"
        viewBox={`${String(shape.start)} 0 ${String(shape.end - shape.start)} ${String(shape.high - shape.low + 1)}`}
        preserveAspectRatio="none"
        className="size-full"
      >
        {(score.fit?.weak ?? []).map(([from, to]) => (
          <rect
            key={from}
            data-weak
            x={applyMap(map, from)}
            y={0}
            width={applyMap(map, to) - applyMap(map, from)}
            height={shape.high - shape.low + 1}
            className="fill-destructive/25"
          />
        ))}
        <path d={shape.b} className="fill-[var(--success)]" />
        <path d={shape.a} className="fill-primary" />
      </svg>
      <div
        ref={head}
        aria-hidden="true"
        className="pointer-events-none absolute top-0 bottom-0 w-px bg-foreground"
        style={{ left: '0%' }}
      />
    </div>
  );
}

/**
 * What is behind Adjust: the tracks and which singer each is, the preview of
 * the notes, the tap and the nudges that set where the score starts, a fit
 * again, the report of how the lines matched, and Remove score. Everything
 * here is optional: adding a score fits and times it without opening this.
 */
export default function ScorePanel({
  connection,
  score,
  text,
  report,
  message,
  fitting,
  fraction,
  onChange,
  onMessage,
  onFit,
  onTime,
  onRemove,
}: {
  readonly connection: LyricsConnection;
  readonly score: SongScore;
  readonly text: string;
  /** How the lines matched, in words. */
  readonly report: string;
  readonly message: string;
  readonly fitting: boolean;
  readonly fraction: number | null;
  readonly onChange: (score: SongScore) => void;
  readonly onMessage: (message: string) => void;
  readonly onFit: () => void;
  readonly onTime: () => void;
  readonly onRemove: () => void;
}) {
  const label = (part: 'a' | 'b'): string => partName(part === 'a' ? 'A' : 'B', score.names);
  const lead = partNotes(score, 'a').length > 0 ? partNotes(score, 'a') : partNotes(score, 'b');
  const plain = text.trim() !== '' && parseLrc(text) === null;

  const roleOf = (track: KeptTrack): Role => (score.a === track.index ? 'a' : score.b === track.index ? 'b' : 'none');
  const assign = (track: KeptTrack, role: Role): void => {
    const next = {
      ...score,
      a: role === 'a' ? track.index : score.a === track.index ? null : score.a,
      b: role === 'b' ? track.index : score.b === track.index ? null : score.b,
      // A new choice of tracks is a new fit to make.
      fit: null,
    };
    const first = (part: SongScore): number | null => (partNotes(part, 'a').length > 0 ? part.a : part.b);
    // A different lead part is a different tune to match: the old start no longer holds.
    onChange(first(next) === first(score) ? next : { ...next, map: null, shift: 0 });
  };

  const tap = (): void => {
    const first = lead[0];
    if (first === undefined) {
      return;
    }
    const at = connection.position();
    onChange({ ...score, map: offsetMap(at - first.start), shift: 0, fit: null });
    onMessage(`The first sung note is set to ${mmss(at)}. Use the steps to move the whole score.`);
  };

  const why =
    lead.length === 0
      ? 'Choose a track for Singer 1 or Singer 2 first.'
      : !plain
        ? text.trim() === ''
          ? 'Paste the lyrics, as plain lines, to time them from the score.'
          : 'These lyrics already have timestamps, so they do not need the score.'
        : score.map === null
          ? 'Match the score to the song first.'
          : '';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-[13px] break-words text-muted-foreground">{score.name}</p>
        <Button type="button" variant="ghost" className="h-11" onClick={onRemove}>
          Remove score
        </Button>
      </div>

      <div role="group" aria-label="Tracks" className="flex flex-col gap-2">
        <p className="text-[12.5px] leading-5 text-muted-foreground">
          Say which track is each singer. The rest are the band and are ignored.
        </p>
        {score.tracks
          .filter((track) => !track.drums)
          .map((track) => (
            <div key={track.index} data-track={track.index} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <p className="min-w-0 text-[14px] break-words">
                {track.name} <span className="text-muted-foreground tabular-nums">· {track.notes.length} notes</span>
              </p>
              <div className="grid grid-cols-3 gap-2 sm:w-80">
                {(
                  [
                    ['a', label('a')],
                    ['b', label('b')],
                    ['none', 'Ignore'],
                  ] as const
                ).map(([role, name]) => (
                  <Button
                    key={role}
                    type="button"
                    variant={roleOf(track) === role ? 'secondary' : 'outline'}
                    className="h-11 px-2"
                    aria-pressed={roleOf(track) === role}
                    aria-label={`${track.name}: ${name}`}
                    onClick={() => {
                      assign(track, role);
                    }}
                  >
                    {name}
                  </Button>
                ))}
              </div>
            </div>
          ))}
      </div>

      <Roll connection={connection} score={score} />

      <div role="group" aria-label="Match the score to the song" className="flex flex-col gap-2">
        <p className="text-[14px] font-medium">Match the score to the song</p>
        <p className="text-[12.5px] leading-5 text-muted-foreground">
          Play the song and tap when the first sung note starts, or let Kara listen to the vocals and fit the score.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="h-11" disabled={lead.length === 0 || fitting} onClick={tap}>
            Tap when the first sung note starts
          </Button>
          <Button type="button" variant="outline" className="h-11" disabled={lead.length === 0 || fitting} onClick={onFit}>
            Fit again
          </Button>
        </div>
        {fitting ? (
          <div className="flex flex-col gap-1">
            <Progress value={fraction === null ? null : Math.round(fraction * 100)} aria-label="Fitting the score to the vocals" />
            <p role="status" className="text-[13px] text-muted-foreground">
              {fraction === null ? 'Waiting for the vocals…' : `Listening to the vocals… ${String(Math.round(fraction * 100))}%`}
            </p>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-2">
          <p aria-live="polite" className="text-[15px] font-medium tabular-nums" data-score-shift>
            {shiftLabel(score.shift)}
          </p>
          <Button
            type="button"
            variant="ghost"
            className="h-11"
            disabled={score.shift === 0}
            aria-label="Reset the score nudge"
            onClick={() => {
              onChange({ ...score, shift: 0 });
            }}
          >
            <RotateCcw aria-hidden="true" />
            Reset
          </Button>
        </div>
        <div className="grid grid-cols-4 gap-2 sm:max-w-md">
          {STEPS.map((step) => (
            <Button
              key={step}
              type="button"
              variant="outline"
              className="h-11 tabular-nums"
              disabled={score.map === null}
              aria-label={`Score ${Math.abs(step).toFixed(1)} s ${step < 0 ? 'earlier' : 'later'}`}
              onClick={() => {
                onChange({ ...score, shift: Math.round((score.shift + step) * 1000) / 1000 });
              }}
            >
              {step < 0 ? <Minus aria-hidden="true" /> : <Plus aria-hidden="true" />}
              {Math.abs(step).toFixed(1)} s
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <Button type="button" size="lg" disabled={why !== ''} onClick={onTime}>
          Time lyrics from the score
        </Button>
        <p className="text-[12.5px] leading-5 text-muted-foreground empty:hidden">{why}</p>
      </div>
      <p role="status" aria-live="polite" data-score-message className="text-[13px] leading-5 text-foreground empty:hidden">
        {message}
      </p>
      <p data-score-report className="text-[12.5px] leading-5 text-muted-foreground empty:hidden">
        {report}
      </p>
      <p className="text-[12.5px] leading-5 text-muted-foreground">
        {connection.keeps
          ? 'Kept with this song on this device. Removing the song removes it.'
          : 'This browser keeps no songs, so this score lasts until the page is closed.'}
      </p>
    </div>
  );
}
