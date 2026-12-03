import { describe, expect, it } from 'vitest';

import { isNewer, releaseCommit } from '../src/update.ts';

describe('releaseCommit', () => {
  it('reads the commit publish-stable.yml writes into the notes', () => {
    expect(releaseCommit('Latest build of the stable edition, from source commit `ff36d00` (2026-12-04).')).toBe(
      'ff36d00',
    );
  });

  it('is null for notes that name no commit', () => {
    expect(releaseCommit('Kara 0.2.0')).toBeNull();
    expect(releaseCommit(undefined)).toBeNull();
  });
});

describe('isNewer', () => {
  it('matches a short commit against a full one', () => {
    expect(isNewer('ff36d00', 'ff36d00a1b2c3d4e5f60718293a4b5c6d7e8f901')).toBe(false);
    expect(isNewer('b728d92', 'ff36d00a1b2c3d4e5f60718293a4b5c6d7e8f901')).toBe(true);
  });

  it('never asks when either side is unknown', () => {
    expect(isNewer(null, 'ff36d00')).toBe(false);
    expect(isNewer('ff36d00', '')).toBe(false);
  });
});
