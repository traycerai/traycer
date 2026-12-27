/** Back, Forward and notifications onto a closed chat tab whose chat is being read by id. */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type { RouterHistory } from "@tanstack/react-router";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import {
  LOOKUP_HOST_ID,
  LOOKUP_VIEWER,
  lookupComputer,
  lookupFailure,
  lookupRow,
  negotiateChatList,
  rowsAnswer,
  signInLookupViewer,
  type LookupComputer,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { CHAT_ANSWER_WAIT_MS } from "@/lib/chats/chat-answer-wait";
import {
  attachChatLookupSender,
  ensureChatsHeld,
} from "@/lib/chats/ensure-chats-held";
import {
  goBack,
  historyStepWaits,
} from "@/lib/commands/actions/history-navigation";
import { routeNotificationForHost } from "@/lib/notifications/payload";
import {
  createPersistentMemoryHistory,
  getHistoryController,
} from "@/lib/persistent-history";
import { queryClient } from "@/lib/query-client";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { artifactProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-chat-answer";
const WINDOW_ID = "history-nav-chat-answer-window";

let session: OpenedStoreForTest;
let computer: LookupComputer;
let detach: () => void;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  window.localStorage.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  queryClient.clear();
  signInLookupViewer(LOOKUP_VIEWER);
  negotiateChatList(17);
  session = openStoreForTestAtHost(
    {
      epicId: EPIC_ID,
      userId: LOOKUP_VIEWER,
      factories: silentLaneFactories(),
      writeCommand: null,
    },
    LOOKUP_HOST_ID,
  );
  session.store.setState({
    hostTransportStatus: "open",
    snapshotLoaded: true,
  });
  session.store.getState().markChatRecordListAuthoritative();
  getOpenEpicRegistry().acquire(EPIC_ID, () => session);
  handleHostIds.set(session, LOOKUP_HOST_ID);
  // The cloud's list has answered without any chat.
  queryClient.setQueryData(
    cloudChatListQueryKey({
      hostId: LOOKUP_HOST_ID,
      viewerUserId: LOOKUP_VIEWER,
      taskId: EPIC_ID,
    }),
    { chats: [] },
  );
  computer = lookupComputer(LOOKUP_VIEWER);
  detach = attachChatLookupSender(session, {
    client: computer.client,
    viewerUserId: LOOKUP_VIEWER,
  });
});

afterEach(() => {
  detach();
  getOpenEpicRegistry().release(EPIC_ID, "discard", null);
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  queryClient.clear();
  window.localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const chatTile: EpicCanvasTileRef = {
  id: "chat-1",
  instanceId: "inst-chat-1",
  type: "chat",
  name: "Chat",
  hostId: LOOKUP_HOST_ID,
};

interface ClosedChat {
  readonly tabId: string;
  /** The entry that names the closed tile. */
  readonly landing: string;
  readonly history: RouterHistory;
  readonly go: MockInstance<RouterHistory["go"]>;
}

/** Opens and closes `tile`, with history one step past its entry. */
function closed(
  tile: EpicCanvasTileRef,
  entriesOf: (landing: string, current: string) => readonly string[],
): ClosedChat {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(EPIC_ID, "Task");
  store.openTileInTab(tabId, tile);
  const paneId =
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId ?? "";
  store.closeCanvasTab(tabId, paneId, tile.instanceId);
  const landing = `/epics/${EPIC_ID}/${tabId}?focusPaneId=${paneId}&focusTileInstanceId=${tile.instanceId}`;
  const entries = entriesOf(landing, `/epics/${EPIC_ID}/${tabId}`);
  window.localStorage.setItem(
    `traycer-gui-app:last-route:${WINDOW_ID}`,
    JSON.stringify({ entries, index: entries.length - 1 }),
  );
  const history = createPersistentMemoryHistory(null, WINDOW_ID);
  const go = vi.spyOn(history, "go").mockImplementation(() => undefined);
  return { tabId, landing, history, go };
}

const closedChat = () =>
  closed(chatTile, (landing, current) => [landing, current]);

function restored(tabId: string): boolean {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  return canvas?.tilesByInstanceId[chatTile.instanceId] !== undefined;
}

function preserved(tabId: string): boolean {
  return (
    useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
      chatTile.instanceId
    ] !== undefined
  );
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

function holdAnswers(): (reply: LookupReply) => Promise<void> {
  let release: (reply: LookupReply) => void = () => undefined;
  computer.answer = () =>
    new Promise<LookupReply>((resolve) => {
      release = resolve;
    });
  return async (reply) => {
    expect(computer.requests).toHaveLength(1);
    release(reply);
    await flush();
  };
}

function removeChat(): void {
  session.store.getState().applyChatRecordDeltas([
    {
      kind: "remove",
      epicId: EPIC_ID,
      chatId: chatTile.id,
      ownerUserId: LOOKUP_VIEWER,
      originHostId: LOOKUP_HOST_ID,
      ownerEpoch: 0,
      reason: "deleted",
    },
  ]);
}

/** What is known of a closed chat, and whether its tab is kept. */
const CLOSED_CHAT_CASES: Array<[string, string, () => void, boolean]> = [
  ["keeps", "read as absent", () => undefined, true],
  ["drops", "removed", removeChat, false],
];

describe("Back onto a closed chat whose read is out", () => {
  it("moves nothing until the answer, and drops a chat read as absent", async () => {
    const release = holdAnswers();
    const { tabId, history, go } = closedChat();
    expect(historyStepWaits({ history }, -1)).toBe(true);

    goBack({ history });
    await flush();
    expect(computer.asked()).toEqual([["chat-1"]]);
    expect(go).not.toHaveBeenCalled();
    expect(restored(tabId)).toBe(false);

    await release(rowsAnswer({ absent: ["chat-1"] }));

    expect(go).toHaveBeenCalledWith(-1);
    expect(restored(tabId)).toBe(false);
    expect(preserved(tabId)).toBe(false);
  });

  it.each([
    ["a row", () => rowsAnswer({ chats: [lookupRow("chat-1", {})] })],
    ["undecided", () => rowsAnswer({ undecided: ["chat-1"] })],
    [
      "a failure",
      (): LookupReply => {
        throw lookupFailure("FORBIDDEN");
      },
    ],
  ])("reopens the tab on %s", async (_label, answer) => {
    computer.answer = answer;
    const { tabId, history, go } = closedChat();

    goBack({ history });
    await flush();

    expect(go).toHaveBeenCalledWith(-1);
    expect(restored(tabId)).toBe(true);
  });

  it("reopens the tab once the answer wait is over", async () => {
    holdAnswers();
    const { tabId, history, go } = closedChat();

    goBack({ history });
    await vi.advanceTimersByTimeAsync(CHAT_ANSWER_WAIT_MS - 1);
    expect(go).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(go).toHaveBeenCalledWith(-1);
    expect(restored(tabId)).toBe(true);
  });

  it("takes only the step asked for last", async () => {
    const release = holdAnswers();
    const { history, go } = closedChat();

    goBack({ history });
    goBack({ history });
    await flush();
    await release(rowsAnswer({ undecided: ["chat-1"] }));

    expect(go).toHaveBeenCalledTimes(1);
  });

  it("is cancelled once the history has moved", async () => {
    const release = holdAnswers();
    const { tabId, landing, history, go } = closedChat();
    goBack({ history });
    await flush();

    // The same entry lies behind, from another place.
    history.push(landing);
    history.push(`/epics/${EPIC_ID}/${tabId}`);
    await release(rowsAnswer({ undecided: ["chat-1"] }));

    expect(go).not.toHaveBeenCalled();
  });

  it("lands on its entry though a prune renumbered the history", async () => {
    const release = holdAnswers();
    const { history, go } = closed(chatTile, (landing, current) => [
      "/settings/general",
      landing,
      current,
    ]);
    goBack({ history });
    await flush();

    getHistoryController(history)?.prune(
      (href) => href === "/settings/general",
    );
    await release(rowsAnswer({ undecided: ["chat-1"] }));

    expect(go).toHaveBeenCalledWith(-1);
  });

  it("is cancelled once the current entry has been replaced", async () => {
    const release = holdAnswers();
    const { tabId, history, go } = closedChat();
    goBack({ history });
    await flush();

    history.replace(`/epics/${EPIC_ID}/${tabId}?focusPaneId=elsewhere`);
    await release(rowsAnswer({ undecided: ["chat-1"] }));

    expect(go).not.toHaveBeenCalled();
  });

  it("is cancelled once the task tab has closed", async () => {
    const release = holdAnswers();
    const { tabId, history, go } = closed(chatTile, (landing, current) => [
      "/settings/general",
      landing,
      current,
    ]);
    goBack({ history });
    await flush();

    useEpicCanvasStore.getState().closeTab(tabId);
    await release(rowsAnswer({ undecided: ["chat-1"] }));

    expect(go).not.toHaveBeenCalled();
  });
});

describe("Back with nothing to wait for", () => {
  it.each([
    [
      "a removed chat",
      () => {
        removeChat();
      },
      false,
    ],
    [
      "a chat this person deleted",
      () => {
        useEpicCanvasStore.getState().markArtifactSelfDeleted("chat-1");
      },
      false,
    ],
    [
      "no computer to ask",
      () => {
        detach();
      },
      true,
    ],
    [
      "a chat the cloud lists",
      () => {
        queryClient.setQueryData(
          cloudChatListQueryKey({
            hostId: LOOKUP_HOST_ID,
            viewerUserId: LOOKUP_VIEWER,
            taskId: EPIC_ID,
          }),
          {
            chats: [
              {
                identity: {
                  taskId: EPIC_ID,
                  chatId: "chat-1",
                  ownerUserId: LOOKUP_VIEWER,
                },
                ownerHostId: LOOKUP_HOST_ID,
                isOwnedByViewer: true,
              },
            ],
          },
        );
      },
      true,
    ],
  ])("steps at once for %s", (_label, arrange, reopens) => {
    holdAnswers();
    const { tabId, history, go } = closedChat();
    arrange();
    expect(historyStepWaits({ history }, -1)).toBe(false);

    goBack({ history });

    expect(go).toHaveBeenCalledWith(-1);
    expect(restored(tabId)).toBe(reopens);
  });

  it("steps at once onto a closed tab that is no chat", () => {
    holdAnswers();
    const specId = "saved-spec";
    session.store.setState({
      artifactRecordMode: WHOLE_LIST_MODE,
      artifacts: {
        allIds: [specId],
        byId: { [specId]: artifactProjection(specId) },
      },
    });
    const { history, go } = closed(
      {
        id: specId,
        instanceId: "saved-spec-instance",
        type: "spec",
        name: "Saved spec",
        hostId: LOOKUP_HOST_ID,
      },
      (landing, current) => [landing, current],
    );

    expect(historyStepWaits({ history }, -1)).toBe(false);
    goBack({ history });

    expect(go).toHaveBeenCalledWith(-1);
    expect(computer.requests).toHaveLength(0);
  });
});

describe("a notification of a chat whose closed tab awaits an answer", () => {
  function notify(): void {
    routeNotificationForHost(
      vi.fn(),
      { kind: "chat", epicId: EPIC_ID, chatId: "chat-1" },
      1_000,
      { originHostId: LOOKUP_HOST_ID, effectiveHostId: LOOKUP_HOST_ID },
    );
  }

  it("neither restores the closed tab nor discards it", () => {
    holdAnswers();
    const { tabId } = closedChat();

    notify();

    expect(restored(tabId)).toBe(false);
    expect(preserved(tabId)).toBe(true);
  });

  it("restores it when no answer is coming", () => {
    detach();
    const { tabId } = closedChat();

    notify();

    expect(restored(tabId)).toBe(true);
  });
});

describe("with a cloud list the computer cannot serve", () => {
  beforeEach(async () => {
    queryClient.clear();
    await queryClient
      .fetchQuery({
        queryKey: cloudChatListQueryKey({
          hostId: LOOKUP_HOST_ID,
          viewerUserId: LOOKUP_VIEWER,
          taskId: EPIC_ID,
        }),
        retry: false,
        queryFn: () =>
          Promise.reject(
            new HostRpcError({
              code: "E_HOST_UNSUPPORTED",
              message: "no cloud list",
              requestId: "request-1",
              method: "epic.listCloudChats",
              fatalDetails: null,
            }),
          ),
      })
      .catch(() => undefined);
  });

  it.each(CLOSED_CHAT_CASES)(
    "Back %s the closed tab of a chat %s",
    async (_verb, _state, arrange, kept) => {
      arrange();
      const { tabId, history, go } = closedChat();

      goBack({ history });
      await flush();

      expect(go).toHaveBeenCalledWith(-1);
      expect(restored(tabId)).toBe(kept);
    },
  );

  it.each(CLOSED_CHAT_CASES)(
    "a notification %s the closed tab of a chat %s",
    async (_verb, _state, arrange, kept) => {
      arrange();
      const release = ensureChatsHeld(session, ["chat-1"], LOOKUP_HOST_ID);
      await flush();
      release();
      const { tabId } = closedChat();

      routeNotificationForHost(
        vi.fn(),
        { kind: "chat", epicId: EPIC_ID, chatId: "chat-1" },
        1_000,
        { originHostId: LOOKUP_HOST_ID, effectiveHostId: LOOKUP_HOST_ID },
      );

      expect(restored(tabId)).toBe(kept);
    },
  );
});

describe("after the session became unverified", () => {
  it.each(CLOSED_CHAT_CASES)(
    "Back %s the closed tab of a chat %s, though the cloud had answered",
    async (_verb, _state, arrange, kept) => {
      arrange();
      const release = ensureChatsHeld(session, ["chat-1"], LOOKUP_HOST_ID);
      await flush();
      release();
      const { tabId, history, go } = closedChat();
      useAuthStore.setState({ status: "unverified" });

      goBack({ history });
      await flush();

      expect(go).toHaveBeenCalledWith(-1);
      expect(restored(tabId)).toBe(kept);
    },
  );
});
