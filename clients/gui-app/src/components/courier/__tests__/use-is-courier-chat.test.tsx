import { act, cleanup, render, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  OpeningBotContext,
  useIsCourierChat,
} from "@/components/courier/use-courier-chat";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import {
  clearNewTaskBots,
  isNewTaskBotPending,
  noteNewTaskBot,
  retireNewTaskBotsOf,
} from "@/lib/bots-in-tasks/new-task-bot";
import { useChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
  releaseOpenEpicSession,
  releaseOpenEpicSessionIfUnused,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-courier-view";
const HOST = "host-a";
const CHAT = "chat-1";

afterEach(() => {
  cleanup();
  forgetChatCreatedHere(CHAT);
  clearNewTaskBots();
  coolAllEpics();
  useEpicCanvasStore.setState({ openTabOrder: [], tabsById: {} });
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
    const noopStreamFactory: EpicStreamClientFactory = () => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    });

    function mountWithoutRecord(options: {
      readonly epicId: string;
      readonly laneHostId: string;
      readonly tabHostId: string | null;
    }) {
      warmEpic(options.epicId, []);
      const handle = __getOpenEpicRegistryForTests().peek(options.epicId);
      if (handle === null) throw new Error(`${options.epicId} is not warm`);
      handleHostIds.set(handle, options.laneHostId);
      const body = (
        <EpicSessionContext value={handle}>
          <Probe />
        </EpicSessionContext>
      );
      const rendered = render(
        options.tabHostId === null ? (
          body
        ) : (
          <TabHostProvider hostId={options.tabHostId}>{body}</TabHostProvider>
        ),
      );
      return { handle, container: rendered.container };
    }

    it("updates the conversation and powers only for its own first chat", () => {
      warmEpic(EPIC_ID, []);
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      handleHostIds.set(handle, HOST);
      const wrapper = ({ children }: { children: ReactNode }) => (
        <EpicSessionContext value={handle}>{children}</EpicSessionContext>
      );
      // Mount separately so one reader's update cannot refresh the other.
      const conversation = renderHook(
        () => ({ value: useIsCourierChat(CHAT) }),
        {
          wrapper,
        },
      ).result;
      const powers = renderHook(() => ({ value: useChatPowers(CHAT, HOST) }), {
        wrapper,
      }).result;
      const initialConversation = conversation.current;
      const initialPowers = powers.current;
      expect(initialConversation.value).toBe(false);
      expect(initialPowers.value).toBe("unknown");

      function expectIdle() {
        expect(conversation.current).toBe(initialConversation);
        expect(powers.current).toBe(initialPowers);
      }

      act(() => noteNewTaskBot(HOST, "another-task", CHAT));
      expectIdle();
      act(() => retireNewTaskBotsOf("another-task"));
      expectIdle();
      act(() => noteNewTaskBot("another-host", EPIC_ID, CHAT));
      expectIdle();
      act(() => noteNewTaskBot(HOST, EPIC_ID, "another-chat"));
      expectIdle();

      act(() => noteNewTaskBot(HOST, EPIC_ID, CHAT));
      expect(conversation.current.value).toBe(true);
      expect(powers.current.value).toBe("full");
      act(() => clearNewTaskBots());
      expect(conversation.current.value).toBe(false);
      expect(powers.current.value).toBe("unknown");
    });

    it("opens a new task bot noted for (host, task, chat) as a conversation, but keeps another host or another task classic", () => {
      noteNewTaskBot(HOST, EPIC_ID, CHAT);

      expect(
        mountWithoutRecord({
          epicId: EPIC_ID,
          laneHostId: HOST,
          tabHostId: HOST,
        }).container.textContent,
      ).toBe("conversation");
      cleanup();

      expect(
        mountWithoutRecord({
          epicId: EPIC_ID,
          laneHostId: HOST,
          tabHostId: "host-b",
        }).container.textContent,
      ).toBe("classic");
      cleanup();

      expect(
        mountWithoutRecord({
          epicId: "epic-other",
          laneHostId: HOST,
          tabHostId: HOST,
        }).container.textContent,
      ).toBe("classic");
    });

    it("keeps a chat noted only by noteChatCreatedHere in the classic view", () => {
      noteChatCreatedHere(CHAT);

      expect(
        mountWithoutRecord({
          epicId: EPIC_ID,
          laneHostId: HOST,
          tabHostId: null,
        }).container.textContent,
      ).toBe("classic");
    });

    it("keeps an unnoted chat in the classic view", () => {
      expect(
        mountWithoutRecord({
          epicId: EPIC_ID,
          laneHostId: HOST,
          tabHostId: null,
        }).container.textContent,
      ).toBe("classic");
    });

    it("lets an arriving record decide once listed: agent becomes classic, bot stays conversation", () => {
      noteNewTaskBot(HOST, EPIC_ID, CHAT);
      const { handle, container } = mountWithoutRecord({
        epicId: EPIC_ID,
        laneHostId: HOST,
        tabHostId: HOST,
      });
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

    it("retires the marker when a row arrives without any mounted reader, so removing the row stays classic", () => {
      noteNewTaskBot(HOST, EPIC_ID, CHAT);
      const handle = openStoreForTest({
        epicId: EPIC_ID,
        userId: "owner-1",
        factories: {
          streamClientFactory: noopStreamFactory,
          laneSelection: null,
        },
        writeCommand: null,
      });
      handleHostIds.set(handle, HOST);
      try {
        handle.store.getState().applyChatRecords(
          [
            {
              chatId: CHAT,
              ownerUserId: "owner-1",
              originHostId: HOST,
              title: "Worker",
              isTitleEditedByUser: false,
              parentChatId: null,
              createdAt: 1,
              updatedAt: 1,
              archived: false,
              archivedAt: null,
              runSettingsSummary: null,
              revision: 1,
              visibility: "private",
              origin: "own",
              docResident: false,
              head: null,
              evicted: false,
              pendingMove: false,
              chatKind: "agent",
            },
          ],
          null,
        );
        handle.store.getState().applyChatRecords([], null);

        const { container } = render(
          <TabHostProvider hostId={HOST}>
            <EpicSessionContext value={handle}>
              <Probe />
            </EpicSessionContext>
          </TabHostProvider>,
        );
        expect(container.textContent).toBe("classic");
      } finally {
        handle.dispose();
      }
    });

    it("forgets the new-task-bot note when the task session is released with no row, so reopening stays classic", () => {
      const acquireSession = () => {
        const handle = getOpenEpicRegistry().acquire(EPIC_ID, () =>
          openStoreForTest({
            epicId: EPIC_ID,
            userId: "owner-1",
            factories: {
              streamClientFactory: noopStreamFactory,
              laneSelection: null,
            },
            writeCommand: null,
          }),
        );
        handleHostIds.set(handle, HOST);
        return handle;
      };

      noteNewTaskBot(HOST, EPIC_ID, CHAT);
      const first = acquireSession();
      const firstMount = render(
        <TabHostProvider hostId={HOST}>
          <EpicSessionContext value={first}>
            <Probe />
          </EpicSessionContext>
        </TabHostProvider>,
      );
      expect(firstMount.container.textContent).toBe("conversation");
      firstMount.unmount();

      releaseOpenEpicSession(EPIC_ID);
      expect(isNewTaskBotPending(HOST, EPIC_ID, CHAT)).toBe(false);

      const reopened = acquireSession();
      const secondMount = render(
        <TabHostProvider hostId={HOST}>
          <EpicSessionContext value={reopened}>
            <Probe />
          </EpicSessionContext>
        </TabHostProvider>,
      );
      expect(secondMount.container.textContent).toBe("classic");
    });

    it("keeps the new-task-bot note while another pane of the same task stays open, and drops it once the last tab closes", () => {
      noteNewTaskBot(HOST, EPIC_ID, CHAT);
      const handle = getOpenEpicRegistry().acquire(EPIC_ID, () =>
        openStoreForTest({
          epicId: EPIC_ID,
          userId: "owner-1",
          factories: {
            streamClientFactory: noopStreamFactory,
            laneSelection: null,
          },
          writeCommand: null,
        }),
      );
      handleHostIds.set(handle, HOST);
      useEpicCanvasStore
        .getState()
        .resolveTargetTabForEpic(EPIC_ID, "Test epic");

      const paneOne = render(
        <TabHostProvider hostId={HOST}>
          <EpicSessionContext value={handle}>
            <Probe />
          </EpicSessionContext>
        </TabHostProvider>,
      );
      const paneTwo = render(
        <TabHostProvider hostId={HOST}>
          <EpicSessionContext value={handle}>
            <Probe />
          </EpicSessionContext>
        </TabHostProvider>,
      );
      expect(paneOne.container.textContent).toBe("conversation");
      expect(paneTwo.container.textContent).toBe("conversation");

      // Closing one pane while the other tab of the task stays open keeps the
      // shared session and its note alive.
      paneOne.unmount();
      releaseOpenEpicSessionIfUnused(EPIC_ID, "discard", null);
      expect(isNewTaskBotPending(HOST, EPIC_ID, CHAT)).toBe(true);
      expect(paneTwo.container.textContent).toBe("conversation");

      // Closing the last tab releases the session and drops the note.
      paneTwo.unmount();
      useEpicCanvasStore.setState({ openTabOrder: [], tabsById: {} });
      releaseOpenEpicSessionIfUnused(EPIC_ID, "discard", null);
      expect(isNewTaskBotPending(HOST, EPIC_ID, CHAT)).toBe(false);
    });

    it("keeps a task bot created here classic when the lane host runs an older Traycer", () => {
      noteNewTaskBot(HOST, EPIC_ID, CHAT);
      recordNegotiatedHostMethods(HOST, BASE_COMPUTER_METHODS);

      expect(
        mountWithoutRecord({
          epicId: EPIC_ID,
          laneHostId: HOST,
          tabHostId: HOST,
        }).container.textContent,
      ).toBe("classic");
    });
  });
});

describe("useIsCourierChat for a new task's first chat before its task opens", () => {
  function openingView(chatId: string): string | null {
    return render(
      <OpeningBotContext value={{ chatId: CHAT, hostId: HOST }}>
        <ProbeOf chatId={chatId} />
      </OpeningBotContext>,
    ).container.textContent;
  }

  function ProbeOf(props: { readonly chatId: string }): string {
    return useIsCourierChat(props.chatId) ? "conversation" : "classic";
  }

  it("is a conversation for the opening chat with no task open", () => {
    expect(openingView(CHAT)).toBe("conversation");
  });

  it("keeps another chat classic", () => {
    expect(openingView("chat-other")).toBe("classic");
  });

  it("keeps it classic when its host runs an older Traycer", () => {
    recordNegotiatedHostMethods(HOST, BASE_COMPUTER_METHODS);

    expect(openingView(CHAT)).toBe("classic");
  });
});
