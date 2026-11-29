/**
 * The Lilac line along the bottom of the video.
 *
 * Separation arrives from the start of the song outwards, so the part that is
 * ready is always one prefix: from nought to the separated frontier. Drawing
 * that prefix along the video answers the question a person actually has while
 * they wait: "can I jump there yet, or will I hear the original?"
 *
 * The overlay is deliberately passive. `pointer-events: none` means every
 * click still reaches the page's own player, so the band is a fact rather than
 * a control. The marker at the frontier moves right while the rest is still
 * being separated, and the whole overlay disappears once the prefix reaches
 * the end. Sites draw their seek bars in their own markup, so the line sits on
 * the player element itself, reattached if the page tears it out.
 */

import { LIGHT_VALUES } from '../ui/tokens.ts';

/** Lilac, the brand colour, so the line reads over most pictures. */
const READY_COLOR = LIGHT_VALUES['--primary'];

export interface AnalysisBar {
  /** Show the ready prefix, or hide the overlay with null. */
  update: (fraction: number | null) => void;
  destroy: () => void;
}

export function mountAnalysisBar(player: HTMLElement): AnalysisBar {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = [
    'position:absolute',
    'left:0',
    'right:0',
    'bottom:0',
    'height:4px',
    'display:none',
    'pointer-events:none',
    'z-index:40',
  ].join(';');

  const band = document.createElement('div');
  band.style.cssText = [
    'position:absolute',
    'left:0',
    'top:0',
    'height:2px',
    'border-radius:0 2px 2px 0',
    `background:${READY_COLOR}`,
    'transition:width 320ms linear',
  ].join(';');

  const marker = document.createElement('div');
  marker.style.cssText = [
    'position:absolute',
    'top:0',
    'bottom:0',
    'width:2px',
    'margin-left:-1px',
    `background:${READY_COLOR}`,
  ].join(';');

  host.append(band, marker);
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    band.style.transition = 'none';
  }

  let fraction: number | null = null;

  const paint = (): void => {
    if (fraction === null) {
      host.style.display = 'none';
      return;
    }
    if (!host.isConnected) {
      player.append(host);
    }
    host.style.display = 'block';
    const percent = `${(fraction * 100).toFixed(3)}%`;
    band.style.width = percent;
    marker.style.left = percent;
  };

  return {
    update(next) {
      fraction = next;
      paint();
    },
    destroy() {
      host.remove();
    },
  };
}
