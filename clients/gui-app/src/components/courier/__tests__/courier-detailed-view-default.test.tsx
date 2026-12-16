import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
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
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * The view a chat of the open task opens in, by its kind and age. A stated bot
 * made before this device first ran this build opens in Detailed view; any
 * other chat opens as it did. The person's own choice wins, both ways. The
 * device's time is the one the store set when this file loaded it, so a chat
 * made at 1 is older and one made an hour from now is newer.
 */

const EPIC_ID = "epic-detailed-default";
const HOST = "host-a";
const OLD = 1;
const NEW = Date.now() + 3_600_000;

afterEach(() => {
  cleanup();
  retireNewTaskBotsOf(EPIC_ID);
  coolAllEpics();
});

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
      oldHistory: { version: 1, state: "never" },
    });
    act(() => {
      handle.store.setState({ chats: { allIds: [id], byId: { [id]: bot } } });
    });
    expect([first, container.textContent]).toEqual([
      "pending",
      "courier|not-detailed|conversation",
    ]);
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

  it("is Detailed for a stated bot made before this device first ran this build, and the conversation skin is off", () => {
    expect(
      viewOf(
        "old-bot",
        [chat("old-bot", { chatKind: "bot", createdAt: OLD })],
        "probe",
      ),
    ).toBe("courier|detailed|full");
  });

  it("is the conversation for a stated bot made after", () => {
    expect(
      viewOf(
        "new-bot",
        [chat("new-bot", { chatKind: "bot", createdAt: NEW })],
        "probe",
      ),
    ).toBe("courier|not-detailed|conversation");
  });

  it("is the conversation when the person chose it for an old bot", () => {
    setCourierDetailedView("old-bot-chosen", false);

    expect(
      viewOf(
        "old-bot-chosen",
        [chat("old-bot-chosen", { chatKind: "bot", createdAt: OLD })],
        "probe",
      ),
    ).toBe("courier|not-detailed|conversation");
  });

  it("is Detailed when the person chose it for a new bot", () => {
    setCourierDetailedView("new-bot-chosen", true);

    expect(
      viewOf(
        "new-bot-chosen",
        [chat("new-bot-chosen", { chatKind: "bot", createdAt: NEW })],
        "probe",
      ),
    ).toBe("courier|detailed|full");
  });

  it("is the conversation for a thread made after, and stays so for a thread made before: only a stated bot opens Detailed by its age", () => {
    const bot = chat("parent-bot", { chatKind: "bot", createdAt: NEW });
    const newThread = chat("new-thread", {
      chatKind: "thread",
      threadOf: "parent-bot",
      parentId: null,
      createdAt: NEW,
    });

    expect(viewOf("new-thread", [bot, newThread], "probe")).toBe(
      "courier|not-detailed|conversation",
    );
  });

  it("is the classic view for a chat with no stated kind, whatever its age", () => {
    expect(
      viewOf(
        "old-kindless",
        [chat("old-kindless", { createdAt: OLD })],
        "probe",
      ),
    ).toBe("classic|not-detailed|full");
  });
});

describe("the view eye", () => {
  it("shows its Detailed state, to leave it, for an old bot", () => {
    expect(
      viewOf(
        "old-bot-toggle",
        [chat("old-bot-toggle", { chatKind: "bot", createdAt: OLD })],
        "toggle",
      ),
    ).toBe("Leave detailed view");
  });

  it("shows the way into Detailed view for a new bot", () => {
    expect(
      viewOf(
        "new-bot-toggle",
        [chat("new-bot-toggle", { chatKind: "bot", createdAt: NEW })],
        "toggle",
      ),
    ).toBe("Detailed view");
  });
});

describe("the view of a chat its host recorded an old conversation in", () => {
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
  const NEVER: ChatProjection["oldHistory"] = { version: 1, state: "never" };

  it.each([
    ["unfolded", UNFOLDED],
    ["folded", FOLDED],
  ])(
    "is the conversation when nothing is chosen, though a %s bot made before the build would open Detailed by its age alone",
    (state, oldHistory) => {
      const id = `old-history-${state}`;

      expect(
        viewOf(
          id,
          [chat(id, { chatKind: "bot", createdAt: OLD, oldHistory })],
          "probe",
        ),
      ).toBe("courier|not-detailed|conversation");
    },
  );

  it.each([
    ["unfolded", UNFOLDED],
    ["folded", FOLDED],
  ])(
    "is the conversation when the person's stored choice is the conversation, for a %s chat",
    (state, oldHistory) => {
      const id = `old-history-chosen-conversation-${state}`;
      setCourierDetailedView(id, false);

      expect(
        viewOf(
          id,
          [chat(id, { chatKind: "bot", createdAt: NEW, oldHistory })],
          "probe",
        ),
      ).toBe("courier|not-detailed|conversation");
    },
  );

  it.each([
    ["unfolded", UNFOLDED],
    ["folded", FOLDED],
  ])(
    "is Detailed when the person chose Detailed, for a %s chat",
    (state, oldHistory) => {
      const id = `old-history-chosen-detailed-${state}`;
      setCourierDetailedView(id, true);

      expect(
        viewOf(
          id,
          [chat(id, { chatKind: "bot", createdAt: NEW, oldHistory })],
          "probe",
        ),
      ).toBe("courier|detailed|full");
    },
  );

  it("is the conversation for a chat that never folds, with no fallback to its age", () => {
    expect(
      viewOf(
        "never-folds",
        [
          chat("never-folds", {
            chatKind: "bot",
            createdAt: OLD,
            oldHistory: NEVER,
          }),
        ],
        "probe",
      ),
    ).toBe("courier|not-detailed|conversation");
  });

  it("is Detailed by its age only while the host states nothing about an old conversation", () => {
    expect(
      viewOf(
        "no-statement",
        [chat("no-statement", { chatKind: "bot", createdAt: OLD })],
        "probe",
      ),
    ).toBe("courier|detailed|full");
  });

  it("offers the way into Detailed view for an old chat, which does not open in it", () => {
    expect(
      viewOf(
        "old-history-toggle",
        [
          chat("old-history-toggle", {
            chatKind: "bot",
            createdAt: OLD,
            oldHistory: FOLDED,
          }),
        ],
        "toggle",
      ),
    ).toBe("Detailed view");
  });
});
