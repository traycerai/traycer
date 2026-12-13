import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
  noteTaskBotCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-courier-view";
const HOST = "host-a";
const CHAT = "chat-1";

afterEach(() => {
  cleanup();
  forgetChatCreatedHere(CHAT);
  coolAllEpics();
  resetNegotiatedManifests();
});

function Probe(): string {
  return useIsCourierChat(CHAT) ? "conversation" : "classic";
}

/** The view a top-level chat of the task opens in. */
function viewOf(chat: Partial<ChatProjection>): string | null {
  warmEpic(EPIC_ID, [chatProjection(CHAT, { hostId: HOST, ...chat })]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  const { container } = render(
    <EpicSessionContext value={handle}>
      <Probe />
    </EpicSessionContext>,
  );
  return container.textContent;
}

const DONE: ChatMigrationResult = {
  runId: 0,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

/** The view a person's chat with no stated kind opens in, as the lane's host says `result`. */
function viewOnLaneSaying(result: ChatMigrationResult): string | null {
  warmEpic(EPIC_ID, [chatProjection(CHAT, { hostId: HOST })]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  handle.store.setState({
    chatMigration: {
      generation: "generation-1",
      seq: 1,
      result,
      lastFinished: null,
    },
  });
  const { container } = render(
    <EpicSessionContext value={handle}>
      <Probe />
    </EpicSessionContext>,
  );
  return container.textContent;
}

describe("useIsCourierChat", () => {
  it("opens a stated bot as a conversation", () => {
    expect(viewOf({ chatKind: "bot" })).toBe("conversation");
  });

  it("opens a top-level chat with no stated kind in the classic view", () => {
    expect(viewOf({})).toBe("classic");
  });

  it("opens a chat with no stated kind that this window made as a conversation", () => {
    noteChatCreatedHere(CHAT);

    expect(viewOf({})).toBe("conversation");
  });

  it("opens a person's chat with no stated kind on the task's own team computer as a conversation once its host says it never sorts its chats", () => {
    expect(viewOnLaneSaying({ ...DONE, sortsChats: false })).toBe(
      "conversation",
    );
  });

  it("keeps it classic while that host holds an update's state", () => {
    expect(
      viewOnLaneSaying({
        ...DONE,
        sortsChats: false,
        kindlessAreUpdating: true,
      }),
    ).toBe("classic");
  });

  describe("before the task lists the chat's record", () => {
    function mountWithoutRecord() {
      warmEpic(EPIC_ID, []);
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      handleHostIds.set(handle, HOST);
      const rendered = render(
        <EpicSessionContext value={handle}>
          <Probe />
        </EpicSessionContext>,
      );
      return { handle, container: rendered.container };
    }

    it("opens a task bot created here as a conversation", () => {
      noteTaskBotCreatedHere(CHAT);

      expect(mountWithoutRecord().container.textContent).toBe("conversation");
    });

    it("keeps a chat noted only by noteChatCreatedHere in the classic view", () => {
      noteChatCreatedHere(CHAT);

      expect(mountWithoutRecord().container.textContent).toBe("classic");
    });

    it("keeps an unnoted chat in the classic view", () => {
      expect(mountWithoutRecord().container.textContent).toBe("classic");
    });

    it("lets an arriving record decide once listed: agent becomes classic, bot stays conversation", () => {
      noteTaskBotCreatedHere(CHAT);
      const { handle, container } = mountWithoutRecord();
      expect(container.textContent).toBe("conversation");

      act(() => {
        handle.store.setState({
          chats: {
            allIds: [CHAT],
            byId: {
              [CHAT]: chatProjection(CHAT, {
                hostId: HOST,
                chatKind: "agent",
              }),
            },
          },
        });
      });
      expect(container.textContent).toBe("classic");

      act(() => {
        handle.store.setState({
          chats: {
            allIds: [CHAT],
            byId: {
              [CHAT]: chatProjection(CHAT, { hostId: HOST, chatKind: "bot" }),
            },
          },
        });
      });
      expect(container.textContent).toBe("conversation");
    });

    it("keeps a task bot created here classic when the lane host runs an older Traycer", () => {
      noteTaskBotCreatedHere(CHAT);
      recordNegotiatedHostMethods(HOST, BASE_COMPUTER_METHODS);

      expect(mountWithoutRecord().container.textContent).toBe("classic");
    });
  });
});
