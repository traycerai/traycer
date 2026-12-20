import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import { renderHook } from "@testing-library/react";
import type {
  NavigateOptions,
  UseNavigateResult,
} from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  listDraftInventory,
  type DraftInventoryRow,
} from "@/lib/drafts/draft-inventory";
import { openChatDraftRow } from "@/lib/drafts/draft-inventory-actions";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useOpenChatDraftKeys } from "@/stores/epics/canvas/canvas-selectors";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";

const RETIRED_KEY = "traycer-gui-app:composer-drafts";
const BY_TASK_KEY = "traycer-gui-app:composer-drafts-by-task";
const HOST_ID = "host-drafts";
const TASK_A = "task-a";
const TASK_B = "task-b";
const TASK_C = "task-c";
const SHARED_CHAT = "chat-shared";

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function savedRow(text: string, draftId: string): Record<string, unknown> {
  return {
    content: doc(text),
    selection: null,
    draftId,
    ownerHostId: HOST_ID,
    origin: "own",
    lastTouchedAt: 1_000,
    epicTitle: null,
    chatTitle: null,
  };
}

function chatRows(
  openChatDraftKeys: ReadonlySet<string>,
): ReadonlyArray<Extract<DraftInventoryRow, { kind: "chat" }>> {
  return listDraftInventory({
    scope: { surface: "landing", activeDraftId: null },
    filter: "all",
    landing: [],
    composer: useComposerDraftStore.getState().drafts,
    newChat: {},
    openChatDraftKeys,
    liveSessionHostIds: new Set([HOST_ID]),
  })
    .flatMap((row) => (row.kind === "chat" ? [row] : []))
    .sort((left, right) => left.epicId.localeCompare(right.epicId));
}

function makeNavigate() {
  const calls: NavigateOptions[] = [];
  const navigate = ((options: NavigateOptions) => {
    calls.push(options);
    return Promise.resolve();
  }) as UseNavigateResult<string>;
  return { calls, navigate };
}

beforeEach(() => installFakeWebLocks().restore);

beforeEach(async () => {
  window.localStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useTabsStore.setState({
    version: 2,
    items: [],
    activeItemId: null,
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetTabSyncCoordinatorForTesting();
  __resetTabNavigationControllerForTesting();
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  await Promise.resolve();
  await Promise.resolve();
});

afterEach(() => {
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  window.localStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

describe("the start page's drafts list after chat drafts are keyed by task", () => {
  async function loadSavedAndRetired(): Promise<void> {
    window.localStorage.setItem(
      BY_TASK_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: {
            [chatDraftKey({ epicId: TASK_A, chatId: SHARED_CHAT })]: savedRow(
              "in task A",
              "draft-a",
            ),
            [chatDraftKey({ epicId: TASK_B, chatId: SHARED_CHAT })]: savedRow(
              "in task B",
              "draft-b",
            ),
          },
        },
      }),
    );
    window.localStorage.setItem(
      RETIRED_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: {
            "chat-retired": {
              ...savedRow("from today's build", "draft-c"),
              targetEpicId: TASK_C,
            },
          },
        },
      }),
    );
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
      profile: {
        userId: "user-1",
        userName: "user-1",
        email: "user-1@example.test",
      },
    });
    await useComposerDraftStore.persist.rehydrate();
    await withAccountStorageLock(() => undefined);
  }

  it("lists every chat draft with its text, including two drafts of one chat id in different tasks and one migrated from today's build", async () => {
    await loadSavedAndRetired();

    expect(
      chatRows(new Set()).map((row) => [
        row.epicId,
        row.chatId,
        row.preview,
        row.id,
      ]),
    ).toEqual([
      [TASK_A, SHARED_CHAT, "in task A", "draft-a"],
      [TASK_B, SHARED_CHAT, "in task B", "draft-b"],
      [TASK_C, "chat-retired", "from today's build", "draft-c"],
    ]);
  });

  it('badges "Open" only on the row of the task whose tab has the chat open', async () => {
    await loadSavedAndRetired();
    const inTaskA = chatRows(new Set()).find((row) => row.epicId === TASK_A);
    if (inTaskA === undefined) throw new Error("no row in task A");
    openChatDraftRow(makeNavigate().navigate, inTaskA);

    const { result } = renderHook(() => useOpenChatDraftKeys());

    expect(chatRows(result.current).map((row) => [row.id, row.open])).toEqual([
      ["draft-a", true],
      ["draft-b", false],
      ["draft-c", false],
    ]);
  });

  it.each([
    [TASK_A, "draft-a"],
    [TASK_B, "draft-b"],
  ])(
    "opens the chat of the row in %s inside that task",
    async (taskId, draftId) => {
      await loadSavedAndRetired();
      const row = chatRows(new Set()).find(
        (candidate) => candidate.id === draftId,
      );
      if (row === undefined) throw new Error(`no row ${draftId}`);
      const nav = makeNavigate();

      expect(openChatDraftRow(nav.navigate, row)).toBe(true);

      const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(taskId);
      if (tabId === null) throw new Error("expected the task's tab");
      const tiles = Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      );
      expect(tiles.map((tile) => tile?.id)).toEqual([SHARED_CHAT]);
      expect(nav.calls).toHaveLength(1);
      expect(nav.calls[0]?.params).toEqual({ epicId: taskId, tabId });
      const otherTask = taskId === TASK_A ? TASK_B : TASK_A;
      expect(
        useEpicCanvasStore.getState().resolveTabIdForEpic(otherTask),
      ).toBeNull();
    },
  );
});
