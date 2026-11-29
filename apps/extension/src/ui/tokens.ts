/**
 * The palette the extension's canvases and shadow roots read: Graphite for the
 * practice overlay and the score card, which sit over a video, and Lilac for
 * the one line drawn on the page's own progress bar.
 *
 * The values live in @kara/ui's theme.css, and the package's checked TS mirror
 * is bundled here, which keeps the CSP at `script-src 'self'`.
 */
export { DARK_VALUES, LIGHT_VALUES, PANEL_PALETTE } from '@kara/ui/tokens';
