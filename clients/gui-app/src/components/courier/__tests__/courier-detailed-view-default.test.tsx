import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OpeningBotContext,
  PublishedCloudChatHistoryContext,
  type PublishedCloudChatHistoryInfo,
  useResolvedChatHistoryFact,
} from "@/components/courier/chat-history-fact";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  CourierFloatingEye,
  CourierViewEyeScope,
} from "@/components/courier/courier-detailed-view-toggle";
import {
  useChatViewPending,
  useCourierChatSkin,
  useIsCourierChat,
  useTranscriptHeldForList,
} from "@/components/courier/use-courier-chat";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  setCourierDetailedView,
  setDefaultDetailedView,
  useCourierDetailedView,
  useCourierViewChoice,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import {
  noteNewTaskBot,
  retireNewTaskBotsOf,
} from "@/lib/bots-in-tasks/new-task-bot";
import {
  beginPendingChatCreation,
  clearPendingChatCreation,
} from "@/lib/chats/pending-chat-creations";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * The view a chat of the open task opens in, from its committed role and
 * history fact. An unchosen bot opens as its conversation whatever its settled
 * history (`new`, `unfolded` or `folded`), and selects neither view while
 * history is `pending` (with no choice) or `unavailable`. The person's own choice wins over
 * `new`, `unfolded` and `folded`, and a `pending` history keeps it too.
 */

const EPIC_ID = "epic-detailed-default";
const HOST = "host-a";

const NEW_HISTORY: ChatProjection["oldHistory"] = { version: 1, state: "new" };
const UNFOLDED: ChatProjection["oldHistory"] = {
  version: 1,
  state: "unfolded",
};
const FOLDED: ChatProjection["oldHistory"] = {
  version: 1,
  state: "folded",
  messageId: "her-first",
  at: 5_000,
};
const UNAVAILABLE: ChatProjection["oldHistory"] = {
  version: 1,
  state: "unavailable",
  reason: "no-evidence",
};

afterEach(() => {
  cleanup();
  setDefaultDetailedView(false);
  clearPendingChatCreation(EPIC_ID, "forked-bot");
  clearPendingChatCreation(EPIC_ID, "fork-pending-default");
  clearPendingChatCreation(EPIC_ID, "fresh-bot");
  retireNewTaskBotsOf(EPIC_ID);
  resetNegotiatedManifests();
  coolAllEpics();
  useAuthStore.getState().setSignedOut();
});

function FactProbe(props: { readonly chatId: string }): string {
  return JSON.stringify(useResolvedChatHistoryFact(props.chatId));
}

function Probe(props: { readonly chatId: string }): string {
  const detailed = useCourierDetailedView(props.chatId);
  const skin = useCourierChatSkin(props.chatId);
  const courier = useIsCourierChat(props.chatId);
  if (useChatViewPending(props.chatId, courier)) return "pending";
  return `${courier ? "courier" : "classic"}|${detailed ? "detailed" : "not-detailed"}|${skin ? "conversation" : "full"}`;
}

/** What `chatId` reads as in a task holding `chats`. */
function viewOf(
  chatId: string,
  chats: ReadonlyArray<ChatProjection>,
  part: "probe" | "toggle",
): string | null {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  const { container } = render(
    <EpicSessionContext value={handle}>
      <PublishedCloudChatHistoryContext value={null}>
        {part === "probe" ? (
          <Probe chatId={chatId} />
        ) : (
          <CourierViewEyeScope chatId={chatId} loaded hasMessages>
            <CourierFloatingEye hidden={false} dock={null} />
          </CourierViewEyeScope>
        )}
      </PublishedCloudChatHistoryContext>
    </EpicSessionContext>,
  );
  return part === "probe"
    ? container.textContent
    : (container
        .querySelector('[data-testid="courier-detailed-view-toggle"]')
        ?.getAttribute("aria-label") ?? null);
}

function renderEyeFor(
  chatId: string,
  chats: ReadonlyArray<ChatProjection>,
  cloud: PublishedCloudChatHistoryInfo,
) {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  return render(
    <EpicSessionContext value={handle}>
      <PublishedCloudChatHistoryContext value={cloud}>
        <CourierViewEyeScope chatId={chatId} loaded hasMessages={false}>
          <CourierFloatingEye hidden={false} dock={null} />
        </CourierViewEyeScope>
      </PublishedCloudChatHistoryContext>
    </EpicSessionContext>,
  );
}

function chat(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(id, { hostId: HOST, ...overrides });
}

describe("the view a chat of the open task opens in", () => {
  const scenarios = [
    ["bot with new history", "matrix-new", "bot", NEW_HISTORY],
    ["thread", "matrix-thread", "thread", NEW_HISTORY],
    ["nested thread", "matrix-nested", "thread", NEW_HISTORY],
    ["fork with folded history", "matrix-fork", "bot", FOLDED],
    [
      "converted chat with unfolded history",
      "matrix-converted",
      "bot",
      UNFOLDED,
    ],
    ["unwritten new bot", "matrix-unwritten", "bot", NEW_HISTORY],
  ] as const;
  const choices = [
    ["no choice", null],
    ["switched to Focused", false],
    ["switched to Detailed", true],
  ] as const;

  it.each(
    scenarios.flatMap(([scenario, id, kind, history]) =>
      choices.flatMap(([choiceName, choice]) =>
        ([false, true] as const).map((defaultDetailed) => ({
          scenario,
          id,
          kind,
          history,
          choiceName,
          choice,
          defaultDetailed,
        })),
      ),
    ),
  )(
    "$scenario, $choiceName, and default $defaultDetailed draws the matching Probe",
    ({ id: baseId, kind, history, choiceName, choice, defaultDetailed }) => {
      const id = `${baseId}-${choiceName}-${defaultDetailed ? "detailed" : "focused"}`;
      setDefaultDetailedView(defaultDetailed);
      if (choice !== null) setCourierDetailedView(id, choice);
      const parentId = kind === "thread" ? "matrix-parent" : null;
      const own = chat(id, {
        chatKind: kind,
        parentId,
        ...(parentId === null ? {} : { threadOf: parentId }),
        oldHistory: history,
      });
      const chats =
        baseId === "matrix-nested"
          ? [
              chat("matrix-parent", {
                chatKind: "thread",
                parentId: "matrix-grandparent",
                threadOf: "matrix-grandparent",
                oldHistory: NEW_HISTORY,
              }),
              chat("matrix-grandparent", {
                chatKind: "bot",
                oldHistory: NEW_HISTORY,
              }),
              own,
            ]
          : [
              ...(parentId === null
                ? []
                : [
                    chat(parentId, {
                      chatKind: "bot",
                      oldHistory: NEW_HISTORY,
                    }),
                  ]),
              own,
            ];
      if (baseId === "matrix-nested") {
        const parent = chats.find((candidate) => candidate.id === parentId);
        const grandparent = chats.find(
          (candidate) => candidate.id === "matrix-grandparent",
        );
        expect(parent?.chatKind).toBe("thread");
        expect(parent?.threadOf).toBe("matrix-grandparent");
        expect(grandparent?.chatKind).toBe("bot");
        expect(own.chatKind).toBe("thread");
        expect(own.threadOf).toBe("matrix-parent");
      }
      if (baseId === "matrix-unwritten") {
        warmEpic(EPIC_ID, []);
        const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
        if (handle === null) throw new Error("Missing task");
        handleHostIds.set(handle, HOST);
        noteNewTaskBot(HOST, EPIC_ID, id);
        expect(handle.store.getState().chats.byId).not.toHaveProperty(id);
      }
      const expectedDetailed = choice ?? defaultDetailed;
      expect(viewOf(id, chats, "probe")).toBe(
        `courier|${expectedDetailed ? "detailed" : "not-detailed"}|${expectedDetailed ? "full" : "conversation"}`,
      );
    },
  );

  it("keeps worker and kindless chats on the classic skin under Detailed default", () => {
    const worker = chat("worker-chat", { chatKind: "agent" });
    const kindless = chat("kindless-detailed-default", {});
    setDefaultDetailedView(false);
    const workerFocused = viewOf("worker-chat", [worker], "probe");
    const kindlessFocused = viewOf(
      "kindless-detailed-default",
      [kindless],
      "probe",
    );
    setDefaultDetailedView(true);
    const workerDetailed = viewOf("worker-chat", [worker], "probe");
    const kindlessDetailed = viewOf(
      "kindless-detailed-default",
      [kindless],
      "probe",
    );
    expect(workerDetailed?.split("|").at(2)).toBe(
      workerFocused?.split("|").at(2),
    );
    expect(kindlessDetailed?.split("|").at(2)).toBe(
      kindlessFocused?.split("|").at(2),
    );
    expect(
      viewOf(
        "worker-eye",
        [chat("worker-eye", { chatKind: "agent" })],
        "toggle",
      ),
    ).toBeNull();
    expect(
      viewOf("kindless-eye", [chat("kindless-eye", {})], "toggle"),
    ).toBeNull();
  });

  it("keeps the first message in Detailed view while the task lists its new bot", () => {
    const id = "first-detailed";
    warmEpic(EPIC_ID, []);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("Missing task");
    handleHostIds.set(handle, HOST);
    handle.store.setState({ chatRecordListReaders: 1 });
    noteNewTaskBot(HOST, EPIC_ID, id);
    setCourierDetailedView(id, true);
    const { container } = render(
      <EpicSessionContext value={handle}>
        <Probe chatId={id} />
      </EpicSessionContext>,
    );
    expect(container.textContent).toBe("courier|detailed|full");
  });

  it("opens directly in Focused when the transcript beats the task's bot record", () => {
    const id = "late-bot";
    warmEpic(EPIC_ID, []);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("Missing task");
    handleHostIds.set(handle, HOST);
    handle.store.setState({ chatRecordListReaders: 1 });
    const { container } = render(
      <EpicSessionContext value={handle}>
        <Probe chatId={id} />
      </EpicSessionContext>,
    );
    const first = container.textContent;
    const bot = chat(id, {
      chatKind: "bot",
      oldHistory: NEW_HISTORY,
    });
    act(() => {
      handle.store.setState({ chats: { allIds: [id], byId: { [id]: bot } } });
    });
    expect([first, container.textContent]).toEqual([
      "pending",
      "courier|not-detailed|conversation",
    ]);
  });

  describe("a new task's opening chat with no note of its bot", () => {
    function renderOpening(id: string) {
      warmEpic(EPIC_ID, []);
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error("Missing task");
      handleHostIds.set(handle, HOST);
      handle.store.setState({ chatRecordListReaders: 1 });
      const { container } = render(
        <EpicSessionContext value={handle}>
          <OpeningBotContext value={{ chatId: id, hostId: HOST }}>
            <Probe chatId={id} />
          </OpeningBotContext>
        </EpicSessionContext>,
      );
      return { handle, container };
    }

    it("opens in Focused before its row arrives and stays there when it lands", () => {
      const id = "opening-no-note";
      const { handle, container } = renderOpening(id);
      const first = container.textContent;
      act(() => {
        handle.store.setState({
          chats: {
            allIds: [id],
            byId: {
              [id]: chat(id, { chatKind: "bot", oldHistory: NEW_HISTORY }),
            },
          },
        });
      });
      expect([first, container.textContent]).toEqual([
        "courier|not-detailed|conversation",
        "courier|not-detailed|conversation",
      ]);
    });

    it("stays pending when the opening computer runs an older Traycer", () => {
      recordNegotiatedHostMethods(HOST, BASE_COMPUTER_METHODS);
      const { container } = renderOpening("opening-older-host");
      expect(container.textContent).toBe("pending");
    });
  });

  it.each(["chatRecordListFailed", "chatRecordListAuthoritative"] as const)(
    "shows the full transcript without a record once %s is true",
    (field) => {
      warmEpic(EPIC_ID, []);
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error("Missing task");
      handle.store.setState({ chatRecordListReaders: 1, [field]: true });
      const { container } = render(
        <EpicSessionContext value={handle}>
          <Probe chatId="unlisted" />
        </EpicSessionContext>,
      );
      expect(container.textContent).toBe("classic|not-detailed|full");
    },
  );

  it("is Focused for an unchosen bot whose history is new", () => {
    expect(
      viewOf(
        "new-bot",
        [chat("new-bot", { chatKind: "bot", oldHistory: NEW_HISTORY })],
        "probe",
      ),
    ).toBe("courier|not-detailed|conversation");
  });

  it.each([
    ["unfolded", UNFOLDED],
    ["folded", FOLDED],
  ])(
    "opens an unchosen bot whose history is %s as its conversation",
    (state, oldHistory) => {
      const id = `converted-bot-${state}`;
      expect(
        viewOf(id, [chat(id, { chatKind: "bot", oldHistory })], "probe"),
      ).toBe("courier|not-detailed|conversation");
    },
  );

  it.each([
    ["unfolded", UNFOLDED],
    ["folded", FOLDED],
  ])(
    "is Detailed when the person chose Detailed for a %s bot",
    (state, oldHistory) => {
      const id = `chosen-detailed-${state}`;
      setCourierDetailedView(id, true);
      expect(
        viewOf(id, [chat(id, { chatKind: "bot", oldHistory })], "probe"),
      ).toBe("courier|detailed|full");
    },
  );

  it("is Detailed when the person chose Detailed for a new bot", () => {
    setCourierDetailedView("new-bot-chosen", true);
    expect(
      viewOf(
        "new-bot-chosen",
        [chat("new-bot-chosen", { chatKind: "bot", oldHistory: NEW_HISTORY })],
        "probe",
      ),
    ).toBe("courier|detailed|full");
  });

  it("selects neither Focused nor Detailed when a bot's history is unavailable, even if a choice was saved", () => {
    setCourierDetailedView("unavailable-chosen", true);
    const bot = chat("unavailable-chosen", {
      chatKind: "bot",
      oldHistory: UNAVAILABLE,
    });

    expect(viewOf("unavailable-chosen", [bot], "probe")).toBe(
      "courier|not-detailed|full",
    );
    expect(viewOf("unavailable-chosen", [bot], "toggle")).toBeNull();
  });

  it("selects neither view and offers no switch when a bot's history is pending and none was chosen", () => {
    const bot = chat("pending-unchosen", { chatKind: "bot" });

    expect(viewOf("pending-unchosen", [bot], "probe")).toBe(
      "courier|not-detailed|full",
    );
    expect(viewOf("pending-unchosen", [bot], "toggle")).toBeNull();
  });

  it("keeps pending and unavailable history full under a Detailed default without offering an eye", () => {
    setDefaultDetailedView(true);
    const pending = chat("pending-default-detailed", { chatKind: "bot" });
    const unavailable = chat("unavailable-default-detailed", {
      chatKind: "bot",
      oldHistory: UNAVAILABLE,
    });
    warmEpic(EPIC_ID, [pending, unavailable]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("Missing task");
    handleHostIds.set(handle, HOST);
    const { container } = render(
      <EpicSessionContext value={handle}>
        <>
          <Probe chatId={pending.id} />
          <Probe chatId={unavailable.id} />
          {[pending.id, unavailable.id].map((chatId) => (
            <CourierViewEyeScope
              key={chatId}
              chatId={chatId}
              loaded
              hasMessages
            >
              <CourierFloatingEye hidden={false} dock={null} />
            </CourierViewEyeScope>
          ))}
        </>
      </EpicSessionContext>,
    );
    expect(container.textContent).toBe(
      "courier|not-detailed|fullcourier|not-detailed|full",
    );
    expect(
      container.querySelector('[data-testid="courier-detailed-view-toggle"]'),
    ).toBeNull();
  });

  it("shows Detailed, with the switch, when a bot's history is pending and the person chose Detailed", () => {
    setCourierDetailedView("pending-detailed", true);
    const bot = chat("pending-detailed", { chatKind: "bot" });

    expect(viewOf("pending-detailed", [bot], "probe")).toBe(
      "courier|detailed|full",
    );
    expect(viewOf("pending-detailed", [bot], "toggle")).not.toBeNull();
  });

  it("shows the conversation, with the switch, when a bot's history is pending and the person chose Focused", () => {
    setCourierDetailedView("pending-focused", false);
    const bot = chat("pending-focused", { chatKind: "bot" });

    expect(viewOf("pending-focused", [bot], "probe")).toBe(
      "courier|not-detailed|conversation",
    );
    expect(viewOf("pending-focused", [bot], "toggle")).toBe("Detailed view");
  });

  it("is Focused for a thread with settled history", () => {
    const bot = chat("parent-bot", {
      chatKind: "bot",
      oldHistory: NEW_HISTORY,
    });
    const thread = chat("converted-thread", {
      chatKind: "thread",
      threadOf: "parent-bot",
      parentId: null,
      oldHistory: UNFOLDED,
    });
    expect(viewOf("converted-thread", [bot, thread], "probe")).toBe(
      "courier|not-detailed|conversation",
    );
  });

  it("is the classic view for a chat with no stated kind", () => {
    expect(viewOf("kindless", [chat("kindless", {})], "probe")).toBe(
      "classic|not-detailed|full",
    );
  });

  it("keeps a pending forked bot on pending history and the view the person chose, while resolving a fresh create to new", () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "user-1",
        userName: "user-1",
        email: "user-1@example.com",
      },
      { userId: "user-1", username: "user-1" },
      [],
    );
    warmEpic(EPIC_ID, []);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, HOST);

    setCourierDetailedView("forked-bot", true);
    act(() => {
      beginPendingChatCreation(EPIC_ID, {
        chatId: "forked-bot",
        hostId: HOST,
        parentChatId: null,
        title: "",
        ownerUserId: "user-1",
        fromFork: true,
      });
      beginPendingChatCreation(EPIC_ID, {
        chatId: "fresh-bot",
        hostId: HOST,
        parentChatId: null,
        title: "",
        ownerUserId: "user-1",
        fromFork: false,
      });
    });

    const forkedFactRender = render(
      <EpicSessionContext value={handle}>
        <FactProbe chatId="forked-bot" />
      </EpicSessionContext>,
    );
    expect(JSON.parse(forkedFactRender.container.textContent)).toEqual({
      version: 1,
      state: "pending",
    });

    const forkedViewRender = render(
      <EpicSessionContext value={handle}>
        <Probe chatId="forked-bot" />
      </EpicSessionContext>,
    );
    expect(forkedViewRender.container.textContent).toBe(
      "courier|detailed|full",
    );

    const forkedToggleRender = render(
      <EpicSessionContext value={handle}>
        <CourierViewEyeScope chatId="forked-bot" loaded hasMessages>
          <CourierFloatingEye hidden={false} dock={null} />
        </CourierViewEyeScope>
      </EpicSessionContext>,
    );
    expect(
      forkedToggleRender.container.querySelector(
        '[data-testid="courier-detailed-view-toggle"]',
      ),
    ).not.toBeNull();

    const freshFactRender = render(
      <EpicSessionContext value={handle}>
        <FactProbe chatId="fresh-bot" />
      </EpicSessionContext>,
    );
    expect(JSON.parse(freshFactRender.container.textContent)).toEqual({
      version: 1,
      state: "new",
    });

    const freshViewRender = render(
      <EpicSessionContext value={handle}>
        <Probe chatId="fresh-bot" />
      </EpicSessionContext>,
    );
    expect(freshViewRender.container.textContent).toBe(
      "courier|not-detailed|conversation",
    );
  });

  it("keeps a pending fork in full view under Detailed default, then applies the default when its folded row lands", () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "user-1",
        userName: "user-1",
        email: "user-1@example.com",
      },
      { userId: "user-1", username: "user-1" },
      [],
    );
    setDefaultDetailedView(true);
    warmEpic(EPIC_ID, []);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, HOST);
    handle.store.setState({ chatRecordListReaders: 1 });
    act(() => {
      beginPendingChatCreation(EPIC_ID, {
        chatId: "fork-pending-default",
        hostId: HOST,
        parentChatId: null,
        title: "",
        ownerUserId: "user-1",
        fromFork: true,
      });
    });
    const { container } = render(
      <EpicSessionContext value={handle}>
        <Probe chatId="fork-pending-default" />
      </EpicSessionContext>,
    );
    expect(container.textContent).toBe("courier|not-detailed|full");

    const foldedFork = chat("fork-pending-default", {
      chatKind: "bot",
      oldHistory: FOLDED,
    });
    act(() => {
      handle.store.setState({
        chats: {
          allIds: [foldedFork.id],
          byId: { [foldedFork.id]: foldedFork },
        },
      });
    });
    expect(container.textContent).toBe("courier|detailed|full");
  });

  it("a published thread summary uses its own view without changing the default", async () => {
    const id = "published-thread-summary";
    setDefaultDetailedView(true);
    const { container } = renderEyeFor(id, [], {
      chatId: id,
      chatKind: "thread",
      threadOf: "published-parent",
      oldHistory: NEW_HISTORY,
    });
    const eye = container.querySelector<HTMLElement>(
      '[data-testid="courier-detailed-view-toggle"]',
    );
    expect(eye?.getAttribute("aria-pressed")).toBe("true");

    if (eye === null) throw new Error("Expected the thread eye");
    const choice = renderHook(() => useCourierViewChoice(id));
    fireEvent.click(eye);

    await waitFor(() => expect(choice.result.current).toBe("conversation"));
    expect(renderHook(() => useDefaultDetailedView()).result.current).toBe(
      true,
    );
  });

  it("local thread and agent rows override a published bot summary", async () => {
    const parent = chat("local-summary-parent", {
      chatKind: "bot",
      oldHistory: NEW_HISTORY,
    });
    const thread = chat("local-summary-thread", {
      chatKind: "thread",
      parentId: parent.id,
      threadOf: parent.id,
      oldHistory: NEW_HISTORY,
    });
    const agent = chat("local-summary-agent", {
      chatKind: "agent",
      oldHistory: NEW_HISTORY,
    });
    setDefaultDetailedView(true);
    warmEpic(EPIC_ID, [parent, thread, agent]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, HOST);
    const { container } = render(
      <EpicSessionContext value={handle}>
        <PublishedCloudChatHistoryContext
          value={{
            chatId: thread.id,
            chatKind: "bot",
            oldHistory: NEW_HISTORY,
          }}
        >
          <CourierViewEyeScope chatId={thread.id} loaded hasMessages={false}>
            <CourierFloatingEye hidden={false} dock={null} />
          </CourierViewEyeScope>
        </PublishedCloudChatHistoryContext>
        <PublishedCloudChatHistoryContext
          value={{
            chatId: agent.id,
            chatKind: "bot",
            oldHistory: NEW_HISTORY,
          }}
        >
          <CourierViewEyeScope chatId={agent.id} loaded hasMessages={false}>
            <CourierFloatingEye hidden={false} dock={null} />
          </CourierViewEyeScope>
        </PublishedCloudChatHistoryContext>
      </EpicSessionContext>,
    );
    const eye = container.querySelector<HTMLElement>(
      '[data-testid="courier-detailed-view-toggle"]',
    );
    expect(
      container.querySelectorAll(
        '[data-testid="courier-detailed-view-toggle"]',
      ),
    ).toHaveLength(1);
    if (eye === null) throw new Error("Expected the local thread eye");
    const choice = renderHook(() => useCourierViewChoice(thread.id));
    fireEvent.click(eye);

    await waitFor(() => expect(choice.result.current).toBe("conversation"));
    expect(renderHook(() => useDefaultDetailedView()).result.current).toBe(
      true,
    );
  });
});

describe("the view eye", () => {
  it("shows Detailed view for an unchosen folded bot", () => {
    expect(
      viewOf(
        "old-bot-toggle",
        [chat("old-bot-toggle", { chatKind: "bot", oldHistory: FOLDED })],
        "toggle",
      ),
    ).toBe("Detailed view");
  });

  it("explains the disabled switch for an unchosen unfolded bot", () => {
    expect(
      viewOf(
        "unfolded-bot-toggle",
        [
          chat("unfolded-bot-toggle", {
            chatKind: "bot",
            oldHistory: UNFOLDED,
          }),
        ],
        "toggle",
      ),
    ).toBe("Send a message to switch to Focused view");
  });

  it("offers the way out for an unfolded bot when the default is Detailed", () => {
    setDefaultDetailedView(true);
    expect(
      viewOf(
        "unfolded-default-toggle",
        [
          chat("unfolded-default-toggle", {
            chatKind: "bot",
            oldHistory: UNFOLDED,
          }),
        ],
        "toggle",
      ),
    ).toBe("Leave detailed view");
  });

  it("shows Detailed view for an unchosen new bot", () => {
    expect(
      viewOf(
        "new-bot-toggle",
        [chat("new-bot-toggle", { chatKind: "bot", oldHistory: NEW_HISTORY })],
        "toggle",
      ),
    ).toBe("Detailed view");
  });
});

describe("the wait of a chat on another computer for the task's list", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The hook over a task whose list has not answered. */
  function renderHeld(first: {
    readonly pending: boolean;
    readonly loaded: boolean;
  }) {
    warmEpic(EPIC_ID, []);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("Missing task");
    handleHostIds.set(handle, HOST);
    return renderHook(
      (props: { readonly pending: boolean; readonly loaded: boolean }) =>
        useTranscriptHeldForList({
          chatId: "remote-chat",
          onTaskHost: false,
          ...props,
        }),
      {
        initialProps: first,
        wrapper: ({ children }) => (
          <EpicSessionContext value={handle}>{children}</EpicSessionContext>
        ),
      },
    );
  }

  function pass(ms: number): void {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  it("ends two seconds after the first answer when a retry unloads the chat meanwhile", () => {
    const { result, rerender } = renderHeld({ pending: true, loaded: true });
    pass(1_500);
    rerender({ pending: true, loaded: false });
    pass(300);
    rerender({ pending: true, loaded: true });
    pass(199);
    expect(result.current).toBe(true);
    pass(1);
    expect(result.current).toBe(false);
  });

  it("holds a chat that loaded before the list had a reader, until two seconds from its first answer", () => {
    const { result, rerender } = renderHeld({ pending: false, loaded: true });
    expect(result.current).toBe(false);
    pass(1_500);
    rerender({ pending: true, loaded: true });
    pass(499);
    expect(result.current).toBe(true);
    pass(1);
    expect(result.current).toBe(false);
  });

  it("keeps a chat drawn in Detailed on screen when the person leaves that view", () => {
    setDefaultDetailedView(true);
    const { result } = renderHeld({ pending: true, loaded: true });
    expect(result.current).toBe(false);
    act(() => {
      setDefaultDetailedView(false);
    });
    expect(result.current).toBe(false);
  });
});
