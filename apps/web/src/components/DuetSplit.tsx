import { useEffect, useId, useState } from 'react';

import { Button } from '@kara/ui/react/button';
import { Input } from '@kara/ui/react/input';
import { Label } from '@kara/ui/react/label';

import { DEFAULT_DUET_CONFIG, DUET_CONFIG_KEY, normaliseDuetConfig, type DuetStatus } from '../../../extension/src/audio/duet.ts';
import { partName, type DuetChoice } from '../lyrics/singers.ts';
import type { LyricsConnection } from '../lyrics/session.ts';
import { duetGuide, duetMixFor, duetStatusText } from '../score/duet-guide.ts';
import type { SongScore } from '../score/store.ts';

function savedToken(): string {
  try {
    return normaliseDuetConfig(JSON.parse(localStorage.getItem(DUET_CONFIG_KEY) ?? '{}')).token;
  } catch {
    return '';
  }
}

function saveToken(token: string): void {
  try {
    localStorage.setItem(DUET_CONFIG_KEY, JSON.stringify({ ...DEFAULT_DUET_CONFIG, token }));
  } catch {
    // A browser that keeps nothing asks for the token again next time.
  }
}

/**
 * Beta: the score's two parts split out of the vocal by the duet helper
 * running on this computer, so the person's own part can be silenced while
 * the other singer still plays. Audio goes only to 127.0.0.1.
 */
export function DuetSplit({
  connection,
  score,
  choice,
  onChoice,
}: {
  readonly connection: LyricsConnection;
  readonly score: SongScore;
  readonly choice: DuetChoice;
  /** Set when the lyrics show no part picker of their own, so it is shown here. */
  readonly onChoice: ((next: DuetChoice) => void) | null;
}) {
  const id = useId();
  const [token, setToken] = useState(savedToken);
  const [duet, setDuet] = useState<DuetStatus | undefined>(undefined);
  const guide = duetGuide(score);
  const ready = duet?.state === 'ready';

  useEffect(() => connection.duet.onDuet(setDuet), [connection]);
  useEffect(() => {
    if (ready) {
      connection.duet.setDuetMix(duetMixFor(choice));
    }
  }, [connection, ready, choice]);

  if (guide === null) {
    return null;
  }
  return (
    <div role="group" aria-label="Two voices" className="flex flex-col gap-2 border-t border-border pt-3">
      <h4 className="text-[14px] font-semibold">Two voices (beta)</h4>
      <p className="text-[13px] leading-5 text-muted-foreground">
        Splits the vocal into the score’s two parts with the duet helper on this computer, then silences your part. The vocal
        goes only to this computer.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <Label htmlFor={id}>Helper token</Label>
          <Input
            id={id}
            className="h-11"
            value={token}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setToken(event.target.value.trim());
            }}
          />
        </div>
        {duet !== undefined && duet.state !== 'off' ? (
          <Button
            type="button"
            variant="outline"
            className="h-11"
            onClick={() => {
              connection.duet.clearDuet();
            }}
          >
            Single vocal
          </Button>
        ) : null}
        <Button
          type="button"
          className="h-11"
          disabled={token.length === 0 || duet?.state === 'preparing'}
          onClick={() => {
            saveToken(token);
            connection.duet.startDuet({ ...DEFAULT_DUET_CONFIG, token }, guide);
          }}
        >
          Split the voices
        </Button>
      </div>
      {ready && onChoice !== null ? (
        <div role="group" aria-label="My part" className="flex flex-col gap-1">
          <p className="text-[12.5px] font-medium text-muted-foreground">My part</p>
          <div className="grid grid-cols-3 gap-2">
            {([null, 'A', 'B'] as const).map((part) => (
              <Button
                key={part ?? 'none'}
                type="button"
                variant={choice.mine === part ? 'secondary' : 'outline'}
                className="h-11 px-2"
                aria-pressed={choice.mine === part}
                onClick={() => {
                  onChoice({ ...choice, mine: part });
                }}
              >
                {part === null ? 'None' : partName(part, score.names)}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      <p role="status" aria-live="polite" className="text-[13px] leading-5 text-foreground empty:hidden">
        {ready && choice.mine === null ? 'Choose your part to silence it.' : duetStatusText(duet)}
      </p>
    </div>
  );
}
