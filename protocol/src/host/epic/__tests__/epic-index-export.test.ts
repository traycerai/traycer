import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import { EPIC_INDEX_EXPORT_WINDOW } from "@traycer/protocol/host/epic/index-export";
import { EPIC_INDEX_PIN_FRAME_TARGET_BYTES } from "@traycer/protocol/host/epic/index-subscribe";

const line = hostStreamRpcRegistry["epic.index.exportSelection"][1];
const {
  openRequestSchema: openRequest,
  serverFrameSchema: serverFrame,
  clientFrameSchema: clientFrame,
} = line.versions[0].contract;
const savedTextFrame = line.versions[1].contract.serverFrameSchema;

const text = { hasBinaryPayload: false, authorityEpoch: "epoch-1" } as const;
const clientText = { hasBinaryPayload: false } as const;

const entryFrame = {
  kind: "entry",
  ...text,
  artifactId: "a",
  artifactKind: "spec",
  title: "T",
  parentId: null,
} as const;

describe("epic.index.exportSelection", () => {
  it("advertises @1.1 and retains @1.0", () => {
    expect(line.latestMinor).toBe(1);
    expect(Object.keys(line.versions)).toEqual(["0", "1"]);
  });

  it("accepts true, false, or no saved-text answer in a @1.1 entry", () => {
    expect(savedTextFrame.parse(entryFrame)).toStrictEqual(entryFrame);
    for (const hasSavedText of [true, false]) {
      const frame = { ...entryFrame, hasSavedText };
      expect(savedTextFrame.parse(frame)).toStrictEqual(frame);
    }
    expect(
      savedTextFrame.safeParse({ ...entryFrame, hasSavedText: null }).success,
    ).toBe(false);
  });

  it("opens on the whole task or on a selection of levels and picks", () => {
    expect(
      openRequest.safeParse({ epicId: "e", selection: { kind: "task" } })
        .success,
    ).toBe(true);
    expect(
      openRequest.safeParse({
        epicId: "e",
        selection: {
          kind: "selection",
          selection: {
            positions: [{ kind: "root" }],
            include: ["a"],
            exclude: ["b"],
          },
          includeNested: true,
        },
      }).success,
    ).toBe(true);
  });

  it("applies the same pick ordering and whole-request byte bound to export", () => {
    const opens = (epicId: string, include: readonly string[]) =>
      openRequest.safeParse({
        epicId,
        selection: {
          kind: "selection",
          selection: { positions: [], include, exclude: [] },
          includeNested: false,
        },
      }).success;
    expect(opens("e", ["a", "b"])).toBe(true);
    expect(opens("e", ["b", "a"])).toBe(false);
    expect(
      opens("界".repeat(Math.floor(EPIC_INDEX_PIN_FRAME_TARGET_BYTES / 3)), [
        "a",
      ]),
    ).toBe(false);
  });

  it("refuses unmodeled fields that could be stripped before sizing the export open", () => {
    const selection = {
      kind: "selection",
      selection: { positions: [{ kind: "root" }], include: ["a"], exclude: [] },
      includeNested: false,
    };
    const extra = "界".repeat(
      Math.floor(EPIC_INDEX_PIN_FRAME_TARGET_BYTES / 3),
    );
    expect(
      openRequest.safeParse({ epicId: "e", selection, extra }).success,
    ).toBe(false);
    expect(
      openRequest.safeParse({
        epicId: "e",
        selection: {
          ...selection,
          selection: {
            ...selection.selection,
            positions: [{ kind: "root", extra }],
          },
        },
      }).success,
    ).toBe(false);
  });

  it("does not use the summary's terminal refusal", () => {
    expect(
      serverFrame.safeParse({
        kind: "unavailable",
        hasBinaryPayload: false,
        reason: "entryTooLarge",
      }).success,
    ).toBe(false);
  });

  it("says a plan is unavailable without an authority epoch", () => {
    expect(
      serverFrame.safeParse({
        kind: "unavailable",
        hasBinaryPayload: false,
        reason: "loading",
      }).success,
    ).toBe(true);
  });

  it("states an entry of a markdown kind, with its epoch", () => {
    expect(serverFrame.parse(entryFrame)).toEqual(entryFrame);
    const { authorityEpoch: _epoch, ...withoutEpoch } = entryFrame;
    expect(serverFrame.safeParse(withoutEpoch).success).toBe(false);
  });

  it("refuses an entry that is not markdown", () => {
    expect(
      serverFrame.safeParse({ ...entryFrame, artifactKind: "html" }).success,
    ).toBe(false);
  });

  it("gives a skipped artifact a title exactly when it is not missing", () => {
    const skipped = (reason: string, title: string | null) =>
      serverFrame.safeParse({
        kind: "skipped",
        ...text,
        artifactId: "a",
        reason,
        title,
      }).success;
    expect(skipped("notLive", null)).toBe(true);
    expect(skipped("notLive", "T")).toBe(false);
    expect(skipped("notMarkdown", "T")).toBe(true);
    expect(skipped("notMarkdown", null)).toBe(false);
  });

  it("refuses unreachable as a skip reason, a cycle's detached member being a root row", () => {
    const skipped = (title: string | null) =>
      serverFrame.safeParse({
        kind: "skipped",
        ...text,
        artifactId: "a",
        reason: "unreachable",
        title,
      }).success;
    expect(skipped("T")).toBe(false);
    expect(skipped(null)).toBe(false);
  });

  it("ends with the counts of entries and skipped", () => {
    expect(
      serverFrame.safeParse({ kind: "end", ...text, entries: 3, skipped: 1 })
        .success,
    ).toBe(true);
  });

  it("grants credit within the window of two entries", () => {
    const credit = (entries: number) =>
      clientFrame.safeParse({ kind: "credit", ...clientText, entries }).success;
    expect(credit(1)).toBe(true);
    expect(credit(EPIC_INDEX_EXPORT_WINDOW)).toBe(true);
    expect(credit(0)).toBe(false);
    expect(credit(EPIC_INDEX_EXPORT_WINDOW + 1)).toBe(false);
  });
});
