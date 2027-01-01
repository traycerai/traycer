import { createElement, type ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useContinuedChatFirstId,
  useReopenContinuedChatTab,
  type ListedChats,
} from "@/hooks/chats/use-continued-chat";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useAuthStore } from "@/stores/auth/auth-store";

const SECOND = "bcb127befecbadb420f4a35ccf6f9985";

const asked = vi.hoisted(
  (): {
    chatIds: readonly string[];
    enabled: boolean;
    lookup: "answered" | "out" | "failed";
  } => ({
    chatIds: [],
    enabled: false,
    lookup: "answered",
  }),
);

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: {
    readonly params: { readonly chatIds: readonly string[] };
    readonly options: { readonly enabled: boolean };
  }) => {
    asked.chatIds = args.params.chatIds;
    asked.enabled = args.options.enabled;
    const answered = args.options.enabled && asked.lookup === "answered";
    return {
      data: answered
        ? { redirected: [{ chatId: "first", publicationChatId: SECOND }] }
        : undefined,
      // As TanStack has it: a query that is off is pending too.
      isPending: !answered && asked.lookup !== "failed",
      isEnabled: args.options.enabled,
    };
  },
}));

const CHATS = { chats: { byId: { first: {}, other: {} } } };
const HANDLE: ListedChats = {
  epicId: "task-1",
  store: { getState: () => CHATS, subscribe: () => () => undefined },
};

describe("useContinuedChatFirstId", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-1", username: "Test reader" },
    });
    asked.chatIds = [];
    asked.enabled = false;
    asked.lookup = "answered";
  });

  it("names the chat that carried on under an id the task does not list", () => {
    const { result } = renderHook(() =>
      useContinuedChatFirstId(HANDLE, SECOND, {
        entry: undefined,
        occasion: null,
        answerSequence: 0,
      }),
    );

    expect(result.current).toMatchObject({ firstId: "first", waiting: false });
    expect(asked.chatIds).toEqual(["first", "other"]);
  });

  it.each([
    ["out", true],
    ["failed", false],
  ] as const)("while the lookup is %s, waiting is %s", (lookup, waiting) => {
    asked.lookup = lookup;

    const { result } = renderHook(() =>
      useContinuedChatFirstId(HANDLE, SECOND, {
        entry: undefined,
        occasion: null,
        answerSequence: 0,
      }),
    );

    expect(result.current).toMatchObject({ firstId: null, waiting });
  });

  it("asks nothing about a chat the task lists, or about no chat", () => {
    for (const chatId of ["first", null]) {
      const { result } = renderHook(() =>
        useContinuedChatFirstId(HANDLE, chatId, {
          entry: undefined,
          occasion: null,
          answerSequence: 0,
        }),
      );

      expect(result.current).toMatchObject({ firstId: null, waiting: false });
      expect(asked.enabled).toBe(false);
    }
  });
});

describe("useReopenContinuedChatTab", () => {
  afterEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("reuses the first chat through its publication target even when the two rows have distinct public IDs", () => {
    const epicId = "task-1";
    const hostId = "host-1";
    const ownerUserId = "u-1";
    const firstId = "first";
    const firstPublicId = "first-public-id";
    const task = openStoreForTest({
      epicId,
      userId: ownerUserId,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    const firstRow: ChatProjection = {
      id: firstId,
      title: "First",
      parentId: null,
      pendingMove: false,
      chatKind: "bot",
      createdAt: 1,
      updatedAt: 1,
      userId: ownerUserId,
      ownedByViewer: true,
      hostId,
      isTitleEditedByUser: false,
      docResident: false,
      settings: null,
      archivedAt: null,
    };
    task.store.setState((state) => ({
      chats: { allIds: [firstId], byId: { [firstId]: firstRow } },
      chatRecordRefs: {
        ...state.chatRecordRefs,
        byKey: {
          [chatRecordKey(ownerUserId, hostId, firstId)]: {
            chatId: firstId,
            hostId,
            ownerUserId,
            title: firstRow.title,
            publicId: firstPublicId,
            ownerEpoch: 1,
            pendingMove: false,
            deltaSeq: null,
            listedHarnessId: null,
            runSettingsSummary: null,
          },
        },
      },
    }));
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: ownerUserId, username: "Test reader" },
    });
    asked.lookup = "answered";
    const store = useEpicCanvasStore.getState();
    const viewTabId = store.openEpicTab(epicId, "Task");
    store.openTileInTab(viewTabId, {
      id: firstId,
      instanceId: "first-tab",
      type: "chat",
      name: "First",
      hostId,
      publicId: firstPublicId,
    });
    const copy = makePublishedChatTileRef({
      chatId: SECOND,
      taskId: epicId,
      ownerUserId,
      ownerHostId: hostId,
      name: "Second",
      hostId,
      publicId: "second-public-id",
    });
    store.openTileInTab(viewTabId, copy);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
    if (canvas === undefined || canvas.activePaneId === null)
      throw new Error("expected a pane");
    const { unmount } = renderHook(
      () =>
        useReopenContinuedChatTab({
          chatId: SECOND,
          viewTabId,
          paneId: canvas.activePaneId ?? "",
          instanceId: copy.instanceId,
        }),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) =>
          createElement(EpicSessionContext.Provider, { value: task }, children),
      },
    );

    const after = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
    expect(Object.keys(after?.tilesByInstanceId ?? {})).toEqual(["first-tab"]);
    expect(after?.tilesByInstanceId["first-tab"]).toMatchObject({
      publicId: firstPublicId,
    });
    unmount();
    task.dispose();
  });
});
