import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useHoldTaskChats } from "@/hooks/chats/use-hold-task-chats";
import {
  LOOKUP_EPIC_ID,
  LOOKUP_HOST_ID,
  LOOKUP_VIEWER,
  lookupComputer,
  lookupRow,
  negotiateChatList,
  openLookupSession,
  rowsAnswer,
  signInLookupViewer,
  type LookupComputer,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  attachChatLookupSender,
  chatWantSeq,
  noteChatListAnswered,
  rowsBesideList,
} from "@/lib/chats/ensure-chats-held";
import { noteRecordStream } from "@/lib/chats/record-stream-coverage";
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
  noteRecordStream(LOOKUP_HOST_ID, false, false);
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
  const hook = renderHook(() => useHoldTaskChats(session));
  await act(async () => {
    await Promise.resolve();
  });
  return hook;
}

function asked(): string[] {
  return computer.asked().flat().sort();
}

describe("useHoldTaskChats", () => {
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

    expect(asked()).toEqual(["closed", "elsewhere", "open", "saved"]);
  });

  it("wants them no longer once unmounted", async () => {
    computer.answer = (ids) => rowsAnswer({ undecided: [...ids] });
    noteChatListAnswered(session, STAMP, []);
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(
      store.openEpicTab(LOOKUP_EPIC_ID, "Task"),
      chatTile("open"),
    );
    const hook = await mountLookups();
    hook.unmount();

    await act(async () => {
      noteChatListAnswered(session, { ...STAMP, revision: 4 }, null);
      await Promise.resolve();
    });

    expect(asked()).toEqual(["open"]);
  });
});

describe("useHoldTaskChats, the chats above a named one", () => {
  const agentUnder = (chatId: string, parentChatId: string) =>
    lookupRow(chatId, {
      chatKind: "agent",
      parentChatId,
      parentKind: "chat",
    });

  /** A tab of `chatId`, which the task's list has answered with `listed`. */
  async function openTabOf(chatId: string, listed: ChatRecordSummaryV116[]) {
    await act(async () => {
      session.store.getState().applyChatRecords(listed, null);
      await session.flush();
    });
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(
      store.openEpicTab(LOOKUP_EPIC_ID, "Task"),
      chatTile(chatId),
    );
    return mountLookups();
  }

  it("ends on a chain that comes back to itself", async () => {
    await openTabOf("a", [agentUnder("a", "b"), agentUnder("b", "a")]);

    expect(asked()).toEqual([]);
  });

  it.each([
    [
      "a bot",
      lookupRow("top", {
        chatKind: "bot",
        parentChatId: "beyond",
        parentKind: "chat",
      }),
    ],
    [
      "a thread",
      lookupRow("top", {
        chatKind: "thread",
        threadOf: "beyond",
        parentChatId: "beyond",
        parentKind: "chat",
      }),
    ],
    [
      "an artifact's chat",
      lookupRow("top", {
        chatKind: "agent",
        parentChatId: "beyond",
        parentKind: "artifact",
      }),
    ],
  ])("wants nothing above %s", async (_label, top) => {
    await openTabOf("w", [agentUnder("w", "top"), top]);

    expect(asked()).toEqual([]);
  });

  it("goes on wanting every level once all are held", async () => {
    const chain = [
      agentUnder("w3", "w2"),
      agentUnder("w2", "w1"),
      agentUnder("w1", "bot"),
    ];
    computer.answer = (ids) =>
      rowsAnswer({ chats: chain.filter((row) => ids.includes(row.chatId)) });
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    noteChatListAnswered(session, STAMP, []);
    await openTabOf("w3", [lookupRow("bot", { chatKind: "bot" })]);
    await vi.waitFor(() => {
      expect(session.store.getState().chats.allIds).toHaveLength(4);
    });
    const read = asked();

    for (let poll = 0; poll < 2; poll += 1) {
      const sent = {
        wantSeq: chatWantSeq(session),
        refsSeq: session.store.getState().chatRecordRefs.seq,
      };
      expect(rowsBesideList(session, null, sent).ended).toEqual([]);
      await act(async () => {
        noteChatListAnswered(session, STAMP, null);
        await Promise.resolve();
      });
    }

    expect(read).toEqual(["w1", "w2", "w3"]);
    expect(asked()).toEqual(read);
  });
});
