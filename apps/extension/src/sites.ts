/**
 * The sites the panel is on: the ones the person turned it on for.
 *
 * Kara asks for no site up front. "Show Kara on this site" in the popup asks
 * Chrome for that one origin, and every granted site is kept here and
 * registered as one content script, so the panel appears on each later visit.
 * A refusal still shows the panel once, on that tab, through `activeTab`.
 * The list is separate from Chrome's grants because a grant can also be for a
 * host the audio comes from, where no panel belongs.
 */

import { SITE_RULE } from './manifest.ts';

export const SITES_KEY = 'kara.sites';
const SCRIPT_ID = 'kara-panel';

/** The origin of an http(s) page, or null for anything else. */
export function siteOrigin(url: string | undefined): string | null {
  try {
    const parsed = new URL(url ?? '');
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null;
  } catch {
    return null;
  }
}

export const sitePattern = (origin: string): string => `${origin}/*`;

/** The origins the GitHub edition's built-in rule runs on; none in the Web Store edition. */
export function builtInSites(): string[] {
  const rule = chrome.runtime.getManifest().content_scripts?.find((script) => script.js?.includes(SITE_RULE));
  return (rule?.matches ?? []).flatMap((match) => siteOrigin(match.replace(/\*$/u, '')) ?? []);
}

export async function readSites(): Promise<string[]> {
  const value: unknown = (await chrome.storage.local.get(SITES_KEY))[SITES_KEY];
  return Array.isArray(value)
    ? value.filter((site): site is string => typeof site === 'string' && siteOrigin(site) === site)
    : [];
}

export async function setSite(origin: string, on: boolean): Promise<void> {
  const rest = (await readSites()).filter((site) => site !== origin);
  await chrome.storage.local.set({ [SITES_KEY]: on ? [...rest, origin] : rest });
}

/** Registers the panel on every listed site Chrome still grants. Service worker only. */
export async function syncPanelScript(): Promise<void> {
  const granted: string[] = [];
  for (const site of await readSites()) {
    if (await chrome.permissions.contains({ origins: [sitePattern(site)] })) {
      granted.push(sitePattern(site));
    }
  }
  const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (current !== undefined) {
    await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
  }
  if (granted.length > 0) {
    await chrome.scripting.registerContentScripts([
      { id: SCRIPT_ID, matches: granted, js: ['content.js'], runAt: 'document_idle' },
    ]);
  }
}

/**
 * The site the popup is asking for. Chrome's prompt can close the popup, so
 * the service worker, which outlives it, finishes a grant.
 */
const PENDING_KEY = 'kara.pendingSite';

export async function askForSite(origin: string, tabId: number): Promise<void> {
  await chrome.storage.session.set({ [PENDING_KEY]: { origin, tabId } });
}

/** Service worker: a grant for the pending site lists it and shows the panel. */
export async function finishSite(origins: readonly string[]): Promise<void> {
  const pending: unknown = (await chrome.storage.session.get(PENDING_KEY))[PENDING_KEY];
  if (typeof pending !== 'object' || pending === null) {
    return;
  }
  const { origin, tabId } = pending as { origin?: unknown; tabId?: unknown };
  if (typeof origin !== 'string' || typeof tabId !== 'number' || !origins.includes(sitePattern(origin))) {
    return;
  }
  await chrome.storage.session.remove(PENDING_KEY);
  await setSite(origin, true);
  await injectPanel(tabId);
}

/** Puts the panel in a tab now, unless it is already there. */
export async function injectPanel(tabId: number): Promise<void> {
  if (await panelIn(tabId)) {
    return;
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
}

/** Whether the panel's script is already running in a tab. */
export async function panelIn(tabId: number): Promise<boolean> {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => (globalThis as { __karaContent?: boolean }).__karaContent === true,
    });
    return result?.result === true;
  } catch {
    return false;
  }
}
