import { describe, expect, it } from "vitest";
import {
  BROWSER_CLIPBOARD_TEXT_MAX_LENGTH,
  BROWSER_SCREENCAST_TOUCH_GESTURES_MINOR,
  browserScreencastV27,
  browserScreencastV28,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const rect = { x: 12, y: 40, width: 2, height: 18 } as const;

/** The view a server frame was measured in. */
const view = { viewportEpoch: 5, documentRevision: 2 } as const;

const linkMenu = {
  target: "link",
  href: "https://example.com/a",
  linkText: "A link",
  src: null,
  rect: { x: 10, y: 30, width: 120, height: 24 },
} as const;

const contextMenu = {
  kind: "touchContextMenu",
  hasBinaryPayload: false,
  ...view,
  menu: linkMenu,
} as const;

const selection = {
  kind: "touchSelection",
  hasBinaryPayload: false,
  ...view,
  selection: { start: rect, end: { ...rect, x: 96 }, editable: false },
} as const;

const drag = {
  kind: "touchDrag",
  hasBinaryPayload: false,
  ...view,
  phase: "move",
  target: "image",
  label: null,
  src: "https://example.com/a.png",
  x: 140,
  y: 220,
} as const;

const handle = {
  kind: "touchSelectionHandle",
  hasBinaryPayload: false,
  armEpoch: 1,
  seq: 3,
  which: "end",
  phase: "move",
  castSequence: 41,
  viewportEpoch: null,
  normalizedX: 0.25,
  normalizedY: 0.5,
} as const;

const copy = {
  kind: "touchMenuAction",
  hasBinaryPayload: false,
  armEpoch: 1,
  seq: 4,
  action: "copy",
  text: null,
} as const;

const paste = { ...copy, action: "paste", text: "pasted" } as const;

/** The answer to `copy`, naming it by its arm epoch and `seq`. */
const clipboardText = {
  kind: "clipboardText",
  hasBinaryPayload: false,
  armEpoch: copy.armEpoch,
  seq: copy.seq,
  text: "copied words",
} as const;

const clearSelection = { ...copy, action: "clearSelection" } as const;

const openLink = { ...copy, action: "openLink" } as const;

describe("browser.screencast@2.8 touch gesture contract", () => {
  it("registers 2.8 as the latest minor of the 2.x line", () => {
    const line = hostStreamRpcRegistry["browser.screencast"][2];
    expect(line.latestMinor).toBe(BROWSER_SCREENCAST_TOUCH_GESTURES_MINOR);
    expect(line.versions[8]?.contract).toBe(browserScreencastV28);
    expect(browserScreencastV28.schemaVersion).toEqual({ major: 2, minor: 8 });
  });

  it.each([
    { name: "a link's context menu", frame: contextMenu },
    {
      name: "an image's context menu",
      frame: {
        ...contextMenu,
        menu: {
          ...linkMenu,
          target: "image",
          href: null,
          linkText: null,
          src: "https://example.com/a.png",
        },
      },
    },
    { name: "a cleared context menu", frame: { ...contextMenu, menu: null } },
    { name: "a selection's handles", frame: selection },
    {
      name: "a cleared selection",
      frame: { ...selection, selection: null },
    },
    { name: "a drag's move", frame: drag },
    { name: "a copy's text, answering its action", frame: clipboardText },
    {
      name: "a copy's answer when nothing was copied",
      frame: { ...clipboardText, text: null },
    },
  ])("sends $name to a 2.8 viewer and never to a 2.7 one", ({ frame }) => {
    expect(browserScreencastV28.serverFrameSchema.parse(frame)).toEqual(frame);
    expect(
      browserScreencastV27.serverFrameSchema.safeParse(frame).success,
    ).toBe(false);
  });

  it.each([
    {
      name: "a context menu without its link text",
      frame: {
        ...contextMenu,
        menu: {
          target: linkMenu.target,
          href: linkMenu.href,
          src: linkMenu.src,
          rect: linkMenu.rect,
        },
      },
    },
    {
      name: "a context menu on an unknown target",
      frame: { ...contextMenu, menu: { ...linkMenu, target: "video" } },
    },
    {
      name: "a cleared context menu still naming a target",
      frame: { ...contextMenu, menu: null, target: linkMenu.target },
    },
    {
      name: "a context menu with its fields outside its menu",
      frame: {
        kind: contextMenu.kind,
        hasBinaryPayload: false,
        ...view,
        ...linkMenu,
      },
    },
    {
      name: "a selection with an unknown key",
      frame: {
        ...selection,
        selection: { ...selection.selection, collapsed: false },
      },
    },
    { name: "a drag of text", frame: { ...drag, target: "text" } },
    {
      name: "a copy's answer naming no action",
      frame: {
        kind: clipboardText.kind,
        hasBinaryPayload: false,
        text: clipboardText.text,
      },
    },
    ...[contextMenu, selection, drag].map((frame) => {
      const {
        viewportEpoch: _epoch,
        documentRevision: _document,
        ...unstamped
      } = frame;
      return { name: `a ${frame.kind} naming no view`, frame: unstamped };
    }),
  ])("rejects $name", ({ frame }) => {
    expect(
      browserScreencastV28.serverFrameSchema.safeParse(frame).success,
    ).toBe(false);
  });

  it.each([
    { name: "a handle drag aimed at a painted frame", frame: handle },
    {
      name: "a handle drag's start, as the finger lands",
      frame: { ...handle, phase: "start" },
    },
    {
      name: "a handle drag's end, as the finger lifts",
      frame: { ...handle, phase: "end" },
    },
    {
      name: "a handle drag aimed at a viewport epoch",
      frame: { ...handle, castSequence: null, viewportEpoch: 5 },
    },
    { name: "a menu action", frame: copy },
    { name: "a paste with its text", frame: paste },
    { name: "a selection cleared", frame: clearSelection },
    { name: "a link opened from its menu", frame: openLink },
  ])("accepts $name from a 2.8 viewer only", ({ frame }) => {
    expect(browserScreencastV28.clientFrameSchema.parse(frame)).toEqual(frame);
    expect(
      browserScreencastV27.clientFrameSchema.safeParse(frame).success,
    ).toBe(false);
  });

  it.each([
    { name: "a paste without text", frame: { ...paste, text: null } },
    { name: "a copy carrying text", frame: { ...copy, text: "stray" } },
    {
      name: "a handle drag without its arm epoch",
      frame: {
        kind: handle.kind,
        hasBinaryPayload: false,
        seq: handle.seq,
        which: handle.which,
        phase: handle.phase,
        castSequence: handle.castSequence,
        viewportEpoch: handle.viewportEpoch,
        normalizedX: handle.normalizedX,
        normalizedY: handle.normalizedY,
      },
    },
    {
      name: "a handle drag naming no phase",
      frame: {
        kind: handle.kind,
        hasBinaryPayload: false,
        armEpoch: handle.armEpoch,
        seq: handle.seq,
        which: handle.which,
        castSequence: handle.castSequence,
        viewportEpoch: handle.viewportEpoch,
        normalizedX: handle.normalizedX,
        normalizedY: handle.normalizedY,
      },
    },
    {
      name: "a handle drag naming no view",
      frame: { ...handle, castSequence: null },
    },
    {
      name: "a handle drag naming both a frame and an epoch",
      frame: { ...handle, viewportEpoch: 5 },
    },
    {
      name: "a handle drag at a raw point",
      frame: {
        kind: handle.kind,
        hasBinaryPayload: false,
        armEpoch: handle.armEpoch,
        seq: handle.seq,
        which: handle.which,
        phase: handle.phase,
        x: 96,
        y: 58,
      },
    },
  ])("rejects $name", ({ frame }) => {
    expect(
      browserScreencastV28.clientFrameSchema.safeParse(frame).success,
    ).toBe(false);
  });

  describe("clipboard text, bounded against memory and abuse", () => {
    const atBound = "x".repeat(BROWSER_CLIPBOARD_TEXT_MAX_LENGTH);
    const overBound = `${atBound}x`;

    it.each([
      {
        name: "a copy's answer",
        schema: browserScreencastV28.serverFrameSchema,
        frame: (text: string) => ({ ...clipboardText, text }),
      },
      {
        name: "a paste",
        schema: browserScreencastV28.clientFrameSchema,
        frame: (text: string) => ({ ...paste, text }),
      },
    ])("takes $name up to the bound and no further", ({ schema, frame }) => {
      expect(schema.safeParse(frame(atBound)).success).toBe(true);
      expect(schema.safeParse(frame(overBound)).success).toBe(false);
    });
  });
});
