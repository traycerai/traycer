import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { epicCanvasKey } from "@/lib/persist";
import { appLogger } from "@/lib/logger";
import { useAuthStore } from "@/stores/auth/auth-store";
import { serializeEpicCanvasState } from "@/stores/epics/canvas/migrate-canvas";
import {
  reconcileLocalChatDrafts,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  createChatDraft,
  readChatDraft,
  sweepClosedChatDrafts,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";

const USER = "user-1";
const PREVIOUS_USER = "user-0";
const HOST = "host-1";

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER, userName: USER, email: "user-1@example.test" },
    contextMetadata: { userId: USER, username: USER },
  });
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(USER) });
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

/** Stores words typed for a new chat and never sent. */
async function unsentChat(): Promise<string> {
  const draft = await createChatDraft(
    {
      userId: USER,
      epicId: "epic-1",
      hostId: HOST,
      thread: null,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    { type: "paragraph", content: [{ type: "text", text: "unsent words" }] },
  );
  return draft.id;
}

/** Saves `userId`'s layout with one tab per draft, each tile under its given id. */
function saveLayout(
  userId: string,
  tiles: ReadonlyArray<{ readonly draftId: string; readonly tileId: string }>,
): void {
  const tabIds = tiles.map((_, index) => `tab-${index}`);
  const canvases = tiles.map(({ draftId, tileId }) =>
    serializeEpicCanvasState({
      root: {
        kind: "pane",
        id: "pane-1",
        tabInstanceIds: [tileId],
        activeTabId: tileId,
        previewTabId: null,
        activationHistory: [tileId],
      },
      activePaneId: "pane-1",
      tilesByInstanceId: {
        [tileId]: {
          type: "chat-draft",
          id: draftId,
          instanceId: tileId,
          name: "New chat",
          hostId: HOST,
        },
      },
      sizesByGroupId: {},
    }),
  );
  window.localStorage.setItem(
    epicCanvasKey(userId),
    JSON.stringify({
      version: 1,
      state: {
        tabsById: Object.fromEntries(
          tabIds.map((tabId) => [
            tabId,
            { tabId, epicId: "epic-1", name: "A task" },
          ]),
        ),
        canvasByTabId: Object.fromEntries(
          tabIds.map((tabId, index) => [tabId, canvases[index]]),
        ),
        openTabOrder: tabIds,
        activeTabId: tabIds[0] ?? null,
        mostRecentTabIdByEpicId: { "epic-1": tabIds[0] },
        artifactTreeByEpicId: {},
      },
    }),
  );
}

/** The clean-up has removed draft `id`, so everything before it is done. */
function cleanedUp(id: string): Promise<void> {
  return new Promise((resolve) => {
    const stop = useChatDrafts.subscribe((state) => {
      if (state.has(id)) return;
      stop();
      resolve();
    });
  });
}

describe("unsent new chats when a browser loads its saved tabs", () => {
  it("keeps an open one and removes a closed one", async () => {
    const open = await unsentChat();
    const closed = await unsentChat();
    saveLayout(USER, [{ draftId: open, tileId: "tile-open" }]);
    const cleaned = cleanedUp(closed);

    await useEpicCanvasStore.persist.rehydrate();
    await cleaned;

    expect(await readChatDraft(USER, open)).toBeDefined();
  });

  it("keeps the open ones when the saved tabs cannot be shown", async () => {
    const logged = vi.spyOn(appLogger, "error").mockReturnValue(undefined);
    const first = await unsentChat();
    const second = await unsentChat();
    const closed = await unsentChat();
    saveLayout(USER, [
      { draftId: first, tileId: "tile-shared" },
      { draftId: second, tileId: "tile-shared" },
    ]);

    await useEpicCanvasStore.persist.rehydrate();
    expect(logged).toHaveBeenCalledTimes(1);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);

    // Takes the steps of a clean-up the load began, so that one is done first.
    await sweepClosedChatDrafts(USER, new Set([first, second]));

    expect(await readChatDraft(USER, closed)).toBeUndefined();
    expect(await readChatDraft(USER, first)).toBeDefined();
    expect(await readChatDraft(USER, second)).toBeDefined();
  });

  it("starts nothing for an account that is no longer signed in", () => {
    expect(reconcileLocalChatDrafts(PREVIOUS_USER, () => true)).toBe(false);
  });

  it("keeps the open one when another account takes over as the clean-up starts", async () => {
    const open = await unsentChat();
    const closed = await unsentChat();
    saveLayout(USER, [{ draftId: open, tileId: "tile-open" }]);
    saveLayout(PREVIOUS_USER, []);

    await useEpicCanvasStore.persist.rehydrate();
    expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(1);
    useAuthStore.setState({
      profile: {
        userId: PREVIOUS_USER,
        userName: PREVIOUS_USER,
        email: "user-0@example.test",
      },
      contextMetadata: { userId: PREVIOUS_USER, username: PREVIOUS_USER },
    });
    useEpicCanvasStore.persist.setOptions({
      name: epicCanvasKey(PREVIOUS_USER),
    });
    await useEpicCanvasStore.persist.rehydrate();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);

    // Takes the steps of a clean-up the load began, so that one is done first.
    await sweepClosedChatDrafts(USER, new Set([open]));

    expect(await readChatDraft(USER, closed)).toBeUndefined();
    expect(await readChatDraft(USER, open)).toBeDefined();
  });

  it("keeps the open one when the tabs loaded are those of the account before", async () => {
    const open = await unsentChat();
    const closed = await unsentChat();
    saveLayout(PREVIOUS_USER, []);
    useEpicCanvasStore.persist.setOptions({
      name: epicCanvasKey(PREVIOUS_USER),
    });
    await useEpicCanvasStore.persist.rehydrate();
    await sweepClosedChatDrafts(USER, new Set([open]));

    expect(await readChatDraft(USER, closed)).toBeUndefined();
    expect(await readChatDraft(USER, open)).toBeDefined();
  });
});
