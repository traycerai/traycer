import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  OpeningBotContext,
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
  useCourierDetailedView,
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
  clearPendingChatCreation(EPIC_ID, "forked-bot");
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
      {part === "probe" ? (
        <Probe chatId={chatId} />
      ) : (
        <CourierViewEyeScope chatId={chatId} loaded hasMessages>
          <CourierFloatingEye hidden={false} dock={null} />
        </CourierViewEyeScope>
      )}
    </EpicSessionContext>,
  );
  return part === "probe"
    ? container.textContent
    : (container
        .querySelector('[data-testid="courier-detailed-view-toggle"]')
        ?.getAttribute("aria-label") ?? null);
}

function chat(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(id, { hostId: HOST, ...overrides });
}

describe("the view a chat of the open task opens in", () => {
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

  it("offers no switch for an unchosen unfolded bot", () => {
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
    ).toBeNull();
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
