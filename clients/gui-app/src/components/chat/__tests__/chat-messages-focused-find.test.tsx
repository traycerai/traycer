import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ENG,
  posted,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { evictActivityGroupOpenStores } from "@/stores/chats/activity-group-open-store-core";
import type { ChatFindAdapter } from "@/components/chat/chat-find";
import {
  questionInput,
  settlement,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { activityArrival } from "./chat-activity-navigation-fixtures";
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
  sceneIdentity,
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
  vi.restoreAllMocks();
  cleanUpOldHistoryEnvironment();
  evictActivityGroupOpenStores([sceneIdentity(null).tileInstanceId]);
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

  it("opens only the second post across an approval behind old history", async () => {
    function post(id: string, thread: string) {
      const stamp = posted(id, 200, null).connectorPost;
      if (!stamp) throw new Error("Expected a post");
      return {
        ...sendTool(id, ""),
        toolName: "traycer_post",
        agentMessageSend: null,
        connectorPost: { ...stamp, thread },
      };
    }
    const old: ChatMessage = {
      ...bubbleRow(1, "", 200, false),
      segments: [
        post("apricot", "thread-a"),
        {
          id: "approval",
          kind: "approval",
          toolName: "bash",
          description: "Run the tests",
          inputSummary: "bun test",
          inputDetail: null,
          decision: null,
        },
        post("nectarine", "thread-b"),
      ],
    };
    const { adapter } = mountWithFind(
      scene(
        FOLDED,
        TRANSCRIPT.map((row) => (row.id === old.id ? old : row)),
      ),
    );
    await settle();
    expect(rowOf(old.id)).toBeNull();

    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    await search(adapter(), "nectarine");

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
    const unit = activeUnit(adapter());
    expect(unit?.textContent).toContain("nectarine");
    expect(scroll.mock.instances).toContain(unit);
    expect(
      screen
        .getAllByTestId("outside-fold")
        .map((line) =>
          line.querySelector("button")?.getAttribute("aria-expanded"),
        ),
    ).toEqual(["false", "true"]);
  });

  it("opens a conversation omitted from a single channel’s three previews", async () => {
    const arrivals = Array.from({ length: 4 }, (_, index) =>
      activityArrival(index + 1),
    );
    const [target, neighbor] = arrivals;
    const { adapter } = mountWithFind(scene(null, arrivals));
    await settle();
    expect(rowOf(target.id)).toBeNull();

    await search(adapter(), "Incident 1");

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
    const unit = activeUnit(adapter());
    expect(unit?.textContent).toContain("Incident 1");
    expect(rowOf(target.id)?.contains(unit)).toBe(true);
    expect(rowOf(neighbor.id)).toBeNull();
    const card = within(screen.getByTestId("outside-activity-cards"));
    expect(
      card.getAllByRole("button", { name: /Incident [2-4]/ }),
    ).toHaveLength(3);
    expect(card.queryByRole("button", { name: /Incident 1/ })).toBeNull();
  });

  it("counts a card’s first words only at the original message and scrolls below the cards", async () => {
    const arrivals = Array.from({ length: 5 }, (_, index): ChatMessage => {
      const channel = String(index);
      return {
        ...userRow(index, `Release ${channel} is ready`, 100 + index),
        externalMessage: {
          sender: { displayName: "Priya Shah", provider: "slack" },
          replyable: true,
          late: false,
          place: { ...ENG, id: `C${channel}`, name: `#team-${channel}` },
        },
      };
    });
    const { adapter } = mountWithFind(scene(null, arrivals));
    await settle();
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");

    await search(adapter(), "Release 0");

    const cards = screen.getByTestId("outside-activity-cards");
    expect(
      within(cards).getAllByRole("button", { name: /Release [1-4]/ }),
    ).toHaveLength(4);
    const older = activeUnit(adapter());
    expect(older?.textContent).toContain("Release 0");
    expect(scroll.mock.instances).toContain(older);
    const cardRow = cards.closest("[data-row-key]");
    if (!cardRow) throw new Error("Missing activity card row");
    expect(rowOf(arrivals[0].id)?.getBoundingClientRect().top).toBe(
      cardRow.getBoundingClientRect().bottom,
    );

    await search(adapter(), "Release 4");

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
    const unit = activeUnit(adapter());
    expect(rowOf(arrivals[4].id)?.contains(unit)).toBe(true);
    expect(screen.getByTestId("outside-activity-cards").textContent).toContain(
      "Release 4",
    );
    expect(unit?.closest("[data-find-skip]")).toBeNull();
    expect(scroll.mock.instances).toContain(unit);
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
