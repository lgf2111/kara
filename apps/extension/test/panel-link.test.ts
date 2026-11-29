import { describe, expect, it } from "vitest";

import { fileFromParts, parsePopupMessage } from "../src/content/panel-link.ts";

describe("parsePopupMessage", () => {
  it("takes a known handler call and a file part", () => {
    expect(parsePopupMessage({ type: "call", name: "onKey", arg: 2 })).toEqual({
      type: "call",
      name: "onKey",
      arg: 2,
    });
    const part = {
      type: "file-part",
      index: 0,
      count: 2,
      data: "AA==",
      name: "a.mp3",
      mimeType: "",
    };
    expect(parsePopupMessage(part)).toEqual(part);
  });

  it("refuses anything else", () => {
    for (const bad of [
      null,
      "call",
      { type: "call", name: "onFile", arg: null },
      { type: "call", name: "toString" },
      {
        type: "file-part",
        index: 2,
        count: 2,
        data: "",
        name: "a",
        mimeType: "",
      },
      {
        type: "file-part",
        index: 0.5,
        count: 2,
        data: "",
        name: "a",
        mimeType: "",
      },
      {
        type: "file-part",
        index: 0,
        count: 1,
        data: 3,
        name: "a",
        mimeType: "",
      },
    ]) {
      expect(parsePopupMessage(bad)).toBeNull();
    }
  });
});

describe("fileFromParts", () => {
  it("joins the parts back into the bytes in order", async () => {
    const file = fileFromParts(
      [btoa("ab"), btoa("c")],
      "song.mp3",
      "audio/mpeg",
    );
    expect([file.name, file.type, await file.text()]).toEqual([
      "song.mp3",
      "audio/mpeg",
      "abc",
    ]);
  });
});
