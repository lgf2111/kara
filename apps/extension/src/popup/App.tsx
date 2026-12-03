import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  AudioLines,
  ChevronRight,
  Download,
  ExternalLink,
  MessageSquare,
  Monitor,
  TriangleAlert,
} from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@kara/ui/react/alert";
import { Badge } from "@kara/ui/react/badge";
import { Button } from "@kara/ui/react/button";
import { ButtonGroup, ButtonGroupText } from "@kara/ui/react/button-group";
import { Label } from "@kara/ui/react/label";
import { Progress } from "@kara/ui/react/progress";
import { Separator } from "@kara/ui/react/separator";
import { Skeleton } from "@kara/ui/react/skeleton";
import { Switch } from "@kara/ui/react/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@kara/ui/react/tabs";
import { ThemeToggle } from "@kara/ui/react/theme-toggle";
import { getChoice, type ThemeChoice } from "@kara/ui/theme-mode";

import { STABLE } from "../features.ts";
import { RELEASE_ZIP } from "../update.ts";
import {
  STUDIO_URL,
  type PopupController,
  type PopupUiState,
} from "../popup.ts";
import { ORIGINAL_TRACK, ORIGINAL_TRACK_HINT } from "../content/panel-view.ts";
import { mountPanel, type Panel } from "../content/panel.ts";
import { BetaSections } from "./BetaSections.tsx";
import { OTHER_PLATFORMS_NOTE, type PopupView } from "./popup-view.ts";

/**
 * The popup's whole visible surface. It reads one snapshot from the data layer
 * and renders the components from `@kara/ui`, in the light Lilac Daylight
 * tokens. Nothing here talks to `chrome` directly: the controller owns every
 * message, setting and storage read.
 */

/** The five rounded bars with a dot where the vocal bar would be. */
function Wordmark() {
  return (
    <span className="flex items-center gap-2">
      <svg
        viewBox="0 0 32 32"
        fill="currentColor"
        aria-hidden="true"
        className="size-5 shrink-0 text-primary"
      >
        {[
          [2, 10, 4, 12],
          [8, 4, 4, 24],
          [14, 14, 4, 4],
          [20, 8, 4, 16],
          [26, 12, 4, 8],
        ].map(([x, y, width, height]) => (
          <rect
            key={`${String(x)}-${String(y)}`}
            x={x}
            y={y}
            width={width}
            height={height}
            rx="2"
          />
        ))}
      </svg>
      <span className="text-[18px] leading-none font-bold tracking-[-0.02em]">
        Kara
      </span>
    </span>
  );
}

function stateBadge(view: PopupView) {
  if (view.badge === null) {
    return null;
  }
  return (
    <Badge variant={view.state === "error" ? "destructive" : "outline"}>
      {view.badge === "Live" ? (
        <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
      ) : null}
      {view.badge}
    </Badge>
  );
}

/** The stable edition has nothing to control there: song facts and troubleshooting. */
const ADVANCED_LABEL = STABLE ? "Show details and diagnostics" : "Show advanced controls";

const UPDATE_LABEL = "Check for updates";

/** The unpacked edition cannot update itself, so this is the next best thing. */
function UpdateNotice({ controller }: { controller: PopupController }) {
  return (
    <Alert>
      <Download aria-hidden="true" />
      <AlertTitle>A new version of Kara is out</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <span>
          Download the zip, unzip it over your Kara folder so it replaces the
          files, then reload Kara.
        </span>
        <span className="flex gap-2">
          <Button
            size="sm"
            render={<a href={RELEASE_ZIP} target="_blank" rel="noreferrer" />}
          >
            Download
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              controller.reload();
            }}
          >
            Reload Kara
          </Button>
        </span>
      </AlertDescription>
    </Alert>
  );
}

const LINK_BUTTON = "h-10 min-w-0 flex-1 gap-1.5 px-2 text-[12px]";

function StudioRow({ controller }: { controller: PopupController }) {
  // On a page that is not a video, Studio is the offer, and that page may well
  // be a streaming service, so the note sits under it there. The quieter
  // settings row on a video page has no room for it: the popup must stay
  // inside the 600 px Chrome gives it, and the error state is already near it.
  return (
    <div className="flex flex-col">
      <a
        href={STUDIO_URL}
        onClick={(event) => {
          event.preventDefault();
          controller.openStudio();
        }}
        className="flex h-12 items-center gap-2 rounded-lg bg-accent px-3 text-[13px] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/55"
      >
        <span className="flex-1">Open Kara Studio</span>
        <ChevronRight
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
      </a>
      <p className="px-3 pt-2 pb-1 text-[11.5px] leading-4 text-muted-foreground">
        {OTHER_PLATFORMS_NOTE}
      </p>
    </div>
  );
}

function StatusBlock({
  state,
  view,
}: {
  state: PopupUiState;
  view: PopupView | null;
}) {
  if (view === null) {
    return (
      <section role="status" aria-live="polite" className="flex flex-col gap-2">
        <h2 className="text-[18px] leading-tight font-semibold">
          Checking this tab…
        </h2>
        <Skeleton className="h-3 w-4/5" />
      </section>
    );
  }

  if (view.state === "error") {
    return (
      <section role="status" aria-live="polite">
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle className="flex items-center gap-2">
            {view.headline}
            {stateBadge(view)}
          </AlertTitle>
          <AlertDescription>
            {view.detail === null ? (
              <p>Kara stopped without saying why.</p>
            ) : (
              <p>{view.detail}</p>
            )}
            {view.advice === null ? null : <p>{view.advice}</p>}
          </AlertDescription>
        </Alert>
      </section>
    );
  }

  if (view.state === "unsupported") {
    return (
      <section role="status" aria-live="polite">
        <Alert>
          <Monitor aria-hidden="true" />
          <AlertTitle className="flex items-center gap-2">
            Use a computer with WebGPU
            {stateBadge(view)}
          </AlertTitle>
          <AlertDescription>
            {view.advice === null ? null : <p>{view.advice}</p>}
            {view.detail === null ? null : (
              <p className="text-[11.5px]">{view.detail}</p>
            )}
          </AlertDescription>
        </Alert>
      </section>
    );
  }

  const notVideo = view.state === "idle" && view.pageKind === "other";
  const headline = notVideo ? "Open a video page to start" : view.headline;
  const detail = notVideo
    ? "Kara takes the vocal out of a video you are watching."
    : (state.failure ?? view.detail);

  return (
    <section role="status" aria-live="polite" className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <h2 className="text-[18px] leading-tight font-semibold">{headline}</h2>
        {stateBadge(view)}
      </div>
      {detail === null ? null : (
        <p className="text-[12.5px] leading-snug text-muted-foreground">
          {detail}
        </p>
      )}
      {view.progress === null ? null : (
        <Progress
          aria-label="Getting karaoke ready"
          value={Math.round(view.progress * 100)}
          className="mt-1"
        />
      )}
    </section>
  );
}

function KeyStepper({
  view,
  controller,
}: {
  view: PopupView;
  controller: PopupController;
}) {
  return (
    <ButtonGroup aria-label="Key for the next song">
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="size-10"
        aria-label="Lower the key by one semitone"
        title="Lower the key by one semitone"
        disabled={view.semitones === -6}
        onClick={() => {
          controller.nudgeKey(-1);
        }}
      >
        −
      </Button>
      <ButtonGroupText
        className="h-10 min-w-[74px] px-2 text-[12px] text-foreground"
        render={
          <button
            type="button"
            aria-label="Back to the original key"
            title="Back to the original key"
            disabled={view.semitones === 0}
            onClick={() => {
              controller.setKey(0);
            }}
          />
        }
      >
        {view.keyLabel}
      </ButtonGroupText>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="size-10"
        aria-label="Raise the key by one semitone"
        title="Raise the key by one semitone"
        disabled={view.semitones === 6}
        onClick={() => {
          controller.nudgeKey(1);
        }}
      >
        +
      </Button>
    </ButtonGroup>
  );
}

function CacheRow({
  state,
  controller,
}: {
  state: PopupUiState;
  controller: PopupController;
}) {
  const [confirming, setConfirming] = useState(false);
  const cache = state.cache;
  useEffect(() => {
    if (cache === null || cache.clearDisabled) {
      setConfirming(false);
    }
  }, [cache]);
  return (
    <div className="flex h-12 items-center gap-1">
      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
        {cache?.savedLabel ?? "Saved songs…"}
      </span>
      {confirming ? (
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-10 px-2 text-[11.5px] text-destructive"
            onClick={() => {
              setConfirming(false);
              controller.clearCache();
            }}
          >
            {cache?.confirmLabel ?? "Clear?"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-10 px-2 text-[11.5px]"
            onClick={() => {
              setConfirming(false);
            }}
          >
            Cancel
          </Button>
        </>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-10 px-3 text-[12.5px]"
          disabled={cache?.clearDisabled ?? true}
          onClick={() => {
            setConfirming(true);
          }}
        >
          Clear
        </Button>
      )}
    </div>
  );
}

function Diagnostics({ view }: { view: PopupView }) {
  const groups = view.diagnostics?.groups ?? [];
  if (groups.length === 0) {
    return null;
  }
  return (
    <Tabs defaultValue={groups[0]?.title ?? "Session"}>
      <TabsList aria-label="Diagnostics" className="h-12 w-full">
        {groups.map((group) => (
          <TabsTrigger
            key={group.title}
            value={group.title}
            className="h-10 text-[11.5px]"
          >
            {group.title}
          </TabsTrigger>
        ))}
      </TabsList>
      {groups.map((group) => (
        <TabsContent key={group.title} value={group.title}>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
            {group.rows.map((row) => (
              <div
                key={`${group.title}-${row.label}`}
                className={
                  row.wide === true
                    ? "col-span-2 flex justify-between gap-2"
                    : "flex min-w-0 justify-between gap-2"
                }
              >
                <dt className="text-[11px] text-muted-foreground">
                  {row.label}
                </dt>
                <dd
                  className={
                    row.wide === true
                      ? "min-w-0 text-left text-[11px] break-words"
                      : "min-w-0 truncate text-right text-[11px] tabular-nums"
                  }
                >
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        </TabsContent>
      ))}
    </Tabs>
  );
}

function DebugDump({ text }: { text: string }) {
  const dump = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    dump.current?.select();
  }, [text]);
  return (
    <textarea
      ref={dump}
      readOnly
      rows={5}
      value={text}
      className="w-full rounded-md border border-input bg-background p-2 font-mono text-[10.5px] text-foreground"
    />
  );
}

function Advanced({
  state,
  view,
  controller,
}: {
  state: PopupUiState;
  view: PopupView;
  controller: PopupController;
}) {
  return (
    <section
      aria-label="Advanced"
      className="flex flex-col gap-3 border-t border-border pt-3"
    >
      <div className="flex flex-col gap-1">
        <h3 className="text-[12.5px] font-semibold">Saved stems</h3>
        <p className="text-[11.5px] leading-snug text-muted-foreground">
          {state.cache?.detail ?? "Separated stems are saved on this computer."}
        </p>
        {state.cacheNote === null ? null : (
          <p
            role="status"
            aria-live="polite"
            className="text-[11.5px] text-muted-foreground"
          >
            {state.cacheNote}
          </p>
        )}
      </div>
      <Diagnostics view={view} />
      {view.siteGranted ? (
        <Button
          type="button"
          variant="outline"
          className="h-10 w-full"
          onClick={() => {
            controller.removeSite();
          }}
        >
          Remove Kara from this site
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        className="h-10 w-full"
        onClick={() => {
          controller.copyReport();
        }}
      >
        Copy debug report
      </Button>
      {state.copyNote === null ? null : (
        <p
          role="status"
          aria-live="polite"
          className="text-[11.5px] text-muted-foreground"
        >
          {state.copyNote}
        </p>
      )}
      {state.debugText === null ? null : <DebugDump text={state.debugText} />}
      {STABLE ? null : (
        <>
          <div className="flex items-center gap-2">
            <Separator className="flex-1" />
            <span className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
              Beta
            </span>
            <Separator className="flex-1" />
          </div>
          <BetaSections />
        </>
      )}
    </section>
  );
}

/** The page's panel, drawn here; every click goes back to the tab. */
function PagePanel({
  controller,
  theme,
}: {
  controller: PopupController;
  theme: ThemeChoice | null;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const panel = useRef<Panel | null>(null);
  const view = useSyncExternalStore(
    controller.subscribe,
    () => controller.getState().panel,
  );
  useEffect(() => {
    if (slot.current === null) {
      return;
    }
    const mounted = mountPanel(slot.current, controller.panelHandlers(), {
      variant: "popup",
      theme,
      levels: () => controller.levels(),
    });
    panel.current = mounted;
    const stopFlash = controller.onFlash((message) => {
      mounted.flash(message);
    });
    return () => {
      stopFlash();
      mounted.destroy();
      panel.current = null;
    };
    // The theme is painted by its own effect below, not by a remount.
  }, [controller]);
  useEffect(() => {
    if (theme !== null) {
      panel.current?.setTheme(theme);
    }
  }, [theme]);
  useEffect(() => {
    if (view !== null) {
      panel.current?.update(view);
    }
  }, [view]);
  return <div ref={slot} />;
}

export function App({ controller }: { controller: PopupController }) {
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const view = state.view;
  const onPage = state.panel !== null;
  const [theme, setTheme] = useState(getChoice);
  const notVideo =
    view !== null && view.state === "idle" && view.pageKind === "other";
  const live =
    view !== null && (view.state === "ready" || view.state === "paused");
  const showPrimary =
    view === null ||
    (view.state !== "unsupported" &&
      !(view.state === "idle" && view.pageKind === "other"));
  const primaryLabel =
    view === null
      ? "Start karaoke"
      : view.state === "error"
        ? "Try again"
        : view.actionLabel;
  const runPrimary = () => {
    if (view === null) {
      return;
    }
    if (view.state === "error") {
      controller.retry();
    } else if (view.action === "site") {
      controller.showOnSite();
    } else if (view.action === "stop") {
      controller.stop();
    } else {
      controller.start();
    }
  };

  return (
    <main className="flex w-[320px] flex-col gap-3 px-4 py-3">
      <header className="flex min-h-8 items-center justify-between gap-2">
        <Wordmark />
        <div className="flex items-center gap-1">
          <Badge variant="outline">
            {view === null
              ? "Checking tab"
              : view.pageKind === "video"
                ? "On for this site"
                : view.pageKind === "off"
                  ? "Off for this site"
                  : "Not a web page"}
          </Badge>
          {/* 40 px to touch, 32 px of header: the extra 4 px hangs into the padding. */}
          <ThemeToggle
            className="-my-1"
            onChoose={(choice) => {
              controller.setTheme(choice);
              setTheme(choice);
            }}
          />
        </div>
      </header>

      {state.updateAvailable ? <UpdateNotice controller={controller} /> : null}

      {onPage ? <PagePanel controller={controller} theme={theme} /> : null}

      {onPage ? null : <StatusBlock state={state} view={view} />}

      {live && !onPage ? (
        <div className="flex h-12 items-center gap-3 rounded-lg bg-accent px-3">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-[12.5px] font-semibold">
              {ORIGINAL_TRACK}
            </span>
            <span className="truncate text-[11px] text-muted-foreground">
              {ORIGINAL_TRACK_HINT}
            </span>
          </div>
          <Switch
            aria-label={ORIGINAL_TRACK}
            checked={view.originalTrack}
            onCheckedChange={(checked) => {
              controller.setOriginalTrack(checked);
            }}
          />
        </div>
      ) : null}

      {showPrimary && !onPage ? (
        <Button
          type="button"
          size="lg"
          className="w-full"
          disabled={state.starting || view === null}
          onClick={runPrimary}
        >
          {primaryLabel}
        </Button>
      ) : null}

      {view !== null && view.state === "error" ? (
        <>
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="w-full"
            onClick={() => {
              controller.copyReport();
            }}
          >
            Copy debug report
          </Button>
          {state.copyNote === null ? null : (
            <p
              role="status"
              aria-live="polite"
              className="text-[11.5px] text-muted-foreground"
            >
              {state.copyNote}
            </p>
          )}
          {state.debugText === null ? null : (
            <DebugDump text={state.debugText} />
          )}
        </>
      ) : null}

      {notVideo ? <StudioRow controller={controller} /> : null}

      {view === null ? null : (
        <>
          <Separator />
          <div className="flex flex-col">
            {/* No audio to play: the key and advanced controls would do nothing. */}
            {view.state === "error" ? null : (
              <>
                {onPage ? null : (
                  <div className="flex h-12 items-center justify-between gap-2">
                    <span className="text-[12.5px] font-medium">
                      Key for the next song
                    </span>
                    <KeyStepper view={view} controller={controller} />
                  </div>
                )}
                <div className="flex h-12 items-center justify-between gap-2">
                  <Label
                    htmlFor="show-advanced"
                    className="text-[12.5px] font-medium"
                  >
                    {ADVANCED_LABEL}
                  </Label>
                  <Switch
                    id="show-advanced"
                    aria-label={ADVANCED_LABEL}
                    checked={state.showAdvanced}
                    onCheckedChange={(checked) => {
                      controller.setShowAdvanced(checked);
                    }}
                  />
                </div>
              </>
            )}
            {state.checkUpdates === null ? null : (
              <div className="flex h-12 items-center justify-between gap-2">
                <Label
                  htmlFor="check-updates"
                  className="text-[12.5px] font-medium"
                >
                  {UPDATE_LABEL}
                </Label>
                <Switch
                  id="check-updates"
                  aria-label={UPDATE_LABEL}
                  checked={state.checkUpdates}
                  onCheckedChange={(checked) => {
                    controller.setCheckUpdates(checked);
                  }}
                />
              </div>
            )}
            <CacheRow state={state} controller={controller} />
            {/* One row of plain buttons: the error state is near the 600 px Chrome allows. */}
            <div className="flex gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                className={LINK_BUTTON}
                onClick={() => {
                  controller.openAudioSource();
                }}
              >
                <AudioLines aria-hidden="true" />
                Audio source
              </Button>
              {notVideo ? null : (
                <Button
                  type="button"
                  variant="outline"
                  className={LINK_BUTTON}
                  onClick={() => {
                    controller.openStudio();
                  }}
                >
                  <ExternalLink aria-hidden="true" />
                  Studio
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                className={LINK_BUTTON}
                title="Opens a GitHub issue with the debug report filled in"
                onClick={() => {
                  controller.sendFeedback();
                }}
              >
                <MessageSquare aria-hidden="true" />
                Feedback
              </Button>
            </div>
          </div>
          {state.showAdvanced && view.state !== "error" ? (
            <Advanced state={state} view={view} controller={controller} />
          ) : null}
        </>
      )}
    </main>
  );
}
