import { clampKey, keyLabel } from '../audio/key.ts';
import {
  DEFAULT_MIX,
  normaliseMix,
  STEM_LABEL,
  stemPercent,
  STEMS,
  type StemMix,
} from '../audio/stems.ts';
import {
  prepareDetail,
  plainReason,
  RETRY_ADVICE,
  UNSUPPORTED_ADVICE,
} from '../content/panel-view.ts';
import {
  cacheStatusLabel,
  formatBytes,
  normaliseCacheStatus,
} from '../cache/status.ts';
import type { PipelineDebug, StatusReport } from '../protocol.ts';

/**
 * What the popup says, worked out from the last status report, the tab it was
 * opened over, and the setting.
 *
 * The popup exists because, once there is a window, the state of the session
 * and the one setting may as well be somewhere a person can find them without
 * a video playing. Starting is no longer its exclusive job — the panel in the
 * page starts just as well now that there is no capture gesture — but the
 * popup remains the place for the state, the stop button and the remembered
 * key.
 *
 * Pure, so the mapping is the test. Nothing here touches `chrome`.
 */

export type PopupState = 'idle' | 'preparing' | 'ready' | 'paused' | 'unsupported' | 'error';

/** What the button does, which is the only thing in here that acts. */
export type PopupAction = 'start' | 'stop' | 'site' | 'none';

/**
 * The header's page-kind badge, and what the idle copy is allowed to offer:
 * a page Kara is on, a web page it could be turned on for, or neither.
 */
export type PopupPageKind = 'video' | 'off' | 'other';

/** The status word beside the headline, or null with no session. */
export type PopupBadge = 'Live' | 'Preparing' | 'Stopped' | 'Not available';

export interface PopupDiagnosticRow {
  readonly label: string;
  readonly value: string;
  /** A value too long for the right-hand column, such as a backend reason. */
  readonly wide?: boolean;
}

export interface PopupDiagnosticGroup {
  readonly title: string;
  readonly rows: readonly PopupDiagnosticRow[];
}

/**
 * The raw session, grouped for the popup's diagnostics disclosure.
 *
 * The panel in the page is not the place for this: it floats over somebody
 * else's video and has one job. The popup is the window a person opens to
 * look, so the numbers live here, behind one click.
 */
export interface PopupDiagnostics {
  readonly groups: readonly PopupDiagnosticGroup[];
}

export interface PopupView {
  readonly state: PopupState;
  /** Which kind of page the popup was opened over. */
  readonly pageKind: PopupPageKind;
  /** Whether this site is on the person's list, so the popup can offer to remove it. */
  readonly siteGranted: boolean;
  readonly headline: string;
  readonly detail: string | null;
  /** What to do about it, in one sentence, where there is something to do. */
  readonly advice: string | null;
  /** The status word beside the headline, or null with no session. */
  readonly badge: PopupBadge | null;
  /** Whether the original track (the video's own sound) is playing now. */
  readonly originalTrack: boolean;
  /** Where the bar is, nought to one, or null when there is no bar. */
  readonly progress: number | null;
  readonly action: PopupAction;
  readonly actionLabel: string;
  /** The key, and the words the control wears, both of them whole semitones. */
  readonly semitones: number;
  readonly keyLabel: string;
  /** Raw session and pipeline values, or null with nothing to diagnose. */
  readonly diagnostics: PopupDiagnostics | null;
}

/** What the popup's cache section needs to know about the store. */
export interface CacheUsageFacts {
  readonly bytes: number;
  readonly count: number;
  readonly limitBytes: number;
}

export interface CacheUsageView {
  /** `Cached: 14.8 MB · 1 song` or `Cache unavailable.` */
  readonly label: string;
  /** The settings row's short reading: `Saved songs · 14.8 MB`. */
  readonly savedLabel: string;
  /** The line under it, when there is something useful to add. */
  readonly detail: string | null;
  readonly clearLabel: string;
  /** The inline confirmation's words, when Clear is pressed. */
  readonly confirmLabel: string;
  readonly clearDisabled: boolean;
}

export interface CacheUsageOptions {
  readonly busy?: boolean;
  readonly running?: boolean;
}

/**
 * The popup's small cache readout.
 *
 * Clearing is refused while a session runs: the offscreen document may be
 * writing the very entry being cleared. It is also refused with nothing
 * cached, because a button that does nothing is worse than no button.
 */
export function cacheUsageView(
  usage: CacheUsageFacts | null,
  options: CacheUsageOptions = {},
): CacheUsageView {
  if (usage === null) {
    return {
      label: 'Cache unavailable.',
      savedLabel: 'Saved songs unavailable',
      detail: 'Separated stems could not be read from storage.',
      clearLabel: 'Clear cache',
      confirmLabel: 'Clear?',
      clearDisabled: true,
    };
  }
  const busy = options.busy === true;
  const running = options.running === true;
  const size = formatBytes(usage.bytes);
  const label =
    usage.count === 0
      ? 'Cached: 0 B'
      : `Cached: ${formatBytes(usage.bytes)} · ${String(usage.count)} song${
          usage.count === 1 ? '' : 's'
        }`;
  const detail = running
    ? 'Stop the session before clearing the cache.'
    : usage.count === 0
      ? 'Separated stems are saved here; scores and settings are not.'
      : `Up to ${formatBytes(usage.limitBytes)} of separated stems. Scores and settings are not touched.`;
  return {
    label,
    savedLabel: `Saved songs · ${size}`,
    detail,
    clearLabel: busy ? 'Clearing…' : 'Clear cache',
    confirmLabel: usage.count === 0 ? 'Clear?' : `Clear ${size}?`,
    clearDisabled: busy || running || usage.count === 0,
  };
}

export interface PopupInput {
  /** The last report for this tab, or null when there is none. */
  readonly report: StatusReport | null;
  /** The active tab's address, or undefined when there is no tab. */
  readonly url: string | undefined;
  /** The remembered default, which is what to show with nothing running. */
  readonly key: number;
  /** The offscreen document's debug state, when the popup has fetched one. */
  readonly pipeline?: PipelineDebug | null;
  /** Whether the panel is in this tab now, by a site grant or a one-off. */
  readonly siteOn?: boolean;
  /** Whether this site is on the person's list. */
  readonly siteGranted?: boolean;
}

/**
 * Where a song from a streaming service stands: Kara cannot reach it there,
 * but Kara Studio takes it as a file. Said in exactly two places, beside the
 * popup's Studio link and in the website's Studio card, so this is the one copy.
 */
export const OTHER_PLATFORMS_NOTE =
  'If you want to use Kara on other music streaming platforms, get the music first and then upload it into Kara Studio.';

/** Whether this is a page the popup can offer to start on, or to turn Kara on for. */
function pageKindOf(input: PopupInput): PopupPageKind {
  if (!/^https?:\/\//iu.test(input.url ?? '')) {
    return 'other';
  }
  return input.siteOn === true || input.siteGranted === true ? 'video' : 'off';
}

/** What the popup says on a web page Kara is not on yet. */
export const SITE_OFF_NOTE =
  'Kara is not on for this site. Show it here and Chrome asks for this one site only.';

/** What the popup says about the mixer, without listing four numbers. */
function vocalNote(mix: StemMix): string {
  const percent = stemPercent(mix.levels.vocals);
  if (mix.muted.vocals) {
    return 'The vocal is off. You hear the backing only.';
  }
  if (STEMS.some((stem) => stem !== 'vocals' && mix.soloed[stem])) {
    return 'A backing stem is soloed, so only that stem plays. Un-solo it in the panel.';
  }
  if (mix.soloed.vocals) {
    return `The vocal is soloed at ${String(percent)}%, so only it plays. Un-solo it in the panel.`;
  }
  if (percent === 0) {
    return 'The vocal is silent: its slider is at 0%.';
  }
  if (percent === 100) {
    return 'The vocal is at full volume. Lower it in the panel to sing over it.';
  }
  return `The vocal is at ${String(percent)}%. Change it in the panel.`;
}

function sizeText(bytes: number): string {
  return formatBytes(bytes);
}

function downloadText(done: number, total: number | null): string {
  if (!Number.isFinite(done) || done <= 0) {
    return total === null || total <= 0 ? '—' : `0 B / ${sizeText(total)}`;
  }
  return total === null || total <= 0 ? sizeText(done) : `${sizeText(done)} / ${sizeText(total)}`;
}

function clockText(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  const whole = Math.round(seconds);
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, '0')}`;
}

function decimalSeconds(seconds: number | null): string {
  return seconds === null || !Number.isFinite(seconds) || seconds < 0
    ? '—'
    : `${seconds.toFixed(1)} s`;
}

function percentText(fraction: number | null): string {
  return fraction === null || !Number.isFinite(fraction)
    ? '—'
    : `${String(Math.round(fraction * 100))}%`;
}

function levelsText(mix: StemMix): string {
  return STEMS.map(
    (stem) => `${STEM_LABEL[stem][0] ?? '?'} ${String(stemPercent(mix.levels[stem]))}`,
  ).join(' · ');
}

function diagnosticsOf(
  report: StatusReport | null,
  pipeline: PipelineDebug | null,
  semitones: number,
  mix: StemMix,
): PopupDiagnostics | null {
  if (report === null && pipeline === null) {
    return null;
  }
  const prepare = report?.prepare ?? null;
  const metrics = pipeline?.metrics ?? null;
  const muted = STEMS.filter((stem) => mix.muted[stem]);
  const soloed = STEMS.filter((stem) => mix.soloed[stem]);
  const switches = [
    ...muted.map((stem) => `${STEM_LABEL[stem].toLowerCase()} muted`),
    ...soloed.map((stem) => `${STEM_LABEL[stem].toLowerCase()} soloed`),
  ];
  const groups: PopupDiagnosticGroup[] = [
    {
      title: 'Session',
      rows: [
        { label: 'Status', value: report?.status ?? pipeline?.status ?? 'idle' },
        { label: 'Stage', value: prepare?.stage ?? '—' },
        { label: 'Progress', value: percentText(prepare?.fraction ?? null) },
        {
          label: 'Pieces',
          value:
            prepare?.pieces === null || prepare?.pieces === undefined
              ? '—'
              : `${String(prepare.pieces.loaded)} / ${String(prepare.pieces.total)}`,
        },
        { label: 'Covered', value: report === null ? '—' : report.covered ? 'yes' : 'no' },
        {
          label: 'ETA',
          value:
            prepare?.aboutSeconds === null || prepare?.aboutSeconds === undefined
              ? '—'
              : `~${String(Math.round(prepare.aboutSeconds))} s`,
        },
        { label: 'Analysed', value: clockText(report?.analyzedSeconds ?? null) },
        { label: 'Length', value: clockText(report?.durationSeconds ?? null) },
        {
          label: 'Cache',
          value: cacheStatusLabel(normaliseCacheStatus(report?.cache ?? null)) ?? '—',
        },
      ],
    },
    {
      title: 'Analysis',
      rows: [
        { label: 'Backend', value: pipeline?.backend ?? 'not loaded' },
        {
          label: 'Windows',
          value:
            metrics === null
              ? '—'
              : `${String(metrics.windowsDone)} / ${String(metrics.windowsTotal)}`,
        },
        {
          label: 'Compute',
          value:
            metrics?.computeMs === null || metrics?.computeMs === undefined
              ? '—'
              : `${String(Math.round(metrics.computeMs))} ms`,
        },
        {
          label: 'Download',
          value: metrics === null ? '—' : downloadText(metrics.downloadBytes, metrics.downloadTotal),
        },
        { label: 'Rate', value: pipeline === null ? '—' : `${String(pipeline.sampleRate)} Hz` },
        ...(pipeline?.backendReason === null || pipeline?.backendReason === undefined
          ? []
          : [{ label: 'Why', value: pipeline.backendReason, wide: true }]),
      ],
    },
    {
      title: 'Audio',
      rows: [
        { label: 'Mode', value: report?.mode ?? '—' },
        { label: 'Key', value: keyLabel(semitones) },
        { label: 'Levels', value: levelsText(mix), wide: true },
        { label: 'Switches', value: switches.length === 0 ? '—' : switches.join(', ') },
        { label: 'Playhead', value: decimalSeconds(metrics?.mediaSeconds ?? null) },
        {
          label: 'Stems',
          value:
            metrics === null || pipeline === null || pipeline.sampleRate <= 0
              ? '—'
              : decimalSeconds(metrics.stemFrames / pipeline.sampleRate),
        },
        { label: 'Mic', value: report?.mic?.enabled === true ? 'open' : 'off' },
        { label: 'Monitor', value: report?.mic?.monitor === true ? 'on' : 'off' },
        { label: 'Recording', value: report?.mic?.recording.state ?? 'idle' },
      ],
    },
  ];
  return { groups };
}

export function popupView(input: PopupInput): PopupView {
  const report = input.report;
  // The running session over the remembered default, same as the setting:
  // what is playing now is what the person is looking at the popup to change.
  const semitones = clampKey(report?.semitones ?? input.key);
  const mix = normaliseMix(report?.mix ?? DEFAULT_MIX);
  const diagnostics = diagnosticsOf(report, input.pipeline ?? null, semitones, mix);
  const quiet = {
    pageKind: pageKindOf(input),
    siteGranted: input.siteGranted === true,
    progress: null,
    advice: null,
    badge: null,
    originalTrack: report?.mode === 'original',
    semitones,
    keyLabel: keyLabel(semitones),
    diagnostics,
  };

  if (report === null || report.status === 'idle') {
    return {
      ...quiet,
      state: 'idle',
      headline: 'Not running',
      detail:
        pageKindOf(input) === 'off'
          ? SITE_OFF_NOTE
          : 'Reads this video\u2019s audio, takes the vocal out, and lets you switch it on and off.',
      advice: null,
      ...(pageKindOf(input) === 'off'
        ? { action: 'site' as const, actionLabel: 'Show Kara on this site' }
        : { action: 'start' as const, actionLabel: 'Start karaoke' }),
    };
  }

  if (report.status === 'preparing') {
    return {
      ...quiet,
      state: 'preparing',
      headline: 'Getting ready',
      badge: 'Preparing',
      progress: report.prepare?.fraction ?? 0,
      detail: prepareDetail(report),
      advice: null,
      action: 'stop',
      actionLabel: 'Stop',
    };
  }

  if (report.status === 'paused') {
    return {
      ...quiet,
      state: 'paused',
      headline: 'Paused',
      badge: 'Live',
      detail: null,
      advice: null,
      action: 'stop',
      actionLabel: 'Stop',
    };
  }

  if (report.status === 'ready') {
    return {
      ...quiet,
      state: 'ready',
      headline: 'Ready',
      badge: 'Live',
      detail:
        report.mode === 'instrumental'
          ? vocalNote(mix)
          : 'The original track is playing, vocal and all. Switch it off to sing along.',
      advice: null,
      action: 'stop',
      actionLabel: 'Stop',
    };
  }

  if (report.status === 'unsupported') {
    return {
      ...quiet,
      state: 'unsupported',
      headline: 'Kara cannot run on this machine',
      badge: 'Not available',
      detail: report.reason,
      advice: UNSUPPORTED_ADVICE,
      action: 'stop',
      actionLabel: 'Stop',
    };
  }

  return {
    ...quiet,
    state: 'error',
    headline: 'It went wrong',
    badge: 'Stopped',
    // Same translation as the panel: a plain sentence here, the raw text in
    // diagnostics, and a next step under both.
    detail: report.reason === null ? null : plainReason(report.reason),
    advice: RETRY_ADVICE,
    action: 'stop',
    actionLabel: 'Try again',
  };
}
