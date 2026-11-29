import { describe, expect, it } from "vitest";

import { LEVEL_BANDS, levelBands } from "../src/audio/levels.ts";

describe("levelBands", () => {
  it("is all zeros for silence and one bar per band", () => {
    const bands = levelBands(new Uint8Array(256));
    expect(bands).toHaveLength(LEVEL_BANDS);
    expect(bands.every((level) => level === 0)).toBe(true);
  });

  it("puts a low note in a low bar and a high one in a high bar, and ignores DC", () => {
    const bins = new Uint8Array(256);
    bins[0] = 255;
    bins[3] = 255;
    const low = levelBands(bins);
    expect(low.findIndex((level) => level === 1)).toBeLessThan(LEVEL_BANDS / 2);

    const high = new Uint8Array(256);
    high[240] = 128;
    const bands = levelBands(high);
    expect(bands.at(-1)).toBeCloseTo(128 / 255);
    expect(bands.slice(0, -1).every((level) => level === 0)).toBe(true);
  });
});
