import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { evictActivityGroupOpenStores } from "@/stores/chats/activity-group-open-store-core";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { makeMessageAt } from "./chat-message-fixtures";
import {
  BOT,
  cleanUpOldHistoryEnvironment,
  EPIC_ID,
  installOldHistoryEnvironment,
  mount,
  mountWithFind,
  rowOf,
  scene,
  sceneIdentity,
  sendTool,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  useThreadReadStore.setState({ byChatId: {} });
  cleanUpOldHistoryEnvironment();
  // A fold a case opened outlives its list.
  evictActivityGroupOpenStores([sceneIdentity(null).tileInstanceId]);
});

const QUESTION = "Is the mango build green?";
const ANSWER = "The papaya run passed.";

const ROWS: readonly ChatMessage[] = [
  {
    ...userRow(0, QUESTION, 100),
    externalMessage: {
      sender: { displayName: "Priya Shah", provider: "slack" },
      replyable: true,
      late: false,
      place: {
        id: "C-eng",
        name: "#eng",
        kind: "public",
        shared: false,
        thread: null,
        threadTitle: null,
        message: "vendor-1",
        asked: true,
        url: null,
        botsInARow: null,
      },
      ended: true,
    },
  },
  {
    ...makeMessageAt(1, "assistant", 110),
    id: "assistant:turn-1",
    completedAt: 111,
    segments: [
      {
        id: "own-words",
        kind: "text",
        markdown: ANSWER,
        isStreaming: false,
        answersEvent: { messageId: "message-0" },
      },
    ],
  },
];

const LAST_WORDS = "The kiwi box is out of memory.";

/** The bot finished with a message and wrote nothing back to the service. */
const UNANSWERED: readonly ChatMessage[] = [
  {
    ...userRow(0, QUESTION, 100),
    externalMessage: {
      sender: { displayName: "Dana Reed", provider: "slack" },
      replyable: true,
      late: false,
      place: {
        id: "C-eng",
        name: "#eng",
        kind: "public",
        shared: false,
        thread: null,
        threadTitle: null,
        message: "vendor-2",
        asked: true,
        url: null,
        botsInARow: null,
      },
      ended: true,
    },
  },
  {
    ...makeMessageAt(1, "assistant", 110),
    id: "assistant:turn-1",
    completedAt: 111,
    segments: [
      {
        id: "last-words",
        kind: "text",
        markdown: LAST_WORDS,
        isStreaming: false,
        answersEvent: { messageId: "message-0" },
      },
    ],
  },
];

const TOLD = "The plum deploy needs your sign-off.";

/** The bot only heard the message, and wrote to the person about it. */
const HEARD_AND_TOLD: readonly ChatMessage[] = [
  {
    ...userRow(0, QUESTION, 100),
    externalMessage: {
      sender: { displayName: "Priya Shah", provider: "slack" },
      replyable: true,
      late: false,
      place: {
        id: "C-eng",
        name: "#eng",
        kind: "public",
        shared: false,
        thread: null,
        threadTitle: null,
        message: "vendor-3",
        asked: false,
        url: null,
        botsInARow: null,
      },
      ended: true,
    },
  },
  {
    ...makeMessageAt(1, "assistant", 110),
    id: "assistant:turn-1",
    completedAt: 111,
    segments: [{ ...sendTool("told", TOLD), startedAt: 110 }],
  },
];

const DIAGNOSIS = "The guava query times out.";

/** An issue a trigger brought, the bot's answer to the person, then theirs. */
const ISSUE: readonly ChatMessage[] = [
  {
    ...userRow(0, "TypeError in checkout", 100),
    externalMessage: {
      sender: { displayName: null, provider: "sentry" },
      replyable: false,
      late: false,
      event: {
        title: "TypeError in checkout",
        url: null,
        reference: "CHECKOUT-42",
        facts: [],
        triggers: [],
        batch: null,
      },
    },
  },
  {
    ...makeMessageAt(1, "assistant", 110),
    id: "assistant:turn-1",
    completedAt: 111,
    segments: [
      {
        ...sendTool("diagnosis", DIAGNOSIS),
        startedAt: 110,
        answersEvent: { messageId: "message-0" },
      },
    ],
  },
  userRow(2, "Thanks", 120),
];

/** A list the person last read before the answer to `messages` arrived. */
async function mountUnread(messages: readonly ChatMessage[]): Promise<void> {
  const mounted = mount({ ...scene(null, messages), visible: false });
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("expected open task store");
  handle.store.setState((state) => ({
    chats: {
      ...state.chats,
      byId: {
        ...state.chats.byId,
        [BOT]: { ...state.chats.byId[BOT], updatedAt: 200 },
      },
    },
  }));
  useThreadReadStore.setState({
    byChatId: { [BOT]: { lastSeenAt: 105 } },
  });
  mounted.update({ courierSkin: false });
  await settle();
  mounted.update({ courierSkin: true, visible: true });
  await settle();
}

function dividerToggle(): HTMLElement {
  return within(screen.getByTestId("outside-fold")).getByRole("button");
}

function drawn(): { readonly question: boolean; readonly answer: boolean } {
  return {
    question: screen.queryByText(QUESTION) !== null,
    answer: screen.queryByText(ANSWER) !== null,
  };
}

async function press(element: HTMLElement): Promise<void> {
  act(() => {
    fireEvent.click(element);
  });
  await settle();
}

describe("finished outside exchanges in the list", () => {
  it("draws a bot's conversation folded, and the divider opens and closes it", async () => {
    mount(scene(null, ROWS));
    await settle();
    expect(dividerToggle().textContent).toBe("Priya Shah · #eng");
    expect(drawn()).toEqual({ question: false, answer: false });

    await press(dividerToggle());
    expect(drawn()).toEqual({ question: true, answer: true });

    await press(dividerToggle());
    expect(drawn()).toEqual({ question: false, answer: false });
  });

  it("folds the words nobody outside got with their message, under no Sent to", async () => {
    mount(scene(null, UNANSWERED));
    await settle();
    expect(dividerToggle().textContent).toBe("Dana Reed · #eng");
    expect(screen.queryByText(QUESTION)).toBeNull();
    expect(screen.queryByText(LAST_WORDS)).toBeNull();

    await press(dividerToggle());

    expect(
      screen
        .getByText(QUESTION)
        .compareDocumentPosition(screen.getByText(LAST_WORDS)),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByText(/Sent to/)).toBeNull();
  });

  it("draws the whole exchange and no divider in the Detailed view", async () => {
    mount({ ...scene(null, ROWS), courierSkin: false });
    await settle();

    expect(screen.queryByTestId("outside-fold")).toBeNull();
    expect(screen.getByText(QUESTION)).toBeTruthy();
    expect(rowOf("assistant:turn-1")).not.toBeNull();
  });

  it("leaves an unread message to the person in full, under the New line", async () => {
    await mountUnread(HEARD_AND_TOLD);

    expect(screen.queryByTestId("outside-fold")).toBeNull();
    expect(
      screen
        .getByText("New", { exact: true })
        .compareDocumentPosition(screen.getByText(TOLD)),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("opens the fold over a word find matches inside it", async () => {
    const { adapter } = mountWithFind(scene(null, ROWS));
    await settle();

    act(() => {
      void adapter().search({
        requestId: 1,
        query: "papaya",
        matchCase: false,
      });
    });
    await settle();

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
    expect(dividerToggle().getAttribute("aria-expanded")).toBe("true");
    expect(drawn()).toEqual({ question: true, answer: true });
  });

  it("counts the writer and place once, not again for the divider", async () => {
    const { adapter } = mountWithFind(scene(null, ROWS));
    await settle();

    act(() => {
      void adapter().search({ requestId: 1, query: "#eng", matchCase: false });
    });
    await settle();

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 1 });
  });
});

describe("a folded issue in the list", () => {
  it.each([
    { target: "its message", messageId: "message-0", blockId: null },
    {
      target: "the block of its answer",
      messageId: "assistant:turn-1",
      blockId: "diagnosis",
    },
  ])("opens for a jump to $target", async ({ messageId, blockId }) => {
    const mounted = mount(scene(null, ISSUE));
    await settle();
    expect(dividerToggle().textContent).toBe("Sentry · CHECKOUT-42");
    expect(screen.queryByText(DIAGNOSIS)).toBeNull();

    mounted.update({
      scrollRequest: { kind: "message", messageId, blockId, requestId: 1 },
    });
    await settle();

    expect(dividerToggle().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(DIAGNOSIS)).toBeTruthy();
  });

  it("draws the New line above it while it holds an unread answer", async () => {
    await mountUnread(ISSUE);

    expect(dividerToggle().getAttribute("aria-expanded")).toBe("false");
    expect(
      screen
        .getByText("New", { exact: true })
        .closest("[data-unread-divider]")
        ?.compareDocumentPosition(screen.getByTestId("outside-fold")),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

/** A turn holding one post that carried no text, such as a service's own blocks. */
function textlessPost(files: ReadonlyArray<string>): readonly ChatMessage[] {
  return [
    userRow(0, "Tell the channel", 90),
    {
      ...makeMessageAt(1, "assistant", 100),
      id: "assistant:turn-1",
      completedAt: 101,
      segments: [
        {
          ...sendTool("quiet-post", ""),
          toolName: "traycer_post",
          agentMessageSend: null,
          connectorPost: {
            sendId: "send-1",
            provider: "slack",
            place: { id: "C-eng", name: "#eng", kind: "public" },
            thread: null,
            status: "posted",
            cause: null,
            reason: null,
            dismissed: false,
            text: null,
            files: [...files],
            url: null,
          },
        },
      ],
    },
  ];
}

function bubbleBox(): Element | null {
  return (
    rowOf("assistant:turn-1")?.querySelector("[data-courier-bubble-box]") ??
    null
  );
}

describe("a post with no text in a bot's conversation", () => {
  it("draws only its line, which a jump still finds", async () => {
    mount(scene(null, textlessPost([])));
    await settle();

    const anchor = document.querySelector('[data-block-id="quiet-post"]');
    expect(anchor?.textContent).toBe("Sent to #eng");
    expect(bubbleBox()).toBeNull();
  });

  it("draws the files it carried in a bubble, with the line", async () => {
    mount(scene(null, textlessPost(["plum-report.pdf"])));
    await settle();

    expect(bubbleBox()?.textContent).toContain("plum-report.pdf");
    expect(screen.getByText("Sent to #eng")).toBeTruthy();
  });
});
