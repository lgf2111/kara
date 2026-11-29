import { analyzedFraction } from './audio/analysis.ts';
import { isRunning } from './audio/status.ts';
import type { DuetMix } from './audio/duet.ts';
import {
  normaliseMicFx,
  normaliseMicStatus,
  type MicFx,
} from './audio/mic-fx.ts';
import {
  normalisePracticeAnalysis,
  normalisePracticeLive,
  normalisePracticeScore,
  type PracticeAnalysis,
  type PracticeLive,
  type PracticeScore,
} from './audio/practice.ts';
import type { StemMix } from './audio/stems.ts';
import {
  normaliseSongAnalysis,
  type SongAnalysis,
} from './audio/song-analysis.ts';
import { mountAnalysisBar, type AnalysisBar } from './content/analysis-bar.ts';
import { panelView, type PanelView } from './content/panel-view.ts';
import { readSettings, watchSettings } from './settings-store.ts';
import type { PanelHandlers } from './content/panel.ts';
import {
  base64Of,
  FILE_PART_BYTES,
  fileFromParts,
  PANEL_PORT,
  parsePopupMessage,
} from './content/panel-link.ts';
import { mountPracticeOverlay, type PracticeOverlay } from './content/practice-overlay.ts';
import { practiceOverlayView } from './content/practice-view.ts';
import { shouldMuteVideo } from './content/video-mute.ts';
import { findPlayer, pageKey, pageMedia, pageSong } from './content/page.ts';
import { wallNowMs } from './picture/wall-clock.ts';
import { normaliseScoreRun, type PracticeRun } from './practice/history.ts';
import { sharePracticeRun } from './practice/score-card-canvas.ts';
import { readSingerName, saveScoreRun } from './practice/score-store.ts';
import { DURATION_TOLERANCE_SECONDS, durationMismatch, MISMATCH_TEXT } from './source.ts';
import {
  NO_SOURCE,
  readPageMemory,
  readSource,
  rememberPage,
  watchSource,
  type PageMemory,
  type SourceSetting,
} from './source-store.ts';
import {
  IDLE_REPORT,
  packet,
  packetFor,
  type Command,
  type MediaSample,
  type PlayMode,
  type PracticeAnalysisReport,
  type PracticeLiveReport,
  type Request,
  type SongAnalysisReport,
  type StatusReport,
} from './protocol.ts';

// Read by `injectPanel` before it injects, so a page never gets two panels.
(globalThis as { __karaContent?: boolean }).__karaContent = true;

/**
 * The page's side of it: the panel, the practice overlay, the mute, and the
 * reports.
 *
 * Four things live here and nothing else does. The panel, which is the only
 * place in the page a person can see what the extension is doing or change
 * what it plays. The practice overlay, which draws the guide lane over the
 * video and is only mounted while somebody has asked for it. The video's
 * mute, which is the page's half of the vocal switch. And the media reports —
 * the video's own clock — which the stems and the score are played by.
 *
 * The delayed picture is gone, and with it every decision it needed: there is
 * no delay to hold a picture against, so there is nothing to reset and
 * nothing to judge. A seek is just the next report, with a different number
 * in it.
 *
 * It owns no selectors: every question about the page goes through
 * `content/page.ts`, which knows no site in particular. It owns no decisions either: whether the video should be
 * muted is a pure function in `content/video-mute.ts`, and what the panel
 * should say is a function in `content/panel-view.ts`. What is left here is
 * the wiring, which is the part that cannot be unit tested and so should be
 * the part with the least thinking in it.
 */

/** How often the panel is redrawn and the mounting re-checked, in ms. */
const TICK_MS = 500;

/**
 * How often the page says where it is in the song.
 *
 * Four times a second, plus on every media event. This is the clock the stems
 * are anchored to.
 */
const MEDIA_TICK_MS = 250;

/**
 * How long a page is allowed to have no video in it before that is worth a
 * line in the console. Every watch page starts that way for a moment.
 */
const GRACE_MS = 10_000;

/**
 * Where the last report from the audio side is kept: the content script's own
 * isolated world, which the page cannot see and the extension's devtools
 * console can.
 */
interface ReportHolder {
  __karaReport?: StatusReport;
}

interface Mounted {
  readonly player: HTMLElement;
  readonly video: HTMLVideoElement;
  readonly handlers: PanelHandlers;
  readonly analysisBar: AnalysisBar;
  readonly practiceOverlay: PracticeOverlay;
}

let mounted: Mounted | null = null;
let report: StatusReport | null = null;

/**
 * Whether the panel offers its Advanced section at all.
 *
 * The popup owns this setting, and off means the panel has no drawer: the media
 * window is then only the mix and the key, which is what somebody who never
 * opened the settings asked for. Read once at start and followed afterwards, so
 * changing it in the popup changes the panel that is already on screen.
 */
let showAdvanced = false;
/** The open popups showing this page's panel, and the view they were last sent. */
const popups = new Set<chrome.runtime.Port>();
let sentView: string | null = null;
let inAd = false;
/**
 * How the person said the audio gets in, and whether they have asked for the
 * file route on this page after the helper failed them.
 */
let source: SourceSetting = NO_SOURCE;
let fileMode = false;
/** The page a source rule last reported an address for, by page key. */
let rulePage: string | null = null;
/** The file this page was played from before, read when the panel mounts. */
let remembered: {
  readonly page: string;
  readonly memory: PageMemory | null;
} | null = null;
/**
 * The video's length when the stems started. A different length mid-session
 * is the page playing something else in the same element (an ad, say): the
 * stems go quiet and the video's own sound comes back until it returns.
 */
let sessionDuration: number | null = null;
let moaned = false;
/**
 * The practice state, as the offscreen document last reported it. Analysis is
 * the learning pass; live is the throttled microphone view while listening;
 * summary is the frozen score the end card shows after the video ends.
 */
let practice: PracticeAnalysis | null = null;
let practiceLive: PracticeLive | null = null;
let practiceSummary: PracticeScore | null = null;
/**
 * The finished run, once it has a video id and the page's title. It is a
 * promise because the singer's name is read from storage, and sharing may be
 * pressed before that read has answered.
 */
let practiceRun: Promise<PracticeRun | null> | null = null;
let practiceFrame: number | null = null;
/**
 * The song analysis, kept for the video it belongs to and no other. One entry
 * rather than a map: this is a cache for the song on screen, not a library or
 * a history, and moving to another video replaces it.
 */
let songAnalysisCache: {
  readonly videoId: string;
  readonly analysis: SongAnalysis;
} | null = null;
/** The score with every note still unhit, for a run that ended before singing. */
const NO_PRACTICE_SCORE = normalisePracticeScore(null);
/**
 * Whether the extension is the one holding the video muted. Only a mute this
 * file applied is ever taken back, so a person who muted the video themselves
 * stays muted when the toggle moves to `original`.
 */
let mutedByUs = false;
const startedAt = performance.now();

function toOffscreen(body: Command): void {
  // Straight to the offscreen document: a runtime message from a content
  // script reaches every extension context, and the envelope says which one
  // should act on it.
  chrome.runtime.sendMessage(packet('offscreen', body)).catch(() => undefined);
}

function toBackground(body: Request): void {
  chrome.runtime.sendMessage(packet('background', body)).catch(() => undefined);
}

/** Whether the panel should ask for a file rather than start from a source. */
function fileFlow(): boolean {
  const here = pageKey(location.href);
  const known =
    source.helper !== null ||
    (here !== null && rulePage === here) ||
    (remembered?.page === here && remembered.memory !== null);
  return !known || fileMode;
}

/** The warning for audio whose length is not the video's, once stems exist. */
function mismatchWarning(): string | null {
  const video = mounted?.video;
  if (
    video === undefined ||
    inAd ||
    report === null ||
    !isRunning(report.status) ||
    report.durationSeconds === null
  ) {
    return null;
  }
  return durationMismatch(video.duration, report.durationSeconds) ? MISMATCH_TEXT : null;
}

/** Whether the audio side is doing something the mute should matter to. */
function running(): boolean {
  return report !== null && isRunning(report.status);
}

/** Sends the panel's view to every open popup, when it changed. */
function sendView(view: PanelView | null, port?: chrome.runtime.Port): void {
  const text = JSON.stringify(view);
  if (port === undefined && text === sentView) {
    return;
  }
  sentView = text;
  for (const each of port === undefined ? popups : [port]) {
    each.postMessage({ type: 'view', view });
  }
}

function refresh(): void {
  const analysis =
    report !== null && songAnalysisCache !== null && report.videoId === songAnalysisCache.videoId
      ? songAnalysisCache.analysis
      : null;
  sendView(
    mounted === null
      ? null
      : panelView({
          report,
          practice,
          analysis,
          showAdvanced,
          fileFlow: fileFlow(),
          pageAudio: pageMedia(mounted.video) !== null,
          warning: mismatchWarning(),
        }),
  );
  const ready =
    report !== null && isRunning(report.status) && !inAd
      ? analyzedFraction(report.analyzedSeconds, report.durationSeconds)
      : null;
  mounted?.analysisBar.update(ready);
}

/** Whether the overlay is on screen, including the end card after a run. */
function practiceVisible(): boolean {
  return practice !== null || practiceSummary !== null;
}

/**
 * Draws the lane from `video.currentTime`, once a frame while practice is on.
 * The live reports arrive about seventeen times a second, which is plenty for
 * a score and not nearly enough for a playhead; the clock comes from the video
 * itself, which is the same clock the score is measured against.
 */
function paintPractice(): void {
  const here = mounted;
  if (here === null || !practiceVisible()) {
    practiceFrame = null;
    return;
  }
  here.practiceOverlay.update(
    practiceOverlayView({
      analysis: practice,
      live: practiceLive,
      summary: practiceSummary,
      at: here.video.currentTime,
    }),
  );
  practiceFrame = requestAnimationFrame(paintPractice);
}

function startPracticeLoop(): void {
  if (practiceFrame === null) {
    practiceFrame = requestAnimationFrame(paintPractice);
  }
}

function startPractice(): void {
  if (mounted === null || inAd) {
    return;
  }
  practiceSummary = null;
  practiceRun = null;
  practiceLive = null;
  practice = {
    state: 'analyzing',
    progress: 0,
    notes: null,
    detail: 'Learning the guide melody.',
  };
  toOffscreen({ type: 'practice-start' });
  refresh();
  startPracticeLoop();
}

/**
 * Releases the microphone and takes the overlay away. The command goes to the
 * offscreen document, which owns the tracks; when it has already stopped for
 * us a closed document simply ignores it.
 */
function stopPractice(notify = true): void {
  const wasVisible = practiceVisible();
  practice = null;
  practiceLive = null;
  practiceSummary = null;
  practiceRun = null;
  if (notify) {
    toOffscreen({ type: 'practice-stop' });
  }
  if (wasVisible) {
    // The frame loop stops when there is nothing to draw, so the last frame
    // has to be taken down here rather than left over the video.
    mounted?.practiceOverlay.update(
      practiceOverlayView({ analysis: null, live: null, summary: null, at: 0 }),
    );
    refresh();
  }
}

/**
 * The video ended: freeze the score the last live report carried, stop the
 * microphone, and leave the end card up. The guide melody is already learnt,
 * so Sing again can start at once.
 */
function finishPractice(): void {
  if (!practiceVisible() || practiceSummary !== null) {
    return;
  }
  const summary = normalisePracticeScore(practiceLive?.score ?? NO_PRACTICE_SCORE);
  practiceSummary = summary;
  practice = null;
  practiceLive = null;
  toOffscreen({ type: 'practice-stop' });
  if (summary.notesTotal > 0) {
    const run = rememberPracticeRun(summary);
    practiceRun = run;
    void run.then((record) => {
      if (record !== null) {
        void saveScoreRun(record);
      }
    });
  }
  refresh();
  startPracticeLoop();
}

/** The completed run as a record: the page's words, the score, the singer. */
async function rememberPracticeRun(score: PracticeScore): Promise<PracticeRun | null> {
  const videoId = report?.videoId ?? null;
  if (videoId === null) {
    return null;
  }
  const song = pageSong();
  if (song === null) {
    return null;
  }
  const singer = await readSingerName();
  return normaliseScoreRun({
    videoId,
    title: song.title,
    artist: song.artist,
    singer: singer === '' ? null : singer,
    score: score.score,
    accuracy: score.accuracy,
    notesHit: score.notesHit,
    notesTotal: score.notesTotal,
    longestStreak: score.longestStreak,
    at: Date.now(),
  });
}

/** Renders and downloads the card for the run this end card is showing. */
async function shareFinishedPractice(): Promise<void> {
  const pending = practiceRun;
  if (pending === null) {
    return;
  }
  const run = await pending;
  if (run !== null) {
    await sharePracticeRun(run);
  }
}

function singAgain(): void {
  const here = mounted;
  if (here === null) {
    return;
  }
  here.video.currentTime = 0;
  practiceSummary = null;
  practiceRun = null;
  practiceLive = null;
  practice = {
    state: 'analyzing',
    progress: 0,
    notes: null,
    detail: 'Learning the guide melody.',
  };
  toOffscreen({ type: 'practice-start' });
  refresh();
  startPracticeLoop();
  void here.video.play().catch(() => undefined);
}

function onPracticeAnalysis(message: PracticeAnalysisReport): void {
  // A late progress or ready report from a run that was stopped must not put
  // the overlay back on screen; only a start begun here creates the state
  // that these reports are allowed to move.
  if (practice === null) {
    return;
  }
  const next = normalisePracticeAnalysis(message);
  practice = next;
  if (next.state !== 'ready') {
    practiceLive = null;
  }
  if (next.state === 'error') {
    practiceSummary = null;
  }
  refresh();
  startPracticeLoop();
}

function onPracticeLive(message: PracticeLiveReport): void {
  // A report can still be in flight when a run stops; it must not resurrect
  // the overlay or overwrite a frozen summary.
  if (practice === null || practice.state !== 'ready') {
    return;
  }
  practiceLive = normalisePracticeLive(message);
  startPracticeLoop();
}

/**
 * The song card's report. A late report for the song before this one is
 * ignored: the card belongs to the video the session is on, and a key from
 * the last video would be worse than the few hundred milliseconds of waiting.
 */
function onSongAnalysis(message: SongAnalysisReport): void {
  if (report !== null && report.videoId !== null && message.videoId !== report.videoId) {
    return;
  }
  songAnalysisCache = {
    videoId: message.videoId,
    analysis: normaliseSongAnalysis(message),
  };
  refresh();
}

/**
 * Whether the page is moving through the song.
 *
 * `paused` alone is not it: a video that is buffering, waiting for data or
 * stalled is not paused and is not moving either, and the stems must hold
 * through those just as they do through a pause.
 */
function playingNow(video: HTMLVideoElement): boolean {
  return (
    !video.paused && !video.ended && !video.seeking && video.readyState >= video.HAVE_FUTURE_DATA
  );
}

/** The mute that makes the stems the only thing heard, or not. */
function syncMute(): void {
  const video = mounted?.video;
  if (video === undefined || report === null) {
    return;
  }
  const wanted = shouldMuteVideo({
    mode: report.mode,
    status: report.status,
    covered: report.covered,
    playing: playingNow(video),
    inAd,
    rate: video.playbackRate,
  });
  if (wanted) {
    if (!video.muted) {
      video.muted = true;
      // Remember whose mute this is. A video somebody had already muted
      // themselves keeps its own state when the toggle moves back.
      mutedByUs = true;
    }
    return;
  }
  if (mutedByUs) {
    mutedByUs = false;
    if (video.muted) {
      video.muted = false;
    }
  }
}

/**
 * Tells the audio side where the page is in the song.
 *
 * Stamped on the clock both contexts share — `performance.timeOrigin +
 * performance.now()` — because each context measures `performance.now()` from
 * its own creation, so the two would otherwise be reading different numbers
 * for the same instant.
 */
function tellMedia(): void {
  const video = mounted?.video;
  if (video === undefined || !running()) {
    return;
  }
  const sampled: MediaSample = {
    wallMs: wallNowMs(),
    mediaSeconds: video.currentTime,
    playing: playingNow(video),
    rate: video.playbackRate,
    inAd,
  };
  toOffscreen({ type: 'media', sample: sampled });
}

/**
 * Re-reads whether the video element is playing something other than the
 * song: its length is no longer the one the stems started with.
 */
function look(): void {
  const here = mounted;
  if (here === null) {
    return;
  }
  if (!running()) {
    sessionDuration = null;
  } else if (sessionDuration === null && Number.isFinite(here.video.duration)) {
    sessionDuration = here.video.duration;
  }
  const ad =
    sessionDuration !== null &&
    Number.isFinite(here.video.duration) &&
    Math.abs(here.video.duration - sessionDuration) > DURATION_TOLERANCE_SECONDS;
  if (ad !== inAd) {
    inAd = ad;
    // Practice is a microphone and a score against the song's own timeline;
    // something else playing has neither.
    if (ad && practiceVisible()) {
      stopPractice();
    }
    // The stems go quiet and the video's own sound returns; the next media
    // report carries it, and the mute follows on this tick.
    tellMedia();
    refresh();
  }
  syncMute();
  rememberFile();
}

/** Once a chosen file is playing, this page remembers it. */
function rememberFile(): void {
  const here = pageKey(location.href);
  if (
    here === null ||
    report === null ||
    !isRunning(report.status) ||
    report.videoId?.startsWith('file-') !== true ||
    remembered?.memory?.songId === report.videoId
  ) {
    return;
  }
  const memory = { songId: report.videoId, duration: report.durationSeconds };
  remembered = { page: here, memory };
  void rememberPage(here, memory).catch(() => undefined);
}

function unmount(): void {
  const was = mounted;
  mounted = null;
  if (was === null) {
    return;
  }
  if (practiceFrame !== null) {
    cancelAnimationFrame(practiceFrame);
    practiceFrame = null;
  }
  // A replaced player, a navigation or a closed page must never leave the
  // microphone open, a take running or the video darkened.
  toOffscreen({ type: 'record-stop' });
  stopPractice();
  // Leaving a video muted after the panel is gone would be the extension
  // taking something with it.
  if (mutedByUs) {
    mutedByUs = false;
    if (was.video.muted) {
      was.video.muted = false;
    }
  }
  was.analysisBar.destroy();
  sendView(null);
  was.practiceOverlay.destroy();
}

function mount(): void {
  const parts = findPlayer();
  if (parts === null) {
    if (!moaned && performance.now() - startedAt > GRACE_MS) {
      moaned = true;
      console.debug('kara: no video on this page, so there is no panel');
    }
    return;
  }
  const handlers: PanelHandlers = {
    onToggle: () => {
      toggled();
    },
    onMode: (mode) => {
      setMode(mode);
    },
    onMix: (mix) => {
      setMix(mix);
    },
    onKey: setKey,
    onDownload: () => {
      toOffscreen({ type: 'export-backing' });
    },
    onDuetStart: () => {
      toOffscreen({ type: 'duet-start' });
    },
    onDuetMix: (mix) => {
      setDuetMix(mix);
    },
    onDuetSwap: () => {
      toOffscreen({ type: 'duet-swap' });
    },
    onDuetAnchor: (voice) => {
      const video = mounted?.video;
      if (video !== undefined) {
        toOffscreen({ type: 'duet-anchor', voice, seconds: video.currentTime });
      }
    },
    onDuetClear: () => {
      toOffscreen({ type: 'duet-clear' });
    },
    onPracticeStart: () => {
      startPractice();
    },
    onPracticeStop: () => {
      stopPractice();
    },
    onMicFx: (fx) => {
      setMicFx(fx);
    },
    onRecordStart: () => {
      toOffscreen({ type: 'record-start' });
    },
    onRecordStop: () => {
      toOffscreen({ type: 'record-stop' });
    },
    onFile: (file) => {
      void chooseFile(file);
    },
    onSettings: () => {
      toBackground({ type: 'request-settings' });
    },
    onUseFile: () => {
      fileMode = true;
      report = null;
      refresh();
    },
    onPageAudio: () => {
      usePageAudio();
    },
    onGrant: (origin) => {
      toBackground({ type: 'request-grant', origin });
    },
  };
  mounted = {
    player: parts.player,
    video: parts.video,
    handlers,
    analysisBar: mountAnalysisBar(parts.player),
    practiceOverlay: mountPracticeOverlay(parts.player, {
      onSingAgain: () => {
        singAgain();
      },
      onShare: () => {
        void shareFinishedPractice();
      },
      onClose: () => {
        stopPractice();
      },
    }),
  };
  const page = pageKey(location.href);
  if (page !== null && remembered?.page !== page) {
    void readPageMemory(page).then((memory) => {
      remembered = { page, memory };
      refresh();
    });
  }

  // The popup owns "show advanced settings", the panel obeys it, and a change
  // lands on the panel that is already on screen rather than the next one.
  readSettings()
    .then((settings) => {
      showAdvanced = settings.showAdvanced;
      refresh();
    })
    .catch(() => undefined);
  readSource().then(
    (setting) => {
      source = setting;
      refresh();
    },
    () => undefined,
  );
  watchSource((setting) => {
    source = setting;
    fileMode = false;
    refresh();
  });
  watchSettings((settings) => {
    if (settings.showAdvanced !== showAdvanced) {
      showAdvanced = settings.showAdvanced;
      refresh();
    }
  });
  look();
  refresh();
}

/** Mounted, and still attached to the page the person is looking at. */
function attached(): boolean {
  return mounted !== null && mounted.player.isConnected && mounted.video.isConnected;
}

function ensure(): void {
  if (attached()) {
    return;
  }
  unmount();
  mount();
}

function toggled(): void {
  if (running()) {
    toBackground({ type: 'request-stop' });
    return;
  }
  if (fileFlow() && !running()) {
    // Back to the steps: a file has to be chosen again to start.
    report = null;
    refresh();
    return;
  }
  toBackground({ type: 'request-start', tabId: null });
  refresh();
}

/** The page's own media, on the person's click: reported, then started from. */
function usePageAudio(): void {
  const media = mounted === null ? null : pageMedia(mounted.video);
  const page = pageKey(location.href);
  if (media === null || page === null) {
    return;
  }
  toBackground({
    type: 'request-stream',
    stream: { ...media, origin: 'page', title: document.title },
    page,
  });
  fileMode = false;
  report = { ...IDLE_REPORT, status: 'preparing' };
  toBackground({ type: 'request-start', tabId: null, source: 'page' });
  refresh();
}

/**
 * Hands the chosen file to the offscreen document in parts, then starts. A
 * runtime message is JSON, so the file cannot travel whole.
 */
async function chooseFile(file: File): Promise<void> {
  report = { ...IDLE_REPORT, status: 'preparing' };
  refresh();
  try {
    const ready: unknown = await chrome.runtime.sendMessage(
      packet('background', { type: 'request-prepare' }),
    );
    if (ready !== true) {
      throw new Error('Kara could not open its audio engine');
    }
    const transfer = Date.now();
    const count = Math.max(1, Math.ceil(file.size / FILE_PART_BYTES));
    for (let index = 0; index < count; index += 1) {
      const data = await base64Of(
        file.slice(index * FILE_PART_BYTES, (index + 1) * FILE_PART_BYTES),
      );
      const answer: unknown = await chrome.runtime.sendMessage(
        packet('offscreen', {
          type: 'file-part',
          transfer,
          index,
          count,
          data,
        }),
      );
      if (answer !== true) {
        throw new Error('the chosen file did not reach Kara');
      }
    }
    toBackground({ type: 'request-start', tabId: null, source: 'file' });
  } catch (cause) {
    report = {
      ...IDLE_REPORT,
      status: 'error',
      reason: cause instanceof Error ? cause.message : 'the chosen file could not be read',
    };
    refresh();
  }
}

function setMode(mode: PlayMode): void {
  toOffscreen({ type: 'mode', mode });
  if (report !== null) {
    // The switch answers now and the report confirms it a moment later.
    report = { ...report, mode };
    refresh();
    syncMute();
  }
}

/**
 * The mixer answers now and the report confirms it a moment later, the same
 * way the mode switch does. The panel draws the slider from the report, and a
 * slider that waited for a round trip would fight the thumb.
 */
function setMix(mix: StemMix): void {
  toOffscreen({ type: 'mix', mix });
  if (report !== null) {
    report = { ...report, mix };
    refresh();
  }
}

/** The duet desk answers now the same way; the engine confirms it. */
function setDuetMix(mix: DuetMix): void {
  toOffscreen({ type: 'duet-mix', mix });
  if (report !== null && report.duet !== undefined) {
    report = { ...report, duet: { ...report.duet, mix } };
    refresh();
  }
}

/**
 * The key, which moves the session and not the remembered default: a nudge
 * for one song is not a decision about every song after it, and the popup is
 * where a decision about those is made.
 */
function setKey(semitones: number): void {
  toOffscreen({ type: 'key', semitones });
  if (report !== null) {
    report = { ...report, semitones };
    refresh();
  }
}

/**
 * The microphone desk answers immediately, like the mixer. The monitor is the
 * one field worth predicting: the button has already been pressed, and waiting
 * for the round trip would put it back under the thumb. A refusal from the
 * engine's report will turn it off again in a moment.
 */
function setMicFx(fx: MicFx): void {
  const tidy = normaliseMicFx(fx);
  toOffscreen({ type: 'mic', fx: tidy });
  if (report !== null) {
    const current = normaliseMicStatus(report.mic);
    report = {
      ...report,
      mic: { ...current, fx: tidy, monitor: tidy.monitor },
    };
    refresh();
  }
}

function onStatus(next: StatusReport): void {
  report = next;
  // One cached song at a time. A status that names another video is enough
  // to know the old analysis is not about what is on screen any more.
  if (
    songAnalysisCache !== null &&
    next.videoId !== null &&
    next.videoId !== songAnalysisCache.videoId
  ) {
    songAnalysisCache = null;
  }
  // Practice belongs to a live karaoke session. If that session stops or
  // dies, the microphone goes with it rather than scoring a video whose stems
  // are gone.
  if (
    (next.status === 'idle' || next.status === 'error' || next.status === 'unsupported') &&
    practiceVisible()
  ) {
    stopPractice();
  }
  refresh();
  syncMute();
}

/** The video ended: the session's work is done, and the original sound is back. */
function onEnded(): void {
  if (practiceVisible()) {
    finishPractice();
  }
  if (report !== null && report.mode === 'instrumental') {
    setMode('original');
  }
}

/**
 * The bridge from the person's own source rules, which run in the page world.
 *
 * A page-world script has no Chrome API, so it speaks through
 * `window.postMessage`, which both worlds can see. Anything else on the page
 * can post the same tag, so the message is read with the same suspicion as
 * everything the page says: the shape is checked here, and the address is only
 * fetched from a host the person allowed.
 */
const MAX_ADDRESS_LENGTH = 8192;
window.addEventListener('message', (event) => {
  if (event.source !== window) {
    return;
  }
  const message = event.data as { kara?: unknown; stream?: unknown } | null;
  if (message === null || typeof message !== 'object' || message.kara !== 'kara/1') {
    return;
  }
  const stream = message.stream as Record<string, unknown> | undefined;
  const url = stream?.['url'];
  const page = typeof stream?.['page'] === 'string' ? pageKey(stream['page']) : null;
  if (
    stream === undefined ||
    page === null ||
    typeof url !== 'string' ||
    url.length > MAX_ADDRESS_LENGTH ||
    !/^https?:\/\//iu.test(url)
  ) {
    return;
  }
  const mimeType = stream['mimeType'];
  const contentLength = stream['contentLength'];
  const title = stream['title'];
  rulePage = page;
  toBackground({
    type: 'request-stream',
    stream: {
      url,
      mimeType: typeof mimeType === 'string' ? mimeType : 'audio/*',
      origin: 'rule',
      ...(typeof contentLength === 'string' || typeof contentLength === 'number'
        ? { contentLength: String(contentLength) }
        : {}),
      ...(typeof title === 'string' ? { title: title.slice(0, 200) } : {}),
    },
    page,
  });
  refresh();
});

// A rule may have reported before this script existed: rules start at
// document_start. Asking for the last one costs a message.
window.postMessage({ kara: 'kara/1', request: 'stream' }, '*');

chrome.runtime.onMessage.addListener((message: unknown) => {
  const body = packetFor('tab', message)?.body;
  if (body === undefined) {
    return false;
  }
  if (body.type === 'status') {
    (globalThis as unknown as ReportHolder).__karaReport = body;
    onStatus(body);
  }
  if (body.type === 'export-done') {
    for (const port of popups) {
      port.postMessage({
        type: 'flash',
        message: body.ok ? `Saved ${body.reason}` : `No file: ${body.reason}`,
      });
    }
  }
  if (body.type === 'practice-analysis') {
    onPracticeAnalysis(body);
  }
  if (body.type === 'practice-live') {
    onPracticeLive(body);
  }
  if (body.type === 'song-analysis') {
    onSongAnalysis(body);
  }
  return false;
});

// The video ending is the one media event with a decision in it: the stems
// end with it, and nobody should meet the end screen in silence.
document.addEventListener(
  'ended',
  (fired) => {
    if (mounted !== null && fired.target === mounted.video) {
      onEnded();
    }
  },
  true,
);

// Media events are how the mute and the reports stay in step at the boundary
// rather than up to a quarter of a second later.
for (const event of ['pause', 'play', 'ratechange', 'seeking', 'seeked'] as const) {
  document.addEventListener(
    event,
    (fired) => {
      if (mounted === null || fired.target !== mounted.video) {
        return;
      }
      syncMute();
      tellMedia();
    },
    true,
  );
}

// If somebody unmutes the video while the stems are playing, they have asked
// for the video's own sound. The mute control is the page's, so it wins: the
// session moves to `original` and the toggle follows, rather than the next
// tick muting them again.
document.addEventListener(
  'volumechange',
  (fired) => {
    if (mounted === null || fired.target !== mounted.video || mounted.video.muted) {
      return;
    }
    if (!mutedByUs) {
      return;
    }
    mutedByUs = false;
    if (running() && report?.mode === 'instrumental') {
      setMode('original');
    }
  },
  true,
);

setInterval(() => {
  ensure();
  look();
  refresh();
}, TICK_MS);

// A page that is being torn down must not leave the microphone open behind it,
// and a take in progress is flushed rather than lost.
window.addEventListener('pagehide', () => {
  toOffscreen({ type: 'record-stop' });
  if (practiceVisible()) {
    stopPractice();
  }
});

// Faster than the panel, because this one is load-bearing: the stems are
// anchored to these.
setInterval(tellMedia, MEDIA_TICK_MS);
// The panel lives in the popup: an open popup is sent the view, and its
// clicks come back here to the handlers of the video being watched.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PANEL_PORT) {
    return;
  }
  popups.add(port);
  const parts: string[] = [];
  port.onMessage.addListener((raw: unknown) => {
    const message = parsePopupMessage(raw);
    const handlers = mounted?.handlers;
    if (message === null || handlers === undefined) {
      return;
    }
    if (message.type === 'call') {
      (handlers[message.name] as ((arg: unknown) => void) | undefined)?.(message.arg);
      return;
    }
    parts[message.index] = message.data;
    if (message.index === message.count - 1) {
      void chooseFile(fileFromParts(parts.splice(0), message.name, message.mimeType));
    }
  });
  port.onDisconnect.addListener(() => {
    popups.delete(port);
  });
  sendView(JSON.parse(sentView ?? 'null') as PanelView | null, port);
});

ensure();
