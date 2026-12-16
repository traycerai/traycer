import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import { EPIC_INDEX_EXPORT_WINDOW } from "@traycer/protocol/host/epic/index-export";
import { EPIC_INDEX_MAX_SUMMARY_ARTIFACTS } from "@traycer/protocol/host/epic/index-questions";

const line = hostStreamRpcRegistry["epic.index.exportSelection"][1].versions[0];
const openRequest = line.contract.openRequestSchema;
const serverFrame = line.contract.serverFrameSchema;
const clientFrame = line.contract.clientFrameSchema;

const text = { hasBinaryPayload: false, authorityEpoch: "epoch-1" } as const;
const clientText = { hasBinaryPayload: false } as const;

function ids(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `a${String(index).padStart(4, "0")}`,
  );
}

const entryFrame = {
  kind: "entry",
  ...text,
  artifactId: "a",
  artifactKind: "spec",
  title: "T",
  parentId: null,
  identityGuard: "guard",
} as const;

describe("epic.index.exportSelection", () => {
  it("resolves through the host stream registry at 1.0", () => {
    expect(
      hostStreamRpcRegistry["epic.index.exportSelection"][1].latestMinor,
    ).toBe(0);
  });

  it("opens on the whole task or on a selection of artifacts", () => {
    expect(
      openRequest.safeParse({ epicId: "e", selection: { kind: "task" } })
        .success,
    ).toBe(true);
    expect(
      openRequest.safeParse({
        epicId: "e",
        selection: {
          kind: "artifacts",
          artifactIds: ["a"],
          includeNested: true,
        },
      }).success,
    ).toBe(true);
  });

  it("takes 1 to 500 artifact ids, strictly ascending", () => {
    const selecting = (artifactIds: readonly string[]) =>
      openRequest.safeParse({
        epicId: "e",
        selection: { kind: "artifacts", artifactIds, includeNested: false },
      }).success;
    expect(selecting(ids(EPIC_INDEX_MAX_SUMMARY_ARTIFACTS))).toBe(true);
    expect(selecting([])).toBe(false);
    expect(selecting(ids(EPIC_INDEX_MAX_SUMMARY_ARTIFACTS + 1))).toBe(false);
    expect(selecting(["b", "a"])).toBe(false);
    expect(selecting(["a", "a"])).toBe(false);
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
    expect(serverFrame.safeParse(entryFrame).success).toBe(true);
    const { authorityEpoch: _epoch, ...withoutEpoch } = entryFrame;
    expect(serverFrame.safeParse(withoutEpoch).success).toBe(false);
  });

  it("refuses an entry that is not markdown", () => {
    expect(
      serverFrame.safeParse({ ...entryFrame, artifactKind: "html" }).success,
    ).toBe(false);
  });

  it("bounds an entry's identity guard to 1 to 512 characters", () => {
    const guarded = (identityGuard: string) =>
      serverFrame.safeParse({ ...entryFrame, identityGuard }).success;
    expect(guarded("g".repeat(512))).toBe(true);
    expect(guarded("")).toBe(false);
    expect(guarded("g".repeat(513))).toBe(false);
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
