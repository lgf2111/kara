/**
 * Whether the GitHub release is newer than this build.
 *
 * The rolling release says which commit it was built from, and this build
 * knows its own, so comparing the two needs no version numbers. An unpacked
 * extension cannot replace its own files, so the popup can only offer the zip
 * and a reload once it is unpacked over the old folder. The Web Store edition
 * is updated by Chrome and never asks.
 */

declare const __KARA_BUILD__: string | undefined;

/** The commit this build was made from, or empty when it was not stamped. */
export const BUILD: string = typeof __KARA_BUILD__ === 'string' ? __KARA_BUILD__ : '';

export const RELEASE_ZIP = 'https://github.com/lgf2111/kara/releases/latest/download/kara-stable.zip';
const LATEST = 'https://api.github.com/repos/lgf2111/kara/releases/latest';
const UPDATE_KEY = 'kara.update';
/** GitHub allows 60 unauthenticated calls an hour; a few a day is plenty. */
const RECHECK_MS = 6 * 60 * 60 * 1000;

/** The commit a release's notes name, as publish-stable.yml writes them. */
export function releaseCommit(body: unknown): string | null {
  const match = typeof body === 'string' ? /source commit `([0-9a-f]{7,40})`/u.exec(body) : null;
  return match?.[1] ?? null;
}

/** Either may be the short form, so a prefix of the other is the same commit. */
export function isNewer(release: string | null, build: string): boolean {
  return release !== null && build !== '' && !build.startsWith(release) && !release.startsWith(build);
}

/** Reads the latest release at most every few hours; a failed read keeps the last answer. */
export async function updateAvailable(now = Date.now()): Promise<boolean> {
  const cached = (await chrome.storage.local.get(UPDATE_KEY))[UPDATE_KEY] as
    | { readonly checkedAt?: unknown; readonly commit?: unknown }
    | undefined;
  let commit = typeof cached?.commit === 'string' ? cached.commit : null;
  if (typeof cached?.checkedAt !== 'number' || now - cached.checkedAt > RECHECK_MS) {
    try {
      const response = await fetch(LATEST, { headers: { Accept: 'application/vnd.github+json' } });
      if (response.ok) {
        commit = releaseCommit(((await response.json()) as { body?: unknown }).body);
        await chrome.storage.local.set({ [UPDATE_KEY]: { checkedAt: now, commit } });
      }
    } catch {
      // Offline or rate-limited: the cached answer stands.
    }
  }
  return isNewer(commit, BUILD);
}
