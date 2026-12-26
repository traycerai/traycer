import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useTabChatLookups } from "@/hooks/chats/use-tab-chat-lookups";
import {
  LOOKUP_EPIC_ID,
  LOOKUP_HOST_ID,
  LOOKUP_VIEWER,
  lookupComputer,
  negotiateChatList,
  openLookupSession,
  rowsAnswer,
  signInLookupViewer,
  type LookupComputer,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  attachChatLookupSender,
  noteChatListAnswered,
} from "@/lib/chats/ensure-chats-held";
import {
  recordClosedHeaderTab,
  resetTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const mounted = vi.hoisted((): { session: OpenedStoreForTest | null } => ({
  session: null,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => mounted.session,
}));

const STAMP = { epoch: "epoch-1", revision: 3, touchRevision: 0 } as const;

let session: OpenedStoreForTest;
let computer: LookupComputer;
let detach: () => void;

beforeEach(async () => {
  await resetTabRecoveryHistory();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  signInLookupViewer(LOOKUP_VIEWER);
  negotiateChatList(17);
  session = openLookupSession();
  session.store.getState().markChatRecordListAuthoritative();
  computer = lookupComputer(LOOKUP_VIEWER);
  detach = attachChatLookupSender(session, {
    client: computer.client,
    viewerUserId: LOOKUP_VIEWER,
  });
  mounted.session = session;
});

afterEach(async () => {
  cleanup();
  detach();
  session.dispose();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  await resetTabRecoveryHistory();
});

function tile(
  id: string,
  type: "chat" | "spec",
  hostId: string,
): EpicCanvasTileRef {
  return { id, instanceId: `inst-${id}`, type, name: id, hostId };
}

const chatTile = (id: string) => tile(id, "chat", LOOKUP_HOST_ID);

function canvasOf(...tiles: readonly EpicCanvasTileRef[]): EpicCanvasState {
  return {
    root: {
      kind: "pane",
      id: "pane",
      tabInstanceIds: tiles.map((entry) => entry.instanceId),
      activeTabId: tiles[0].instanceId,
      previewTabId: null,
      activationHistory: [],
    },
    activePaneId: "pane",
    tilesByInstanceId: Object.fromEntries(
      tiles.map((entry) => [entry.instanceId, entry]),
    ),
    sizesByGroupId: {},
  };
}

function save(epicId: string, ...tiles: readonly EpicCanvasTileRef[]): void {
  recordClosedHeaderTab({
    kind: "epic",
    tab: { epicId, tabId: `saved-${epicId}`, name: epicId },
    canvas: canvasOf(...tiles),
    index: 0,
  });
}

/** Mounts the hook and lets what it wants be asked for. */
async function mountLookups() {
  const hook = renderHook(() => useTabChatLookups(LOOKUP_EPIC_ID));
  await act(async () => {
    await Promise.resolve();
  });
  return hook;
}

function asked(): string[] {
  return computer.asked().flat().sort();
}

describe("useTabChatLookups", () => {
  it("reads the chats of the task's tabs, open, closed and saved", async () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(LOOKUP_EPIC_ID, "Task");
    const otherTabId = store.openEpicTab("another-task", "Other");
    store.openTileInTab(tabId, chatTile("open"));
    store.openTileInTab(tabId, tile("elsewhere", "chat", "host-2"));
    store.openTileInTab(tabId, tile("spec", "spec", LOOKUP_HOST_ID));
    store.openTileInTab(tabId, chatTile("creating"));
    store.openTileInTab(otherTabId, chatTile("of-another-task"));
    useEpicCanvasStore.setState({
      modalCanvasByTabId: { [tabId]: canvasOf(chatTile("in-modal")) },
      closedTilePayloadsByTabId: {
        [tabId]: {
          "inst-closed": { node: chatTile("closed"), pendingCreate: false },
          "inst-unmade": { node: chatTile("unmade"), pendingCreate: true },
        },
      },
    });
    store.markArtifactPendingCreate("creating");
    save(LOOKUP_EPIC_ID, chatTile("saved"));
    save("another-task", chatTile("saved-of-another-task"));

    await mountLookups();

    expect(asked()).toEqual(["closed", "in-modal", "open", "saved"]);
  });

  it("wants them no longer once unmounted", async () => {
    computer.answer = (ids) => rowsAnswer({ undecided: [...ids] });
    noteChatListAnswered(session, STAMP, true);
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(
      store.openEpicTab(LOOKUP_EPIC_ID, "Task"),
      chatTile("open"),
    );
    const hook = await mountLookups();
    hook.unmount();

    await act(async () => {
      noteChatListAnswered(session, { ...STAMP, revision: 4 }, false);
      await Promise.resolve();
    });

    expect(asked()).toEqual(["open"]);
  });

  it("reads nothing outside a task", async () => {
    mounted.session = null;
    save(LOOKUP_EPIC_ID, chatTile("saved"));

    await mountLookups();

    expect(asked()).toEqual([]);
  });
});
