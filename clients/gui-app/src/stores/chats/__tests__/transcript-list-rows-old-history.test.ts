import { describe, expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { chatTranscriptEventRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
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
  type SpanFixture,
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

/** A described row of the given role (and any other described field). */
function described(
  rowId: string,
  createdAt: number,
  patch: Partial<RowSkeletonEntry>,
): RowSkeletonEntry {
  return { ...entry(rowId, createdAt), ...patch };
}

/** A hydrated row: `id` is its row id, as the projection gives it. */
function said(
  id: string,
  role: ChatMessage["role"],
  createdAt: number,
): ChatMessage {
  return { ...at(id, createdAt), role };
}

function foldOf(rows: readonly TranscriptListRow[]) {
  const fold = rows.at(0);
  if (fold === undefined || fold.kind !== "fold") {
    throw new Error("expected the fold first");
  }
  return fold;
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

describe("the fold's message count", () => {
  const USER = "user" as const;
  const REPLY = "assistant" as const;

  /** The count over hydrated old rows, then one new row after the cut. */
  function count(rendered: readonly ChatMessage[]): number | null {
    return foldOf(
      transcriptListRows({
        splitLongTurns: true,
        window: null,
        rendered: [...rendered, at("new-1", 600)],
        oldHistory: folded(false),
      }),
    ).messageCount;
  }

  const reaction = personReactionContent({
    onMessageId: "assistant:turn-1",
    onBlockId: "block-1",
    emoji: "👍",
  });

  it("counts each of the person's messages and each agent turn once", () => {
    expect(
      count([
        said("user-1", USER, 100),
        said("assistant:turn-1", REPLY, 110),
        said("user-2", USER, 120),
        said("assistant:turn-2", REPLY, 130),
      ]),
    ).toBe(4);
  });

  it("counts a reply drawn as several rows once", () => {
    expect(
      count([
        said("user-1", USER, 100),
        said("assistant:turn-1:part:0", REPLY, 110),
        said("assistant:turn-1:part:1", REPLY, 110),
      ]),
    ).toBe(2);
  });

  it("counts a reply split by a steer as the reply and the steer: 2", () => {
    expect(
      count([
        said("assistant:turn-1:part:0", REPLY, 110),
        said("steer:item-1", USER, 115),
        said("assistant:turn-1:part:1", REPLY, 110),
      ]),
    ).toBe(2);
  });

  it("counts two different turns at the same time as two", () => {
    expect(
      count([
        said("assistant:turn-1", REPLY, 110),
        said("assistant:turn-2", REPLY, 110),
      ]),
    ).toBe(2);
  });

  it("does not count an agent row that names no turn, such as a failed send's notice", () => {
    expect(
      count([
        said("user-1", USER, 100),
        said(chatTranscriptEventRowId("event-1"), REPLY, 110),
      ]),
    ).toBe(1);
  });

  it("counts a message another agent sent, a user row the agent wrote", () => {
    expect(
      count([
        said("assistant:turn-1", REPLY, 110),
        { ...said("agent-sent-1", USER, 120), senderLabel: "Another agent" },
      ]),
    ).toBe(2);
  });

  it("leaves out system rows", () => {
    expect(
      count([said("system-1", "system", 90), said("user-1", USER, 100)]),
    ).toBe(1);
  });

  it("counts 40 messages and 40 replies as 80", () => {
    const old = Array.from({ length: 80 }, (_, index) =>
      index % 2 === 0
        ? said(`user-${String(index)}`, USER, 100 + index)
        : said(`assistant:turn-${String(index)}`, REPLY, 100 + index),
    );
    expect(count(old)).toBe(80);
  });

  it("leaves out a reaction to a reply, a hydrated user row that holds one", () => {
    expect(
      count([
        said("assistant:turn-1", REPLY, 110),
        { ...said("reaction-1", USER, 120), structuredContent: reaction },
      ]),
    ).toBe(1);
  });

  it("counts a row another agent sent whose content looks like a reaction", () => {
    expect(
      count([
        said("assistant:turn-1", REPLY, 110),
        {
          ...said("agent-sent-1", USER, 120),
          structuredContent: reaction,
          agentSenderInfo: {
            agentId: "agent-1",
            senderTitle: "Another agent",
            expectReply: false,
            responseId: null,
          },
        },
      ]),
    ).toBe(2);
  });

  it("is the same over placeholders as over the rows that hydrate them", () => {
    const skeleton = [
      described("user-1", 100, { role: USER }),
      described("assistant:turn-1:part:0", 110, { role: REPLY }),
      described("steer:item-1", 115, { role: USER }),
      described("assistant:turn-1:part:1", 110, { role: REPLY }),
      described("reaction-1", 120, { role: USER, personReaction: true }),
      described("system-1", 130, { role: "system" }),
      described("assistant:turn-2", 140, { role: REPLY }),
      entry("new-1", 600),
    ];
    const hydrated = [
      said("user-1", USER, 100),
      said("assistant:turn-1:part:0", REPLY, 110),
      said("steer:item-1", USER, 115),
      said("assistant:turn-1:part:1", REPLY, 110),
      { ...said("reaction-1", USER, 120), structuredContent: reaction },
      said("system-1", "system", 130),
      said("assistant:turn-2", REPLY, 140),
      at("new-1", 600),
    ];
    const countOver = (
      spans: readonly SpanFixture[],
      rendered: ChatMessage[],
    ) =>
      foldOf(
        transcriptListRows({
          splitLongTurns: true,
          window: windowOf({
            rowCount: skeleton.length,
            spans,
            skeleton,
            skeletonComplete: true,
            invalidated: false,
          }),
          rendered,
          oldHistory: folded(false),
        }),
      ).messageCount;

    const placeholdersOnly = countOver([], [at("new-1", 600)]);
    const allHydrated = countOver(
      [
        span(
          0,
          skeleton.map((row) => row.rowId),
        ),
      ],
      hydrated,
    );

    // user, steer, reply turn 1, reply turn 2.
    expect(placeholdersOnly).toBe(4);
    expect(allHydrated).toBe(4);
  });

  it("is null while a placeholder in the fold is described by nothing yet", () => {
    const window = windowOf({
      rowCount: 4,
      spans: [span(0, ["r-0"]), span(3, ["r-3"])],
      skeleton: [
        described("r-0", 100, { role: USER }),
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
      rendered: [said("r-0", USER, 100), at("r-3", 600)],
      oldHistory: folded(false),
    });

    expect(foldOf(rows).messageCount).toBeNull();
  });
});
