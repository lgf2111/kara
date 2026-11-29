/**
 * What the panel needs from a page it knows nothing about.
 *
 * Kara runs on any site the person turned it on for, so nothing here knows
 * any one site's markup. The video watched is the biggest one on the page,
 * the panel hangs on its parent, the title is the document's, and the page's
 * own audio is whatever plain address the video element is playing. Each
 * question fails to null rather than throwing.
 */

/** Smaller than this is a thumbnail preview, not the thing being watched. */
const BIG_ENOUGH = { width: 200, height: 120 };

export interface PlayerParts {
  /** What an overlay is appended to, so fullscreen takes it along. */
  readonly player: HTMLElement;
  readonly video: HTMLVideoElement;
}

function biggestVideo(): HTMLVideoElement | null {
  let best: HTMLVideoElement | null = null;
  let bestArea = 0;
  for (const video of document.querySelectorAll("video")) {
    const box = video.getBoundingClientRect();
    if (box.width < BIG_ENOUGH.width || box.height < BIG_ENOUGH.height) {
      continue;
    }
    const area = box.width * box.height;
    if (area > bestArea) {
      best = video;
      bestArea = area;
    }
  }
  return best;
}

/** The video to follow and the element to draw over, or null. Cheap; call again freely. */
export function findPlayer(): PlayerParts | null {
  const video = biggestVideo();
  const around = video === null ? null : playerAround(video);
  return video === null || around === null ? null : { player: around, video };
}

/**
 * The nearest ancestor as tall as the video. A page may wrap its video in a
 * box of no height (the video positioned inside it), and a panel hung there
 * would sit above the picture, cut off.
 */
export function playerAround(video: HTMLElement): HTMLElement | null {
  const height = video.getBoundingClientRect().height;
  let around = video.parentElement;
  while (
    around?.parentElement &&
    around.getBoundingClientRect().height < height - 1
  ) {
    around = around.parentElement;
  }
  return around;
}

/** The song as the page names it, for a saved score and its card. */
export interface PageSong {
  readonly title: string;
  readonly artist: string | null;
}

export function pageSong(): PageSong | null {
  const title = document.title.replace(/\s+/gu, " ").trim();
  return title === "" ? null : { title, artist: null };
}

/** The page key: the address without its fragment, which names the same page. */
export function pageKey(href: string): string | null {
  try {
    const url = new URL(href);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

/**
 * The page's own audio, when the video plays a plain address Kara can read
 * itself: http(s) only (no `blob:` streams), no DRM, and not live.
 */
export function pageMedia(
  video: HTMLVideoElement,
): { url: string; mimeType: string } | null {
  const url = video.currentSrc;
  if (
    !/^https?:\/\//iu.test(url) ||
    video.mediaKeys !== null ||
    !Number.isFinite(video.duration)
  ) {
    return null;
  }
  return { url, mimeType: "audio/*" };
}
