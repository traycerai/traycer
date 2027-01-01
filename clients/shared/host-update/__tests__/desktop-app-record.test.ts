import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  desktopAppRecordPath,
  parseDesktopAppRecord,
  serializeDesktopAppRecord,
} from "../desktop-app-record";

const RECORD = {
  compatibilityEpoch: 5,
  executablePath: "/Applications/Traycer.app/Contents/MacOS/Traycer",
};

describe("the record of the app beside a host", () => {
  it("sits in the host home of its own slot", () => {
    expect(desktopAppRecordPath("/one/slot")).toBe(
      join("/one/slot", "desktop-app.json"),
    );
  });

  it("reads back what was written", () => {
    expect(parseDesktopAppRecord(serializeDesktopAppRecord(RECORD))).toEqual(
      RECORD,
    );
  });

  it.each([
    ["a torn file", serializeDesktopAppRecord(RECORD).slice(0, 20)],
    ["another version", JSON.stringify({ v: 2, ...RECORD })],
    ["no number", JSON.stringify({ v: 1, executablePath: "/x" })],
    [
      "a number that is not one",
      JSON.stringify({ v: 1, ...RECORD, compatibilityEpoch: "5" }),
    ],
    ["no path", JSON.stringify({ v: 1, ...RECORD, executablePath: "" })],
  ])("answers null for %s", (_case, text) => {
    expect(parseDesktopAppRecord(text)).toBeNull();
  });
});
