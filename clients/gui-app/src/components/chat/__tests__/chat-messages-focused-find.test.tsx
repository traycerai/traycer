import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatFindAdapter } from "@/components/chat/chat-find";
import {
  questionInput,
  settlement,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  FOLDED,
  TRANSCRIPT,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  foldToggle,
  installOldHistoryEnvironment,
  mountWithFind,
  proseRow,
  rowOf,
  scene,
  sendTool,
  settle,
  subagentWithSend,
  userRow,
} from "./chat-messages-old-history-helpers";

/**
 * Find in a bot's focused view, through the real list: it finds what the view
 * draws, where the view draws it, and nothing the view leaves out.
 */

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

let requestId = 0;

async function search(adapter: ChatFindAdapter, query: string): Promise<void> {
  requestId += 1;
  act(() => {
    void adapter.search({ requestId, query, matchCase: false });
  });
  await settle();
}

/** The mounted element the active match is painted in. */
function activeUnit(adapter: ChatFindAdapter): HTMLElement | null {
  const { activeUnitId } = adapter.getSnapshot();
  return (
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-chat-find-unit]"),
    ).find((element) => element.dataset.chatFindUnit === activeUnitId) ?? null
  );
}

const WORKING_TURN: ChatMessage = {
  ...bubbleRow(1, "", 110, false),
  segments: [
    {
      id: "own-prose",
      kind: "text",
      markdown: "Thinking about banana",
      isStreaming: false,
    },
    sendTool("send-1", "The mango report is ready"),
    {
      ...sendTool("command-1", ""),
      agentMessageSend: null,
      toolName: "Bash",
      inputSummary: "grep banana notes.md",
    },
    sendTool("send-2", "Papaya is next"),
    subagentWithSend("card-1", "send-3", "Lychee came from a helper"),
  ],
};

const ROWS: readonly ChatMessage[] = [
  userRow(0, "Any news on kiwi?", 100),
  WORKING_TURN,
  proseRow(2, "Only banana prose here", 120, false),
];

describe("find in a bot's focused view", () => {
  it.each([
    ["the person's message", "kiwi"],
    ["the bot's first message of a turn", "mango"],
    ["a later message of the same turn", "papaya"],
    ["a message a helper sent the person", "lychee"],
  ])("finds %s where it is drawn", async (_what, query) => {
    const { adapter } = mountWithFind(scene(null, ROWS));
    await settle();

    await search(adapter(), query);

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
    expect(activeUnit(adapter())?.textContent.toLowerCase()).toContain(query);
  });

  it("finds nothing in the work the view leaves out, which Detailed view finds", async () => {
    const focused = mountWithFind(scene(null, ROWS));
    await settle();
    await search(focused.adapter(), "banana");
    expect(focused.adapter().getSnapshot().total).toBe(0);
    cleanup();

    const detailed = mountWithFind({
      ...scene(null, ROWS),
      courierSkin: false,
    });
    await settle();
    await search(detailed.adapter(), "banana");
    expect(detailed.adapter().getSnapshot().total).toBe(3);
  });

  describe("in a question card", () => {
    const choice = (fieldId: string, label: string, options: string[]) => ({
      fieldId,
      label,
      details: null,
      type: "choice" as const,
      options: options.map((option) => ({
        id: option,
        label: option,
        description: null,
        preview: null,
      })),
      allowsCustomAnswer: true,
      pick: null,
    });
    const asked: ChatMessage = {
      ...bubbleRow(1, "", 110, false),
      segments: [
        {
          ...sendTool("ask-1", ""),
          agentMessageSend: null,
          request: stampOf(
            "request-1",
            questionInput(null, [
              choice("fruit", "Which fruit first?", ["Mango", "Kiwi", "Fig"]),
              choice("place", "Where should it go?", ["Shelf", "Box", "Bin"]),
            ]),
            settlement({
              answers: [
                { fieldId: "fruit", value: { optionIds: ["Fig"], text: null } },
                {
                  fieldId: "place",
                  value: { optionIds: [], text: "On the windowsill" },
                },
              ],
            }),
          ),
        },
      ],
    };

    it.each([
      ["the question", "which fruit"],
      ["a choice", "kiwi"],
      ["a question on its second page", "where should"],
      ["the answer typed on its second page", "windowsill"],
    ])("opens the card on %s", async (_what, query) => {
      const { adapter } = mountWithFind(scene(null, [asked]));
      await settle();
      const card = document.querySelector<HTMLElement>("[data-request-card]");
      expect(card?.dataset.open).toBe("false");

      await search(adapter(), query);

      expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
      expect(activeUnit(adapter())?.textContent.toLowerCase()).toContain(query);
      expect(card?.dataset.open).toBe("true");
    });

    it("stays open on the matched page once find closes", async () => {
      const { adapter } = mountWithFind(scene(null, [asked]));
      await settle();
      await search(adapter(), "windowsill");

      act(() => {
        void adapter().clear();
      });
      await settle();

      const card = document.querySelector<HTMLElement>("[data-request-card]");
      expect(card?.dataset.open).toBe("true");
      expect(card?.textContent).toContain("On the windowsill");
    });

    it("turns to a match on another page after the reader turned away", async () => {
      const { adapter } = mountWithFind(scene(null, [asked]));
      await settle();
      await search(adapter(), "windowsill");
      fireEvent.click(
        screen.getByRole("button", { name: /previous question/i }),
      );
      await settle();
      expect(screen.queryByText("On the windowsill")).toBeNull();

      await search(adapter(), "on the windowsill");

      expect(activeUnit(adapter())?.textContent).toContain("On the windowsill");
    });

    it("lets the reader close the card and keeps it closed", async () => {
      const { adapter, update } = mountWithFind(scene(null, [asked]));
      await settle();
      await search(adapter(), "windowsill");
      const card = document.querySelector<HTMLElement>("[data-request-card]");
      const toggle = card?.querySelector<HTMLElement>("[data-settled-toggle]");
      if (!toggle) throw new Error("the card has no toggle");

      fireEvent.click(toggle);
      update({
        messages: [asked, bubbleRow(2, "Another message", 120, false)],
      });
      await settle();

      expect(card?.dataset.open).toBe("false");
    });
  });

  describe("in a card that folds its words", () => {
    const failed: ChatMessage = {
      ...bubbleRow(1, "", 110, false),
      manualRungAnchorId: "error-1",
      segments: [
        {
          id: "error-1",
          kind: "error",
          message: "Provider quota exhausted",
          code: null,
          recoverable: false,
          failure: null,
          hostTimestamp: null,
        },
      ],
    };
    const unchecked: ChatMessage = {
      ...bubbleRow(1, "", 110, false),
      segments: [
        {
          id: "shell-gate-unchecked:call-1",
          kind: "provider_notice",
          status: "completed",
          noticeKind: "harness_message",
          tone: "warning",
          title: "Unchecked command",
          message: "This ran unchecked: git status --short",
          details: [],
          receipt: null,
          parentId: null,
        },
      ],
    };

    it.each([
      ["an error's heading", failed, "couldn't reply"],
      ["an error's details", failed, "quota exhausted"],
      ["a command that ran unchecked", unchecked, "git status"],
    ])("finds %s, unfolded", async (_what, message, query) => {
      const { adapter } = mountWithFind(scene(null, [message]));
      await settle();

      await search(adapter(), query);

      expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
      const unit = activeUnit(adapter());
      expect(unit?.textContent.toLowerCase()).toContain(query);
      expect(unit?.querySelector("[data-state='closed']") ?? null).toBeNull();
      expect(unit?.closest("[data-open='false'], [data-find-skip]")).toBeNull();
    });
  });

  it("opens the old-history fold a match is in", async () => {
    const { adapter } = mountWithFind(scene(FOLDED, TRANSCRIPT));
    await settle();
    expect(rowOf("message-1")).toBeNull();

    await search(adapter(), "Old answer");

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
    expect(rowOf("message-1")).not.toBeNull();
    expect(activeUnit(adapter())?.textContent).toContain("Old answer prose");
  });

  it("leaves the fold closed once the reader closes it again", async () => {
    const { adapter } = mountWithFind(scene(FOLDED, TRANSCRIPT));
    await settle();
    await search(adapter(), "Old answer");
    expect(rowOf("message-1")).not.toBeNull();

    fireEvent.click(foldToggle());
    await settle();

    expect(rowOf("message-1")).toBeNull();
  });

  it("leaves the fold closed for a match outside it", async () => {
    const { adapter } = mountWithFind(scene(FOLDED, TRANSCRIPT));
    await settle();

    await search(adapter(), "New bubble");

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
    expect(rowOf("message-1")).toBeNull();
  });

  it("finds a message that arrives while the bar is open", async () => {
    const { adapter, update } = mountWithFind(scene(null, ROWS));
    await settle();
    await search(adapter(), "guava");
    expect(adapter().getSnapshot().total).toBe(0);

    update({ messages: [...ROWS, bubbleRow(3, "Guava landed", 130, false)] });
    await settle();

    expect(adapter().getSnapshot().total).toBe(1);
  });
});
