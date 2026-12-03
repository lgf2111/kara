/**
 * Kara Studio: a song from the person's own folder, separated here.
 *
 * The extension already does this for a video tab, so the studio does not
 * reimplement the pipeline — it hands the same engine a blob URL instead of a
 * stream the page reported, and the engine reads, decodes and separates the
 * file exactly as it would a video tab. Nor does it reimplement the desk:
 * the panel that floats over the video is mounted here unchanged, so the four
 * dials, the rail, the key and the save button are the same component, and
 * there is no second mixer to keep in step with the first.
 *
 * What a file needs and a video does not is a clock and a picture: a tab has
 * `video.currentTime` to follow and a screen to look at, a file has neither.
 * That is the whole of what this page adds.
 *
 * Two places run this page: the extension's own tab and kara.leeguanfeng.com.
 * They differ in where the model and the worklets are, how a finished file is
 * saved, and whether the model has to be fetched at all — which is what
 * `StudioConfig` says, and the only thing either entry has to supply.
 */

import type { ThemeChoice } from '@kara/ui/theme-mode';

import type { DuetGuideNote } from '../audio/duet-client.ts';
import type { DuetConfig, DuetMix, DuetStatus } from '../audio/duet.ts';
import { clampKey, KEY_DEFAULT } from '../audio/key.ts';
import { TEMPO_STUDIO_MAX, TEMPO_STUDIO_MIN } from '../audio/tempo.ts';
import { mixGains, normaliseMix, type StemMix } from '../audio/stems.ts';
import { mountPanel, type Panel } from '../content/panel.ts';
import { panelView } from '../content/panel-view.ts';
import { startEngine, type Engine, type EngineOptions } from '../offscreen/engine.ts';
import type { StatusReport } from '../protocol.ts';
import { DARK_VALUES } from '../ui/tokens.ts';
import './studio.css';

/** How far along getting the model onto this device is. */
export interface ModelProgress {
  readonly doneBytes: number;
  /** Null when the server did not say. */
  readonly totalBytes: number | null;
  /** True when the model was already on this device and nothing is fetched. */
  readonly fromCache: boolean;
}

/** What a model loader may say while it works. */
export interface ModelUi {
  progress(update: ModelProgress): void;
  /** A line about this browser that the person should read, or null to clear it. */
  notice(text: string | null): void;
}

export interface StudioConfig {
  /** Absolute, because these are fetched from the separation worker too. */
  readonly weightsBase: string;
  readonly runtimePath: string;
  readonly playbackWorkletUrl: string;
  readonly pitchWorkletUrl: string;
  readonly download: EngineOptions['download'];
  /** Where the separation worker and the stem cache come from, when not the extension's. */
  readonly engine?: Pick<EngineOptions, 'createSeparator' | 'cache' | 'prepareCache'>;
  /**
   * Gets the model onto this device before a song is separated, saying how it
   * is going. The extension ships its model inside the package, so it has no
   * such step; a website has to fetch it and keep it.
   */
  readonly prepareModel?: (ui: ModelUi) => Promise<void>;
  /**
   * The id a file's stems are saved under. The extension's tab names a file
   * by its size and name; a page with a list of songs names it by its content,
   * so the same song finds its stems whatever it is called.
   */
  readonly songId?: (file: File) => Promise<string>;
  /** A list of songs kept on this device, when the page has one. */
  readonly library?: StudioLibrary;
}

/** What the studio tells a list of saved songs, and asks it. */
export interface StudioLibrary {
  /** True when this song opens without separating, so the model can wait. */
  has(songId: string): Promise<boolean>;
  /** A song's stems were just saved, or were found already saved. */
  saved(song: { readonly songId: string; readonly fileName: string; readonly peaks: Float32Array | null }): void;
  /** A saved song could not be read back, so the list should look again. */
  lost(songId: string): void;
}

/** A song already on this device, opened without its file. */
export interface SavedSong {
  readonly songId: string;
  readonly title: string;
  readonly fileName: string;
  readonly seconds: number;
  readonly peaks: Float32Array | null;
}

/** The song on screen, once it can be played. */
export interface ReadySong {
  readonly songId: string;
  readonly title: string;
}

/** What a page can do with a running studio. */
export interface StudioHandle {
  openSaved(song: SavedSong): Promise<void>;
  /** Seconds into the song. */
  position(): number;
  playing(): boolean;
  /** Plays or pauses, the same as the play button. */
  setPlaying(playing: boolean): void;
  /** Moves the playhead, the same as a click on the waveform. */
  seek(seconds: number): void;
  /** A copy of the separated vocal, mono, and its rate; null until it is whole. */
  vocals(): { readonly samples: Float32Array; readonly sampleRate: number } | null;
  /**
   * Scales the vocals stem, 0 to 1, on top of the Vocals knob and mute, with
   * the mixer's own short ramp. A page that follows a duet lowers it while
   * the other singer is alone; 1 leaves the stem as the person set it.
   */
  setVocalsGate(gate: number): void;
  /**
   * How fast the song plays, 0.5 to 1.5: the engine reads the stems at that
   * rate and keeps the key, the same as a video played slower. Practice uses it.
   */
  setRate(rate: number): void;
  /** The key setting, in semitones from the song's own. */
  key(): number;
  /**
   * Hears about the song on screen: the song once it is ready to play, and
   * null when it goes (another song is opening, or this one failed).
   */
  onSong(listener: (song: ReadySong | null) => void): () => void;
  /**
   * Splits the vocal into the score's two parts with the local helper; the
   * two voices then replace the vocals stem until `clearDuet`.
   */
  startDuet(config: DuetConfig, guide: readonly DuetGuideNote[]): void;
  setDuetMix(mix: DuetMix): void;
  clearDuet(): void;
  /** Hears every duet status of the song on screen; undefined before one. */
  onDuet(listener: (duet: DuetStatus | undefined) => void): () => void;
}

let config: StudioConfig | null = null;

/**
 * The waveform's colours. A canvas cannot read CSS variables, and the song is
 * drawn on a Graphite well (`.wave-well.dark`) on both pages, light or dark.
 */
const WAVE_COLOURS = {
  played: DARK_VALUES['--primary'],
  idle: DARK_VALUES['--input'],
  line: DARK_VALUES['--border'],
  head: DARK_VALUES['--foreground'],
  text: DARK_VALUES['--muted-foreground'],
} as const;

const STAGE_WORDS: Readonly<Record<string, string>> = {
  download: 'Reading the file…',
  decode: 'Decoding the audio…',
  load: 'Loading the separation model…',
  separate: 'Removing the vocal…',
  cache: 'Saving the separated audio…',
};

const $ = <T extends HTMLElement>(selector: string): T => {
  const found = document.querySelector<T>(selector);
  if (found === null) {
    throw new Error(`the studio has no ${selector}`);
  }
  return found;
};

const drop = $<HTMLDivElement>('#drop');
const fileInput = $<HTMLInputElement>('#file');
const choose = $<HTMLButtonElement>('#choose');
const working = $<HTMLDivElement>('#working');
const fileName = $<HTMLElement>('#fileName');
const songName = $<HTMLElement>('#songName');
const bar = $<HTMLDivElement>('#bar');
const barFill = $<HTMLSpanElement>('#barFill');
const workingStatus = $<HTMLParagraphElement>('#workingStatus');
const mixer = $<HTMLDivElement>('#mixer');
const panelSlot = $<HTMLDivElement>('#panelSlot');
const play = $<HTMLButtonElement>('#play');
const elapsed = $<HTMLElement>('#elapsed');
const total = $<HTMLElement>('#total');
const keyWords = $<HTMLElement>('#keyWords');
const wave = $<HTMLCanvasElement>('#wave');
const status = $<HTMLParagraphElement>('#status');
/** Only the website's page has this: a line about the browser, not the song. */
const notice = document.querySelector<HTMLElement>('#notice');

let engine: Engine | null = null;
let panel: Panel | null = null;
let report: StatusReport | null = null;
let semitones = KEY_DEFAULT;
let mix: StemMix = normaliseMix(undefined);
/** A multiple of the vocals stem's level, set by a page that follows a duet. */
let vocalsGate = 1;
let fileUrl: string | null = null;
let peaks: Float32Array | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
let painter: number | null = null;
/** Whether this file has been handed its first media report yet. */
let announced = false;
/** Whether the list has been told about this song's saved stems yet. */
let told = false;
/** The decode for the waveform, so the list is given the picture once it exists. */
let measuring: Promise<void> = Promise.resolve();
/**
 * Which song is on screen. A decode for the waveform outlives a quick switch
 * to another song, and must not draw itself over the new one.
 */
let generation = 0;

/** Who wants to know which song is on screen, and the song they were last told. */
const songListeners = new Set<(song: ReadySong | null) => void>();
let readySong: ReadySong | null = null;
const duetListeners = new Set<(duet: DuetStatus | undefined) => void>();

function tellSong(song: ReadySong | null): void {
  if (song === null && readySong === null) {
    return;
  }
  readySong = song;
  for (const listener of songListeners) {
    listener(song);
  }
}

/**
 * The studio's own clock.
 *
 * The engine has no idea what playing means: it is told where the song is and
 * goes there. A video tab reads that from `video.currentTime`; here it is this
 * counter, and every adjustment rides on top of it, so what moves while the
 * dials move is the same audio the file will be made of.
 */
const transport = { playing: false, position: 0, duration: 0, startedAt: 0, rate: 1 };
let tickStart = 0;

const mmss = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, '0')}`;
};

function say(text: string, kind: 'idle' | 'error' = 'idle'): void {
  status.textContent = text;
  status.dataset['kind'] = kind;
}

function setProgress(fraction: number, stage: string): void {
  const percent = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  bar.setAttribute('aria-valuenow', String(percent));
  barFill.style.width = `${String(percent)}%`;
  workingStatus.textContent = `${STAGE_WORDS[stage] ?? 'Working…'} ${String(percent)}%`;
}

const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`;

/** The model's own stage: real bytes, with its size said out loud. */
function setModelProgress(update: ModelProgress): void {
  if (update.fromCache) {
    bar.setAttribute('aria-valuenow', '100');
    barFill.style.width = '100%';
    workingStatus.textContent = 'Loading the separation model from this device…';
    return;
  }
  const total = update.totalBytes;
  const percent = total === null || total === 0 ? 0 : Math.round((update.doneBytes / total) * 100);
  bar.setAttribute('aria-valuenow', String(percent));
  barFill.style.width = `${String(percent)}%`;
  workingStatus.textContent =
    total === null
      ? `Downloading the separation model, once: ${megabytes(update.doneBytes)}. It is kept on this device.`
      : `Downloading the separation model, once: ${megabytes(update.doneBytes)} of ${megabytes(total)}. It is kept on this device.`;
}

const modelUi: ModelUi = {
  progress: setModelProgress,
  notice: (text) => {
    if (notice === null) {
      return;
    }
    notice.textContent = text ?? '';
    notice.hidden = text === null;
  },
};

/**
 * The panel, told what to show.
 *
 * A file is ready the moment the mixer is on screen, and its one button is the
 * transport: the panel's own state machine is about a tab, and none of it
 * applies here, so the view is the tab's view with those two things said.
 */
function drawPanel(): void {
  if (panel === null || report === null) {
    return;
  }
  panel.update({
    ...panelView({ report, showAdvanced: false }),
    state: 'ready',
    controls: true,
    label: transport.playing ? 'Pause' : 'Play',
    // The guide in or out is what its mode switch means over a video; here it
    // is the same switch on the same stem.
    mode: mix.muted.vocals ? 'instrumental' : 'original',
    tempo: transport.rate,
  });
}

/** The key as the card says it: the shift spelled out, not just signed. */
function drawKey(): void {
  const shift = Math.abs(semitones);
  keyWords.textContent =
    semitones === 0
      ? 'Original key'
      : `${semitones > 0 ? '+' : '\u2212'}${String(shift)} ${shift === 1 ? 'semitone' : 'semitones'}`;
}

/** The desk as the engine gets it: the vocals level scaled by the page's gate. */
const gatedMix = (): StemMix =>
  vocalsGate === 1 ? mix : { ...mix, levels: { ...mix.levels, vocals: mix.levels.vocals * vocalsGate } };

/** One place where the desk changes, so the engine and the drawing agree. */
function applyMix(next: StemMix): void {
  mix = normaliseMix(next);
  // Draw first: the dial answers the finger, not the engine.
  drawPanel();
  engine?.setMix(gatedMix());
}

/** Plays at `rate` with the key kept; the clock restarts from where it is. */
function setRate(rate: number): void {
  const next = Math.min(TEMPO_STUDIO_MAX, Math.max(TEMPO_STUDIO_MIN, Number.isFinite(rate) ? rate : 1));
  if (next === transport.rate) {
    return;
  }
  if (transport.playing) {
    const elapsed = ((performance.now() - transport.startedAt) / 1000) * transport.rate;
    transport.position = Math.min(transport.duration, tickStart + elapsed);
    tickStart = transport.position;
    transport.startedAt = performance.now();
  }
  transport.rate = next;
  tellMedia();
  drawPanel();
}

/**
 * The page's light/dark class, which theme-init.js and the site's toggle set
 * from localStorage. No class means the person has not chosen, and the panel
 * follows the system the same way the page does.
 */
function pageTheme(): ThemeChoice | null {
  const classes = document.documentElement.classList;
  return classes.contains('light') ? 'light' : classes.contains('dark') ? 'dark' : null;
}

function mountStudioPanel(): void {
  panel = mountPanel(
    panelSlot,
    {
      onToggle: () => {
        if (transport.playing) {
          pause();
        } else {
          playMix();
        }
      },
      onMode: (mode) => {
        applyMix({ ...mix, muted: { ...mix.muted, vocals: mode === 'instrumental' } });
      },
      onMix: (next) => {
        applyMix(next);
      },
      onKey: (next) => {
        semitones = clampKey(next);
        drawKey();
        engine?.setKey(semitones);
      },
      onDownload: () => {
        engine?.exportBacking(transport.rate).catch(() => undefined);
      },
      onDownloadStems: () => {
        engine?.exportStems(transport.rate).catch(() => undefined);
      },
      onTempo: setRate,
      onDuetStart: () => undefined,
      onDuetMix: () => undefined,
      onDuetSwap: () => undefined,
      onDuetAnchor: () => undefined,
      onDuetClear: () => undefined,
      onPracticeStart: () => undefined,
      onPracticeStop: () => undefined,
      onMicFx: () => undefined,
      onRecordStart: () => undefined,
      onRecordStop: () => undefined,
    },
    // A page, not a picture: the desk may use the width it is given.
    { variant: 'wide', theme: pageTheme() },
  );
  // The mixer wears the page's theme, so a press of the page's toggle repaints
  // it with the rest of the page.
  new MutationObserver(() => {
    panel?.setTheme(pageTheme());
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  // Not a box of its own: the wide panel's rack, key and buttons are cells of
  // the studio's grid, so the card is the only frame there is.
  panel.host.style.display = 'contents';
  drawPanel();
}

/**
 * The song as a picture: bars for what it sounds like around a centre line,
 * the played part in the primary colour, and a playhead with a handle where listening is.
 *
 * Drawn from peaks measured once when the file opened, so the drawing cost is
 * a loop over pixels rather than a pass over the audio. Each bar is the loudest
 * of the peaks that fall under it, and the heights are scaled to the loudest
 * bar, so a quiet recording still fills its well and a steady one is a row of
 * separate bars rather than a block.
 */
function drawWave(): void {
  const ratio = window.devicePixelRatio > 1 ? 2 : 1;
  const width = wave.clientWidth;
  const height = wave.clientHeight;
  if (wave.width !== Math.round(width * ratio) || wave.height !== Math.round(height * ratio)) {
    wave.width = Math.round(width * ratio);
    wave.height = Math.round(height * ratio);
  }
  const context = wave.getContext('2d');
  if (context === null) {
    return;
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  const progress =
    transport.duration > 0 ? Math.min(1, transport.position / transport.duration) : 0;
  const middle = height / 2;

  context.fillStyle = WAVE_COLOURS.line;
  context.fillRect(0, Math.round(middle) - 0.5, width, 1);

  if (peaks === null) {
    context.fillStyle = WAVE_COLOURS.text;
    context.font = '12px "Avenir Next", system-ui, sans-serif';
    context.textBaseline = 'middle';
    context.fillText('The song will be drawn here once it is read.', 16, middle - 16);
    return;
  }

  // Two pixels of bar and two of air, so every bar is its own thing.
  const bar = 2;
  const pitch = 4;
  const bars = Math.max(1, Math.min(peaks.length, Math.floor(width / pitch)));
  let loudest = 0;
  for (const peak of peaks) {
    loudest = Math.max(loudest, peak);
  }
  const scale = loudest > 0 ? 1 / loudest : 0;
  const reach = middle - 16;
  const gap = (width - bars * pitch + (pitch - bar)) / 2;
  for (let index = 0; index < bars; index += 1) {
    const from = Math.floor((index / bars) * peaks.length);
    const to = Math.max(from + 1, Math.floor(((index + 1) / bars) * peaks.length));
    let peak = 0;
    for (let at = from; at < to; at += 1) {
      peak = Math.max(peak, peaks[at] ?? 0);
    }
    // A square-root lift: real music spends most of its time well below the
    // peak, and a linear drawing of it is a flat block.
    const half = Math.max(1, Math.pow(peak * scale, 0.7) * reach);
    const x = gap + index * pitch;
    context.globalAlpha = x + bar / 2 <= progress * width ? 1 : 0.55;
    context.fillStyle = x + bar / 2 <= progress * width ? WAVE_COLOURS.played : WAVE_COLOURS.idle;
    context.beginPath();
    context.roundRect(x, middle - half, bar, half * 2, bar / 2);
    context.fill();
  }
  context.globalAlpha = 1;

  // The line and its handle live inside the well's rounded rect: six pixels
  // clear of its top and bottom, and eight of its sides, which is its radius.
  const inset = 6;
  const head = Math.min(width - 8, Math.max(8, Math.round(progress * width)));
  context.fillStyle = WAVE_COLOURS.head;
  context.fillRect(head - 1, inset, 2, height - inset * 2);
  context.beginPath();
  context.arc(head, inset + 5, 5, 0, Math.PI * 2);
  context.fill();
}

function drawTransport(): void {
  play.dataset['playing'] = String(transport.playing);
  play.setAttribute('aria-label', transport.playing ? 'Pause the mix' : 'Play the mix');
  elapsed.textContent = mmss(transport.position);
  total.textContent = mmss(transport.duration);
  drawWave();
  drawPanel();
}

/** Where the song is, as the engine's own vocabulary: a media report. */
function tellMedia(): void {
  engine?.media({
    wallMs: performance.timeOrigin + performance.now(),
    mediaSeconds: transport.position,
    playing: transport.playing,
    rate: transport.rate,
    inAd: false,
  });
}

function tick(): void {
  if (!transport.playing) {
    return;
  }
  const elapsed = ((performance.now() - transport.startedAt) / 1000) * transport.rate;
  const next = Math.min(transport.duration, tickStart + elapsed);
  transport.position = next;
  if (next >= transport.duration) {
    pause();
    return;
  }
  tellMedia();
  drawTransport();
}

function startTicking(): void {
  tickStart = transport.position;
  transport.startedAt = performance.now();
  if (ticker === null) {
    ticker = setInterval(tick, 100);
  }
  if (painter === null) {
    const paint = (): void => {
      drawTransport();
      painter = transport.playing ? requestAnimationFrame(paint) : null;
    };
    painter = requestAnimationFrame(paint);
  }
}

function stopTicking(): void {
  if (ticker !== null) {
    clearInterval(ticker);
    ticker = null;
  }
  if (painter !== null) {
    cancelAnimationFrame(painter);
    painter = null;
  }
}

function playMix(): void {
  if (engine === null || transport.duration === 0) {
    return;
  }
  if (transport.position >= transport.duration - 0.05) {
    transport.position = 0;
  }
  transport.playing = true;
  startTicking();
  tellMedia();
  drawTransport();
}

function pause(): void {
  if (!transport.playing) {
    return;
  }
  const elapsed = ((performance.now() - transport.startedAt) / 1000) * transport.rate;
  transport.position = Math.min(transport.duration, tickStart + elapsed);
  transport.playing = false;
  stopTicking();
  tellMedia();
  drawTransport();
}

function seek(seconds: number): void {
  transport.position = Math.max(0, Math.min(transport.duration, seconds));
  if (transport.playing) {
    startTicking();
  }
  tellMedia();
  drawTransport();
}

/**
 * Decode the file once for its picture, while the separation runs.
 *
 * The engine decodes for its own purposes and keeps that buffer to itself, so
 * this is a second decode of the same bytes: a few seconds of work beside a
 * separation that takes longer, and it is what makes the waveform the song
 * rather than a decoration.
 */
async function measure(file: File): Promise<void> {
  const mine = generation;
  try {
    const context = new AudioContext();
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    if (mine !== generation) {
      await context.close();
      return;
    }
    transport.duration = decoded.duration;
    const buckets = 1400;
    const perBucket = Math.max(1, Math.floor(decoded.length / buckets));
    const left = decoded.getChannelData(0);
    const right = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : left;
    const measured = new Float32Array(buckets);
    for (let bucket = 0; bucket < buckets; bucket += 1) {
      const from = bucket * perBucket;
      const to = Math.min(decoded.length, from + perBucket);
      let peak = 0;
      for (let frame = from; frame < to; frame += 1) {
        peak = Math.max(peak, Math.abs(left[frame] ?? 0), Math.abs(right[frame] ?? 0));
      }
      measured[bucket] = peak;
    }
    await context.close();
    if (mine !== generation) {
      return;
    }
    peaks = measured;
    drawTransport();
  } catch {
    // No picture is not a reason to refuse the song: the dials and the file
    // still work, and the canvas says so in words.
    if (mine !== generation) {
      return;
    }
    peaks = null;
    drawTransport();
  }
}

async function stop(): Promise<void> {
  const running = engine;
  engine = null;
  if (running !== null) {
    await running.stop().catch(() => undefined);
  }
  if (fileUrl !== null) {
    URL.revokeObjectURL(fileUrl);
    fileUrl = null;
  }
}

/** Where a song comes from: a file just picked, or the list of saved songs. */
interface Source {
  readonly fileName: string;
  readonly title: string;
  readonly songId: string;
  readonly url: string;
  readonly mimeType: string;
  readonly saved: boolean;
}

/** The working card, emptied for a new song. */
function resetForSong(name: string): void {
  fileName.textContent = name;
  songName.textContent = name;
  drop.hidden = true;
  mixer.hidden = true;
  working.hidden = false;
  say('');
  setProgress(0, 'download');

  generation += 1;
  tellSong(null);
  announced = false;
  told = false;
  report = null;
  peaks = null;
  transport.playing = false;
  transport.position = 0;
  transport.duration = 0;
  transport.rate = 1;
  stopTicking();
  drawTransport();
}

function failed(text: string): void {
  tellSong(null);
  working.hidden = true;
  mixer.hidden = true;
  drop.hidden = false;
  say(text, 'error');
}

/**
 * The size and the name: the extension tab's id for a file, kept as it was
 * so its existing saved songs still match.
 */
const nameAndSizeId = (file: File): Promise<string> =>
  Promise.resolve(`file-${String(file.size)}-${file.name}`.slice(0, 60));

async function openFile(file: File): Promise<void> {
  await stop();
  resetForSong(file.name);
  measuring = measure(file);

  fileUrl = URL.createObjectURL(file);
  try {
    const studio = config;
    if (studio === null) {
      throw new Error('the studio was not started');
    }
    // A stable id for this exact file, so a second run of the same song finds
    // its own separated audio in the cache instead of separating it again.
    const songId = await (studio.songId ?? nameAndSizeId)(file);
    await begin(studio, {
      fileName: file.name,
      // The name the file arrives with, without its extension.
      title: file.name.replace(/\.[^.]+$/, ''),
      songId,
      url: fileUrl,
      mimeType: file.type === '' ? 'audio/mpeg' : file.type,
      saved: false,
    });
  } catch (cause) {
    failed(cause instanceof Error ? cause.message : 'The file could not be opened.');
  }
}

/**
 * A song from the list: its stems are on this device, so there is no file to
 * read and nothing to separate. The engine is handed an empty file, which it
 * only reads if the saved stems turn out to be unreadable, and then it fails
 * at once instead of separating silence.
 */
async function openSaved(song: SavedSong): Promise<void> {
  await stop();
  resetForSong(song.fileName);
  workingStatus.textContent = 'Opening it from this device…';
  peaks = song.peaks;
  transport.duration = song.seconds;
  measuring = Promise.resolve();
  drawTransport();
  fileUrl = URL.createObjectURL(new Blob([], { type: 'audio/wav' }));
  try {
    const studio = config;
    if (studio === null) {
      throw new Error('the studio was not started');
    }
    await begin(studio, {
      fileName: song.fileName,
      title: song.title,
      songId: song.songId,
      url: fileUrl,
      mimeType: 'audio/wav',
      saved: true,
    });
  } catch (cause) {
    failed(cause instanceof Error ? cause.message : 'The song could not be opened.');
  }
}

/** Tells the list once that this song's stems are kept, with its picture. */
function tellLibrary(studio: StudioConfig, source: Source): void {
  const library = studio.library;
  if (library === undefined || told) {
    return;
  }
  told = true;
  void measuring.then(() => {
    library.saved({ songId: source.songId, fileName: source.fileName, peaks });
  });
}

async function begin(studio: StudioConfig, source: Source): Promise<void> {
  // A song already saved needs no model: nothing will be separated. Otherwise
  // the model comes first, because a model that has to be fetched is the
  // longest wait there is and the person should know what they are waiting for.
  const saved = source.saved || ((await studio.library?.has(source.songId)) ?? false);
  if (!saved) {
    await studio.prepareModel?.(modelUi);
    setProgress(0, 'download');
  }
  engine = await startEngine({
    stream: { videoId: source.songId, url: source.url, mimeType: source.mimeType },
    title: source.title,
    weightsBase: studio.weightsBase,
    runtimePath: studio.runtimePath,
    playbackWorkletUrl: studio.playbackWorkletUrl,
    pitchWorkletUrl: studio.pitchWorkletUrl,
    download: studio.download,
    ...studio.engine,
    onStatus: (next) => {
      report = next;
      for (const listener of duetListeners) {
        listener(next.duet);
      }
      if (next.prepare !== null) {
        setProgress(next.prepare.fraction, next.prepare.stage);
      }
      const cache = next.cache?.state;
      if (cache === 'ready' || cache === 'hit') {
        tellLibrary(studio, source);
      }
      if (next.status === 'ready') {
        working.hidden = true;
        mixer.hidden = false;
        say(
          cache === 'hit'
            ? `${source.fileName} opened from this device. Press play, set the key, then download.`
            : `${source.fileName} is ready. Press play, set the key, then download.`,
        );
        // Once, not on every report: each of these calls comes back as a
        // status, and answering a status with a command is how a page runs
        // out of stack.
        if (!announced) {
          announced = true;
          // The stems are the sound here: there is no video to listen to.
          engine?.setMode('instrumental');
          tellMedia();
          tellSong({ songId: source.songId, title: source.title });
        }
        drawTransport();
      }
      if (next.status === 'error') {
        if (source.saved) {
          studio.library?.lost(source.songId);
          failed('This song could not be read back from this device. Drop the file again to separate it.');
        } else {
          failed(next.reason ?? 'The file could not be separated.');
        }
      }
    },
    onMetrics: () => undefined,
    onExport: (result) => {
      panel?.flash(result.ok ? `Saved ${result.reason}` : `No file: ${result.reason}`);
    },
  });
  engine.setMix(gatedMix());
  engine.setKey(semitones);
  engine.setMode('instrumental');
}

choose.addEventListener('click', () => {
  fileInput.click();
});
fileInput.addEventListener('change', () => {
  const picked = fileInput.files?.[0];
  if (picked !== undefined) {
    void openFile(picked);
  }
  fileInput.value = '';
});
for (const event of ['dragenter', 'dragover'] as const) {
  drop.addEventListener(event, (dragged) => {
    dragged.preventDefault();
    drop.dataset['over'] = 'true';
  });
}
for (const event of ['dragleave', 'drop'] as const) {
  drop.addEventListener(event, (dragged) => {
    dragged.preventDefault();
    drop.dataset['over'] = 'false';
  });
}
drop.addEventListener('drop', (dragged) => {
  const picked = dragged.dataTransfer?.files[0];
  if (picked !== undefined) {
    void openFile(picked);
  }
});

play.addEventListener('click', () => {
  if (transport.playing) {
    pause();
  } else {
    playMix();
  }
});

const seekFromEvent = (event: PointerEvent): void => {
  const box = wave.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
  seek(ratio * transport.duration);
};
wave.addEventListener('pointerdown', (event) => {
  wave.setPointerCapture(event.pointerId);
  wave.dataset['scrubbing'] = 'true';
  seekFromEvent(event);
});
wave.addEventListener('pointermove', (event) => {
  if (wave.dataset['scrubbing'] === 'true') {
    seekFromEvent(event);
  }
});
wave.addEventListener('pointerup', () => {
  wave.dataset['scrubbing'] = 'false';
});
window.addEventListener('resize', drawWave);

/** Runs the page. Called once by whichever entry loaded it. */
export function startStudio(settings: StudioConfig): StudioHandle {
  config = settings;
  drawTransport();
  drawKey();
  mountStudioPanel();

  /**
   * What a test (and only a test) reads: where the clock is and whether the
   * picture exists. Kept to the numbers a run can assert on, because a debug
   * surface that can start things is a second product.
   */
  (globalThis as unknown as { __karaStudio: unknown }).__karaStudio = {
    // The same calls the panel's handlers make. The panel is a closed shadow
    // root — deliberately, so a page cannot reach into it — which leaves its
    // buttons untouchable from a test driver, so the actions they perform are
    // exposed here instead.
    setKey: (next: number) => {
      semitones = clampKey(next);
      drawKey();
      engine?.setKey(semitones);
    },
    download: () => engine?.exportBacking(transport.rate),
    state: () => ({
      // What the vocals stem is sent: the knob, the mute and the page's gate.
      vocalsGain: mixGains(gatedMix())[3] ?? 0,
      vocalsLevel: gatedMix().levels.vocals,
      vocalsGate,
      playing: transport.playing,
      rate: transport.rate,
      position: transport.position,
      duration: transport.duration,
      peaks: peaks !== null,
      canvasWidth: wave.width,
      // What the stem cache did for this song: 'hit' means nothing was separated.
      cache: report?.cache?.state ?? null,
      // Counts songs opened, so a run can tell this song's state from the last one's.
      song: generation,
    }),
  };

  return {
    openSaved,
    position: () => {
      if (!transport.playing) {
        return transport.position;
      }
      // Between ticks, read the clock itself rather than the last tick.
      const elapsed = ((performance.now() - transport.startedAt) / 1000) * transport.rate;
      return Math.min(transport.duration, tickStart + elapsed);
    },
    playing: () => transport.playing,
    setPlaying: (playing) => {
      if (playing) {
        playMix();
      } else {
        pause();
      }
    },
    seek,
    setVocalsGate: (gate) => {
      const next = Math.min(1, Math.max(0, Number.isFinite(gate) ? gate : 1));
      if (next !== vocalsGate) {
        vocalsGate = next;
        engine?.setMix(gatedMix());
      }
    },
    setRate,
    key: () => semitones,
    vocals: () => {
      const samples = engine?.vocals() ?? null;
      return samples === null || engine === null ? null : { samples, sampleRate: engine.sampleRate };
    },
    onSong: (listener) => {
      songListeners.add(listener);
      listener(readySong);
      return () => {
        songListeners.delete(listener);
      };
    },
    startDuet: (duetConfig, guide) => {
      engine?.setDuetConfig(duetConfig);
      engine?.startDuet(guide);
    },
    setDuetMix: (mix) => engine?.setDuetMix(mix),
    clearDuet: () => engine?.clearDuet(),
    onDuet: (listener) => {
      duetListeners.add(listener);
      listener(report?.duet);
      return () => {
        duetListeners.delete(listener);
      };
    },
  };
}
