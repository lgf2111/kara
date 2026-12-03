import { describe, expect, it } from 'vitest';

import { browserSupported } from '../src/browser-support.ts';

const chromium = (mobile: boolean, brand = 'Google Chrome') => ({
  userAgentData: { mobile, brands: [{ brand: 'Chromium' }, { brand }, { brand: 'Not.A/Brand' }] },
});

describe('browserSupported', () => {
  it('takes desktop Chrome and its relatives', () => {
    expect(browserSupported(chromium(false))).toBe(true);
    expect(browserSupported(chromium(false, 'Microsoft Edge'))).toBe(true);
  });

  it('turns away phones, Safari and Firefox', () => {
    expect(browserSupported(chromium(true))).toBe(false);
    expect(browserSupported({})).toBe(false);
  });
});
