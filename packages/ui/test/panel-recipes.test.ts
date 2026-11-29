import { describe, expect, it } from 'vitest';

import {
  badgeVariants as panelBadgeVariants,
  buttonVariants as panelButtonVariants,
  switchClasses as panelSwitchClasses,
} from '../src/panel-recipes.ts';
import { badgeVariants, buttonVariants, switchClasses } from '../src/recipes.ts';

const VARIANTS = ['default', 'secondary', 'outline', 'ghost'] as const;
const SIZES = ['sm', 'default', 'lg', 'row-sm'] as const;

describe('the panel recipe slice', () => {
  it('matches the shared button for every variant the panel draws', () => {
    for (const variant of VARIANTS) {
      for (const size of SIZES) {
        expect(panelButtonVariants({ variant, size }), `${variant}/${size}`).toBe(
          buttonVariants({ variant, size }),
        );
      }
    }
  });

  it('matches the shared badge for the muted badge the panel draws', () => {
    expect(panelBadgeVariants({ variant: 'muted' })).toBe(badgeVariants({ variant: 'muted' }));
  });

  it('matches the shared switch', () => {
    expect(panelSwitchClasses).toBe(switchClasses);
  });
});
