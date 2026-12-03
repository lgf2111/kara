import { ICONS, type IconName } from '@kara/ui/icons';
import {
  badgeVariants,
  buttonVariants,
  panelToggleVariants,
  progressClasses,
  sliderClasses,
  switchClasses,
} from '@kara/ui/panel-recipes';
import type { ThemeChoice } from '@kara/ui/theme-mode';

import { KEY_DEFAULT, keyLabel, nudgeKey } from '../audio/key.ts';
import { TEMPO_STUDIO_MAX, TEMPO_STUDIO_MIN } from '../audio/tempo.ts';
import {
  DEFAULT_MIC_FX,
  MONITOR_WARNING,
  normaliseMicFx,
  type MicFx,
} from '../audio/mic-fx.ts';
import { progressPercent } from '../audio/progress.ts';
import { STABLE } from '../features.ts';
import { grantHost } from '../source.ts';
import panelTwCss from '../ui/panel.tw.css?inline';
import {
  DEFAULT_DUET_MIX,
  DUET_LABEL,
  duetPercent,
  withDuetLevel,
  withDuetMute,
  withDuetSolo,
  type DuetMix,
} from '../audio/duet.ts';
import {
  DEFAULT_LEVELS,
  DEFAULT_MIX,
  STEM_LABEL,
  STEMS,
  stemFromPercent,
  stemPercent,
  stemRowLabel,
  vocalMuteLabel,
  withMute,
  withSolo,
  withStem,
  type Stem,
  type StemMix,
} from '../audio/stems.ts';
import type { PlayMode } from '../protocol.ts';
import {
  guideRowHint,
  ORIGINAL_TRACK,
  ORIGINAL_TRACK_HINT,
  type PanelView,
} from './panel-view.ts';

/**
 * The control panel, inside the player and inside a closed root.
 *
 * The panel is a small console floating over somebody else's video: it says
 * what is happening now, and puts the next move where a thumb or a cursor
 * already is. The lead control is the "Play the original track" switch, the
 * four stems sit under it, and everything that is not needed mid-song lives
 * behind Advanced.
 *
 * **Over a video the levels are knobs.** Four in one row keep the whole desk
 * on screen without a fold. Each knob is a slider to a screen reader and the
 * keyboard (arrows, Page Up and Down, Home and End), turns with the wheel or
 * trackpad while the pointer is over it, and follows a vertical drag. The
 * wheel is kept from the page, which would scroll or change its volume. In
 * Studio, where there is room, the levels stay native range inputs. Mute and
 * solo sit under each knob, about 33 by 36 px, so a person in a dark room can
 * hit them.
 *
 * **The look is shadcn's recipes, the DOM is plain HTML.** The classes and the
 * token names are shared with the React surfaces; the elements are the ones a
 * content script can afford. No framework is parsed on every page it runs on.
 *
 * **Nothing says paused.** A pause is visible in the video; the panel keeps its
 * controls and the badge keeps saying Live instead of announcing a state the
 * person can already see.
 *
 * The closed root is still deliberate: nothing of the page's CSS reaches in,
 * and nothing of this reaches out. Icons are Lucide's own node data, rendered
 * as SVG so the repository holds no binaries.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Which disclosures were left open, remembered for this tab's session. */
const OPEN_DISCLOSURES = new Set<string>();

/** A per-panel suffix, so two mounted panels cannot share an element id. */
let panelSequence = 0;

/** The microphone desk's five sliders, in the order they are drawn. */
type MicSlider = 'level' | 'reverb' | 'echo' | 'tone' | 'compression';

const MIC_SLIDERS: readonly {
  readonly key: MicSlider;
  readonly label: string;
}[] = [
  { key: 'level', label: 'Level' },
  { key: 'reverb', label: 'Reverb' },
  { key: 'echo', label: 'Echo' },
  { key: 'tone', label: 'Tone' },
  { key: 'compression', label: 'Compress' },
];

/** The stem icons: the vocal is a microphone, the backing its instruments. */
const STEM_ICON: Readonly<Record<Stem, IconName>> = {
  vocals: 'mic',
  drums: 'drum',
  bass: 'guitar',
  other: 'waves',
};

const HINT = 'm-0 text-[12px] leading-[1.45] text-muted-foreground';
const VALUE = 'w-7 shrink-0 text-right text-[12.5px] tabular-nums text-muted-foreground';

export interface PanelHandlers {
  /** The primary button: start when off, stop when running, retry after error. */
  readonly onToggle: () => void;
  readonly onMode: (mode: PlayMode) => void;
  /** The whole desk, as slider positions plus mute and solo switches. */
  readonly onMix: (mix: StemMix) => void;
  /** The key the person has landed on, in whole semitones. */
  readonly onKey: (semitones: number) => void;
  /** Save the backing as a file, in the key and mix on screen. */
  readonly onDownload: () => void;
  /** Save every stem as its own file. Only a page that offers it passes this. */
  readonly onDownloadStems?: () => void;
  /** The playback speed, 1 being the song's own. Only a page that offers it passes this. */
  readonly onTempo?: (rate: number) => void;
  /** Start the opt-in second pass. */
  readonly onDuetStart: () => void;
  readonly onDuetMix: (mix: DuetMix) => void;
  readonly onDuetSwap: () => void;
  /** Mark the current video moment as one of the two voices. */
  readonly onDuetAnchor: (voice: 1 | 2) => void;
  readonly onDuetClear: () => void;
  /** Begin pitch practice: learn the melody, then listen to the microphone. */
  readonly onPracticeStart: () => void;
  /** Release the microphone and put the video back. */
  readonly onPracticeStop: () => void;
  /** The microphone desk as a whole; the monitor switch is part of it. */
  readonly onMicFx: (fx: MicFx) => void;
  readonly onRecordStart: () => void;
  readonly onRecordStop: () => void;
  /** A file the person chose, or dropped on the panel, for the file route. */
  readonly onFile?: (file: File) => void;
  /** Open the page that says how the audio gets in. */
  readonly onSettings?: () => void;
  /** After the helper failed: leave it and ask for a file instead. */
  readonly onUseFile?: () => void;
  /** Play the address the page's own video is playing, after an explicit click. */
  readonly onPageAudio?: () => void;
  /** Ask for access to the host the audio is on. */
  readonly onGrant?: (origin: string) => void;
}

export interface Panel {
  /** The element in the page, so the caller can tell if it was torn out. */
  readonly host: HTMLElement;
  update: (view: PanelView) => void;
  /** One line about something that just happened, such as an export. */
  flash: (message: string) => void;
  /** The person's light/dark choice changed; null follows the system. */
  setTheme: (choice: ThemeChoice | null) => void;
  destroy: () => void;
}

/** One collapsible section, and the pieces its caller arranges. */
interface Disclosure {
  readonly box: HTMLDivElement;
  readonly toggle: HTMLButtonElement;
  readonly body: HTMLDivElement;
  setOpen: (open: boolean) => void;
}

/** One stem's row, and the controls `update` and the reset reach through it. */
interface StemControl {
  readonly stem: Stem;
  readonly row: HTMLDivElement;
  /** The focusable level: a range input in Studio, a knob over a video. */
  readonly level: HTMLElement;
  /** What fades while the stem is off; never the "off" word itself. */
  readonly dim: Element;
  /** Draws a level on the control itself; `paintLevel` does the rest. */
  readonly draw: (percent: number) => void;
  readonly value: HTMLSpanElement;
  readonly mute: HTMLButtonElement;
  readonly solo: HTMLButtonElement;
  /** The level on screen, 0 to 100. */
  percent: number;
  /** True while a pointer is moving this level, so a report cannot fight it. */
  dragging: boolean;
  /** When the wheel or a key last moved it, for the same reason. */
  movedAt: number;
}

/** One voice's row, the duet twin of `StemControl`. */
interface DuetControl {
  readonly row: HTMLDivElement;
  readonly input: HTMLInputElement;
  readonly value: HTMLSpanElement;
  readonly mute: HTMLButtonElement;
  readonly solo: HTMLButtonElement;
}

/** The beta desk, built only in the edition that has it. */
interface BetaUi {
  readonly box: HTMLDivElement;
  update: (view: PanelView) => void;
}

function div(className: string): HTMLDivElement {
  const element = document.createElement('div');
  element.className = className;
  return element;
}

function span(className: string, text = ''): HTMLSpanElement {
  const element = document.createElement('span');
  element.className = className;
  element.textContent = text;
  return element;
}

function paragraph(className: string): HTMLParagraphElement {
  const element = document.createElement('p');
  element.className = className;
  return element;
}

function button(text: string, className: string): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.textContent = text;
  return element;
}

/** Join class names without pulling a Tailwind merger into the content script. */
function join(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === 'string' && part !== '').join(' ');
}

function icon(name: IconName, className = 'size-4'): SVGSVGElement {
  const root = document.createElementNS(SVG_NS, 'svg');
  root.setAttribute('viewBox', '0 0 24 24');
  root.setAttribute('fill', 'none');
  root.setAttribute('stroke', 'currentColor');
  root.setAttribute('stroke-width', '2');
  root.setAttribute('stroke-linecap', 'round');
  root.setAttribute('stroke-linejoin', 'round');
  root.setAttribute('aria-hidden', 'true');
  root.setAttribute('class', className);
  for (const [tag, attributes] of ICONS[name]) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [attribute, value] of Object.entries(attributes)) {
      node.setAttribute(attribute, String(value));
    }
    root.append(node);
  }
  return root;
}

/** The five rounded bars with a dot where the vocal bar would be. */
function brandMark(): SVGSVGElement {
  const root = document.createElementNS(SVG_NS, 'svg');
  root.setAttribute('viewBox', '0 0 32 32');
  root.setAttribute('fill', 'currentColor');
  root.setAttribute('aria-hidden', 'true');
  root.setAttribute('class', 'size-5 shrink-0 text-primary');
  for (const [x, y, width, height] of [
    [2, 10, 4, 12],
    [8, 4, 4, 24],
    [14, 14, 4, 4],
    [20, 8, 4, 16],
    [26, 12, 4, 8],
  ]) {
    const bar = document.createElementNS(SVG_NS, 'rect');
    bar.setAttribute('x', String(x));
    bar.setAttribute('y', String(y));
    bar.setAttribute('width', String(width));
    bar.setAttribute('height', String(height));
    bar.setAttribute('rx', '2');
    root.append(bar);
  }
  return root;
}

/**
 * How much room the panel has been given.
 *
 * `overlay` is the card that floats over a video's picture. `popup` is the
 * same card in the toolbar popup, in the popup's flow rather than over a
 * player. `wide` is the same panel in a page of its own, where it becomes
 * cells of the page's grid rather than a floating box.
 */
export type PanelVariant = 'overlay' | 'popup' | 'wide';

export function mountPanel(
  container: HTMLElement,
  handlers: PanelHandlers,
  options: {
    readonly variant?: PanelVariant;
    readonly theme?: ThemeChoice | null;
    /** The bars of what is heard now; given, a live visualizer sits above the stems. */
    readonly levels?: () => Promise<readonly number[] | null>;
  } = {},
): Panel {
  const panelId = ++panelSequence;
  const variant = options.variant ?? 'overlay';
  // The compact card, in the popup as much as over a video.
  const overlay = variant !== 'wide';
  // Only over a video does the card float and fit itself to the player.
  const floating = variant === 'overlay';
  const uid = (name: string): string => `kara-${name}-${String(panelId)}`;
  /** The last view drawn, for handlers that need the state they act on. */
  let lastView: PanelView | null = null;

  const host = document.createElement('div');
  // Inline, because inline beats any stylesheet the page has: clear of the
  // control bar at the bottom, and 288 px wide unless the player is narrower.
  if (floating) {
    host.style.position = 'absolute';
    host.style.left = '12px';
    host.style.bottom = '72px';
    host.style.zIndex = '60';
    host.style.width = '288px';
    host.style.maxWidth = 'calc(100% - 24px)';
  }
  host.style.opacity = '1';
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  host.style.transition = reduceMotion ? 'none' : 'opacity 160ms ease';
  // A closed root is the contract: the page cannot read or restyle this, and
  // this cannot leak styles into the page.
  const root = host.attachShadow({ mode: 'closed' }); // taste-skill-ignore: attachShadow is the DOM API
  // Tailwind is constructed as a sheet and adopted; the page's style-src and
  // its CSS cannot reach either the sheet or the closed root.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(panelTwCss);
  root.adoptedStyleSheets = [sheet];

  // The card's edge is the input border rather than the hairline: in Lilac a
  // white card over a white frame of video needs a line it can be told apart
  // by, and the hairline is 1.4:1 on white where the input border is 3.5:1.
  const panel = div(
    'panel box-border flex max-h-full w-full flex-col gap-2 overflow-hidden rounded-2xl border border-input bg-card p-3 text-[13.5px] leading-[1.45] text-card-foreground shadow-2xl',
  );
  panel.dataset['variant'] = overlay ? 'overlay' : 'wide';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Kara karaoke controls');

  // Graphite is the root's default, so only Lilac needs a class. It is set
  // here, before the host joins the page, so the first paint is already right;
  // with no choice saved the system scheme decides, and a change to it while
  // the panel is open repaints it.
  let theme = options.theme ?? null;
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  const paintTheme = (): void => {
    panel.classList.toggle('light', theme === 'light' || (theme === null && !systemDark.matches));
  };
  paintTheme();
  systemDark.addEventListener('change', paintTheme);

  /**
   * One disclosure whose open state is remembered for the session.
   *
   * A button is the whole keyboard story: Enter and Space click it, and
   * `aria-expanded` is what a screen reader reads. The chevron turns with it,
   * so the state is visible as well as announced.
   */
  const requestFit = { current: (): void => {} };
  const disclosure = (key: string, title: string, meta: string | null): Disclosure => {
    const box = div('flex flex-col gap-2');
    const toggle = button(
      '',
      'group flex h-8 w-full items-center gap-2 rounded-lg border border-border bg-background px-2.5 text-left text-[13px] font-medium text-foreground outline-none transition-[background-color,color,border-color,transform] hover:bg-accent hover:text-accent-foreground focus-visible:ring-3 focus-visible:ring-ring/55 active:translate-y-px',
    );
    const body = div('flex flex-col gap-2');
    body.id = uid(key);
    toggle.setAttribute('aria-controls', body.id);
    const label = span('truncate', title);
    const chevron = span('ml-auto flex size-4 shrink-0 items-center justify-center');
    chevron.append(icon('chevron', 'size-3.5 transition-transform duration-150'));
    toggle.append(label);
    if (meta !== null) {
      toggle.append(span('truncate text-[12.5px] text-muted-foreground', meta));
    }
    toggle.append(chevron);
    box.append(toggle, body);

    const setOpen = (open: boolean): void => {
      if (open) {
        OPEN_DISCLOSURES.add(key);
      } else {
        OPEN_DISCLOSURES.delete(key);
      }
      box.dataset['open'] = String(open);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.title = `${open ? 'Hide' : 'Show'} ${title.toLowerCase()}`;
      body.hidden = !open;
      chevron.classList.toggle('rotate-90', open);
      requestFit.current();
    };
    toggle.addEventListener('click', () => {
      setOpen(toggle.getAttribute('aria-expanded') !== 'true');
    });
    setOpen(OPEN_DISCLOSURES.has(key));
    return { box, toggle, body, setOpen };
  };

  const separator = (): HTMLDivElement => {
    const line = div('h-px w-full shrink-0 bg-border');
    line.classList.add('separator');
    line.setAttribute('role', 'separator');
    line.setAttribute('aria-orientation', 'horizontal');
    return line;
  };

  /* ------------------------------------------------------------------ header */

  const top = div('panel-header flex h-8 shrink-0 items-center gap-2');
  const brand = div('flex min-w-0 items-center gap-2');
  brand.append(brandMark(), span('text-[18px] font-bold leading-none tracking-[-0.02em] text-foreground', 'Kara'));

  const badge = span(badgeVariants({ variant: 'muted' }));
  const liveDot = span('size-1.5 shrink-0 rounded-full bg-success');
  liveDot.setAttribute('aria-hidden', 'true');
  const badgeText = span('', 'Live');
  badge.append(liveDot, badgeText);

  const stop = button('', join(buttonVariants({ variant: 'outline', size: 'sm' }), 'ml-auto'));
  stop.append(icon('square', 'size-3.5'), span('', 'Stop'));
  stop.setAttribute('aria-label', 'Stop');
  stop.title = 'Stop karaoke';

  // The popup has its own wordmark above the card, so the card's would be a second one.
  top.append(...(variant === 'popup' ? [] : [brand]), badge, stop);

  /* ------------------------------------------------------------- vocal switch */

  const vocalRow = button(
    '',
    'vocal-switch group flex h-11 w-full shrink-0 items-center gap-2 rounded-lg bg-accent px-3 py-1 text-left text-accent-foreground outline-none transition-colors hover:bg-accent/80 focus-visible:ring-3 focus-visible:ring-ring/55',
  );
  // On means the song as released, the video's own sound; off, the default
  // after Start, is singing along with the vocal taken out. The words and the
  // switch agree, so "on" never means "something removed".
  vocalRow.setAttribute('role', 'switch');
  vocalRow.setAttribute('aria-checked', 'false');
  vocalRow.setAttribute('aria-label', ORIGINAL_TRACK);
  const vocalHint = span('truncate text-[12px] leading-[1.2] text-muted-foreground', ORIGINAL_TRACK_HINT);
  vocalHint.id = uid('vocal-hint');
  vocalRow.setAttribute('aria-describedby', vocalHint.id);
  const vocalWords = div('flex min-w-0 flex-1 flex-col gap-0.5');
  vocalWords.append(span('text-[13.5px] font-medium leading-[1.2]', ORIGINAL_TRACK), vocalHint);
  const vocalTrack = span(join(switchClasses, 'pointer-events-none'), '');
  vocalTrack.append(document.createElement('span'));
  vocalRow.append(vocalWords, vocalTrack);

  const setVocalTrack = (checked: boolean): void => {
    if (checked) {
      vocalTrack.setAttribute('data-checked', '');
      vocalTrack.removeAttribute('data-unchecked');
    } else {
      vocalTrack.removeAttribute('data-checked');
      vocalTrack.setAttribute('data-unchecked', '');
    }
  };
  setVocalTrack(false);

  /* ------------------------------------------------------------------- stems */

  // Over a video the four stems are one row of knobs, so the whole desk is on
  // screen with nothing to unfold. The row reaches 8 px past the card's 12 px
  // edges, and a 4 px gutter keeps each column's M and S visibly its own:
  // about 66 px a column, so each toggle is about 33 by 36 px. In Studio there
  // is room for the long sliders, one row each.
  const stems = div(
    overlay ? 'stems -mx-2 grid shrink-0 grid-cols-4 gap-x-1' : 'stems flex flex-col gap-2',
  );
  const stemControls = new Map<Stem, StemControl>();

  /**
   * What the controls say, assembled into one mix.
   *
   * Read from the controls rather than kept in a variable: a report arriving
   * mid-drag must not put back a level the person has already moved past, and
   * the controls are the only thing that knows what the person has actually
   * asked for between reports. Mute and solo are read from `aria-pressed`
   * because that is also what the screen reader sees.
   */
  const mixFromControls = (): StemMix => {
    let mix = DEFAULT_MIX;
    for (const stem of STEMS) {
      const control = stemControls.get(stem);
      if (control === undefined) {
        continue;
      }
      mix = withStem(mix, stem, stemFromPercent(control.percent));
      mix = withMute(mix, stem, control.mute.getAttribute('aria-pressed') === 'true');
      mix = withSolo(mix, stem, control.solo.getAttribute('aria-pressed') === 'true');
    }
    return mix;
  };

  /**
   * Whether the vocal is out (the original track is not playing). It decides
   * what the vocal row is called and whether its mute means silence or just a
   * mix that is waiting.
   */
  let guideMode = true;

  const paintLevel = (control: StemControl, percent: number): void => {
    const muted = control.mute.getAttribute('aria-pressed') === 'true';
    // The video's own vocal plays in original mode even while the separated
    // vocal stem is muted, so the row keeps its level instead of saying off.
    const showsOff = muted && (control.stem !== 'vocals' || guideMode);
    control.percent = percent;
    control.draw(percent);
    control.value.textContent = showsOff ? 'off' : String(percent);
    control.value.classList.toggle('text-destructive', showsOff);
    control.value.classList.toggle(overlay ? 'text-foreground' : 'text-muted-foreground', !showsOff);
    control.dim.classList.toggle('opacity-50', showsOff);
    control.row.dataset['muted'] = String(muted);
  };

  /** A soloed stem keeps the rows that are not soloed at 60%, still operable. */
  const paintRows = (): void => {
    const anySolo = STEMS.some(
      (stem) => stemControls.get(stem)?.solo.getAttribute('aria-pressed') === 'true',
    );
    for (const stem of STEMS) {
      const control = stemControls.get(stem);
      if (control === undefined) {
        continue;
      }
      const soloed = control.solo.getAttribute('aria-pressed') === 'true';
      const inactive = anySolo && !soloed;
      control.row.classList.toggle('opacity-60', inactive);
      control.row.dataset['soloed'] = String(soloed);
      control.row.dataset['inactive'] = String(inactive);
    }
  };

  const paintVocalsRow = (): void => {
    const control = stemControls.get('vocals');
    if (control === undefined) {
      return;
    }
    const muted = control.mute.getAttribute('aria-pressed') === 'true';
    // The name and the slider's label are Vocals from the start and never
    // change; only the row's spoken state and the button's action do.
    control.row.setAttribute(
      'aria-label',
      guideMode ? stemRowLabel('vocals', muted) : STEM_LABEL.vocals,
    );
    // The button says what a press does, so a muted row offers "Unmute".
    const action = vocalMuteLabel(muted);
    control.mute.setAttribute('aria-label', action);
    control.mute.title = action;
    const hint = guideRowHint(guideMode ? 'instrumental' : 'original', muted);
    if (hint === null) {
      control.level.removeAttribute('aria-description');
      control.level.removeAttribute('title');
    } else {
      control.level.setAttribute('aria-description', hint);
      control.level.title = hint;
    }
  };

  const flipSwitch = (control: StemControl, kind: 'mute' | 'solo'): void => {
    const target = kind === 'mute' ? control.mute : control.solo;
    const pressed = target.getAttribute('aria-pressed') !== 'true';
    target.setAttribute('aria-pressed', String(pressed));
    control.row.dataset[kind] = String(pressed);
    if (control.stem === 'vocals') {
      paintVocalsRow();
    }
    paintLevel(control, control.percent);
    paintRows();
    handlers.onMix(mixFromControls());
  };

  const TOGGLE_FACE =
    'panel-toggle-face flex items-center justify-center rounded-md border border-input bg-transparent transition-[color,background-color,border-color] group-hover:bg-accent group-hover:text-accent-foreground';
  const TOGGLE_PRESSED: Readonly<Record<'mute' | 'solo', string>> = {
    mute: 'group-aria-pressed:border-destructive group-aria-pressed:bg-destructive group-aria-pressed:text-card group-aria-pressed:group-hover:bg-destructive/90',
    solo: 'group-aria-pressed:border-primary group-aria-pressed:bg-primary group-aria-pressed:text-primary-foreground group-aria-pressed:group-hover:bg-primary/90',
  };

  /**
   * An M or S face inside the button it is built on: 32 px in a 36 px square
   * on a row, 30 px in half of a knob's column (about 33 by 36 px).
   *
   * The button is the whole hit box, so a click in the pixels around the face
   * is still a click on M; the face is what the card draws.
   */
  const toggleButton = (
    kind: 'mute' | 'solo',
    layout: 'row' | 'column',
    name: string,
    pressed: boolean,
  ): HTMLButtonElement => {
    const input = document.createElement('button');
    input.type = 'button';
    input.className = join(panelToggleVariants({ layout }), 'panel-toggle');
    input.title = name;
    input.setAttribute('aria-label', name);
    input.setAttribute('aria-pressed', String(pressed));
    input.dataset['hit'] = name;
    const face = span(
      join(TOGGLE_FACE, layout === 'row' ? 'size-8' : 'size-[30px]', TOGGLE_PRESSED[kind]),
      kind === 'mute' ? 'M' : 'S',
    );
    face.dataset['face'] = name;
    input.append(face);
    return input;
  };

  /** One stem: a long slider on a row in Studio, a knob in a column over a video. */
  const stemRow = (stem: Stem): HTMLDivElement => {
    const label = STEM_LABEL[stem];
    const lower = label.toLowerCase();
    const row = div(
      overlay
        ? 'stem-row flex min-w-0 flex-col items-center gap-0.5'
        : 'stem-row flex h-9 shrink-0 items-center gap-2 rounded-md',
    );
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', label);

    const value = span(
      overlay ? 'relative font-medium leading-none tabular-nums' : VALUE,
    );
    value.setAttribute('aria-hidden', 'true');

    const layout = overlay ? 'column' : 'row';
    const mute = toggleButton('mute', layout, `Mute ${lower}`, DEFAULT_MIX.muted[stem]);
    const solo = toggleButton('solo', layout, `Solo ${lower}`, DEFAULT_MIX.soloed[stem]);

    let level: HTMLElement;
    let dim: Element;
    let draw: (percent: number) => void;
    if (overlay) {
      // A knob is a slider: it has the slider's role and keys, and a pointer
      // can drag it up and down or turn it with the wheel while hovering.
      const knob = div(
        'knob relative flex size-10 shrink-0 cursor-ns-resize text-[11.5px] touch-none items-center justify-center rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/55',
      );
      knob.tabIndex = 0;
      knob.setAttribute('role', 'slider');
      knob.setAttribute('aria-label', `${label} level`);
      knob.setAttribute('aria-valuemin', '0');
      knob.setAttribute('aria-valuemax', '100');
      const dial = document.createElementNS(SVG_NS, 'svg');
      dial.setAttribute('viewBox', '0 0 40 40');
      dial.setAttribute('fill', 'none');
      dial.setAttribute('stroke-width', '3.5');
      dial.setAttribute('stroke-linecap', 'round');
      dial.setAttribute('aria-hidden', 'true');
      dial.setAttribute('class', 'absolute inset-0 size-full');
      // Three quarters of a circle, from seven o'clock round to five; the fill
      // is the same arc cut to the level, so the length is the reading.
      const arc = (className: string): SVGPathElement => {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', 'M7.98 32.02A17 17 0 1 1 32.02 32.02');
        path.setAttribute('stroke', 'currentColor');
        path.setAttribute('pathLength', '100');
        path.setAttribute('class', className);
        dial.append(path);
        return path;
      };
      arc('text-input');
      const filled = arc('text-primary');
      knob.append(dial, value);
      level = knob;
      dim = dial;
      draw = (percent) => {
        filled.setAttribute('stroke-dasharray', `${String(percent)} 100`);
        knob.setAttribute('aria-valuenow', String(percent));
      };
      const ms = div('grid w-full grid-cols-2');
      ms.append(mute, solo);
      row.append(
        knob,
        span('max-w-full truncate text-[12px] font-medium leading-[14px] text-foreground', label),
        ms,
      );
    } else {
      const nameCell = div('flex w-[72px] shrink-0 items-center gap-2');
      const glyph = span('flex size-4 shrink-0 items-center justify-center text-muted-foreground');
      glyph.append(icon(STEM_ICON[stem], 'size-4'));
      nameCell.append(
        glyph,
        span(
          join('truncate text-[13.5px] text-foreground', stem === 'vocals' ? 'font-semibold' : 'font-medium'),
          label,
        ),
      );
      const input = document.createElement('input');
      input.type = 'range';
      input.min = '0';
      input.max = '100';
      input.step = '1';
      input.className = sliderClasses;
      input.setAttribute('aria-label', `${label} level`);
      level = input;
      dim = input;
      draw = (percent) => {
        input.value = String(percent);
        input.style.setProperty('--kara-fill', `${String(percent)}%`);
      };
      row.append(nameCell, input, value, mute, solo);
      input.addEventListener('input', () => {
        paintLevel(control, Number(input.value));
        handlers.onMix(mixFromControls());
      });
    }

    const control: StemControl = {
      stem,
      row,
      level,
      dim,
      draw,
      value,
      mute,
      solo,
      percent: 0,
      dragging: false,
      movedAt: 0,
    };
    stemControls.set(stem, control);
    paintLevel(control, stemPercent(DEFAULT_LEVELS[stem]));

    if (overlay) {
      /** Moves the knob to a level, as a key, the wheel or a drag asks. */
      const nudge = (to: number): void => {
        const next = Math.min(100, Math.max(0, Math.round(to)));
        control.movedAt = performance.now();
        if (next !== control.percent) {
          paintLevel(control, next);
          handlers.onMix(mixFromControls());
        }
      };
      const KEYS: Readonly<Record<string, (percent: number) => number>> = {
        ArrowUp: (p) => p + 1,
        ArrowRight: (p) => p + 1,
        ArrowDown: (p) => p - 1,
        ArrowLeft: (p) => p - 1,
        PageUp: (p) => p + 10,
        PageDown: (p) => p - 10,
        Home: () => 0,
        End: () => 100,
      };
      level.addEventListener('keydown', (event) => {
        const move = KEYS[event.key];
        if (move === undefined || event.altKey || event.ctrlKey || event.metaKey) {
          return;
        }
        event.preventDefault();
        nudge(move(control.percent));
      });
      // The wheel is the page's scroll and, on some players, its volume, so
      // the knob keeps it entirely. Ten pixels of scroll is one point: a
      // mouse notch moves about ten, a trackpad as finely as the fingers do.
      let wheelRest = 0;
      level.addEventListener(
        'wheel',
        (event) => {
          event.preventDefault();
          event.stopPropagation();
          const unit = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1;
          wheelRest -= event.deltaY * unit;
          const points = Math.trunc(wheelRest / 10);
          if (points !== 0) {
            wheelRest -= points * 10;
            nudge(control.percent + points);
          }
        },
        { passive: false },
      );
      // A vertical drag: 120 px of travel is the whole range.
      let dragFrom = { y: 0, percent: 0 };
      level.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) {
          return;
        }
        event.preventDefault();
        level.focus({ preventScroll: true });
        level.setPointerCapture(event.pointerId);
        control.dragging = true;
        dragFrom = { y: event.clientY, percent: control.percent };
      });
      level.addEventListener('pointermove', (event) => {
        if (control.dragging) {
          nudge(dragFrom.percent + ((dragFrom.y - event.clientY) * 100) / 120);
        }
      });
      for (const kind of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
        level.addEventListener(kind, () => {
          control.dragging = false;
        });
      }
    } else {
      level.addEventListener('pointerdown', () => {
        control.dragging = true;
      });
      for (const kind of ['pointerup', 'pointercancel', 'blur'] as const) {
        level.addEventListener(kind, () => {
          control.dragging = false;
        });
      }
    }
    mute.addEventListener('click', () => {
      flipSwitch(control, 'mute');
    });
    solo.addEventListener('click', () => {
      flipSwitch(control, 'solo');
    });
    return row;
  };

  const vocalsRow = stemRow('vocals');
  stems.append(vocalsRow, ...(['drums', 'bass', 'other'] as const).map(stemRow));

  /* --------------------------------------------------------------------- key */

  const keyRow = div('key-row flex items-center gap-2');
  const keyGroup = div(
    // The 1 px edge is an inset outline, drawn over the two 36 px buttons, so
    // nothing here needs an overflow clip to keep the buttons inside it.
    'key-group inline-flex h-9 min-w-0 flex-1 items-center rounded-lg bg-background outline outline-1 -outline-offset-1 outline-border',
  );
  const keyDown = button(
    '\u2212',
    'inline-flex h-9 w-8 items-center justify-center rounded-l-lg text-[14px] text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/55',
  );
  keyDown.setAttribute('aria-label', 'Lower the key by one semitone');
  keyDown.title = 'Lower the key one semitone';
  const keyValue = span(
    'inline-flex h-9 min-w-[74px] flex-1 items-center justify-center px-1.5 text-[12.5px] font-medium tabular-nums text-foreground',
    'Original key',
  );
  keyValue.setAttribute('role', 'status');
  keyValue.setAttribute('aria-live', 'polite');
  const keyUp = button(
    '+',
    'inline-flex h-9 w-8 items-center justify-center rounded-r-lg text-[14px] text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/55',
  );
  keyUp.setAttribute('aria-label', 'Raise the key by one semitone');
  keyUp.title = 'Raise the key one semitone';
  keyGroup.append(keyDown, keyValue, keyUp);

  const keyOriginal = button(
    'Original',
    buttonVariants({ variant: 'ghost', size: 'sm' }),
  );
  keyOriginal.title = 'Back to the original key';
  keyRow.append(keyGroup, keyOriginal);

  let semitones = KEY_DEFAULT;
  const paintKey = (value: number): void => {
    keyValue.textContent = keyLabel(value);
    keyOriginal.hidden = value === KEY_DEFAULT;
  };
  const setKey = (value: number): void => {
    semitones = value;
    paintKey(value);
    handlers.onKey(value);
  };
  const stepKey = (by: number): void => {
    const next = nudgeKey(semitones, by);
    if (next !== semitones) {
      setKey(next);
    }
  };
  keyDown.addEventListener('click', () => {
    stepKey(-1);
  });
  keyUp.addEventListener('click', () => {
    stepKey(1);
  });
  keyOriginal.addEventListener('click', () => {
    setKey(KEY_DEFAULT);
  });

  /* ------------------------------------------------------------------- tempo */

  // Same shape as the key row: a stepper and a way back to the song's own speed.
  const tempoRow = div('tempo-row flex items-center gap-2');
  tempoRow.hidden = true;
  const tempoGroup = div(keyGroup.className);
  const tempoDown = button('\u2212', keyDown.className);
  tempoDown.setAttribute('aria-label', 'Slow down by 5%');
  tempoDown.title = 'Slower, same key';
  const tempoValue = span(keyValue.className);
  tempoValue.setAttribute('role', 'status');
  tempoValue.setAttribute('aria-live', 'polite');
  const tempoUp = button('+', keyUp.className);
  tempoUp.setAttribute('aria-label', 'Speed up by 5%');
  tempoUp.title = 'Faster, same key';
  tempoGroup.append(tempoDown, tempoValue, tempoUp);
  const tempoOriginal = button('Original', buttonVariants({ variant: 'ghost', size: 'sm' }));
  tempoOriginal.title = 'Back to the original tempo';
  tempoRow.append(tempoGroup, tempoOriginal);

  let tempo = 1;
  let bpm: number | null = null;
  const paintTempo = (): void => {
    const percent = Math.round(tempo * 100);
    tempoValue.textContent =
      bpm === null ? `${String(percent)}% speed` : `${String(Math.round(bpm * tempo))} BPM`;
    tempoValue.title = bpm === null ? '' : `${String(percent)}% of ${String(bpm)} BPM`;
    tempoOriginal.hidden = tempo === 1;
    tempoDown.disabled = tempo <= TEMPO_STUDIO_MIN;
    tempoUp.disabled = tempo >= TEMPO_STUDIO_MAX;
  };
  const setTempo = (rate: number): void => {
    // Whole steps of 5%, so repeated clicks land on round speeds.
    tempo = Math.min(TEMPO_STUDIO_MAX, Math.max(TEMPO_STUDIO_MIN, Math.round(rate * 20) / 20));
    paintTempo();
    handlers.onTempo?.(tempo);
  };
  tempoDown.addEventListener('click', () => {
    setTempo(tempo - 0.05);
  });
  tempoUp.addEventListener('click', () => {
    setTempo(tempo + 0.05);
  });
  tempoOriginal.addEventListener('click', () => {
    setTempo(1);
  });

  /* ----------------------------------------------------------------- footers */

  const footer = div('panel-footer flex items-center gap-2');
  const download = button(
    '',
    join(buttonVariants({ variant: 'secondary', size: 'default' }), 'min-w-0 flex-1'),
  );
  const downloadLabel = span('truncate', 'Save audio');
  download.append(icon('download', 'size-[18px]'), downloadLabel);
  download.title = 'Save the audio as a WAV, in the key on screen';
  download.setAttribute('aria-label', 'Save audio');
  const reset = button('Reset', buttonVariants({ variant: 'ghost', size: 'sm' }));
  reset.title = 'Every level back to its default, nothing muted or soloed';
  const downloadStems = button(
    '',
    join(buttonVariants({ variant: 'outline', size: 'default' }), 'min-w-0 flex-1'),
  );
  downloadStems.append(icon('download', 'size-[18px]'), span('truncate', 'All stems'));
  downloadStems.title = 'Save vocals, drums, bass and other as four WAVs, in the key and tempo on screen';
  downloadStems.setAttribute('aria-label', 'Save all stems');
  downloadStems.hidden = handlers.onDownloadStems === undefined;
  downloadStems.addEventListener('click', () => {
    handlers.onDownloadStems?.();
  });
  footer.append(download, downloadStems, reset);

  const flashRow = paragraph('flash-row text-[12px] leading-[1.45] text-muted-foreground');
  flashRow.hidden = true;

  /* -------------------------------------------------------------------- tail */

  const tail = div('tail flex items-center gap-2');
  tail.hidden = true;
  const tailBar = div(join(progressClasses, 'min-w-0 flex-1'));
  tailBar.setAttribute('role', 'progressbar');
  tailBar.setAttribute('aria-label', 'Rest of the song separating');
  tailBar.setAttribute('aria-valuemin', '0');
  tailBar.setAttribute('aria-valuemax', '100');
  const tailFill = document.createElement('span');
  tailBar.append(tailFill);
  const tailText = span(
    'tail-text min-w-0 truncate text-[12px] leading-[1.2] tabular-nums text-muted-foreground',
  );
  tail.append(tailBar, tailText);

  /* ----------------------------------------------------------------- advanced */

  const cacheRow = div('flex min-h-9 items-center px-2 text-[12.5px] text-muted-foreground');
  cacheRow.hidden = true;

  const songSection = div('flex flex-col gap-1 px-2 py-1');
  const songFacts = div('flex flex-wrap items-baseline gap-x-3 gap-y-1');
  const songRow = (label: string): { readonly row: HTMLSpanElement; readonly value: HTMLSpanElement } => {
    const row = span('flex items-baseline gap-1');
    const name = span('text-[12.5px] font-medium text-muted-foreground', label);
    const value = span('text-[13.5px] font-medium tabular-nums text-foreground');
    row.append(name, value);
    songFacts.append(row);
    return { row, value };
  };
  const songKeyCell = songRow('Key');
  const songBpmCell = songRow('BPM');
  const songRangeCell = songRow('Range');
  const songDetail = paragraph(HINT);
  songDetail.hidden = true;
  songSection.append(songFacts, songDetail);

  /**
   * The beta desk exists only in the edition that ships it. The whole builder
   * sits behind the compile-time constant, so the stable content script has no
   * Practice or Duet markup or copy to tree-shake later.
   */
  const beta = ((): BetaUi | null => {
    if (STABLE) {
      return null;
    }

    const micSection = disclosure('advanced-mic', 'Mic & recording', 'Monitor and record');
    const practiceDuetSection = div('flex flex-col gap-2 border-t border-border pt-3');

    const betaGroup = div('flex flex-col gap-2 border-t border-border pt-3');
    betaGroup.append(
      span('text-[12.5px] font-semibold uppercase tracking-[0.08em] text-primary', 'Beta'),
      span('text-[12.5px] text-muted-foreground', 'May change or disappear'),
      micSection.box,
      practiceDuetSection,
    );

    /* The microphone desk. */
    const micBox = div('flex flex-col gap-2');
    const monitor = button(
      'Monitor off',
      join(
        buttonVariants({ variant: 'outline', size: 'row-sm' }),
        'aria-pressed:border-primary/60 aria-pressed:text-primary',
      ),
    );
    monitor.setAttribute('aria-pressed', 'false');
    monitor.setAttribute('aria-label', 'Monitor the microphone in the speakers');
    monitor.title = MONITOR_WARNING;
    const micWarning = paragraph(HINT);
    micWarning.textContent = MONITOR_WARNING;

    interface MicControl {
      readonly input: HTMLInputElement;
      readonly value: HTMLSpanElement;
    }
    const micControls = new Map<MicSlider, MicControl>();
    const micRows = div('flex flex-col gap-1');
    const paintMic = (control: MicControl, percent: number): void => {
      control.input.value = String(percent);
      control.input.style.setProperty('--kara-fill', `${String(percent)}%`);
      control.value.textContent = String(percent);
    };
    const micFromControls = (): MicFx => {
      const percent = (key: MicSlider): number => Number(micControls.get(key)?.input.value ?? 0);
      return normaliseMicFx({
        level: stemFromPercent(percent('level')),
        monitor: monitor.getAttribute('aria-pressed') === 'true',
        reverb: stemFromPercent(percent('reverb')),
        echo: stemFromPercent(percent('echo')),
        tone: stemFromPercent(percent('tone')),
        compression: stemFromPercent(percent('compression')),
      });
    };
    for (const { key, label } of MIC_SLIDERS) {
      const row = div('flex items-center gap-2');
      const name = span('w-[66px] shrink-0 text-[12.5px] font-medium text-muted-foreground', label);
      const input = document.createElement('input');
      input.type = 'range';
      input.min = '0';
      input.max = '100';
      input.step = '1';
      input.className = sliderClasses;
      input.setAttribute('aria-label', `Mic ${label.toLowerCase()}`);
      const value = span('w-8 shrink-0 text-right text-[12.5px] tabular-nums text-muted-foreground');
      row.append(name, input, value);
      const control: MicControl = { input, value };
      micControls.set(key, control);
      paintMic(control, stemPercent(DEFAULT_MIC_FX[key]));
      input.addEventListener('input', () => {
        paintMic(control, Number(input.value));
        handlers.onMicFx(micFromControls());
      });
      micRows.append(row);
    }

    const recordRow = div('flex items-center gap-2');
    const recordButton = button(
      'Record',
      join(
        buttonVariants({ variant: 'outline', size: 'row-sm' }),
        'data-[active=true]:border-destructive/60 data-[active=true]:text-destructive',
      ),
    );
    recordButton.setAttribute('aria-label', 'Record the performance');
    recordButton.title = 'Record the backing and the processed microphone to a WebM file';
    const recordTime = span('w-12 shrink-0 text-right text-[12.5px] tabular-nums text-muted-foreground', '0:00');
    recordTime.setAttribute('role', 'timer');
    recordTime.setAttribute('aria-live', 'off');
    recordRow.append(recordButton, recordTime);
    const micDetail = paragraph(HINT);
    micDetail.hidden = true;

    micBox.append(monitor, micWarning, micRows, recordRow, micDetail);
    micSection.body.append(micBox);

    monitor.addEventListener('click', () => {
      const pressed = monitor.getAttribute('aria-pressed') !== 'true';
      monitor.setAttribute('aria-pressed', String(pressed));
      handlers.onMicFx(micFromControls());
    });
    recordButton.addEventListener('click', () => {
      if (recordButton.disabled) {
        return;
      }
      if (lastView?.recordActive === true) {
        handlers.onRecordStop();
      } else {
        handlers.onRecordStart();
      }
    });

    /* Practice and Duet share one readiness rule: both read the vocal stem. */
    const practiceDuetBox = div('flex flex-col gap-2');
    const practiceDuetHead = div('flex flex-col gap-2');
    const practiceTitle = span('text-[14px] font-semibold text-foreground', 'Practice & Duet');
    const practiceDuetAction = div('group relative flex items-center gap-1.5');
    practiceDuetAction.setAttribute('role', 'group');
    practiceDuetAction.setAttribute('aria-label', 'Practice and Duet');
    practiceDuetAction.tabIndex = -1;

    const practiceButton = button(
      'Practice',
      join(
        buttonVariants({ variant: 'outline', size: 'sm' }),
        'data-[active=true]:border-primary/60 data-[active=true]:text-primary',
      ),
    );
    practiceButton.title = 'Score your singing against the guide melody';
    practiceButton.setAttribute('aria-label', 'Start pitch practice');
    const duetButton = button(
      'Duet',
      join(
        buttonVariants({ variant: 'outline', size: 'sm' }),
        'data-[active=true]:border-primary/60 data-[active=true]:text-primary',
      ),
    );
    duetButton.title = 'Duet (beta) — split the two singers';
    duetButton.setAttribute('aria-label', 'Start duet (beta)');
    const practiceTooltip = span(
      'pointer-events-none invisible absolute bottom-full right-0 z-10 w-max max-w-[220px] rounded-md border border-border bg-popover px-2 py-1 text-[12.5px] leading-[1.4] text-popover-foreground opacity-0 shadow-lg transition-opacity duration-150 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100',
    );
    practiceTooltip.id = uid('practice-duet-tooltip');
    practiceTooltip.setAttribute('role', 'tooltip');
    practiceTooltip.hidden = true;
    practiceDuetAction.append(practiceButton, duetButton, practiceTooltip);
    practiceDuetHead.append(practiceTitle, practiceDuetAction);

    const practiceHint = paragraph(HINT);
    practiceHint.hidden = true;

    const practiceBar = div(progressClasses);
    practiceBar.setAttribute('role', 'progressbar');
    practiceBar.setAttribute('aria-label', 'Learning the guide melody');
    practiceBar.setAttribute('aria-valuemin', '0');
    practiceBar.setAttribute('aria-valuemax', '100');
    const practiceBarFill = document.createElement('span');
    practiceBar.append(practiceBarFill);
    const practiceDetail = paragraph(HINT);
    practiceDuetBox.append(practiceDuetHead, practiceHint, practiceBar, practiceDetail);
    practiceDuetSection.append(practiceDuetBox);

    const duetProgress = div('flex flex-col gap-2');
    const duetProgressHead = div('flex items-baseline justify-between gap-2');
    const duetProgressTitle = span('text-[13.5px] font-medium text-foreground');
    const duetProgressPercent = span('text-[12.5px] tabular-nums text-muted-foreground');
    duetProgressHead.append(duetProgressTitle, duetProgressPercent);
    const duetBar = div(progressClasses);
    duetBar.setAttribute('role', 'progressbar');
    duetBar.setAttribute('aria-label', 'Splitting the two voices');
    duetBar.setAttribute('aria-valuemin', '0');
    duetBar.setAttribute('aria-valuemax', '100');
    const duetBarFill = document.createElement('span');
    duetBar.append(duetBarFill);
    const duetProgressDetail = paragraph(HINT);
    const duetCancel = button(
      'Cancel',
      buttonVariants({ variant: 'ghost', size: 'sm' }),
    );
    duetCancel.title = 'Stop the duet helper and keep the single vocal';
    duetCancel.addEventListener('click', () => {
      handlers.onDuetClear();
    });
    duetProgress.append(duetProgressHead, duetBar, duetProgressDetail, duetCancel);

    const duetReady = div('flex flex-col gap-2');
    const duetHead = div('flex flex-wrap items-center gap-1.5');
    const duetTitle = span('flex-1 text-[13.5px] font-semibold text-foreground', 'Duet');
    const duetActions = div('ml-auto flex flex-wrap items-center gap-1.5');
    const duetSwap = button(
      'Swap',
      buttonVariants({ variant: 'ghost', size: 'sm' }),
    );
    duetSwap.title = 'Swap which separated stream is Voice 1';
    const duetFix = button(
      'Fix line',
      buttonVariants({ variant: 'ghost', size: 'sm' }),
    );
    duetFix.title = 'Teach the helper that a line belongs to one voice';
    const duetOff = button(
      'Single vocal',
      buttonVariants({ variant: 'ghost', size: 'sm' }),
    );
    duetOff.title = 'Go back to the single vocal stem';
    duetActions.append(duetSwap, duetFix, duetOff);
    duetHead.append(duetTitle, duetActions);

    const duetRows = div('flex flex-col gap-1');
    const duetControls = new Map<0 | 1, DuetControl>();
    const duetMixFromControls = (): DuetMix => {
      let mix = DEFAULT_DUET_MIX;
      for (const index of [0, 1] as const) {
        const control = duetControls.get(index);
        if (control === undefined) {
          continue;
        }
        mix = withDuetLevel(mix, index, stemFromPercent(Number(control.input.value)));
        mix = withDuetMute(mix, index, control.mute.getAttribute('aria-pressed') === 'true');
        mix = withDuetSolo(mix, index, control.solo.getAttribute('aria-pressed') === 'true');
      }
      return mix;
    };
    const paintDuetLevel = (control: DuetControl, percent: number): void => {
      control.input.value = String(percent);
      control.input.style.setProperty('--kara-fill', `${String(percent)}%`);
      control.value.textContent = String(percent);
    };
    const flipDuetSwitch = (control: DuetControl, kind: 'mute' | 'solo'): void => {
      const target = kind === 'mute' ? control.mute : control.solo;
      const pressed = target.getAttribute('aria-pressed') !== 'true';
      target.setAttribute('aria-pressed', String(pressed));
      control.row.dataset[kind] = String(pressed);
      handlers.onDuetMix(duetMixFromControls());
    };
    const duetRow = (index: 0 | 1): HTMLDivElement => {
      const row = div('flex min-h-9 items-center gap-2');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', DUET_LABEL[index]);
      const name = span('w-[76px] shrink-0 text-[14px] font-medium text-foreground', DUET_LABEL[index]);
      const input = document.createElement('input');
      input.type = 'range';
      input.min = '0';
      input.max = '100';
      input.step = '1';
      input.className = sliderClasses;
      input.setAttribute('aria-label', `${DUET_LABEL[index]} level`);
      input.style.setProperty('--kara-fill', String(duetPercent(DEFAULT_DUET_MIX.levels[index])));
      const value = span(VALUE);
      value.setAttribute('aria-hidden', 'true');
      const lower = DUET_LABEL[index].toLowerCase();
      const mute = toggleButton('mute', 'row', `Mute ${lower}`, DEFAULT_DUET_MIX.muted[index]);
      const solo = toggleButton('solo', 'row', `Solo ${lower}`, DEFAULT_DUET_MIX.soloed[index]);
      row.append(name, input, value, mute, solo);
      const control: DuetControl = { row, input, value, mute, solo };
      duetControls.set(index, control);
      paintDuetLevel(control, duetPercent(DEFAULT_DUET_MIX.levels[index]));
      input.addEventListener('input', () => {
        paintDuetLevel(control, Number(input.value));
        handlers.onDuetMix(duetMixFromControls());
      });
      mute.addEventListener('click', () => {
        flipDuetSwitch(control, 'mute');
      });
      solo.addEventListener('click', () => {
        flipDuetSwitch(control, 'solo');
      });
      return row;
    };
    duetRows.append(duetRow(0), duetRow(1));
    const duetNote = paragraph(HINT);
    duetNote.hidden = true;

    const duetFixPanel = div('flex flex-col gap-1.5');
    duetFixPanel.hidden = true;
    const fixHint = paragraph(HINT);
    fixHint.textContent = 'Pause on a line where only one singer sings.';
    const fixActions = div('flex gap-1.5');
    const fixVoice1 = button(
      'This is Voice 1',
      join(buttonVariants({ variant: 'outline', size: 'sm' }), 'flex-1'),
    );
    const fixVoice2 = button(
      'This is Voice 2',
      join(buttonVariants({ variant: 'outline', size: 'sm' }), 'flex-1'),
    );
    fixVoice1.addEventListener('click', () => {
      duetFixPanel.hidden = true;
      handlers.onDuetAnchor(1);
    });
    fixVoice2.addEventListener('click', () => {
      duetFixPanel.hidden = true;
      handlers.onDuetAnchor(2);
    });
    fixActions.append(fixVoice1, fixVoice2);
    duetFixPanel.append(fixHint, fixActions);

    duetSwap.addEventListener('click', () => {
      handlers.onDuetSwap();
    });
    duetFix.addEventListener('click', () => {
      duetFixPanel.hidden = !duetFixPanel.hidden;
    });
    duetOff.addEventListener('click', () => {
      handlers.onDuetClear();
    });
    duetReady.append(duetHead, duetRows, duetNote, duetFixPanel);

    const duetError = div('flex flex-col gap-2');
    const duetErrorHead = div('flex items-center gap-2');
    const duetErrorGlyph = span('flex size-4 items-center justify-center text-destructive');
    duetErrorGlyph.append(icon('warn', 'size-4'));
    const duetErrorTitle = span('text-[13.5px] font-semibold text-foreground', 'Duet stopped');
    duetErrorHead.append(duetErrorGlyph, duetErrorTitle);
    const duetErrorDetail = paragraph(HINT);
    const duetRetry = button(
      'Try again',
      buttonVariants({ variant: 'default', size: 'sm' }),
    );
    duetRetry.addEventListener('click', () => {
      handlers.onDuetStart();
    });
    duetError.append(duetErrorHead, duetErrorDetail, duetRetry);
    duetError.hidden = true;

    practiceDuetBox.append(duetProgress, duetReady, duetError);

    practiceButton.addEventListener('click', () => {
      if (lastView?.practiceActive === true) {
        handlers.onPracticeStop();
      } else {
        handlers.onPracticeStart();
      }
    });
    duetButton.addEventListener('click', () => {
      handlers.onDuetStart();
    });

    const update = (view: PanelView): void => {
      /* Practice. */
      practiceButton.textContent = view.practiceActive
        ? 'Stop'
        : view.practiceState === 'error'
          ? 'Try again'
          : 'Practice';
      practiceButton.dataset['active'] = String(view.practiceActive);
      practiceButton.disabled = !view.practiceActive && !view.practiceCanStart;
      const groupTip = view.practiceTooltip ?? view.duetTooltip;
      if (groupTip === null) {
        practiceDuetAction.tabIndex = -1;
        practiceDuetAction.removeAttribute('aria-describedby');
        practiceButton.removeAttribute('aria-describedby');
        duetButton.removeAttribute('aria-describedby');
        practiceButton.title = view.practiceActive
          ? 'Stop practice and release the microphone'
          : 'Score your singing against the guide melody';
        duetButton.title =
          view.duetState === 'preparing'
            ? 'The helper is splitting the two voices'
            : view.duetState === 'ready'
              ? 'Duet is on. Use Single vocal to go back.'
              : view.duetState === 'error'
                ? 'Try the duet helper again'
                : 'Duet (beta) — split the two singers';
        practiceTooltip.textContent = '';
        practiceTooltip.hidden = true;
      } else {
        // A disabled button cannot take focus, so the wrapper is the keyboard
        // stop that reveals the tooltip and carries its description.
        practiceDuetAction.tabIndex = 0;
        practiceDuetAction.setAttribute('aria-describedby', practiceTooltip.id);
        practiceButton.setAttribute('aria-describedby', practiceTooltip.id);
        duetButton.setAttribute('aria-describedby', practiceTooltip.id);
        practiceButton.removeAttribute('title');
        duetButton.removeAttribute('title');
        practiceTooltip.textContent = groupTip;
        practiceTooltip.hidden = false;
      }
      practiceButton.setAttribute(
        'aria-label',
        view.practiceActive ? 'Stop pitch practice' : 'Start pitch practice',
      );
      const groupHint = view.practiceHint ?? view.duetHint;
      practiceHint.textContent = groupHint ?? '';
      practiceHint.hidden = groupHint === null;
      practiceBar.hidden = view.practiceProgress === null;
      if (view.practiceProgress !== null) {
        const practicePercent = Math.round(view.practiceProgress * 100);
        practiceBarFill.style.width = `${String(practicePercent)}%`;
        practiceBar.setAttribute('aria-valuenow', String(practicePercent));
        practiceBar.setAttribute('aria-valuetext', view.practiceDetail ?? `${String(practicePercent)}%`);
      }
      practiceDetail.textContent = view.practiceDetail ?? '';
      practiceDetail.hidden = view.practiceDetail === null;
      practiceDetail.dataset['tone'] = view.practiceState === 'error' ? 'error' : 'hint';
      practiceDetail.classList.toggle('text-destructive', view.practiceState === 'error');
      practiceDetail.classList.toggle('text-muted-foreground', view.practiceState !== 'error');

      /* Duet. */
      const duetVoicesVisible = view.duetHasVoices;
      duetProgress.hidden = view.duetState !== 'preparing';
      duetReady.hidden = !duetVoicesVisible;
      duetError.hidden = view.duetState !== 'error';
      duetButton.disabled = !view.duetCanStart;
      duetButton.dataset['active'] = String(view.duetActive);
      duetButton.setAttribute(
        'aria-label',
        view.duetState === 'preparing'
          ? 'Duet is preparing'
          : view.duetState === 'ready'
            ? 'Duet is on'
            : view.duetState === 'error'
              ? 'Retry duet (beta)'
              : 'Start duet (beta)',
      );
      duetProgressTitle.textContent = view.duetLabel;
      const duetFraction = view.duetProgress === null ? 0 : progressPercent(view.duetProgress);
      duetProgressPercent.textContent =
        duetFraction === 0 && view.duetProgress === null ? '' : `${String(duetFraction)}%`;
      duetBarFill.style.width = `${String(duetFraction)}%`;
      duetBar.setAttribute('aria-valuenow', String(duetFraction));
      duetBar.setAttribute('aria-valuetext', view.duetDetail ?? `${String(duetFraction)}%`);
      duetProgressDetail.textContent = view.duetDetail ?? '';
      duetProgressDetail.hidden = view.duetDetail === null;
      duetNote.textContent = view.duetState === 'ready' ? (view.duetDetail ?? '') : '';
      duetNote.hidden = view.duetState !== 'ready' || view.duetDetail === null;
      duetErrorDetail.textContent = view.duetDetail ?? '';
      duetErrorDetail.hidden = view.duetDetail === null;
      if (!duetVoicesVisible) {
        duetFixPanel.hidden = true;
      }
      for (const index of [0, 1] as const) {
        const control = duetControls.get(index);
        if (control === undefined) {
          continue;
        }
        control.mute.setAttribute('aria-pressed', String(view.duetMix.muted[index]));
        control.solo.setAttribute('aria-pressed', String(view.duetMix.soloed[index]));
        control.row.dataset['muted'] = String(view.duetMix.muted[index]);
        control.row.dataset['soloed'] = String(view.duetMix.soloed[index]);
        const level = duetPercent(view.duetMix.levels[index]);
        if (root.activeElement !== control.input) {
          paintDuetLevel(control, level);
        } else {
          control.value.textContent = String(level);
        }
      }

      /* Microphone. */
      monitor.setAttribute('aria-pressed', String(view.monitorOn));
      monitor.textContent = view.monitorOn ? 'Monitor on' : 'Monitor off';
      monitor.setAttribute(
        'aria-label',
        view.monitorOn ? 'Stop monitoring the microphone' : 'Monitor the microphone in the speakers',
      );
      monitor.title = view.monitorOn ? `${view.micWarning} Monitoring is on.` : view.micWarning;
      for (const { key } of MIC_SLIDERS) {
        const control = micControls.get(key);
        if (control === undefined) {
          continue;
        }
        const percent = stemPercent(view.mic[key]);
        if (root.activeElement !== control.input) {
          paintMic(control, percent);
        } else {
          control.value.textContent = String(percent);
        }
      }
      recordButton.textContent = view.recordLabel;
      recordButton.dataset['active'] = String(view.recordActive);
      recordButton.disabled = view.recordBusy;
      recordButton.setAttribute(
        'aria-label',
        view.recordActive ? 'Stop recording' : view.recordLabel,
      );
      recordButton.title = view.recordActive
        ? 'Stop and save the recording'
        : view.recordBusy
          ? 'Finishing the recording'
          : 'Record the backing and the processed microphone to a WebM file';
      recordTime.textContent = view.recordTimer;
      recordTime.dataset['active'] = String(view.recordActive);
      micDetail.textContent = view.micDetail ?? '';
      micDetail.hidden = view.micDetail === null;
      micDetail.dataset['tone'] = view.micError ? 'error' : 'hint';
      micDetail.classList.toggle('text-destructive', view.micError);
      micDetail.classList.toggle('text-muted-foreground', !view.micError);
    };

    return { box: betaGroup, update };
  })();

  // The stable drawer holds facts about the song, not controls, so it says so.
  const advanced = disclosure('advanced', STABLE ? 'Song details' : 'Advanced', null);
  advanced.box.className = join(
    advanced.box.className,
    'rounded-lg border border-border bg-background p-2',
  );
  advanced.body.className = 'flex flex-col gap-2';
  advanced.body.append(cacheRow, songSection, ...(beta === null ? [] : [beta.box]));

  /* ------------------------------------------------------------------ assembly */

  const controlsRegion = div('controls flex flex-col gap-2');
  if (overlay) {
    // The switch and the knobs are the always-visible core, pinned outside
    // the scroller, see below. Only the Advanced drawer can scroll.
    controlsRegion.append(advanced.box);
  } else {
    controlsRegion.append(vocalRow, stems, separator(), keyRow, tempoRow, advanced.box);
  }

  /*
   * A core that never moves and a scroller for what is left. The header, the
   * original-track switch, the knobs, the key row and the footer are pinned
   * and always whole. The band between them holds the launch, loading and
   * error states, and the Advanced drawer, which is the one thing that scrolls.
   */
  const middle = div(
    'panel-middle flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain [scrollbar-color:var(--input)_transparent] [scrollbar-width:thin]',
  );

  const bottom = div('panel-bottom flex shrink-0 flex-col gap-2');
  if (overlay) {
    bottom.append(keyRow, footer);
  } else {
    bottom.append(footer);
  }
  const warnRow = paragraph('m-0 text-[12.5px] leading-[1.45] text-foreground');
  warnRow.setAttribute('role', 'status');
  bottom.append(warnRow, flashRow, tail);

  const launch = div('flex flex-col gap-2');
  const start = button(
    '',
    join(buttonVariants({ variant: 'default', size: 'lg' }), 'w-full'),
  );
  const startLabel = span('', 'Start karaoke');
  start.append(icon('mic', 'size-[18px]'), startLabel);
  const pitch = paragraph('m-0 text-[13.5px] leading-[1.45] text-muted-foreground');
  pitch.textContent = "Take the vocal out of this video and sing over the backing.";
  const privacy = div('flex items-center gap-2 text-[12.5px] text-muted-foreground');
  const privacyGlyph = span('flex size-4 shrink-0 items-center justify-center text-primary');
  privacyGlyph.append(icon('shield-check', 'size-4'));
  privacy.append(privacyGlyph, span('', 'Runs on this device. Nothing is uploaded.'));
  launch.append(start, pitch, privacy);

  const loading = div('flex flex-col gap-2');
  const loadingHead = div('flex items-baseline justify-between gap-2');
  const loadingTitle = span('text-[15px] font-semibold text-foreground');
  const loadingPercent = span('text-[13.5px] tabular-nums text-muted-foreground');
  loadingHead.append(loadingTitle, loadingPercent);
  const bar = div(progressClasses);
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', 'Getting karaoke ready');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  const fill = document.createElement('span');
  bar.append(fill);
  const loadingDetail = paragraph(HINT);
  const keepsPlaying = paragraph(HINT);
  keepsPlaying.textContent = 'The video keeps playing';
  loading.append(loadingHead, bar, loadingDetail, keepsPlaying);

  const fileBox = div('flex flex-col gap-2 rounded-lg border border-border bg-background p-2.5');
  const fileTitle = span('text-[14px] font-semibold text-foreground', 'Choose the audio for this video');
  const fileStep = paragraph(HINT);
  fileStep.textContent = 'Choose an audio file of this video, or drop it on this panel.';
  const pageAudio = button(
    '',
    join(buttonVariants({ variant: 'outline', size: 'default' }), 'min-h-11 w-full'),
  );
  pageAudio.textContent = "Use this page's audio";
  const pickInput = document.createElement('input');
  pickInput.type = 'file';
  pickInput.accept = 'audio/*,video/*';
  pickInput.hidden = true;
  const pickFile = button(
    '',
    join(buttonVariants({ variant: 'default', size: 'default' }), 'min-h-11 w-full'),
  );
  pickFile.append(icon('download', 'size-[18px]'), span('', 'Choose the file'));
  const setUp = button(
    '',
    join(buttonVariants({ variant: 'ghost', size: 'default' }), 'min-h-11 w-full'),
  );
  setUp.textContent = 'Set up an audio source';
  fileBox.append(fileTitle, fileStep, pickFile, pickInput, pageAudio, setUp);

  const errorBox = div('flex flex-col gap-2 rounded-lg border border-border bg-background p-2.5');
  const errorHead = div('flex items-center gap-2');
  const errorGlyph = span('flex size-4 items-center justify-center text-muted-foreground');
  const errorTitle = span('text-[14px] font-semibold text-foreground');
  errorHead.append(errorGlyph, errorTitle);
  const errorDetail = paragraph(HINT);
  const errorAdvice = paragraph('m-0 text-[12.5px] leading-[1.45] text-foreground');
  const retry = button(
    '',
    join(buttonVariants({ variant: 'default', size: 'default' }), 'w-full'),
  );
  retry.setAttribute('aria-label', 'Try again');
  retry.append(icon('reset', 'size-[18px]'), span('', 'Try again'));
  const unsupportedLink = document.createElement('a');
  unsupportedLink.href = 'https://kara.leeguanfeng.com/extension/#requirements';
  unsupportedLink.target = '_blank';
  unsupportedLink.rel = 'noopener noreferrer';
  unsupportedLink.className = join(
    buttonVariants({ variant: 'outline', size: 'sm' }),
    'w-fit',
  );
  unsupportedLink.append(icon('monitor', 'size-4'), span('', 'How to turn on WebGPU'));
  const toSettings = button(
    '',
    join(buttonVariants({ variant: 'outline', size: 'default' }), 'min-h-11 min-w-0 flex-1'),
  );
  toSettings.textContent = 'Audio source';
  const toFile = button(
    '',
    join(buttonVariants({ variant: 'outline', size: 'default' }), 'min-h-11 min-w-0 flex-1'),
  );
  toFile.textContent = 'Use a file';
  // One row, so the smallest player still fits both under Try again.
  const exits = div('flex gap-2');
  exits.append(toSettings, toFile);
  const grant = button(
    '',
    join(buttonVariants({ variant: 'default', size: 'default' }), 'min-h-11 w-full'),
  );
  errorBox.append(
    errorHead, errorDetail, errorAdvice, grant, retry, exits, unsupportedLink,
  );

  middle.append(launch, fileBox, loading, controlsRegion, errorBox);

  // The visualizer: bars drawn from the engine's output while the stems are on screen.
  const readLevels = options.levels;
  const scope = document.createElement('canvas');
  scope.className = 'h-10 w-full shrink-0 rounded-md bg-muted';
  scope.setAttribute('aria-hidden', 'true');
  scope.hidden = true;
  let scopeRunning = readLevels !== undefined;
  const drawScope = async (): Promise<void> => {
    if (!scopeRunning || readLevels === undefined) {
      return;
    }
    const bars = scope.hidden ? null : await readLevels().catch(() => null);
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(scope.clientWidth * ratio);
    const height = Math.round(scope.clientHeight * ratio);
    const pen = scope.getContext('2d');
    if (pen !== null && width > 0 && height > 0) {
      if (scope.width !== width || scope.height !== height) {
        scope.width = width;
        scope.height = height;
      }
      pen.clearRect(0, 0, width, height);
      const count = Math.max(1, bars?.length ?? 1);
      const step = width / count;
      // One colour, the theme's own: lilac in Daylight, soft white in Graphite.
      // A quiet bar is faint and a loud one solid, so the level reads without a rainbow.
      pen.fillStyle = getComputedStyle(scope).getPropertyValue('--primary').trim();
      bars?.forEach((level, index) => {
        const bar = Math.max(ratio, level * (height - 4 * ratio));
        pen.globalAlpha = 0.25 + 0.6 * Math.min(1, level);
        pen.beginPath();
        pen.roundRect(index * step + ratio, height - 2 * ratio - bar, Math.max(ratio, step - 2 * ratio), bar, ratio);
        pen.fill();
      });
      pen.globalAlpha = 1;
    }
    requestAnimationFrame(() => void drawScope());
  };
  void drawScope();

  // The header, the switch and the knobs stay put above the band.
  panel.append(
    top,
    ...(overlay ? [...(readLevels === undefined ? [] : [scope]), vocalRow, stems] : []),
    middle,
    bottom,
  );
  root.append(panel);

  /**
   * Keep the panel inside the player and out of the picture, with no row cut.
   *
   * The card has a soft cap: 60% of the player, never less than 270 px while
   * the Advanced drawer is closed. A card over the cap gives way in a fixed
   * order, and no step ever clips a row:
   *
   *   1. the tail line drops its text and keeps its thin bar;
   *   2. the spacing tightens, in up to three steps: the card's padding and
   *      the gaps between its bands, then the switch, the knobs and Save
   *      audio, then the last few pixels for the shortest players;
   *   3. if the core still does not fit, the cap gives way to it, but never
   *      past the player's height minus 24 px.
   *
   * Only an open Advanced drawer scrolls; with it closed there is no scroller.
   * The card sits 72 px above the player's control bar when the player is
   * tall enough, and slides down over it, to 12 px from the edge, when the
   * player is not: a row over the control bar beats a row cut by the edge.
   */
  const FIT_STEPS = [
    ['normal', 'full'],
    ['normal', 'bar'],
    ['tight', 'bar'],
    ['tighter', 'bar'],
    ['tightest', 'bar'],
  ] as const;

  function fit(): void {
    const height = container.clientHeight;
    if (!overlay || (floating && height <= 0)) {
      return;
    }
    const hard = Math.max(0, height - 24);
    const controls = !controlsRegion.hidden;
    const advancedShown = controls && !advanced.box.hidden && !advanced.body.hidden;
    const cap = Math.min(hard, advancedShown ? height * 0.6 : Math.max(270, height * 0.6));
    const useStep = ([spacing, tailLine]: (typeof FIT_STEPS)[number]): void => {
      panel.dataset['fit'] = spacing;
      panel.dataset['tail'] = tailLine;
    };
    // The band is shown only while there is something in it to show.
    middle.hidden =
      launch.hidden && fileBox.hidden && loading.hidden && errorBox.hidden && (!controls || advanced.box.hidden);
    middle.dataset['scroll'] = 'off';
    panel.style.maxHeight = '';
    if (!floating) {
      return;
    }

    const full = (): number => panel.getBoundingClientRect().height;
    // An open Advanced drawer needs a block of it to scroll in, 44 px at least.
    const needOne = (): number => full() - middle.getBoundingClientRect().height + 44;
    let settled = false;
    for (const step of FIT_STEPS) {
      useStep(step);
      if ((advancedShown ? needOne() : full()) <= cap + 0.01) {
        settled = true;
        break;
      }
    }
    // Nothing fits under the cap, even at the tightest spacing: the core is
    // never in a scroller, so the cap gives way, never past the hard limit.
    const limit = settled ? cap : Math.min(hard, needOne());
    if (advancedShown || (full() > hard && !middle.hidden)) {
      // An open drawer takes the room that is left and scrolls on its own; a
      // state taller than the player with nothing to drop can only scroll.
      middle.dataset['scroll'] = 'on';
    }
    panel.style.maxHeight = `${String(Math.round((advancedShown ? limit : hard) * 100) / 100)}px`;

    const panelHeight = panel.getBoundingClientRect().height;
    const bottom = Math.min(72, Math.max(12, height - 12 - panelHeight));
    host.style.bottom = `${String(bottom)}px`;
  }
  requestFit.current = fit;
  const sizeWatcher = new ResizeObserver(fit);
  sizeWatcher.observe(container);
  fit();

  const keepToSelf = (event: Event): void => {
    event.stopPropagation();
  };

  /**
   * The two shortcuts this extension has, and they are the panel's rather than
   * the page's.
   *
   * There is no document-level key listener anywhere in here: every key the
   * page handled before, it still handles. `[` and `]` only mean anything
   * while the focus is already inside the panel, which is what
   * `root.activeElement` says and the only thing that can say it for a closed
   * root. So they cost the page nothing, and somebody who has just pressed a
   * key button can press the next one without aiming.
   */
  const onKeydown = (event: KeyboardEvent): void => {
    keepToSelf(event);
    if (root.activeElement === null || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const step = event.key === '[' ? -1 : event.key === ']' ? 1 : 0;
    if (step === 0) {
      return;
    }
    event.preventDefault();
    setKey(nudgeKey(semitones, step));
  };

  for (const kind of ['click', 'pointerdown', 'pointerup', 'dblclick', 'contextmenu']) {
    // The player makes a click anywhere in itself mean play or pause.
    host.addEventListener(kind, keepToSelf);
  }
  // A wheel over the card is the card's: the page may still scroll under it,
  // but no player handler hears it as a volume or seek gesture.
  host.addEventListener('wheel', keepToSelf, { passive: true });
  // And it reads arrow keys as seeks, which the level sliders also want.
  host.addEventListener('keydown', onKeydown);
  host.addEventListener('keyup', keepToSelf);

  start.addEventListener('click', () => {
    handlers.onToggle();
  });
  retry.addEventListener('click', () => {
    handlers.onToggle();
  });
  const asksForFile = (): boolean => lastView?.state === 'file' || lastView?.helperProblem === true;
  toSettings.addEventListener('click', () => {
    handlers.onSettings?.();
  });
  toFile.addEventListener('click', () => {
    handlers.onUseFile?.();
  });
  setUp.addEventListener('click', () => {
    handlers.onSettings?.();
  });
  pageAudio.addEventListener('click', () => {
    handlers.onPageAudio?.();
  });
  grant.addEventListener('click', () => {
    const origin = lastView?.grantOrigin;
    if (typeof origin === 'string') {
      handlers.onGrant?.(origin);
    }
  });
  pickFile.addEventListener('click', () => {
    pickInput.click();
  });
  pickInput.addEventListener('change', () => {
    const file = pickInput.files?.[0];
    pickInput.value = '';
    if (file !== undefined) {
      handlers.onFile?.(file);
    }
  });
  // A file dropped anywhere on the card, while it is asking for one.
  panel.addEventListener('dragover', (event) => {
    if (asksForFile()) {
      event.preventDefault();
    }
  });
  panel.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files[0];
    if (file !== undefined && asksForFile()) {
      event.preventDefault();
      handlers.onFile?.(file);
    }
  });
  stop.addEventListener('click', () => {
    handlers.onToggle();
  });
  vocalRow.addEventListener('click', () => {
    handlers.onMode(lastView?.mode === 'instrumental' ? 'original' : 'instrumental');
  });

  // The backing only: the vocal row is the person's guide, not part of the
  // backing. A reset that left a stem muted or soloed would not be a reset, so
  // the switches go back too.
  reset.addEventListener('click', () => {
    for (const stem of STEMS) {
      const control = stemControls.get(stem);
      if (control === undefined) {
        continue;
      }
      control.mute.setAttribute('aria-pressed', 'false');
      control.solo.setAttribute('aria-pressed', 'false');
      control.row.dataset['muted'] = 'false';
      control.row.dataset['soloed'] = 'false';
      paintLevel(control, stemPercent(DEFAULT_LEVELS[stem]));
    }
    paintVocalsRow();
    paintRows();
    handlers.onMix(mixFromControls());
  });

  download.addEventListener('click', () => {
    download.dataset['busy'] = 'true';
    downloadLabel.textContent = 'Making the file…';
    handlers.onDownload();
  });

  /**
   * One line about the export, then gone.
   *
   * The file appears in the downloads bar, which is the real confirmation; this
   * exists for the case that has no file, where the reason would otherwise be
   * nowhere at all.
   */
  function flash(message: string): void {
    download.dataset['busy'] = 'false';
    downloadLabel.textContent = 'Save audio';
    flashRow.textContent = message;
    flashRow.hidden = false;
  }

  function update(view: PanelView): void {
    lastView = view;
    panel.dataset['state'] = view.state;
    launch.hidden = view.state !== 'off';
    fileBox.hidden = view.state !== 'file';
    pageAudio.hidden = !view.pageAudio;
    grant.hidden = view.grantOrigin === null;
    grant.textContent =
      view.grantOrigin === null ? '' : `Allow access to ${grantHost(view.grantOrigin)}`;
    warnRow.textContent = view.warning ?? '';
    warnRow.hidden = view.warning === null;
    toSettings.hidden = !view.helperProblem;
    toFile.hidden = !view.helperProblem && !view.noAudio;
    exits.hidden = toSettings.hidden && toFile.hidden;
    loading.hidden = view.state !== 'preparing' || view.controls;
    controlsRegion.hidden = !view.controls;
    vocalRow.hidden = !view.controls;
    bottom.hidden = !view.controls;
    errorBox.hidden = view.state !== 'error' && view.state !== 'unsupported';
    advanced.box.hidden = !view.showAdvanced;
    if (!view.showAdvanced) {
      advanced.setOpen(false);
    }

    badge.hidden = view.badge === null;
    badgeText.textContent = view.badge ?? '';
    liveDot.hidden = view.badge !== 'Live';
    stop.hidden =
      view.state !== 'preparing' && view.state !== 'ready' && view.state !== 'paused';
    // In the popup the row holds only these two, so with neither it would be an empty band.
    top.hidden = variant === 'popup' && badge.hidden && stop.hidden;

    startLabel.textContent = view.label;
    start.setAttribute('aria-label', view.label);

    const percent = view.progress === null ? null : progressPercent(view.progress);
    loadingTitle.textContent = view.label;
    loadingPercent.textContent = percent === null ? '' : `${String(percent)}%`;
    if (percent !== null) {
      fill.style.width = `${String(percent)}%`;
      bar.setAttribute('aria-valuenow', String(percent));
      bar.setAttribute('aria-valuetext', view.detail ?? `${String(percent)}%`);
    }
    loadingDetail.textContent = view.detail ?? '';
    loadingDetail.hidden = view.detail === null;

    errorTitle.textContent = view.label;
    errorDetail.textContent = view.detail ?? '';
    errorDetail.hidden = view.detail === null;
    errorAdvice.textContent = view.advice ?? '';
    errorAdvice.hidden = view.advice === null;
    retry.hidden = view.state !== 'error';
    unsupportedLink.hidden = !view.unsupportedLink;
    const destructive = view.state === 'error';
    errorBox.classList.toggle('border-destructive/50', destructive);
    errorBox.classList.toggle('border-border', !destructive);
    errorGlyph.classList.toggle('text-destructive', destructive);
    errorGlyph.classList.toggle('text-muted-foreground', !destructive);
    errorGlyph.replaceChildren(icon(destructive ? 'warn' : 'monitor', 'size-4'));

    guideMode = view.mode === 'instrumental';
    vocalRow.setAttribute('aria-checked', String(!guideMode));
    setVocalTrack(!guideMode);

    const tailPercent = percent ?? 0;
    tail.hidden = !(view.state === 'preparing' && view.controls && view.note !== null);
    tailText.textContent =
      view.note === null
        ? ''
        : `${view.note}${percent === null ? '' : ` · ${String(tailPercent)}%`}`;
    if (percent !== null) {
      tailFill.style.width = `${String(tailPercent)}%`;
      tailBar.setAttribute('aria-valuenow', String(tailPercent));
      tailBar.setAttribute('aria-valuetext', view.note ?? `${String(tailPercent)}%`);
    }

    for (const stem of STEMS) {
      const control = stemControls.get(stem);
      if (control === undefined) {
        continue;
      }
      control.mute.setAttribute('aria-pressed', String(view.mix.muted[stem]));
      control.solo.setAttribute('aria-pressed', String(view.mix.soloed[stem]));
      control.row.dataset['muted'] = String(view.mix.muted[stem]);
      control.row.dataset['soloed'] = String(view.mix.soloed[stem]);
      const level = stemPercent(view.mix.levels[stem]);
      // A report arriving mid-move must not pull the level out of the hand
      // that is moving it, and a wheel moves it without focus, so a report
      // just after a turn waits too. The readout still follows.
      if (
        !control.dragging &&
        root.activeElement !== control.level &&
        performance.now() - control.movedAt > 600
      ) {
        paintLevel(control, level);
      } else {
        const showsOff =
          view.mix.muted[stem] && (stem !== 'vocals' || guideMode);
        control.value.textContent = showsOff ? 'off' : String(control.percent);
        control.dim.classList.toggle('opacity-50', showsOff);
      }
    }
    paintVocalsRow();
    paintRows();

    tempoRow.hidden = handlers.onTempo === undefined || view.tempo === undefined;
    if (view.tempo !== undefined) {
      tempo = view.tempo;
      bpm = view.songBpm;
      paintTempo();
    }

    semitones = view.semitones;
    if (root.activeElement !== keyDown && root.activeElement !== keyUp) {
      paintKey(semitones);
    } else {
      keyValue.textContent = view.keyLabel;
    }

    cacheRow.hidden = view.cacheLabel === null;
    cacheRow.dataset['state'] = view.cacheState ?? '';
    cacheRow.textContent = view.cacheLabel ?? '';
    cacheRow.title = view.cacheDetail ?? '';
    cacheRow.classList.toggle('text-destructive', view.cacheState === 'error');
    cacheRow.classList.toggle('text-muted-foreground', view.cacheState !== 'error');

    songSection.hidden = view.songAnalysisState === 'off';
    songDetail.textContent = view.songDetail ?? '';
    songDetail.hidden = view.songDetail === null;
    songFacts.hidden = view.songAnalysisState !== 'ready';
    if (view.songAnalysisState === 'ready') {
      songKeyCell.value.textContent = view.songKey ?? '?';
      songBpmCell.row.hidden = view.songBpm === null;
      songBpmCell.value.textContent = view.songBpm === null ? '' : String(view.songBpm);
      songRangeCell.row.hidden = view.songRange === null;
      songRangeCell.value.textContent = view.songRange ?? '';
    }

    // Duet replaces the single vocal with its two voices, so the one row the
    // pair stands in for steps aside while the pair is on screen.
    vocalsRow.hidden = view.duetHasVoices;
    if (overlay) {
      stems.hidden = !view.controls;
      scope.hidden = !view.controls;
    }

    beta?.update(view);
    fit();
  }

  container.append(host);
  loading.hidden = true;
  controlsRegion.hidden = true;
  bottom.hidden = true;
  errorBox.hidden = true;
  badge.hidden = true;
  stop.hidden = true;
  top.hidden = variant === 'popup';
  paintVocalsRow();
  paintRows();
  paintKey(KEY_DEFAULT);

  return {
    host,

    update,

    flash,

    setTheme(choice) {
      theme = choice;
      paintTheme();
    },

    destroy() {
      scopeRunning = false;
      systemDark.removeEventListener('change', paintTheme);
      sizeWatcher.disconnect();
      host.remove();
    },
  };
}
