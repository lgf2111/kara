import { getChoice, type ThemeChoice } from '@kara/ui/theme-mode';

import { canNudge, clampKey, KEY_DEFAULT, nudgeKey } from './audio/key.ts';
import { isRunning } from './audio/status.ts';
import { debugReportText } from './debug-report.ts';
import { CALL_NAMES, FILE_PART_BYTES, base64Of, PANEL_PORT } from './content/panel-link.ts';
import type { PanelHandlers } from './content/panel.ts';
import type { PanelView } from './content/panel-view.ts';
import {
  cacheUsageView,
  popupView,
  type CacheUsageView,
  type PopupView,
} from './popup/popup-view.ts';
import {
  clearStemCache,
  readStemCacheUsage,
  type PopupCacheUsage,
} from './popup/stem-cache.ts';
import {
  DEBUG_KEY,
  packet,
  STATUS_KEY,
  type PipelineDebug,
  type PlayMode,
  type Request,
  type StatusReport,
  type StoredDebug,
  type StoredStatus,
} from './protocol.ts';
import { reasonText } from './reason.ts';
import { parseSettings, SETTINGS_KEY } from './settings.ts';
import { readSettings, writeSettings } from './settings-store.ts';
import { writeTheme } from './theme-store.ts';
import { updateAvailable } from './update.ts';
import {
  askForSite,
  builtInSites,
  injectPanel,
  panelIn,
  readSites,
  setSite,
  siteOrigin,
  sitePattern,
} from './sites.ts';

/**
 * The toolbar popup's data layer: the tab, the last status report, storage and
 * the commands. Everything it decides to say comes from `popup/popup-view.ts`,
 * and everything it draws is the React tree in `popup/App.tsx`.
 *
 * Separating these is what lets the visual harness feed one plain state object
 * to the same components the extension ships. There is no DOM in this file: no
 * `need()`, no selectors and no nodes that a listener can outlive.
 *
 * The state it shows is the last status report, which the service worker
 * leaves in `chrome.storage.session` as it routes it. A popup cannot have been
 * listening when the report went past — it did not exist — so it reads the
 * last one and then follows `chrome.storage.onChanged`, which is a push: the
 * progress bar moves on its own, four times a second, with nobody polling
 * anything.
 */

/** How often the debug state is fetched while the popup is open, in ms. */
const DEBUG_TICK_MS = 2000;

/** The one site link in the popup, and the reason `chrome.tabs.create` exists. */
export const STUDIO_URL = 'https://kara.leeguanfeng.com/';

/** Feedback is a GitHub issue, with the redacted debug report already in it. */
const FEEDBACK_URL = 'https://github.com/lgf2111/kara/issues/new';
/** GitHub refuses very long addresses; a report is a few kB, this leaves room. */
const FEEDBACK_REPORT_LIMIT = 6000;

export function feedbackUrl(report: string): string {
  const body =
    'What happened, and what did you expect?\n\n\n' +
    '<details><summary>Debug report (no audio, no video address)</summary>\n\n```\n' +
    report.slice(0, FEEDBACK_REPORT_LIMIT) +
    '\n```\n</details>\n';
  return `${FEEDBACK_URL}?${new URLSearchParams({ title: 'Feedback: ', body }).toString()}`;
}

export interface PopupUiState {
  /** Checking is the short window before the tab and the settings are read. */
  readonly phase: 'checking' | 'ready';
  /** Null while checking; the view's own state once the popup knows the tab. */
  readonly view: PopupView | null;
  /** A start that has been asked for and not yet answered. */
  readonly starting: boolean;
  /** A failure caught in the popup itself, such as storage refusing to open. */
  readonly failure: string | null;
  readonly showAdvanced: boolean;
  /** The update-check setting, or null in the Web Store edition, which Chrome updates. */
  readonly checkUpdates: boolean | null;
  /** The latest GitHub release is a newer build than this one. */
  readonly updateAvailable: boolean;
  /** The stem cache's rows, or null until its first read answers. */
  readonly cache: CacheUsageView | null;
  /** A transient line under the cache row. */
  readonly cacheNote: string | null;
  /** The result of the last copy, or null before one. */
  readonly copyNote: string | null;
  /** The selected report when the clipboard is unavailable. */
  readonly debugText: string | null;
  /** The page's panel, while the tab has a video Kara is following. */
  readonly panel: PanelView | null;
}

export interface PopupController {
  getState(): PopupUiState;
  subscribe(listener: () => void): () => void;
  start(): void;
  stop(): void;
  retry(): void;
  setKey(semitones: number): void;
  nudgeKey(direction: -1 | 1): void;
  setShowAdvanced(show: boolean): void;
  setCheckUpdates(on: boolean): void;
  /** Re-reads the unpacked folder, after a new zip was unpacked over it. */
  reload(): void;
  /** The light/dark toggle was pressed; the panel over the video follows it. */
  setTheme(choice: ThemeChoice): void;
  /** On plays the video's own sound; off takes the vocal out. */
  setOriginalTrack(on: boolean): void;
  clearCache(): void;
  copyReport(): void;
  /** Opens a new feedback issue with the debug report filled in. */
  sendFeedback(): void;
  openStudio(): void;
  /** The page that says how the audio gets in. */
  openAudioSource(): void;
  /** Asks Chrome for this site and puts the panel in the tab, granted or not. */
  showOnSite(): void;
  removeSite(): void;
  /** What the page's panel does when clicked here: each goes to the tab. */
  panelHandlers(): PanelHandlers;
  /** Follows the page's one-line notes, such as a finished export. */
  onFlash(listener: (message: string) => void): () => void;
  /** The visualizer's bars of what is heard now, or null with nothing playing. */
  levels(): Promise<readonly number[] | null>;
}

export function createPopupController(): PopupController {
  let tabId: number | null = null;
  let url: string | undefined;
  let siteOn = false;
  let siteGranted = false;
  let report: StatusReport | null = null;
  /** The remembered default, until a report says what is actually playing. */
  let key = KEY_DEFAULT;
  /** A start that has been asked for and not yet answered. */
  let starting = false;
  let failure: string | null = null;
  /** The debug state as the offscreen document last sent it, or null for none. */
  let pipeline: PipelineDebug | null = null;
  /** Whether the tab and the stored report have been read at least once. */
  let opened = false;
  /** The setting that decides whether the advanced section exists at all. */
  let showAdvanced = false;
  /** Only the GitHub edition, the one with a site built in, is unpacked by hand. */
  let canUpdate = false;
  let checkUpdates = true;
  let newer = false;
  /** The stem cache's usage, or null when it could not be read. */
  let cacheStats: PopupCacheUsage | null = null;
  let cacheKnown = true;
  let cacheBusy = false;
  /** A transient clear message, kept above the section's own detail line. */
  let cacheNote: string | null = null;
  let copyNote: string | null = null;
  let debugText: string | null = null;

  const listeners = new Set<() => void>();
  let panel: PanelView | null = null;
  let port: chrome.runtime.Port | null = null;
  const flashListeners = new Set<(message: string) => void>();

  /** Opens the line to the tab's content script, which sends its panel's view. */
  function connectPanel(tab: number): void {
    port = chrome.tabs.connect(tab, { name: PANEL_PORT });
    port.onMessage.addListener((raw: unknown) => {
      const message = raw as {
        type?: unknown;
        view?: unknown;
        message?: unknown;
      };
      if (message.type === 'view') {
        panel = (message.view ?? null) as PanelView | null;
        emit();
      } else if (message.type === 'flash' && typeof message.message === 'string') {
        for (const listener of flashListeners) {
          listener(message.message);
        }
      }
    });
    port.onDisconnect.addListener(() => {
      // No content script in the tab: the popup's own controls stay.
      void chrome.runtime.lastError;
      port = null;
      panel = null;
      emit();
    });
  }

  /** Sends a chosen file to the tab in parts; a port message is JSON. */
  async function sendFile(file: File): Promise<void> {
    const count = Math.max(1, Math.ceil(file.size / FILE_PART_BYTES));
    for (let index = 0; index < count; index += 1) {
      const data = await base64Of(
        file.slice(index * FILE_PART_BYTES, (index + 1) * FILE_PART_BYTES),
      );
      port?.postMessage({
        type: 'file-part',
        index,
        count,
        data,
        name: file.name,
        mimeType: file.type,
      });
    }
  }

  function view(): PopupView {
    return popupView({ report, url, key, pipeline, siteOn, siteGranted });
  }

  function cacheView(): CacheUsageView {
    return cacheUsageView(cacheKnown ? cacheStats : null, {
      busy: cacheBusy,
      running: report !== null && isRunning(report.status),
    });
  }

  function buildState(): PopupUiState {
    return {
      phase: opened ? 'ready' : 'checking',
      view: opened ? view() : null,
      starting,
      failure,
      showAdvanced,
      checkUpdates: canUpdate ? checkUpdates : null,
      updateAvailable: canUpdate && checkUpdates && newer,
      cache: opened ? cacheView() : null,
      cacheNote,
      copyNote,
      debugText,
      panel,
    };
  }

  // React reads this exact object until something changes, so a render cannot
  // see a new snapshot without an event that says it should.
  let snapshot = buildState();

  function state(): PopupUiState {
    return snapshot;
  }

  function emit(): void {
    snapshot = buildState();
    for (const listener of listeners) {
      listener();
    }
  }

  function send(body: Request): void {
    chrome.runtime.sendMessage(packet('background', body, tabId)).catch(() => undefined);
  }

  /** The stored report, if it belongs to the tab this popup was opened over. */
  function take(stored: unknown): void {
    const value = stored as StoredStatus | undefined;
    report = value !== undefined && value.tabId === tabId ? value.report : null;
  }

  function takeDebug(stored: unknown): void {
    const value = stored as StoredDebug | undefined;
    pipeline = value !== undefined && value.tabId === tabId ? value.pipeline : null;
  }

  /**
   * Asks the offscreen document for its debug state, which comes back through
   * the service worker into session storage.
   *
   * Asked for in advance rather than on the button, because the clipboard is
   * only granted inside the click that pressed it: a copy that awaited a
   * message first would have lost the gesture by the time it had anything to
   * copy.
   */
  function askForDebug(): void {
    chrome.runtime
      .sendMessage(packet('offscreen', { type: 'debug' }, tabId))
      .catch(() => undefined);
  }

  async function refreshCache(): Promise<void> {
    try {
      cacheStats = await readStemCacheUsage();
      cacheKnown = true;
    } catch {
      cacheStats = null;
      cacheKnown = false;
    }
    emit();
  }

  function clearStemCacheNow(): void {
    if (cacheBusy) {
      return;
    }
    cacheBusy = true;
    cacheNote = 'Clearing the saved stems…';
    emit();
    void clearStemCache()
      .then(() => {
        cacheNote = 'Saved stems removed. Scores and settings are untouched.';
      })
      .catch(() => {
        cacheNote = 'The cache could not be cleared.';
      })
      .finally(() => {
        cacheBusy = false;
        void refreshCache();
      });
  }

  /**
   * Copies the report, redacted by `debug-report.ts`: an origin and no page
   * address beyond it, no video id, and nothing that is or was audio.
   */
  function reportText(): string {
    return debugReportText(
      {
        atMs: Date.now(),
        url,
        status: report,
        pipeline,
        version: chrome.runtime.getManifest().version,
      },
      navigator.userAgent,
    );
  }

  function copyReport(): void {
    const text = reportText();
    copyNote = 'Copied.';
    debugText = null;
    emit();
    const clipboard = navigator.clipboard;
    if (clipboard === undefined) {
      copyNote = 'Select the text below and copy it.';
      debugText = text;
      emit();
      return;
    }
    clipboard.writeText(text).catch(() => {
      // No clipboard, which some Chrome builds and policies answer with. The
      // text itself is the fallback, selected in the component so one
      // keystroke takes it.
      copyNote = 'Select the text below and copy it.';
      debugText = text;
      emit();
    });
  }

  function start(): void {
    if (tabId === null) {
      return;
    }
    starting = true;
    failure = null;
    emit();
    send({ type: 'request-start', tabId });
    starting = false;
    emit();
  }

  /**
   * The key, in two places at once: the session that is playing, by command,
   * and the remembered default, by storage.
   *
   * Both, because the popup is where a decision rather than a nudge is made.
   * The command goes through the service worker's relay rather than being left
   * to the offscreen document's storage watcher on purpose — the panel in the
   * page can move the key too, without touching the default, and a watcher
   * pushing the stored value would undo that.
   */
  function setKey(semitones: number): void {
    key = clampKey(semitones);
    if (report !== null) {
      report = { ...report, semitones: key };
    }
    emit();
    if (tabId !== null) {
      chrome.runtime
        .sendMessage(packet('offscreen', { type: 'key', semitones: key }, tabId))
        .catch(() => undefined);
    }
    writeSettings({ key }).catch(() => undefined);
  }

  function setOriginalTrack(on: boolean): void {
    if (report === null) {
      return;
    }
    const mode: PlayMode = on ? 'original' : 'instrumental';
    report = { ...report, mode };
    emit();
    if (tabId !== null) {
      chrome.runtime
        .sendMessage(packet('offscreen', { type: 'mode', mode }, tabId))
        .catch(() => undefined);
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && Object.hasOwn(changes, STATUS_KEY)) {
      take(changes[STATUS_KEY]?.newValue);
      emit();
    }
    if (area === 'session' && Object.hasOwn(changes, DEBUG_KEY)) {
      takeDebug(changes[DEBUG_KEY]?.newValue);
      emit();
    }
    if (area === 'sync' && Object.hasOwn(changes, SETTINGS_KEY)) {
      const settings = parseSettings(changes[SETTINGS_KEY]?.newValue);
      key = settings.key;
      showAdvanced = settings.showAdvanced;
      checkUpdates = settings.checkUpdates;
      emit();
    }
  });

  function checkForUpdate(): void {
    if (canUpdate && checkUpdates) {
      updateAvailable()
        .then((available) => {
          newer = available;
          emit();
        })
        .catch(() => undefined);
    }
  }

  async function open(): Promise<void> {
    // The popup's own copy is the one the toggle wrote; a choice made before
    // the panel could follow it is only in localStorage, so copy it across.
    const theme = getChoice();
    if (theme !== null) {
      writeTheme(theme).catch(() => undefined);
    }
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    tabId = tab?.id ?? null;
    url = tab?.url;
    const origin = siteOrigin(url);
    if (origin !== null && tabId !== null) {
      siteGranted =
        (await readSites()).includes(origin) &&
        (await chrome.permissions.contains({ origins: [sitePattern(origin)] }));
      siteOn = siteGranted || (await panelIn(tabId));
      if (siteOn) {
        connectPanel(tabId);
      }
    }
    const settings = await readSettings();
    key = settings.key;
    showAdvanced = settings.showAdvanced;
    checkUpdates = settings.checkUpdates;
    canUpdate = builtInSites().length > 0;
    checkForUpdate();
    await refreshCache();
    take((await chrome.storage.session.get(STATUS_KEY))[STATUS_KEY]);
    takeDebug((await chrome.storage.session.get(DEBUG_KEY))[DEBUG_KEY]);
    opened = true;
    emit();
    // And keep it fresh while this window is open, so the button always has
    // something current to copy.
    askForDebug();
    setInterval(askForDebug, DEBUG_TICK_MS);
  }

  open().catch((cause: unknown) => {
    failure = reasonText(cause);
    opened = true;
    emit();
  });

  return {
    getState: state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    stop() {
      send({ type: 'request-stop' });
      report = null;
      emit();
    },
    retry() {
      start();
    },
    setKey,
    nudgeKey(direction) {
      const semitones = nudgeKey(view().semitones, direction);
      if (canNudge(view().semitones, direction)) {
        setKey(semitones);
      }
    },
    setShowAdvanced(value) {
      showAdvanced = value;
      emit();
      writeSettings({ showAdvanced: value }).catch(() => undefined);
    },
    setCheckUpdates(value) {
      checkUpdates = value;
      emit();
      checkForUpdate();
      writeSettings({ checkUpdates: value }).catch(() => undefined);
    },
    reload() {
      chrome.runtime.reload();
    },
    setTheme(choice) {
      writeTheme(choice).catch(() => undefined);
    },
    panelHandlers() {
      const calls = Object.fromEntries(
        CALL_NAMES.map((name) => [
          name,
          (arg?: unknown) => {
            port?.postMessage({ type: 'call', name, arg });
          },
        ]),
      );
      return {
        ...calls,
        onFile: (file: File) => {
          void sendFile(file);
        },
      } as unknown as PanelHandlers;
    },
    onFlash(listener) {
      flashListeners.add(listener);
      return () => {
        flashListeners.delete(listener);
      };
    },
    async levels() {
      const bars: unknown = await chrome.runtime
        .sendMessage(packet('offscreen', { type: 'levels' }, tabId))
        .catch(() => null);
      return Array.isArray(bars) && bars.every((bar) => typeof bar === 'number') ? bars : null;
    },
    setOriginalTrack,
    clearCache: clearStemCacheNow,
    copyReport,
    sendFeedback() {
      void chrome.tabs.create({ url: feedbackUrl(reportText()) });
    },
    openStudio() {
      // A tab rather than this popup: separating a song takes minutes, and a
      // popup that closes the moment focus moves is the wrong place to do it.
      void chrome.tabs.create({ url: STUDIO_URL });
    },
    openAudioSource() {
      void chrome.tabs.create({
        url: chrome.runtime.getURL('onboarding.html#sources'),
      });
    },
    showOnSite() {
      const origin = siteOrigin(url);
      const tab = tabId;
      if (origin === null || tab === null) {
        return;
      }
      // The request comes first, while this click still counts as a gesture;
      // a grant is finished by the service worker, since the prompt may close this.
      void askForSite(origin, tab);
      chrome.permissions
        .request({ origins: [sitePattern(origin)] })
        .then(async (granted) => {
          if (!granted) {
            // Refused: the click's activeTab still shows the panel on this tab, once.
            await injectPanel(tab);
          }
          siteOn = true;
          siteGranted = granted;
          emit();
        })
        .catch((cause: unknown) => {
          failure = reasonText(cause);
          emit();
        });
    },
    removeSite() {
      const origin = siteOrigin(url);
      if (origin === null) {
        return;
      }
      siteGranted = false;
      emit();
      void setSite(origin, false).then(() =>
        chrome.permissions.remove({ origins: [sitePattern(origin)] }),
      );
    },
  };
}
