import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as mobileViewport from "@/hooks/ui/use-mobile-viewport";
import type { ChatTabPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import {
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import { makeMessageAt } from "./chat-message-fixtures";
import {
  BOT,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  EPIC_ID,
  HOST,
  installOldHistoryEnvironment,
  mount,
  scene,
  sceneIdentity,
  sendTool,
  settle,
  subagentWithSend,
  userRow,
} from "./chat-messages-old-history-helpers";
import { setLegendListScrollContainerScrollHeightOverride } from "./legend-list-test-environment";

/** Where the list opens at a place the chat's other view handed over. */

beforeEach(() => {
  installOldHistoryEnvironment();
  setLegendListScrollContainerScrollHeightOverride(2_400);
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  vi.restoreAllMocks();
});

const TURN: readonly MessageSegment[] = [
  sendTool("send-first", "Starting on the deck."),
  subagentWithSend("subagent-1", "send-lifted", "All slides are updated."),
  sendTool("send-last", "Version 2 of the deck is ready."),
];

function answer(id: string, segments: readonly MessageSegment[]): ChatMessage {
  return {
    ...makeMessageAt(3, "assistant", 210),
    id,
    completedAt: 220,
    segments: [...segments],
  };
}

/** Three short rows, the long turn as `turn`, and rows below it to scroll by. */
function chatWith(turn: readonly ChatMessage[]): readonly ChatMessage[] {
  return [
    userRow(0, "Earlier prompt", 100),
    bubbleRow(1, "Earlier reply", 110, false),
    userRow(2, "Fix all comments on the deck", 200),
    ...turn,
    ...Array.from({ length: 16 }, (_unused, index) =>
      userRow(4 + index, `Follow-up ${String(index)}`, 1_000 + index * 100),
    ),
  ];
}

const WHOLE = chatWith([answer("message-3", TURN)]);

function note(id: string): MessageSegment {
  return { id, kind: "text", markdown: `Working on ${id}`, isStreaming: false };
}

/** The Focused view of a scene with a window, which binds no host. */
const WINDOWED = sceneIdentity(null);

/** The chat's Detailed view in the same tile. */
const DETAILED: ChatTabPersistenceIdentity = {
  tileInstanceId: "instance-fold",
  epicId: EPIC_ID,
  chatId: BOT,
  hostId: HOST,
};

function handOver(place: {
  readonly to: ChatTabPersistenceIdentity;
  readonly anchor: string;
  readonly row: string;
  readonly standIns: readonly string[];
}): void {
  saveChatTabState({
    identity: place.to,
    mode: "free-scrolling",
    anchorMessageId: place.anchor,
    anchorRowKey: place.row,
    anchorIndex: 3,
    offset: 0,
    standIns: place.standIns,
  });
}

/** The key of the row at the top of the list, `null` for a list at its end. */
function opensAt(): string | null {
  const scroller = screen.getByTestId("chat-messages-scroll");
  if (scroller.dataset.scrollMode !== "free-scrolling") return null;
  const { top } = scroller.getBoundingClientRect();
  const row = [
    ...document.querySelectorAll<HTMLElement>("[data-row-key]"),
  ].find((element) => element.getBoundingClientRect().top === top);
  return row?.dataset.rowKey ?? "between two rows";
}

/** The whole index of `rows`, and none of the bodies above `loadedFrom`. */
function windowOf(
  rows: readonly ChatMessage[],
  loadedFrom: number,
): TranscriptWindow {
  return {
    ...emptyTranscriptWindow(),
    epoch: 1,
    rowCount: rows.length,
    skeleton: rows.map((row) => ({
      rowId: row.id,
      createdAt: row.createdAt,
      role: row.role,
      byteLength: 80,
      bodyDigest: row.id,
    })),
    skeletonComplete: true,
    skeletonStreamCoveredThrough: rows.length,
    indexRevisionRebuilding: false,
    spans: [
      {
        fromOrdinal: loadedFrom,
        rowIds: rows.slice(loadedFrom).map(({ id }) => id),
        rowContext: {},
        messageIds: [],
        eventIds: [],
        contextBytes: 0,
      },
    ],
  };
}

const BLOCKS = [
  { what: "in the turn's first part", block: "send-first", at: "message-3" },
  { what: "in a later part", block: "send-last", at: "message-3#send-last" },
  {
    what: "that Focused lifts out of a card",
    block: "send-lifted",
    at: "message-3#send-lifted",
  },
  { what: "this view does not draw", block: "read-1", at: "message-3" },
];

describe("a place the chat's other view handed over", () => {
  it.each(BLOCKS)(
    "opens at the part with the block $what",
    async ({ block, at }) => {
      handOver({
        to: sceneIdentity(HOST),
        anchor: `message-3#${block}`,
        row: "message-3",
        standIns: ["message-2"],
      });

      mount(scene(null, WHOLE));
      await settle();

      expect(opensAt()).toBe(at);
    },
  );

  it.each(BLOCKS)(
    "opens there on a phone once the turn is loaded: the block $what",
    async ({ block, at }) => {
      vi.spyOn(mobileViewport, "useIsMobileViewport").mockReturnValue(true);
      handOver({
        to: WINDOWED,
        anchor: `message-3#${block}`,
        row: "message-3",
        standIns: ["message-2"],
      });

      const list = mount({
        ...scene(null, WHOLE.slice(12)),
        transcriptWindow: windowOf(WHOLE, 12),
      });
      await settle();
      list.update({ messages: WHOLE, transcriptWindow: windowOf(WHOLE, 0) });
      await settle();

      expect(opensAt()).toBe(at);
    },
  );

  it.each(BLOCKS)(
    "opens there once a turn that was not loaded arrives: the block $what",
    async ({ block, at }) => {
      handOver({
        to: WINDOWED,
        anchor: `message-3#${block}`,
        row: "message-3",
        standIns: ["message-2"],
      });

      const list = mount({
        ...scene(null, WHOLE.slice(12)),
        transcriptWindow: windowOf(WHOLE, 12),
      });
      await settle();
      list.update({ messages: WHOLE, transcriptWindow: windowOf(WHOLE, 0) });
      await settle();

      expect(opensAt()).toBe(at);
    },
  );

  it("opens Detailed at the part with the card that holds the send", async () => {
    handOver({
      to: DETAILED,
      anchor: "message-3#send-lifted",
      row: "message-3",
      standIns: [],
    });

    mount({
      ...scene(
        null,
        chatWith([
          answer("message-3", [note("plan"), note("work"), TURN[1], TURN[2]]),
        ]),
      ),
      courierSkin: false,
    });
    await settle();

    expect(opensAt()).toBe("message-3#work");
  });

  it("opens Detailed at that part once the turn arrives", async () => {
    handOver({
      to: { ...DETAILED, hostId: null },
      anchor: "message-3#send-lifted",
      row: "message-3",
      standIns: ["message-2"],
    });
    const rows = chatWith([
      answer("message-3", [note("plan"), note("work"), TURN[1], TURN[2]]),
    ]);

    const list = mount({
      ...scene(null, rows.slice(12)),
      transcriptWindow: windowOf(rows, 12),
      courierSkin: false,
    });
    await settle();
    list.update({ messages: rows, transcriptWindow: windowOf(rows, 0) });
    await settle();

    expect(opensAt()).toBe("message-3#work");
  });

  it.each([
    { what: "with the block", block: "send-last", at: "assistant:t-1:part:1" },
    { what: "that is first", block: "read-1", at: "assistant:t-1:part:0" },
  ])(
    "opens at the piece $what of a turn that a message has split since",
    async ({ block, at }) => {
      handOver({
        to: sceneIdentity(HOST),
        anchor: `assistant:t-1#${block}`,
        row: "assistant:t-1",
        standIns: ["message-2"],
      });

      mount(
        scene(
          null,
          chatWith([
            answer("assistant:t-1:part:0", TURN.slice(0, 1)),
            userRow(30, "One more thing", 215),
            answer("assistant:t-1:part:1", TURN.slice(2)),
          ]),
        ),
      );
      await settle();

      expect(opensAt()).toBe(at);
    },
  );

  it("opens at the nearest row above for a row this view has not", async () => {
    handOver({
      to: WINDOWED,
      anchor: "joined-into-another",
      row: "joined-into-another",
      standIns: ["not-here-either", "message-2", "message-1"],
    });

    mount({
      ...scene(null, WHOLE),
      transcriptWindow: windowOf(WHOLE, 0),
    });
    await settle();

    expect(opensAt()).toBe("message-2");
  });
});
