import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { CommGraphAgentDetailSurface } from "@/components/epic-canvas/comm-graph/comm-graph-agent-detail-surface";
import { useCommGraphJump } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import {
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";

/**
 * A mutable directory with the surface the jump hook reads: `findById` answers
 * from whatever the entry is NOW, and `onChange` tells subscribers it moved.
 */
const hostDirectory = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const entries = new Map<string, HostDirectoryEntry>();
  return {
    entries,
    findById: (hostId: string): HostDirectoryEntry | null =>
      entries.get(hostId) ?? null,
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    emit: () => {
      for (const listener of [...listeners]) listener();
    },
  };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostDirectory: () => hostDirectory,
}));

// One object for the whole file: the real hook memoizes its `openTile`, so the
// jump callbacks only change identity when the hook's own inputs do.
const tileNavigation = vi.hoisted(() => ({
  openTile:
    vi.fn<
      (
        intent: TileOpenIntent,
        provenance: NestedFocusProvenance,
      ) => NestedFocusTarget | null
    >(),
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));

function localHost(
  transportDialability: HostDirectoryEntry["transportDialability"],
): HostDirectoryEntry {
  return {
    hostId: "host-a",
    label: "host-a",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:1/stream",
    version: "2.0.0",
    transportDialability,
  };
}

function agent(id: string, name: string): CommGraphAgentNode {
  return {
    id,
    kind: "chat",
    name,
    hostId: "host-a",
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 0,
  };
}

const AGENTS = [agent("a", "Orchestrator"), agent("b", "Reviewer")];
const EVENTS: ReadonlyArray<CommGraphEvent> = [
  {
    id: 1,
    timestamp: 10,
    hostId: "host-a",
    kind: "a2a_message",
    senderAgentId: "a",
    receiverAgentId: "b",
    responseId: "r1",
    inReplyTo: null,
    expectReply: false,
    messageText: "hello",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
  },
];

const AGENT_NAMES: ReadonlyMap<string, string> = new Map(
  AGENTS.map((node) => [node.id, node.name]),
);

// Stable, as the compiled graph tile hands them down: a fresh callback per
// render would re-render the surface for a reason the app never has.
function ignoreClose(): void {}

/** The hook feeding the agent detail surface, as the graph tile wires them. */
function JumpSurface() {
  const jump = useCommGraphJump("epic-1", AGENTS, EVENTS);
  return (
    <CommGraphAgentDetailSurface
      agentId="a"
      agents={AGENTS}
      agentNames={AGENT_NAMES}
      events={EVENTS}
      epicId="epic-1"
      initialHistoryCaughtUp
      canOpenAgentForEvent={jump.canOpenAgentForEvent}
      canJump={jump.canJump}
      onJump={jump.jump}
      canJumpToSender={jump.canJumpToSender}
      onJumpToSender={jump.jumpToSender}
      canJumpToCreated={jump.canJumpToCreated}
      onJumpToCreated={jump.jumpToCreated}
      onOpenAgent={jump.openAgent}
      onClose={ignoreClose}
    />
  );
}

afterEach(() => {
  cleanup();
  hostDirectory.entries.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  tileNavigation.openTile.mockReset();
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
});

describe("useCommGraphJump", () => {
  it.each([
    { originKind: "gui_block", target: { kind: "block", blockId: "source" } },
    {
      originKind: "gui_message",
      target: { kind: "message", messageId: "source" },
    },
  ] as const)(
    "opens and parks the exact $originKind target",
    ({ originKind, target }) => {
      hostDirectory.entries.set("host-a", localHost("dialable"));
      const event: CommGraphEvent = {
        ...EVENTS[0],
        originKind,
        originChatId: "b",
        originRefId: "source",
      };
      const { result } = renderHook(() =>
        useCommGraphJump("epic-1", AGENTS, [event]),
      );
      act(() => result.current.jump(event));
      expect(tileNavigation.openTile.mock.calls).toMatchObject([
        [{ node: { id: "b", hostId: "host-a" } }, "user"],
      ]);
      const request =
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey("host-a", "b")
        ];
      expect(request?.target).toEqual(target);
    },
  );

  // The jump callbacks kept their identity when the directory moved, so the
  // compiled surface skipped the panel and the row's endpoints stayed
  // open-agent buttons after the host went offline.
  it("drops a row's open-agent links when its host goes offline", () => {
    hostDirectory.entries.set("host-a", localHost("dialable"));
    render(<JumpSurface />);
    expect(screen.getByRole("button", { name: "Open Reviewer" })).toBeTruthy();

    act(() => {
      hostDirectory.entries.set("host-a", localHost("not-dialable"));
      hostDirectory.emit();
    });

    expect(screen.queryByRole("button", { name: "Open Reviewer" })).toBe(null);
  });

  it("refuses a Communication Graph node click for a pending chat", () => {
    const epicId = "epic-1";
    const chatId = "b";
    hostDirectory.entries.set("host-a", localHost("dialable"));
    const session = newEmptyEpicSessionForUser(epicId, "host-a", "user-1");
    const pendingRow: ChatRecordSummaryV17 = {
      chatId,
      ownerUserId: "user-1",
      originHostId: "host-a",
      title: "Reviewer",
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 1,
      visibility: "private",
      origin: "own",
      docResident: false,
      evicted: false,
      pendingMove: true,
    };
    session.store.getState().applyChatRecords([pendingRow], null);
    tileNavigation.openTile.mockImplementation((intent, provenance) =>
      openTileWithNavigation(intent, (_epicId, _tabId, prepare) => prepare(), {
        ...MANUAL_TILE_OPEN,
        provenance,
      }),
    );

    render(<JumpSurface />);
    const tabsBefore = useEpicCanvasStore.getState().openTabOrder;
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Open Reviewer" }));
    });

    expect(tileNavigation.openTile).toHaveBeenCalledTimes(1);
    expect(tileNavigation.openTile.mock.results[0]?.value).toBeNull();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(tabsBefore);
  });
});
