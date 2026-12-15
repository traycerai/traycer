import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  inspectOpeningChatRow,
  visibleOpeningChatRow,
} from "../chat-opening-paint";

let transcript: HTMLDivElement;
let row: HTMLDivElement;
let glyph: HTMLSpanElement;
let hit: Element | null;
let previousElementFromPoint: PropertyDescriptor | undefined;

function box(element: Element, rect: DOMRect): void {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => rect,
  });
  Object.defineProperty(element, "getClientRects", {
    configurable: true,
    value: () => [rect],
  });
}

function bounds(top: number, bottom: number): DOMRect {
  return new DOMRect(40, top, 360, bottom - top);
}

beforeEach(() => {
  vi.stubGlobal("innerWidth", 800);
  vi.stubGlobal("innerHeight", 800);
  previousElementFromPoint = Object.getOwnPropertyDescriptor(
    document,
    "elementFromPoint",
  );
  hit = null;
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: vi.fn(() => hit),
  });
  transcript = document.createElement("div");
  transcript.dataset.openRow = "message-7";
  row = document.createElement("div");
  row.dataset.rowKey = "message-7";
  glyph = document.createElement("span");
  glyph.textContent = "visible message";
  row.append(glyph);
  transcript.append(row);
  document.body.append(transcript);
  box(transcript, new DOMRect(20, 40, 400, 600));
  box(row, bounds(100, 200));
  Object.defineProperty(row, "checkVisibility", {
    configurable: true,
    value: () => true,
  });
  hit = glyph;
});

afterEach(() => {
  transcript.remove();
  vi.unstubAllGlobals();
  if (previousElementFromPoint === undefined)
    Reflect.deleteProperty(document, "elementFromPoint");
  else
    Object.defineProperty(
      document,
      "elementFromPoint",
      previousElementFromPoint,
    );
});

describe("visibleOpeningChatRow", () => {
  it("returns the matching row only when a visible point lands inside it", () => {
    expect(visibleOpeningChatRow(transcript, "message-7", 80)).toBe(row);
    expect(visibleOpeningChatRow(transcript, "other-message", 80)).toBeNull();
    expect(visibleOpeningChatRow(transcript, "message-8", 80)).toBeNull();
  });

  it.each([
    { name: "outside the viewport", top: 810, bottom: 900, inset: 0 },
    { name: "under the bottom composer", top: 550, bottom: 610, inset: 120 },
  ])("rejects a row $name", ({ top, bottom, inset }) => {
    box(row, bounds(top, bottom));
    expect(visibleOpeningChatRow(transcript, "message-7", inset)).toBeNull();
  });

  it("rejects a composer hit even when the requested row has visible geometry", () => {
    const composer = document.createElement("div");
    composer.dataset.chatComposer = "";
    document.body.append(composer);
    hit = composer;
    expect(visibleOpeningChatRow(transcript, "message-7", 80)).toBeNull();
    composer.remove();
  });

  it("requires the collapsed A2A body itself to be visible above the dock", () => {
    row.innerHTML =
      "<header><span>Visible sender header</span></header><p data-chat-message-preview>Collapsed body</p>";
    const header = row.querySelector("header");
    const preview = row.querySelector<HTMLElement>(
      "[data-chat-message-preview]",
    );
    if (!header || !preview) throw new Error("collapsed fixture is incomplete");
    box(header, bounds(100, 160));
    box(preview, bounds(550, 610));
    hit = header;
    expect(visibleOpeningChatRow(transcript, "message-7", 120)).toBeNull();

    box(preview, bounds(240, 300));
    hit = preview;
    expect(visibleOpeningChatRow(transcript, "message-7", 120)).toBe(row);
  });

  it.each(["aria-hidden", "inert", "checkVisibility"])(
    "rejects a hidden row guarded by %s",
    (reason) => {
      if (reason === "aria-hidden")
        transcript.setAttribute("aria-hidden", "true");
      if (reason === "inert") transcript.setAttribute("inert", "");
      if (reason === "checkVisibility")
        Object.defineProperty(row, "checkVisibility", {
          configurable: true,
          value: () => false,
        });
      expect(visibleOpeningChatRow(transcript, "message-7", 80)).toBeNull();
    },
  );

  it("rejects a transcript with no usable area above the composer inset", () => {
    box(transcript, new DOMRect(20, 730, 400, 50));
    box(row, bounds(735, 770));
    expect(visibleOpeningChatRow(transcript, "message-7", 100)).toBeNull();
  });

  it("accepts a row when only the horizontal midpoint is covered by a narrow pill", () => {
    const pill = document.createElement("button");
    pill.dataset.testid = "scroll-to-end-pill";
    document.body.append(pill);
    const elementFromPoint = vi.fn((x: number) =>
      Math.abs(x - 220) < 10 ? pill : glyph,
    );
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: elementFromPoint,
    });
    expect(visibleOpeningChatRow(transcript, "message-7", 80)).toBe(row);
    expect(elementFromPoint).toHaveBeenCalledTimes(2);
    pill.remove();
  });

  it("reports the exact rejection reason and safe occluder descriptor via inspectOpeningChatRow", () => {
    const composer = document.createElement("div");
    composer.dataset.chatComposer = "";
    document.body.append(composer);
    hit = composer;
    expect(inspectOpeningChatRow(transcript, "message-7", 80)).toEqual({
      row: null,
      reason: "occluded",
      occludedBy: "div[data-chat-composer]",
    });
    composer.remove();

    hit = glyph;
    expect(inspectOpeningChatRow(transcript, "other-message", 80)).toEqual({
      row: null,
      reason: "open-row-mismatch",
      occludedBy: null,
    });

    box(row, bounds(550, 610));
    expect(inspectOpeningChatRow(transcript, "message-7", 120)).toEqual({
      row: null,
      reason: "clipped-or-empty-rect",
      occludedBy: null,
    });
  });
});
