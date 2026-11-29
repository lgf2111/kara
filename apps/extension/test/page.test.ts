import { describe, expect, it } from "vitest";

import { pageKey, playerAround } from "../src/content/page.ts";

describe("pageKey", () => {
  it("drops the fragment and keeps the query", () => {
    expect(pageKey("https://a.example/watch?x=1#t=3")).toBe(
      "https://a.example/watch?x=1",
    );
  });
  it("refuses anything that is not a web page", () => {
    expect(pageKey("chrome://extensions")).toBeNull();
    expect(pageKey("not a url")).toBeNull();
    expect(pageKey("blob:https://a.example/1")).toBeNull();
  });
});

describe("playerAround", () => {
  const box = (height: number, parent: HTMLElement | null): HTMLElement =>
    ({
      parentElement: parent,
      getBoundingClientRect: () => ({ height }),
    }) as unknown as HTMLElement;

  it("hangs on the parent when it is as tall as the video", () => {
    const parent = box(400, box(800, null));
    expect(playerAround(box(400, parent))).toBe(parent);
  });
  it("skips a wrapper of no height for the box that holds the picture", () => {
    const player = box(400, box(800, null));
    expect(playerAround(box(400, box(0, player)))).toBe(player);
  });
});
