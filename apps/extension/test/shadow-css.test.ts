import { describe, expect, it } from 'vitest';

import { shadowRootCss } from '../shadow-css.ts';

describe('the shadow-root CSS fixes', () => {
  it('pins rem to 16px in declarations and media queries', () => {
    expect(
      shadowRootCss('a{height:.25rem}@media (min-width:40rem){b{font-size:1.5rem;gap:0.875rem}}'),
    ).toBe('a{height:4px}@media (min-width:640px){b{font-size:24px;gap:14px}}');
  });

  it('leaves a rem inside an escaped class name alone', () => {
    const fixed = shadowRootCss('.text-\\[0\\.8rem\\]{font-size:.8rem}');
    expect(fixed).toContain('.text-\\[0\\.8rem\\]');
    expect(fixed).toContain('font-size:12.8px');
  });

  it('turns a @property initial value into an element rule below utilities', () => {
    expect(
      shadowRootCss('@property --tw-shadow{syntax:"*";inherits:false;initial-value:0 0 #0000}'),
    ).toBe('@layer properties { :host, *, ::before, ::after { --tw-shadow: 0 0 #0000 } }');
  });

  it('gives a registered length its unit when the registration goes away', () => {
    expect(
      shadowRootCss(
        '@property --tw-ring-offset-width{syntax:"<length>";inherits:false;initial-value:0}',
      ),
    ).toBe(
      '@layer properties { :host, *, ::before, ::after { --tw-ring-offset-width: 0px } }',
    );
  });

  it('drops a registration that has no initial value, which a shadow tree ignores', () => {
    const block = '@property --tw-ring-color{syntax:"*";inherits:false}';
    expect(shadowRootCss(`a{color:red}${block}b{color:blue}`)).toBe('a{color:red}b{color:blue}');
  });

  it("drops theme.css's system-dark :root block, which cannot match in a shadow root", () => {
    const css =
      ':root,.light{--card:#fff}.dark,:host{--card:#1a1b1d}' +
      '@media (prefers-color-scheme: dark) {\n  :root:not(.light) {\n    --card: #1a1b1d;\n  }\n}' +
      '@media (prefers-color-scheme:dark){.other{color:red}}';
    expect(shadowRootCss(css)).toBe(
      ':root,.light{--card:#fff}.dark,:host{--card:#1a1b1d}' +
        '@media (prefers-color-scheme:dark){.other{color:red}}',
    );
  });
});
