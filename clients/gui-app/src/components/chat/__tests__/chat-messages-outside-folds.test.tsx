import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { evictActivityGroupOpenStores } from "@/stores/chats/activity-group-open-store-core";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { issueMessage } from "@/components/courier/__tests__/issue-message-fixture";
import { makeMessageAt } from "./chat-message-fixtures";
import {
  INCIDENT,
  incidentMessage,
  offerSegment,
  waitedIncidents,
} from "./incident-fixtures";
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

/** Three finished messages of one GitHub conversation, none answered there. */
const ONE_CONVERSATION: readonly ChatMessage[] = [0, 2, 4].flatMap(
  (index): ChatMessage[] => [
    {
      ...userRow(index, QUESTION, 100 + index * 10),
      externalMessage: {
        sender: { displayName: "Priya Shah", provider: "github" },
        replyable: true,
        late: false,
        place: {
          id: "repo:1001",
          name: "acme/web",
          kind: "project",
          shared: false,
          thread: "#42",
          threadTitle: "Retry failed payments",
          message: `issuecomment-${String(index)}`,
          asked: true,
          url: null,
          botsInARow: null,
        },
        ended: true,
      },
    },
    {
      ...makeMessageAt(index + 1, "assistant", 110 + index * 10),
      id: `assistant:turn-${String(index + 1)}`,
      completedAt: 111 + index * 10,
      segments: [
        {
          id: `words-${String(index)}`,
          kind: "text",
          markdown: LAST_WORDS,
          isStreaming: false,
          answersEvent: { messageId: `message-${String(index)}` },
        },
      ],
    },
  ],
);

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

/** The bot's answer to the person about the first issue. */
const DIAGNOSED: ChatMessage = {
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
};

const ANSWERED_ISSUE: readonly ChatMessage[] = [
  issueMessage(0, "CHECKOUT-42", 100),
  DIAGNOSED,
];

/** An answered issue, then a message of the person's own. */
const ISSUE: readonly ChatMessage[] = [
  ...ANSWERED_ISSUE,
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

  it("names a GitHub conversation on its divider, with how many messages it holds", async () => {
    mount(scene(null, ONE_CONVERSATION));
    await settle();

    expect(dividerToggle().textContent).toBe("Priya Shah · acme/web #42 · 3");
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

describe("an issue answered on the screen", () => {
  /** jsdom lays nothing out: the row `rowKey` is in view, every other above it. */
  function showOnly(rowKey: string): void {
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    const measured = spy.getMockImplementation();
    if (measured === undefined) throw new Error("the list measures no layout");
    spy.mockImplementation(function (this: HTMLElement): DOMRect {
      const key = this.dataset.rowKey;
      if (key === undefined) return measured.call(this);
      return new DOMRect(0, key === rowKey ? 10 : -500, 100, 50);
    });
    onTestFinished(() => {
      spy.mockImplementation(measured);
    });
  }

  it("folds closed in a chat that is not showing, whatever its rows measure", async () => {
    const mounted = mount({
      ...scene(null, ANSWERED_ISSUE),
      visible: false,
    });
    await settle();
    showOnly("assistant:turn-1");

    mounted.update({
      messages: [...ANSWERED_ISSUE, issueMessage(2, "CHECKOUT-43", 120)],
    });
    await settle();

    expect(dividerToggle().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(DIAGNOSIS)).toBeNull();
  });

  it("stays open under its new line until the reader closes it", async () => {
    const mounted = mount(scene(null, ANSWERED_ISSUE));
    await settle();
    expect(screen.queryByTestId("outside-fold")).toBeNull();
    showOnly("assistant:turn-1");
    const second = [...ANSWERED_ISSUE, issueMessage(2, "CHECKOUT-43", 120)];

    mounted.update({ messages: second });
    await settle();

    expect(dividerToggle().textContent).toBe("Sentry · CHECKOUT-42");
    expect(dividerToggle().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(DIAGNOSIS)).toBeTruthy();

    await press(dividerToggle());
    expect(screen.queryByText(DIAGNOSIS)).toBeNull();

    mounted.update({
      messages: [
        ...second,
        {
          ...makeMessageAt(3, "assistant", 130),
          id: "assistant:turn-3",
          completedAt: 131,
          segments: [
            {
              ...sendTool("second-diagnosis", "The lychee cache is cold."),
              startedAt: 130,
              answersEvent: { messageId: "message-2" },
            },
          ],
        },
        issueMessage(4, "CHECKOUT-44", 140),
      ],
    });
    await settle();

    expect(
      screen
        .getAllByTestId("outside-fold")
        .map((line) => [
          line.textContent,
          within(line).getByRole("button").getAttribute("aria-expanded"),
        ]),
    ).toEqual([
      ["Sentry · CHECKOUT-42", "false"],
      ["Sentry · CHECKOUT-43", "false"],
    ]);
    expect(screen.queryByText(DIAGNOSIS)).toBeNull();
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

/** What PagerDuty told of incident `number`, of `service`, as message `index`. */
function told(
  index: number,
  number: number,
  kind: "triggered" | "resolved",
  service: string,
): ChatMessage {
  return incidentMessage(index, 100 + index, {
    ...INCIDENT,
    url: `https://acme.pagerduty.com/incidents/Q${String(number)}`,
    reference: `#${String(number)}`,
    facts: [`Incident ${kind}`, "High", service],
  });
}

/** A turn that is over, with a message to the person about message `about`, or none. */
function turnOver(turn: string, at: number, about: string | null): ChatMessage {
  return {
    ...makeMessageAt(0, "assistant", at),
    id: `assistant:${turn}`,
    completedAt: at + 1,
    segments:
      about === null
        ? []
        : [
            {
              ...sendTool(`${turn}-send`, ANSWER),
              answersEvent: { messageId: about },
            },
          ],
  };
}

describe("PagerDuty's incidents in the list", () => {
  it("says of one that waited for the computer that it is resolved, once the chat is told", async () => {
    const waited = waitedIncidents(100);
    const list: ChatMessage = {
      ...turnOver("turn-1", 100, null),
      segments: [
        offerSegment("waited-1", {
          ...waited,
          events: waited.events.map((event) => ({
            ...event,
            resolvedAt: null,
          })),
        }),
      ],
    };
    const mounted = mount(scene(null, [list]));
    await settle();
    expect(screen.getAllByText(/Still open/)).toHaveLength(3);

    const [{ url }] = waited.events;
    mounted.update({
      messages: [
        list,
        incidentMessage(1, 110, {
          ...INCIDENT,
          url,
          facts: ["Incident resolved"],
        }),
      ],
    });
    await settle();

    expect(screen.getAllByText(/Still open/)).toHaveLength(2);
    expect(screen.getByText(/Resolved at/).textContent).toContain(
      "mobile-gateway",
    );
  });

  it("draws one in full until it is resolved, the bot is done and another comes, then a line with its service", async () => {
    const open = [
      told(1, 27, "triggered", "search"),
      turnOver("turn-1", 110, "message-1"),
    ];
    const resolved = [...open, told(2, 27, "resolved", "search")];
    const mounted = mount(scene(null, open));
    await settle();
    expect(screen.queryByTestId("outside-fold")).toBeNull();
    expect(screen.getByText(ANSWER)).toBeTruthy();

    mounted.update({ messages: resolved });
    await settle();
    expect(screen.queryByTestId("outside-fold")).toBeNull();

    const done = [...resolved, turnOver("turn-2", 120, null)];
    mounted.update({ messages: done });
    await settle();
    expect(screen.queryByTestId("outside-fold")).toBeNull();

    mounted.update({
      messages: [...done, told(3, 28, "triggered", "payments")],
    });
    await settle();
    expect(dividerToggle().textContent).toBe("PagerDuty · search");
    // It was on the screen as it folded, so its line stands open.
    expect(screen.getByText(ANSWER)).toBeTruthy();
    await press(dividerToggle());
    expect(screen.queryByText(ANSWER)).toBeNull();
  });

  it("counts a card of several services once all of its incidents are resolved", async () => {
    const services = ["search", "payments", "search", "checkout-api"];
    const storm = services.map((service, index) =>
      told(index, 27 + index, "triggered", service),
    );
    const news = services.map((service, index) =>
      told(index + 4, 27 + index, "resolved", service),
    );
    const work = turnOver("turn-1", 104, "message-1");
    const after = [
      turnOver("turn-2", 120, null),
      told(8, 40, "triggered", "search"),
    ];
    const mounted = mount(
      scene(null, [...storm, work, ...news.slice(1), ...after]),
    );
    await settle();
    expect(screen.queryByTestId("outside-fold")).toBeNull();

    mounted.update({ messages: [...storm, work, ...news, ...after] });
    await settle();
    expect(dividerToggle().textContent).toBe("PagerDuty · 4 incidents");
  });
});
