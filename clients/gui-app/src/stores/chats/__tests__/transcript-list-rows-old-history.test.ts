import { describe, expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { unacceptedLocalSend } from "./unaccepted-local-send";
import {
  OLD_HISTORY_FOLD_KEY,
  transcriptListRows,
  type OldHistoryFold,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
} from "./transcript-list-rows-fixtures";

/**
 * An old chat's fold in the transcript list: once the person writes again, the
 * conversation from before collapses to one item at the top. Closed, none of
 * its rows is listed, so none is drawn or hydrated; open, the fold is followed
 * by every row. The real merge over a real window; only the rows are fixtures.
 */

const CUT = 500;

function at(id: string, createdAt: number): ChatMessage {
  return { ...model(id), createdAt };
}

function entry(rowId: string, createdAt: number): RowSkeletonEntry {
  return { ...skeletonEntry(rowId), createdAt };
}

function folded(open: boolean): OldHistoryFold {
  return { cut: { kind: "fold", before: CUT }, open };
}

/** `H:<key>` for a row, `P:<ordinal>` for a placeholder, `fold:<open|closed>`. */
function shape(rows: readonly TranscriptListRow[]): string[] {
  return rows.map((row) => {
    if (row.kind === "fold") return `fold:${row.open ? "open" : "closed"}`;
    return row.kind === "hydrated" ? `H:${row.key}` : `P:${row.ordinal}`;
  });
}

/**
 * Seven ordinals, created at 100..700: 0 to 3 are before the cut and 4 to 6
 * after it. Ordinals 1 and 2 and 4 and 5 are hydrated; 0, 3 and 6 are not.
 */
function sevenRowWindow() {
  const times = [100, 200, 300, 400, 500, 600, 700];
  return windowOf({
    rowCount: 7,
    spans: [span(1, ["r-1", "r-2"]), span(4, ["r-4", "r-5"])],
    skeleton: times.map((time, ordinal) => entry(`r-${String(ordinal)}`, time)),
    skeletonComplete: true,
    invalidated: false,
  });
}

const SEVEN_RENDERED = [
  at("r-1", 200),
  at("r-2", 300),
  at("r-4", 500),
  at("r-5", 600),
];

describe("transcriptListRows with an old chat's fold", () => {
  it("lists one closed fold first, then only the rows from the cut on", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      window: sevenRowWindow(),
      rendered: SEVEN_RENDERED,
      oldHistory: folded(false),
    });

    expect(shape(rows)).toEqual(["fold:closed", "H:r-4", "H:r-5", "P:6"]);
    const fold = rows[0];
    expect(fold).toMatchObject({
      kind: "fold",
      key: OLD_HISTORY_FOLD_KEY,
      ordinal: null,
      open: false,
    });
  });

  it("lists no old placeholder, hydrated or not, while the fold is closed", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      window: sevenRowWindow(),
      rendered: SEVEN_RENDERED,
      oldHistory: folded(false),
    });

    const ordinals = rows.flatMap((row) =>
      row.kind === "placeholder" ? [row.ordinal] : [],
    );
    expect(ordinals).toEqual([6]);
    expect(shape(rows)).not.toContain("H:r-1");
    expect(shape(rows)).not.toContain("H:r-2");
  });

  it("lists the fold open, then every row exactly as the unfolded list has them", () => {
    const unfolded = transcriptListRows({
      splitLongTurns: true,
      window: sevenRowWindow(),
      rendered: SEVEN_RENDERED,
      oldHistory: null,
    });
    const rows = transcriptListRows({
      splitLongTurns: true,
      window: sevenRowWindow(),
      rendered: SEVEN_RENDERED,
      oldHistory: folded(true),
    });

    expect(rows[0]).toMatchObject({ kind: "fold", open: true });
    expect(shape(rows.slice(1))).toEqual(shape(unfolded));
    expect(shape(rows.slice(1))).toEqual([
      "P:0",
      "H:r-1",
      "H:r-2",
      "P:3",
      "H:r-4",
      "H:r-5",
      "P:6",
    ]);
  });

  it("keeps the fold's key the same open and closed, so it is never remounted", () => {
    const closed = transcriptListRows({
      splitLongTurns: true,
      window: sevenRowWindow(),
      rendered: SEVEN_RENDERED,
      oldHistory: folded(false),
    });
    const open = transcriptListRows({
      splitLongTurns: true,
      window: sevenRowWindow(),
      rendered: SEVEN_RENDERED,
      oldHistory: folded(true),
    });

    expect(closed[0]?.key).toBe(open[0]?.key);
  });

  it("hides an old row that owns no ordinal (a live-tail row), and keeps a new one", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      window: sevenRowWindow(),
      rendered: [...SEVEN_RENDERED, at("tail-old", 450), at("tail-new", 800)],
      oldHistory: folded(false),
    });

    expect(shape(rows)).toEqual([
      "fold:closed",
      "H:r-4",
      "H:r-5",
      "P:6",
      "H:tail-new",
    ]);
  });

  it("keeps a send still on its way out of the fold, whatever its own clock says", () => {
    const pending = unacceptedLocalSend({
      messageId: "pending-send",
      text: "Sending now",
      timestamp: 1,
    });
    const rows = transcriptListRows({
      splitLongTurns: true,
      window: sevenRowWindow(),
      rendered: [...SEVEN_RENDERED, pending],
      oldHistory: folded(false),
    });

    expect(shape(rows)).toContain("H:pending-send");
  });

  it("keeps a placeholder created at exactly the cut in the list: the cut's own time is new", () => {
    const window = windowOf({
      rowCount: 3,
      spans: [span(0, ["r-0"])],
      skeleton: [entry("r-0", 100), entry("r-1", CUT), entry("r-2", 600)],
      skeletonComplete: true,
      invalidated: false,
    });

    const rows = transcriptListRows({
      splitLongTurns: true,
      window,
      rendered: [at("r-0", 100)],
      oldHistory: folded(false),
    });

    expect(shape(rows)).toEqual(["fold:closed", "P:1", "P:2"]);
  });

  it("lists no fold when nothing is old", () => {
    const window = windowOf({
      rowCount: 2,
      spans: [span(0, ["r-0", "r-1"])],
      skeleton: [entry("r-0", 600), entry("r-1", 700)],
      skeletonComplete: true,
      invalidated: false,
    });
    const rendered = [at("r-0", 600), at("r-1", 700)];

    const rows = transcriptListRows({
      splitLongTurns: true,
      window,
      rendered,
      oldHistory: folded(false),
    });

    expect(shape(rows)).toEqual(["H:r-0", "H:r-1"]);
    expect(rows.some((row) => row.kind === "fold")).toBe(false);
  });

  it("changes nothing for a chat with no fold", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      window: sevenRowWindow(),
      rendered: SEVEN_RENDERED,
      oldHistory: null,
    });

    expect(rows.some((row) => row.kind === "fold")).toBe(false);
    expect(rows).toHaveLength(7);
  });

  it("leaves holes after the last known old row in the list", () => {
    // Ordinals 0 and 1 are old; 2 and 3 have no skeleton entry yet, and 4 is new.
    const window = windowOf({
      rowCount: 5,
      spans: [span(0, ["r-0", "r-1"]), span(4, ["r-4"])],
      skeleton: [entry("r-0", 100), entry("r-1", 200), undefined, undefined],
      skeletonComplete: false,
      invalidated: false,
    });

    const rows = transcriptListRows({
      splitLongTurns: true,
      window,
      rendered: [at("r-0", 100), at("r-1", 200), at("r-4", 600)],
      oldHistory: folded(false),
    });

    expect(shape(rows)).toEqual(["fold:closed", "P:2", "P:3", "H:r-4"]);
  });

  it("folds a hole between old rows with them", () => {
    const window = windowOf({
      rowCount: 4,
      spans: [span(0, ["r-0"]), span(2, ["r-2"]), span(3, ["r-3"])],
      skeleton: [
        entry("r-0", 100),
        undefined,
        entry("r-2", 300),
        entry("r-3", 600),
      ],
      skeletonComplete: false,
      invalidated: false,
    });

    const rows = transcriptListRows({
      splitLongTurns: true,
      window,
      rendered: [at("r-0", 100), at("r-2", 300), at("r-3", 600)],
      oldHistory: folded(false),
    });

    expect(shape(rows)).toEqual(["fold:closed", "H:r-3"]);
  });
});

describe("transcriptListRows with an old chat's fold on the legacy line", () => {
  const rendered = [at("old-1", 100), at("old-2", 300), at("new-1", 600)];

  it("lists one closed fold, then the rows from the cut on", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      window: null,
      rendered,
      oldHistory: folded(false),
    });

    expect(shape(rows)).toEqual(["fold:closed", "H:new-1"]);
  });

  it("lists the fold open, then every row", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      window: null,
      rendered,
      oldHistory: folded(true),
    });

    expect(shape(rows)).toEqual(["fold:open", "H:old-1", "H:old-2", "H:new-1"]);
  });

  it("lists no fold when nothing is old", () => {
    const rows = transcriptListRows({
      splitLongTurns: true,
      window: null,
      rendered: [at("new-1", 600)],
      oldHistory: folded(false),
    });

    expect(shape(rows)).toEqual(["H:new-1"]);
  });
});
