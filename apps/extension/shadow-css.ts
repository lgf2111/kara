import type { Plugin } from 'vite';

/**
 * Three fixes the panel's stylesheet needs before it can live in a shadow root.
 *
 * `rem` is measured against the page's root font size. Some sites set that to
 * 10px, so a shadcn `h-10` would come out 25px. In the panel build one rem is
 * pinned to the 16px it was designed against, in every declaration and media
 * query, so the page cannot shrink the controls.
 *
 * `@property` registrations are ignored inside a shadow tree, so Tailwind's
 * `--tw-*` initial values disappear with them and `ring`, `shadow` and
 * `translate` compute to nothing. Each registration with an initial value
 * becomes an ordinary rule on the host and every element instead; one with
 * none has nothing to give and is dropped.
 *
 * theme.css's system-dark block styles `:root:not(.light)`, and `:root` never
 * matches inside a shadow tree, so the block is dead weight in a sheet that is
 * parsed on every page the panel is on. It is dropped; the panel follows the system
 * scheme from script, with a class on its own root (content/panel.ts).
 *
 * The stylesheet is compiled by Tailwind first; this runs on that output for
 * the panel's own file and the visual harness's proof sheet, which imports it.
 */
// A unit only counts when it is a value. A left boundary keeps the escaped
// dot in a class like `.text-\[0\.8rem\]` out of the rewrite.
const REM = /(?<![\w.\\%])(-?(?:\d+\.?\d*|\.\d+))rem\b/gu;
const PROPERTY = /@property\s+(--[\w-]+)\s*\{([^}]*)\}/gu;
const INITIAL_VALUE = /initial-value\s*:\s*([^;}]*)/u;
const SYSTEM_DARK =
  /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{\s*:root:not\(\.light\)\s*\{[^{}]*\}\s*\}/gu;

function toPx(_match: string, value: string): string {
  const px = Number(value) * 16;
  // Four decimals is more than a device pixel and keeps 0.875rem at 14px.
  return `${String(Math.round(px * 10_000) / 10_000)}px`;
}

export function shadowRootCss(css: string): string {
  const sized = css.replace(SYSTEM_DARK, '').replace(REM, toPx);
  return sized.replace(PROPERTY, (_block: string, name: string, body: string): string => {
    const initial = INITIAL_VALUE.exec(body);
    // A registration with no initial value has nothing to give an element,
    // and a shadow tree ignores the registration itself, so it is dropped:
    // this sheet is parsed on every page the panel is on and has a budget.
    if (initial === null) {
      return '';
    }
    let value = initial[1]?.trim() ?? '';
    // Registered lengths accept a bare 0; an ordinary custom property does
    // not, and `calc(1px + 0)` would invalidate the ring's whole box-shadow.
    const syntax = /syntax\s*:\s*"([^"]*)"/u.exec(body)?.[1] ?? '';
    if ((syntax === '<length>' || syntax === '<length-percentage>') && /^-?(?:\d+|\d*\.\d+)$/u.test(value)) {
      value = `${value}px`;
    }
    // The fallback has to sit below Tailwind's utilities, or an unlayered `*`
    // rule would beat every `ring-*`, `shadow-*` and `translate-*` utility.
    return `@layer properties { :host, *, ::before, ::after { ${name}: ${value} } }`;
  });
}

/** The panel's Tailwind sheets, compiled with the shadow-root fixes applied. */
export function panelShadowCss(): Plugin {
  return {
    name: 'kara-panel-shadow-css',
    transform(code, id) {
      if (!id.includes('/src/ui/panel.tw.css') && !id.includes('/test/panel-proof.tw.css')) {
        return null;
      }
      return { code: shadowRootCss(code), map: null };
    },
  };
}
