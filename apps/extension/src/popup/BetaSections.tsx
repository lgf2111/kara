import { useEffect, useRef, useState } from 'react';

import { Button } from '@kara/ui/react/button';
import { Input } from '@kara/ui/react/input';

import {
  DEFAULT_DUET_CONFIG,
  normaliseDuetConfig,
  type DuetConfig,
} from '../audio/duet.ts';
import {
  MIC_CONSTRAINTS,
  microphoneErrorText,
  stopMicrophone,
} from '../audio/microphone.ts';
import { readDuetConfig, writeDuetConfig } from '../duet-store.ts';
import {
  SCORE_HISTORY_KEY,
  SCORE_SINGER_KEY,
  bestScores,
  formatRunDate,
  normaliseScoreHistory,
  normaliseSinger,
  recentRuns,
  type PracticeRun,
} from '../practice/history.ts';
import {
  readScoreHistory,
  readSingerName,
  writeSingerName,
} from '../practice/score-store.ts';
import { reasonText } from '../reason.ts';

/**
 * The full edition's three beta sections: the microphone permission, the duet
 * helper connection and the local score history.
 *
 * They live in their own module so the stable build can leave the whole thing
 * out. The stable edition has no helper to point at and no scoreboard to fill,
 * so its popup carries none of these nodes or their words.
 */

function ScoreRow({
  run,
  rank,
  meta,
}: {
  run: PracticeRun;
  rank: number | null;
  meta: string;
}) {
  return (
    <li className="flex min-h-8 items-center gap-2">
      {rank === null ? null : (
        <span className="w-4 text-right text-[10px] tabular-nums text-muted-foreground">
          {rank}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className="truncate text-[11.5px] font-medium"
          title={run.artist === null ? run.title : `${run.title} — ${run.artist}`}
        >
          {run.title}
        </span>
        <span className="truncate text-[10px] text-muted-foreground">{meta}</span>
      </span>
      <span
        className="text-[12.5px] font-semibold tabular-nums"
        title="Score out of 100"
      >
        {Math.round(run.score)}
      </span>
    </li>
  );
}

function ScoreList({
  title,
  runs,
  ranked,
}: {
  title: string;
  runs: readonly PracticeRun[];
  ranked: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-[10px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
        {title}
      </h4>
      <ol className="flex flex-col gap-1">
        {runs.map((run, index) => (
          <ScoreRow
            key={`${run.videoId}-${String(run.at)}`}
            run={run}
            rank={ranked ? index + 1 : null}
            meta={
              ranked
                ? (run.artist ?? formatRunDate(run.at))
                : `${formatRunDate(run.at)} · ${String(Math.round(run.accuracy))}%${
                    run.singer === null ? '' : ` · ${run.singer}`
                  }`
            }
          />
        ))}
      </ol>
    </div>
  );
}

export function BetaSections() {
  const [scores, setScores] = useState<PracticeRun[]>([]);
  const [singer, setSinger] = useState('');
  const [duet, setDuet] = useState<DuetConfig>(DEFAULT_DUET_CONFIG);
  const [duetStatus, setDuetStatus] = useState<string | null>(null);
  const duetTimer = useRef<number | undefined>(undefined);
  const [micBusy, setMicBusy] = useState(false);
  const [micEnabled, setMicEnabled] = useState(false);
  const [micStatus, setMicStatus] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    void Promise.all([readScoreHistory(), readSingerName(), readDuetConfig()]).then(
      ([history, name, config]) => {
        if (!mounted) {
          return;
        }
        setScores(history);
        setSinger(name);
        setDuet(config);
      },
    );
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ): void => {
      if (area === 'local' && Object.hasOwn(changes, SCORE_HISTORY_KEY)) {
        setScores(normaliseScoreHistory(changes[SCORE_HISTORY_KEY]?.newValue));
      }
      if (area === 'local' && Object.hasOwn(changes, SCORE_SINGER_KEY)) {
        const next = normaliseSinger(changes[SCORE_SINGER_KEY]?.newValue);
        if (document.activeElement?.id !== 'kara-singer-name') {
          setSinger(next);
        }
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => {
      mounted = false;
      chrome.storage.onChanged.removeListener(listener);
      if (duetTimer.current !== undefined) {
        window.clearTimeout(duetTimer.current);
      }
    };
  }, []);

  const showDuetStatus = (text: string | null): void => {
    setDuetStatus(text);
    if (duetTimer.current !== undefined) {
      window.clearTimeout(duetTimer.current);
    }
    if (text !== null) {
      duetTimer.current = window.setTimeout(() => {
        setDuetStatus(null);
      }, 4000);
    }
  };

  const saveDuet = (): void => {
    const config = normaliseDuetConfig(duet);
    setDuet(config);
    writeDuetConfig(config)
      .then(() => {
        showDuetStatus('Saved.');
      })
      .catch((cause: unknown) => {
        showDuetStatus(reasonText(cause));
      });
  };

  const testDuet = (): void => {
    const config = normaliseDuetConfig(duet);
    showDuetStatus('Checking…');
    fetch(`${config.url}/v1/health`)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`the helper answered ${String(response.status)}`);
        }
        const body = (await response.json()) as { ok?: unknown };
        if (body.ok !== true) {
          throw new Error('the helper did not say it is ready');
        }
        showDuetStatus('Helper found.');
      })
      .catch(() => {
        showDuetStatus('Helper not reachable. Start bridge.py first.');
      });
  };

  const enableMicrophone = (): void => {
    setMicBusy(true);
    setMicStatus('Asking for the microphone…');
    navigator.mediaDevices
      .getUserMedia({ audio: MIC_CONSTRAINTS })
      .then((stream) => {
        stopMicrophone(stream);
        setMicEnabled(true);
        setMicStatus('Microphone enabled. Use Monitor or Record in the player.');
      })
      .catch((cause: unknown) => {
        setMicStatus(microphoneErrorText(cause, 'popup'));
      })
      .finally(() => {
        setMicBusy(false);
      });
  };

  const best = bestScores(scores, 3);
  const recent = recentRuns(scores, 4);

  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Pitch practice" className="flex flex-col gap-2">
        <div className="flex h-12 items-center justify-between gap-2">
          <h3 className="text-[12.5px] font-semibold">Pitch practice</h3>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-10"
            disabled={micBusy}
            onClick={enableMicrophone}
          >
            {micEnabled ? 'Microphone enabled' : 'Enable microphone'}
          </Button>
        </div>
        <p className="text-[11.5px] leading-snug text-muted-foreground">
          Scores your singing against the guide melody. The microphone stays on this
          device; headphones make the reading more accurate.
        </p>
        {micStatus === null ? null : (
          <p role="status" aria-live="polite" className="text-[11.5px] text-muted-foreground">
            {micStatus}
          </p>
        )}
      </section>

      <section aria-label="Score history" className="flex flex-col gap-2">
        <div className="flex h-12 items-center justify-between gap-2">
          <h3 className="text-[12.5px] font-semibold">Score history</h3>
          <Input
            id="kara-singer-name"
            aria-label="Singer"
            value={singer}
            maxLength={40}
            spellCheck={false}
            placeholder="Optional name"
            className="h-10 w-40 text-[12px]"
            onChange={(event) => {
              setSinger(event.target.value);
            }}
            onBlur={(event) => {
              const next = normaliseSinger(event.target.value);
              setSinger(next);
              void writeSingerName(next);
            }}
          />
        </div>
        {scores.length === 0 ? (
          <p className="text-[11.5px] text-muted-foreground">
            Finish a practice run and its score lands here.
          </p>
        ) : (
          <>
            <ScoreList title="Best per song" runs={best} ranked />
            <ScoreList title="Recent" runs={recent} ranked={false} />
          </>
        )}
      </section>

      <section aria-label="Duet helper" className="flex flex-col gap-2">
        <h3 className="h-12 text-[12.5px] leading-[48px] font-semibold">Duet helper</h3>
        <label className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
          <span className="w-10">URL</span>
          <Input
            type="url"
            aria-label="Duet helper URL"
            value={duet.url}
            spellCheck={false}
            placeholder="http://127.0.0.1:47651"
            className="h-10 min-w-0 flex-1 text-[12px]"
            onChange={(event) => {
              setDuet({ ...duet, url: event.target.value });
            }}
          />
        </label>
        <label className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
          <span className="w-10">Token</span>
          <Input
            type="password"
            aria-label="Duet helper token"
            value={duet.token}
            spellCheck={false}
            autoComplete="off"
            className="h-10 min-w-0 flex-1 text-[12px]"
            onChange={(event) => {
              setDuet({ ...duet, token: event.target.value });
            }}
          />
        </label>
        <div className="flex gap-2">
          <Button type="button" variant="outline" className="h-10 flex-1" onClick={saveDuet}>
            Save
          </Button>
          <Button type="button" variant="outline" className="h-10 flex-1" onClick={testDuet}>
            Test
          </Button>
        </div>
        {duetStatus === null ? null : (
          <p role="status" aria-live="polite" className="text-[11.5px] text-muted-foreground">
            {duetStatus}
          </p>
        )}
      </section>
    </div>
  );
}
