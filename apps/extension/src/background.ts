import {
  DEBUG_KEY,
  IDLE_REPORT,
  packet,
  packetFor,
  STATUS_KEY,
  type PipelineDebug,
  type Report,
  type Status,
  type StatusReport,
  type StoredDebug,
  type StoredStatus,
  type StreamInfo,
  type ExportResult,
  MAX_SONG_ID_LENGTH,
} from './protocol.ts';
import { readDuetConfig, watchDuetConfig } from './duet-store.ts';
import { reasonText } from './reason.ts';
import { readSettings, watchSettings } from './settings-store.ts';
import { pageKey } from './content/page.ts';
import { accessPattern, audioUrl, healthUrl, HELPER_PROBLEM, NEEDS_ACCESS, NO_AUDIO, stemsUrl } from './source.ts';
import { readPageMemory, readSource } from './source-store.ts';
import { finishSite, setSite, siteOrigin, SITES_KEY, syncPanelScript } from './sites.ts';
import { SITE_RULE } from './manifest.ts';
import { readRules, syncRules } from './rules.ts';

/**
 * The service worker: the tab, the offscreen document, and the routing.
 *
 * It holds the three things only it can hold. The tab, because `chrome.tabs`
 * exists nowhere else, so a report that has to reach the page has to come
 * through here. The offscreen document's existence, because creating one is a
 * service worker's job. And the audio stream the page reported, so that a
 * start asked for later has something to work with.
 *
 * What it no longer holds is the user gesture: there is no tab capture to
 * grant any more, so a start is a start whoever asked — the popup's button or
 * the panel in the page. The popup stays because it is the one place a person
 * can find the state of the session without a video playing.
 *
 * It holds no audio and no state worth losing. A Manifest V3 service worker is
 * killed whenever Chrome feels like it, including while the offscreen document
 * is still playing, so which tab the session belongs to lives in
 * `chrome.storage.session`
 * rather than in a variable here.
 *
 * Routing is asymmetric, which is worth knowing before looking for the other
 * half. A `chrome.runtime` message from a content script already reaches every
 * extension context, the offscreen document included, so a command travelling
 * towards the audio needs no help: the envelope's address is what keeps the
 * wrong context from acting on it. A report travelling back does need help,
 * because reaching a tab means `chrome.tabs.sendMessage`, and that is here.
 */

const OFFSCREEN_PAGE = 'offscreen.html';
/**
 * `WORKERS`, not `AUDIO_PLAYBACK`, and the difference is the whole session.
 *
 * Chrome closes an offscreen document created with `AUDIO_PLAYBACK` thirty
 * seconds after it stops making sound. Preparing is minutes of silence by
 * design — the video is still the sound being heard — so that reason would
 * kill a session in the middle of the model load. Every other reason is
 * lifetime-free, and this one is honest: the document owns the separation
 * worker as well as the audio context.
 *
 * `USER_MEDIA` is there for the microphone desk. A microphone is only opened
 * when a person asks for monitoring, recording or practice, and has already
 * granted it from the popup; the document itself makes no request until then.
 * All three share one stream. The reasons keep the document alive for the
 * session rather than tying it to sound or to a device.
 */
const OFFSCREEN_REASONS = ['WORKERS', 'USER_MEDIA', 'BLOBS'] as const;
const JUSTIFICATION =
  'Reading, separating and playing a video audio track needs fetch, an ' +
  'AudioContext and a dedicated worker; the microphone desk and pitch practice ' +
  'need user media, and a finished recording becomes a Blob URL for the ' +
  'service worker to download. A service worker has none of these.';

const SESSION_KEY = 'kara.session';

/**
 * Where an audio address a page reported is left, per tab and per page.
 *
 * A source rule reports the address for the page it ran on, which can be a
 * moment ahead of, or behind, the address bar. Each one is filed under its own
 * page, so a start asks for the page in the address bar and gets exactly that
 * one. It is a few hundred bytes of address, never audio.
 */
const STREAM_PREFIX = 'kara.stream.';

function streamPrefix(tabId: number): string {
  return `${STREAM_PREFIX}${String(tabId)}.`;
}

function streamKey(tabId: number, songId: string): string {
  return `${streamPrefix(tabId)}${songId}`;
}

interface StoredStream {
  readonly tabId: number;
  readonly stream: StreamInfo;
}

interface Session {
  readonly tabId: number;
  /** The page the running session belongs to. */
  readonly page: string | null;
}

/**
 * A page's song id: a hash of its page key, so the same page finds its cached
 * stems again and the id is safe to use as a file name.
 */
async function pageSongId(page: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(page));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `page-${hex}`.slice(0, MAX_SONG_ID_LENGTH);
}

const BADGE: Readonly<Record<Status, string>> = {
  idle: '',
  preparing: '...',
  ready: '♪',
  paused: '||',
  unsupported: '!',
  error: '!',
};

const TITLE: Readonly<Record<Status, string>> = {
  idle: 'Kara: take the vocal out',
  preparing: 'Kara: reading and separating',
  ready: 'Kara: ready — toggle the vocal',
  paused: 'Kara: paused with the video',
  unsupported: 'Kara: this machine cannot do it',
  error: 'Kara: something went wrong',
};

async function session(): Promise<Session | null> {
  const stored = await chrome.storage.session.get(SESSION_KEY);
  const value = stored[SESSION_KEY] as Partial<Session> | undefined;
  if (typeof value?.tabId !== 'number') {
    return null;
  }
  return {
    tabId: value.tabId,
    page: typeof value.page === 'string' ? value.page : null,
  };
}

async function remember(value: Session | null): Promise<void> {
  if (value === null) {
    await chrome.storage.session.remove(SESSION_KEY);
    return;
  }
  await chrome.storage.session.set({ [SESSION_KEY]: value });
}

async function rememberedStream(tabId: number, songId: string): Promise<StreamInfo | null> {
  const key = streamKey(tabId, songId);
  const stored = await chrome.storage.session.get(key);
  const value = stored[key] as Partial<StoredStream> | undefined;
  if (value === undefined || value.tabId !== tabId || typeof value.stream !== 'object') {
    return null;
  }
  const stream = value.stream;
  if (
    stream.videoId !== songId ||
    typeof stream.url !== 'string' ||
    !/^https?:\/\//iu.test(stream.url) ||
    typeof stream.mimeType !== 'string'
  ) {
    return null;
  }
  return stream;
}

async function keepStream(
  tabId: number,
  page: string,
  reported: Omit<StreamInfo, 'videoId'>,
): Promise<void> {
  const videoId = await pageSongId(page);
  // Only what the page may say: never a helper or file origin, never stems.
  const stream: StreamInfo = {
    videoId,
    url: reported.url,
    mimeType: reported.mimeType,
    origin: reported.origin === 'page' ? 'page' : 'rule',
    ...(reported.contentLength === undefined ? {} : { contentLength: reported.contentLength }),
    ...(reported.title === undefined ? {} : { title: reported.title }),
  };
  const stored: StoredStream = { tabId, stream };
  await chrome.storage.session.set({ [streamKey(tabId, videoId)]: stored });
}

/**
 * Forgets every stream a tab has reported, which is what closing it means.
 *
 * A page's key is left behind when the tab moves on, on purpose: the next
 * page's address may already be here, and coming back to the same page must
 * find its address again.
 */
async function forgetStreams(tabId: number): Promise<void> {
  const prefix = streamPrefix(tabId);
  const all = await chrome.storage.session.get(null);
  const keys = Object.keys(all).filter((key) => key.startsWith(prefix));
  if (keys.length > 0) {
    await chrome.storage.session.remove(keys);
  }
}

function keepStatus(report: StatusReport, tabId: number | null): void {
  const stored: StoredStatus = { tabId, report };
  chrome.storage.session.set({ [STATUS_KEY]: stored }).catch(() => undefined);
}

function keepDebug(pipeline: PipelineDebug, tabId: number | null): void {
  const stored: StoredDebug = { tabId, pipeline };
  chrome.storage.session.set({ [DEBUG_KEY]: stored }).catch(() => undefined);
}

function send(message: unknown): void {
  chrome.runtime.sendMessage(message).catch(() => undefined);
}

async function offscreenOpen(): Promise<boolean> {
  // `chrome.offscreen.hasDocument()` is Chrome 150+. The manifest promises
  // 120, and `runtime.getContexts` has been there since 116.
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PAGE)],
  });
  return contexts.length > 0;
}

async function ensureOffscreen(): Promise<void> {
  if (await offscreenOpen()) {
    return;
  }
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PAGE,
      reasons: [...OFFSCREEN_REASONS],
      justification: JUSTIFICATION,
    });
  } catch (cause) {
    // Two starts in quick succession race here, and one document is all that
    // was wanted anyway.
    if (!(await offscreenOpen())) {
      throw cause;
    }
  }
}

async function show(status: Status, tabId: number | null): Promise<void> {
  const title = TITLE[status];
  const text = BADGE[status];
  try {
    if (tabId === null) {
      await chrome.action.setTitle({ title });
      await chrome.action.setBadgeText({ text });
      return;
    }
    await chrome.action.setTitle({ tabId, title });
    await chrome.action.setBadgeText({ tabId, text });
  } catch {
    // The tab closed between the report and the label, so there is no badge to
    // set; that is not worth an unhandled rejection.
  }
}

async function stop(): Promise<void> {
  const active = await session();
  // Wait for the offscreen document to finish stopping. A take being recorded
  // is flushed and handed to the downloader in that window; closing the
  // document first would cut the file off at its last chunk.
  const stopping = active?.tabId ?? null;
  try {
    await Promise.race([
      chrome.runtime.sendMessage(packet('offscreen', { type: 'stop' }, stopping)),
      new Promise<void>((resolve) => {
        // A start still in preparation is queued ahead of the stop. Waiting
        // for it to finish would hold the document open for no reason; the
        // recording can only exist after a start has returned.
        setTimeout(resolve, 3000);
      }),
    ]);
  } catch {
    // The document may already be gone. Closing it below is the backstop.
  }
  await remember(null);
  if (await offscreenOpen()) {
    await chrome.offscreen.closeDocument();
  }
  await show('idle', active?.tabId ?? null);
  // The offscreen document says this for itself when it stops cleanly, but it
  // is being closed in the same breath, so neither the panel in the page nor a
  // popup can be left waiting to hear it.
  keepStatus(IDLE_REPORT, active?.tabId ?? null);
  if (active !== null) {
    chrome.tabs
      .sendMessage(active.tabId, packet('tab', IDLE_REPORT, active.tabId))
      .catch(() => undefined);
  }
}

/**
 * Starts a session on one tab, stopping whatever was running first.
 *
 * One at a time, because the model only fits on the GPU once.
 */
async function start(tabId: number, page: string, stream: StreamInfo): Promise<void> {
  const active = await session();
  if (active !== null && active.tabId !== tabId) {
    await stop();
  }
  await ensureOffscreen();
  await remember({ tabId, page });
  await show('preparing', tabId);
  // The offscreen document cannot read storage, so it is told the settings.
  const [settings, duet] = await Promise.all([readSettings(), readDuetConfig()]);
  send(packet('offscreen', { type: 'start', stream, tabId, key: settings.key, duet }, tabId));
}

/** Whether Kara may read from the origin of this address; the origin when not. */
async function mayRead(url: string): Promise<string | null> {
  const origin = new URL(url).origin;
  return (await chrome.permissions.contains({ origins: [accessPattern(origin)] })) ? null : origin;
}

/** Whether the person's helper answers its health check, briefly. */
async function helperAnswers(base: string): Promise<boolean> {
  const url = healthUrl(base);
  if (url === null) {
    return false;
  }
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(1500) })).status === 200;
  } catch {
    return false;
  }
}

/**
 * Where this page's audio comes from: the file just handed over, the page's
 * own media the person clicked for, their helper if it answers, an address
 * their source rule reported, then a file used on this page before. Null when
 * none applies, with the reason in `why`.
 */
async function chooseStream(
  tabId: number,
  page: string,
  asked: 'file' | 'page' | undefined,
): Promise<{ stream: StreamInfo | null; why: string }> {
  const songId = await pageSongId(page);
  // The offscreen document names a file by its own hash; this id is a stand-in.
  const file: StreamInfo = { videoId: songId, url: '', mimeType: 'audio/*', origin: 'file' };
  if (asked === 'file') {
    return { stream: file, why: '' };
  }
  const reported = await rememberedStream(tabId, songId);
  if (asked === 'page') {
    return reported?.origin === 'page'
      ? { stream: reported, why: '' }
      : { stream: null, why: `${NO_AUDIO}: the video is not playing an address Kara can read.` };
  }
  const setting = await readSource();
  if (setting.helper !== null) {
    if ((await mayRead(setting.helper)) !== null) {
      return { stream: null, why: `${NEEDS_ACCESS} ${setting.helper}` };
    }
    const url = audioUrl(setting.helper, page);
    const stems = stemsUrl(setting.helper, page);
    if (url !== null && stems !== null && (await helperAnswers(setting.helper))) {
      return {
        stream: { videoId: songId, url, mimeType: 'audio/*', origin: 'helper', stemsUrl: stems },
        why: '',
      };
    }
  }
  if (reported?.origin === 'rule') {
    return { stream: reported, why: '' };
  }
  const memory = await readPageMemory(page);
  if (memory !== null) {
    return { stream: { ...file, videoId: memory.songId }, why: '' };
  }
  if (setting.helper !== null) {
    return { stream: null, why: `${HELPER_PROBLEM} could not be reached at ${setting.helper}.` };
  }
  return { stream: null, why: `${NO_AUDIO}: set up an audio source, or choose a file.` };
}

async function asked(tabId: number | null, source: 'file' | 'page' | undefined): Promise<void> {
  if (tabId === null) {
    return;
  }
  let page: string | null;
  try {
    page = pageKey((await chrome.tabs.get(tabId)).url ?? '');
  } catch {
    // The tab closed between the request and the read, so there is nothing to
    // start on it and nothing worth reporting either.
    return;
  }
  const fail = (reason: string): void => {
    const report: StatusReport = { ...IDLE_REPORT, status: 'error', reason };
    keepStatus(report, tabId);
    chrome.tabs.sendMessage(tabId, packet('tab', report, tabId)).catch(() => undefined);
  };
  try {
    if (page === null) {
      fail('this page has no address Kara can use');
      return;
    }
    const { stream, why } = await chooseStream(tabId, page, source);
    if (stream === null) {
      fail(why);
      return;
    }
    // A rule's or the page's address is read by Kara itself, so its host must
    // be one the person allowed. The panel offers the Allow button.
    const blocked =
      stream.origin === 'rule' || stream.origin === 'page' ? await mayRead(stream.url) : null;
    if (blocked !== null) {
      fail(`${NEEDS_ACCESS} ${blocked}`);
      return;
    }
    await start(tabId, page, stream);
  } catch (cause) {
    await show('idle', tabId);
    fail(reasonText(cause));
  }
}

function relay(report: Report | ExportResult, tabId: number | null): void {
  if (report.type === 'status') {
    void show(report.status, tabId);
    keepStatus(report, tabId);
  }
  if (report.type === 'debug-log') {
    // Left where a popup can read it synchronously: its copy button has to
    // answer inside the click that pressed it, so what it copies has to be
    // something it already has. Not sent on to the tab — the page has no use
    // for it and no business holding one.
    keepDebug(report.pipeline, tabId);
    return;
  }
  if (tabId !== null) {
    chrome.tabs.sendMessage(tabId, packet('tab', report, tabId)).catch(() => undefined);
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  const received = packetFor('background', message);
  if (received === null) {
    return false;
  }
  const body = received.body;
  if (
    body.type === 'status' ||
    body.type === 'metrics' ||
    body.type === 'debug-log' ||
    body.type === 'practice-analysis' ||
    body.type === 'practice-live' ||
    body.type === 'song-analysis'
  ) {
    relay(body, received.tabId);
  }
  if (body.type === 'request-start') {
    void asked(body.tabId ?? sender.tab?.id ?? null, body.source);
  }
  if (body.type === 'request-settings') {
    chrome.tabs.create({ url: chrome.runtime.getURL('onboarding.html') }).catch(() => undefined);
  }
  if (body.type === 'request-grant') {
    // A content script cannot ask for a permission, and the request needs a
    // click in an extension page: a small window with one Allow button.
    openGrant(body.origin);
  }
  if (body.type === 'request-prepare') {
    // The page is about to send a chosen file, and the offscreen document is
    // where it goes. The answer says it is there.
    ensureOffscreen().then(
      () => {
        sendResponse(true);
      },
      () => {
        sendResponse(false);
      },
    );
    return true;
  }
  if (body.type === 'request-stream') {
    // The tab is whoever sent it: a stream belongs to the page that found it.
    const tabId = sender.tab?.id;
    const page = pageKey(body.page);
    if (tabId !== undefined && page !== null && /^https?:\/\//iu.test(body.stream.url)) {
      keepStream(tabId, page, body.stream).catch(() => undefined);
    }
  }
  if (body.type === 'export-done') {
    // One answer about one action: worth the tab knowing, nothing to store.
    relay(body, received.tabId ?? sender.tab?.id ?? null);
  }
  if (body.type === 'request-download') {
    // The offscreen document cannot call `chrome.downloads`, so it hands the
    // finished take over as an object URL and this context saves it. Only a
    // local blob is accepted: this route must never become a fetch of
    // something on the network. The URL is revoked by the offscreen document
    // after the download has started.
    if (!body.url.startsWith('blob:')) {
      return false;
    }
    chrome.downloads
      .download({
        url: body.url,
        filename: body.filename,
        saveAs: false,
        conflictAction: 'uniquify',
      })
      .catch((cause: unknown) => {
        console.error('kara: the recording could not be saved:', reasonText(cause));
      });
  }
  if (body.type === 'request-stop') {
    stop().catch((cause: unknown) => {
      console.error('kara:', reasonText(cause));
    });
  }
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void forgetStreams(tabId);
  void (async () => {
    if ((await session())?.tabId === tabId) {
      await stop();
    }
  })();
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  void (async () => {
    const active = await session();
    if (active === null || active.tabId !== tabId || change.url === undefined) {
      return;
    }
    // A changed fragment is the same page. Anything else is another page,
    // and a session belongs to one page: it ends here.
    if (active.page !== null && pageKey(change.url) === active.page) {
      return;
    }
    send(packet('offscreen', { type: 'stop' }, tabId));
    void stop();
  })();
});

watchSettings((settings) => {
  session()
    .then((active) => {
      if (active !== null) {
        send(packet('offscreen', { type: 'key', semitones: settings.key }, active.tabId));
      }
    })
    .catch(() => undefined);
});

/** The grant window for one origin, opened from the panel's Allow button. */
function openGrant(origin: string): void {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return;
  }
  const page = chrome.runtime.getURL(`onboarding.html?grant=${encodeURIComponent(url.origin)}`);
  chrome.windows.create({ url: page, type: 'popup', width: 420, height: 320 }).catch(() => undefined);
}

/**
 * A Save in the popup reaches a session that is already running, so the next
 * Duet press uses the new URL and token without a restart. The token is never
 * logged; only the offscreen document receives it.
 */
watchDuetConfig((config) => {
  session()
    .then((active) => {
      if (active !== null) {
        send(packet('offscreen', { type: 'duet-config', config }, active.tabId));
      }
    })
    .catch(() => undefined);
});

// First run: ask how the audio gets in, once.
chrome.runtime.onInstalled.addListener((details) => {
  syncPanelScript().catch(() => undefined);
  // An update or reload can leave the person's rules unregistered; put them back.
  readRules().then(syncRules).catch(() => undefined);
  if (details.reason === 'install') {
    // The GitHub edition's built-in rule is already granted its pages; listing them puts the panel there.
    const rule = chrome.runtime.getManifest().content_scripts?.find((script) => script.js?.includes(SITE_RULE));
    for (const match of rule?.matches ?? []) {
      const origin = siteOrigin(match.replace(/\*$/u, ''));
      if (origin !== null) {
        setSite(origin, true).catch(() => undefined);
      }
    }
  }
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('onboarding.html') }).catch(() => undefined);
  }
});

// The panel follows the person's list of sites and Chrome's grants for them.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && Object.hasOwn(changes, SITES_KEY)) {
    syncPanelScript().catch(() => undefined);
  }
});
chrome.permissions.onAdded.addListener((granted) => {
  finishSite(granted.origins ?? []).catch(() => undefined);
});
chrome.permissions.onRemoved.addListener(() => {
  syncPanelScript().catch(() => undefined);
});
