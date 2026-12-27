import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AgentMessagePeer } from "@traycer/protocol/host/agent/message-peer";
import {
  chatProjection,
  coolAllEpics,
  holdChatRecordRefs,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useOpenA2AMessagePeer } from "@/hooks/agent/use-open-a2a-message-peer";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import type { TabNavigationIntent } from "@/lib/tab-navigation/intents";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  openTile: vi.fn(),
  activateTabIntent:
    vi.fn<
      (
        navigate: unknown,
        intent: TabNavigationIntent,
        extra: unknown,
      ) => boolean
    >(),
  navigateToTabIntent:
    vi.fn<(navigate: unknown, intent: unknown, options: unknown) => void>(),
}));

vi.mock("@/hooks/host/use-connectable-host-ids", () => ({
  useConnectableHostIds: () => ({ hostIds: [], resolved: false }),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useMaybeOpenEpicId: () => "epic-current",
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tab-navigation")>();
  return {
    ...actual,
    activateTabIntent: mocks.activateTabIntent,
    navigateToTabIntent: mocks.navigateToTabIntent,
  };
});

function peer(overrides: Partial<AgentMessagePeer>): AgentMessagePeer {
  return {
    epicId: "epic-current",
    agentId: "agent-1",
    hostId: "host-1",
    title: "Agent One",
    surface: "gui",
    bot: null,
    ...overrides,
  };
}

describe("useOpenA2AMessagePeer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.activateTabIntent.mockReturnValue(true);
  });

  it("opens a same-task peer through the current task's tile navigation only", () => {
    const { result } = renderHook(() => useOpenA2AMessagePeer());

    result.current(peer({}), "Agent One");

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(mocks.openTile).toHaveBeenCalledWith(
      expect.objectContaining({ target: { epicId: "epic-current" } }),
      "user",
    );
    expect(mocks.activateTabIntent).not.toHaveBeenCalled();
  });

  it("activates the OTHER task at the top level with the tile prepared, and does not also open a tile here", () => {
    const { result } = renderHook(() => useOpenA2AMessagePeer());

    result.current(
      peer({ epicId: "epic-2", hostId: "host-2", agentId: "agent-2" }),
      "Cross Name",
    );

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(mocks.activateTabIntent).toHaveBeenCalledTimes(1);
    const call = mocks.activateTabIntent.mock.calls.at(0);
    if (call === undefined) throw new Error("activateTabIntent was not called");
    const [navigate, intent, extra] = call;
    expect(navigate).toBe(mocks.navigate);
    expect(extra).toBeUndefined();
    expect(intent).toMatchObject({
      kind: "open-epic",
      epicId: "epic-2",
      includeNestedFocus: true,
      preparation: {
        kind: "open-tile",
        gesture: "explicit",
        node: {
          id: "agent-2",
          type: "chat",
          name: "Cross Name",
          hostId: "host-2",
        },
      },
    });
  });

  it("names the owner on the peer's row, in this task and in another open one", () => {
    onTestFinished(coolAllEpics);
    for (const [epicId, userId] of [
      ["epic-current", "owner-a"],
      ["epic-2", "owner-b"],
    ]) {
      warmEpicAtHost(
        epicId,
        [chatProjection("agent-1", { userId, hostId: "host-1" })],
        "host-1",
      );
    }
    const { result } = renderHook(() => useOpenA2AMessagePeer());

    result.current(peer({}), "Agent One");
    result.current(peer({ epicId: "epic-2" }), "Agent One");

    expect(mocks.openTile).toHaveBeenCalledWith(
      expect.objectContaining({ chatOwnerUserId: "owner-a" }),
      "user",
    );
    expect(mocks.activateTabIntent.mock.calls[0][1]).toMatchObject({
      preparation: { chatOwnerUserId: "owner-b" },
    });
  });
});

describe("a message peer's link to an id two people's chats share", () => {
  const A_TAB: EpicCanvasTileRef = {
    id: "agent-1",
    instanceId: "inst-a",
    type: "chat",
    name: "A's bot",
    hostId: "host-1",
    ownerUserId: "owner-a",
  };

  /** B's chat is the task's row, and A's tab is open behind another one. */
  function openTask(recordedBeside: readonly string[]): string {
    mocks.openTile.mockImplementation((intent: TileOpenIntent) => {
      openTileWithNavigation(intent, commitWithoutNavigation, {
        ...MANUAL_TILE_OPEN,
        provenance: "user",
      });
    });
    onTestFinished(() => {
      mocks.openTile.mockReset();
      coolAllEpics();
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });
    warmEpicAtHost(
      "epic-current",
      [chatProjection("agent-1", { userId: "owner-b", hostId: "host-1" })],
      "host-1",
    );
    holdChatRecordRefs("epic-current", "agent-1", "host-1", recordedBeside);
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-current", "Task");
    store.openTileInTab(tabId, A_TAB);
    store.openTileInTab(tabId, {
      ...A_TAB,
      id: "agent-front",
      instanceId: "inst-front",
    });
    return tabId;
  }

  function canvasOf(tabId: string) {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("the task has no canvas");
    return canvas;
  }

  function frontTile(tabId: string): EpicCanvasTileRef | undefined {
    const canvas = canvasOf(tabId);
    const pane = findPaneById(canvas.root, canvas.activePaneId ?? "");
    return canvas.tilesByInstanceId[pane?.activeTabId ?? ""];
  }

  it("brings the one tab at the address to the front, with both owners recorded", () => {
    const tabId = openTask(["owner-a"]);
    const theirs = canvasOf(tabId).tilesByInstanceId[A_TAB.instanceId];
    const { result } = renderHook(() => useOpenA2AMessagePeer());

    result.current(peer({}), "Agent One");

    expect(frontTile(tabId)).toBe(theirs);
    expect(Object.keys(canvasOf(tabId).tilesByInstanceId)).toHaveLength(2);
  });

  it("opens the copy of the one owner recorded, beside another owner's tab", () => {
    const tabId = openTask([]);
    const { result } = renderHook(() => useOpenA2AMessagePeer());

    result.current(peer({}), "Agent One");

    expect(frontTile(tabId)).toMatchObject({
      type: "published-chat",
      chatId: "agent-1",
      ownerUserId: "owner-b",
    });
  });
});
