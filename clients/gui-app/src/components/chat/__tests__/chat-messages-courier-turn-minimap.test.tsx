import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import { unacceptedLocalSend } from "@/stores/chats/__tests__/unaccepted-local-send";
import * as rowHeightMemoryModule from "@/components/chat/chat-transcript-row-height-memory";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  CUT_AT,
  FOLDED,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  sendTool,
  installOldHistoryEnvironment,
  mount,
  railEntries,
  scene,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

/**
 * The turn rail in a bot's bubble view, through the real list: its entries are
 * the person's messages the view draws.
 */

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

function agentSent(index: number, content: string, at: number): ChatMessage {
  return {
    ...userRow(index, content, at),
    agentSenderInfo: {
      agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      senderTitle: "Traycer",
      expectReply: false,
      responseId: null,
    },
  };
}

describe("the turn rail in a bot's bubble view", () => {
  it("lists the person's messages in order, and never a message an agent sent", async () => {
    mount(
      scene(null, [
        agentSent(0, "Hello from the new bot", 90),
        userRow(1, "First question", 100),
        bubbleRow(2, "First answer", 110, false),
        {
          ...agentSent(3, "Answer to a question", 120),
          id: "request-answer:1",
        },
        userRow(4, "Second question", 130),
        bubbleRow(5, "Second answer", 140, false),
      ]),
    );
    await settle();

    expect(railEntries()).toEqual(["First question", "Second question"]);
  });

  it("lists another person's message in a group chat", async () => {
    mount(
      scene(null, [
        userRow(0, "Is the deploy green?", 100),
        bubbleRow(1, "Yes, it is green.", 110, false),
        {
          ...userRow(2, "Can you also check staging?", 120),
          senderUserId: "user-dana",
          senderLabel: "Dana",
        },
        bubbleRow(3, "Staging is green too.", 130, false),
      ]),
    );
    await settle();

    expect(railEntries()).toEqual([
      "Is the deploy green?",
      "Can you also check staging?",
    ]);
  });

  it("keeps the rail and its entries while the bot's turn still streams", async () => {
    const rows = [
      userRow(0, "First question", 100),
      bubbleRow(1, "First answer", 110, false),
      userRow(2, "Second question", 120),
    ];
    const view = mount(
      scene(null, [...rows, bubbleRow(3, "Working on", 130, true)]),
    );
    await settle();

    view.update({
      messages: [...rows, bubbleRow(3, "Working on it now", 130, true)],
    });
    await settle();
    expect(screen.queryByTestId("chat-turn-minimap")).not.toBeNull();
    expect(railEntries()).toEqual(["First question", "Second question"]);

    view.update({
      messages: [...rows, bubbleRow(3, "Working on it now", 130, false)],
    });
    await settle();
    expect(railEntries()).toEqual(["First question", "Second question"]);
  });

  it("lists a send still on its way, as the Detailed view does", async () => {
    const sending = unacceptedLocalSend({
      messageId: "message-2",
      text: "Sending now",
      timestamp: 120,
    });
    const rows = [
      userRow(0, "First question", 100),
      bubbleRow(1, "First answer", 110, false),
      sending,
    ];
    mount(scene(null, rows));
    await settle();
    const inBubbles = railEntries();
    cleanup();

    mount({ ...scene(null, rows), courierSkin: false });
    await settle();

    expect(inBubbles).toEqual(["First question", "Sending now"]);
    expect(railEntries()).toEqual(inBubbles);
  });

  it("takes the rail away when the minimap is hidden in the layout, on the same mount", async () => {
    mount(scene(null, [userRow(0, "First question", 100)]));
    await settle();
    expect(screen.queryByTestId("chat-turn-minimap")).not.toBeNull();

    act(() => {
      useLayoutStore.getState().setRegionValues("minimap", { shown: "hidden" });
    });
    await settle();

    expect(screen.queryByTestId("chat-turn-minimap")).toBeNull();
  });

  it("reserves the rail's room on the transcript only once a person's message arrives", async () => {
    const intro = bubbleRow(0, "Hello from the bot", 100, false);
    const view = mount(scene(null, [intro]));
    await settle();

    const transcript = document.querySelector("[data-chat-transcript]");
    expect(transcript).not.toBeNull();
    expect(transcript?.className).not.toContain(
      "md:pointer-fine:[--chat-rail-room-right:2.25rem]",
    );

    view.update({
      messages: [intro, userRow(1, "First question", 110)],
    });
    await settle();

    expect(transcript?.className).toContain(
      "md:pointer-fine:[--chat-rail-room-right:2.25rem]",
    );
  });

  it("reports a narrower layout basis to row-height memory when the rail gains turns", async () => {
    const realCreate =
      rowHeightMemoryModule.createChatTranscriptRowHeightMemory;
    const observeLayoutBasis =
      vi.fn<(basis: rowHeightMemoryModule.RowHeightLayoutBasis) => void>();
    const spy = vi
      .spyOn(rowHeightMemoryModule, "createChatTranscriptRowHeightMemory")
      .mockImplementation(() => {
        const memory = realCreate();
        return {
          ...memory,
          observeLayoutBasis: (basis) => {
            observeLayoutBasis(basis);
            memory.observeLayoutBasis(basis);
          },
        };
      });

    try {
      const intro = bubbleRow(0, "Hello from the bot", 100, false);
      const view = mount(scene(null, [intro]));
      await settle();

      const before = observeLayoutBasis.mock.calls.at(-1)?.[0];
      expect(before).toBeDefined();

      view.update({
        messages: [intro, userRow(1, "First question", 110)],
      });
      await settle();

      const after = observeLayoutBasis.mock.calls.at(-1)?.[0];
      const uiFontSize = useSettingsStore.getState().uiFontSize;
      expect(after?.fontSizePx).toBe(uiFontSize);
      expect(after?.width).toBe((before?.width ?? 0) - 2.25 * uiFontSize);
    } finally {
      spy.mockRestore();
    }
  });
});

/**
 * One window read by both views: the Detailed view draws the four rows, the
 * bubble view folds the first two away and splits the last turn into its two
 * sends. The list of a rail belongs to the view that mounted it, so a switch,
 * with the window's identity unchanged, lists what the new view draws.
 */
describe("the turn rail across a switch of view over one window", () => {
  const OLD_AT = 100;
  const rowIds = ["message-0", "message-1", "message-2", "message-3"];
  const twoSends: ChatMessage = {
    ...bubbleRow(3, "First send", CUT_AT + 100, false),
    segments: [
      sendTool("send-3-a", "First send"),
      sendTool("send-3-b", "Second send"),
    ],
  };
  const messages = [
    userRow(0, "Question zero", OLD_AT),
    bubbleRow(1, "Reply one", OLD_AT + 10, false),
    userRow(2, "Question two", CUT_AT),
    twoSends,
  ];

  function freshWindow() {
    return windowOf({
      rowCount: 4,
      spans: [span(0, rowIds)],
      skeleton: rowIds.map((rowId, ordinal) => ({
        ...skeletonEntry(rowId),
        role: ordinal % 2 === 0 ? ("user" as const) : ("assistant" as const),
        createdAt: ordinal === 0 ? OLD_AT : CUT_AT,
      })),
      skeletonComplete: true,
      invalidated: false,
    });
  }

  function sceneFor(courierSkin: boolean, window: TranscriptWindow) {
    return {
      ...scene(courierSkin ? FOLDED : null, messages),
      courierSkin,
      transcriptWindow: window,
    };
  }

  it("lists the bubble view's turns after the Detailed view's", async () => {
    const window = freshWindow();
    const view = mount(sceneFor(false, window));
    await settle();
    expect(railEntries()).toEqual(["Question zero", "Question two"]);

    view.update({ courierSkin: true, oldHistory: FOLDED });
    await settle();

    expect(railEntries()).toEqual(["Question two"]);
  });

  it("lists the Detailed view's turns after the bubble view's", async () => {
    const window = freshWindow();
    const view = mount(sceneFor(true, window));
    await settle();
    expect(railEntries()).toEqual(["Question two"]);

    view.update({ courierSkin: false, oldHistory: null });
    await settle();

    expect(railEntries()).toEqual(["Question zero", "Question two"]);
  });
});
