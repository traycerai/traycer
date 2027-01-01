import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { baseMove } from "@/lib/task-move/__tests__/task-move-fixtures";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import type {
  ChatRecordRef,
  ChatRecordRefRemoval,
} from "@/stores/epics/open-epic/chat-record-refs";
import type { PermissionRole } from "@/lib/epic-collaborator-roles";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

const harness = vi.hoisted(() => ({
  role: null as PermissionRole | null,
  readTask: vi.fn(),
  tiers: new Map<string, string>(),
  asked: false,
  directory: [] as RemoteHostDirectoryEntry[],
  readyHostIds: new Set<string>(),
  chatRecordRefsByKey: {} as Record<string, ChatRecordRef>,
  chatRecordRefsRemovedAt: {} as Record<string, ChatRecordRefRemoval>,
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicPermissionRole: () => harness.role,
  useRegisteredEpicAgentActivityTiers: (epicId: string | null) =>
    epicId === null ? new Map() : harness.tiers,
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: (
    selector: (state: {
      readonly chats: {
        readonly byId: Readonly<
          Record<
            string,
            {
              readonly id: string;
              readonly title: string;
              readonly hostId: string | null;
              readonly appearance: null;
            }
          >
        >;
      };
      readonly chatRecordRefs: {
        readonly byKey: Readonly<Record<string, ChatRecordRef>>;
        readonly removedAt: Readonly<Record<string, ChatRecordRefRemoval>>;
        readonly seq: number;
        readonly viewerGeneration: number;
      };
    }) => unknown,
  ) =>
    selector({
      chats: {
        byId: {
          "chat-turn": {
            id: "chat-turn",
            title: "Turn",
            hostId: "host-a",
            appearance: null,
          },
          "chat-bg": {
            id: "chat-bg",
            title: "Background",
            hostId: "host-b",
            appearance: null,
          },
          "chat-idle": {
            id: "chat-idle",
            title: "Idle",
            hostId: "host-a",
            appearance: null,
          },
        },
      },
      chatRecordRefs: {
        byKey: harness.chatRecordRefsByKey,
        removedAt: harness.chatRecordRefsRemovedAt,
        seq: 0,
        viewerGeneration: 0,
      },
    }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: { environments: [] } }),
}));
vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => ({ data: undefined }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/stores/notifications/merged-notifications", () => ({
  useMergedNotificationSelector: () => harness.asked,
}));
vi.mock("@/hooks/task-move/use-task-move-calls", () => ({
  useTaskMoveQuery: (taskId: string | null) => {
    harness.readTask(taskId);
    return { data: undefined };
  },
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: harness.directory }),
}));
vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLeases: () => [],
}));
vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => ({
  useRemoteSessionsPollReadiness: () => (hostId: string) =>
    harness.readyHostIds.has(hostId),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => null,
}));

const {
  movedChatOwnersOf,
  useMovedChatPlacements,
  useTaskMove,
  useTaskMoveSurroundings,
} = await import("../use-task-move-progress");

beforeEach(() => {
  harness.role = null;
  harness.readTask.mockClear();
  harness.tiers = new Map();
  harness.asked = false;
  harness.directory = [];
  harness.readyHostIds = new Set();
  harness.chatRecordRefsByKey = {};
  harness.chatRecordRefsRemovedAt = {};
  useTaskMoveDialogStore.getState().reset();
});

afterEach(() => {
  cleanup();
});

describe("useTaskMove", () => {
  it("does not read for a recipient whose task role is unresolved and has no request", () => {
    harness.role = null;
    renderHook(() => useTaskMove("task-1"));
    expect(harness.readTask).toHaveBeenCalledWith(null);
  });

  it("reads while a request is present and keeps reading after the request clears once start was recorded", () => {
    harness.role = null;
    harness.asked = true;
    const view = renderHook(() => useTaskMove("task-1"));
    expect(harness.readTask).toHaveBeenLastCalledWith("task-1");
    harness.asked = false;
    useTaskMoveDialogStore
      .getState()
      .showStarted({ taskId: "task-1", moveId: "move-1", teamName: "Acme" });
    view.rerender();
    expect(harness.readTask).toHaveBeenLastCalledWith("task-1");
  });

  it("keeps reading when role drops to null while a task freeze is published", () => {
    harness.role = null;
    useTaskMoveDialogStore.getState().setFrozenTask("task-1", {
      moveId: "move-1",
      toName: "Acme",
      line: "Moving to Acme",
    });
    renderHook(() => useTaskMove("task-1"));
    expect(harness.readTask).toHaveBeenLastCalledWith("task-1");
  });

  it("reads for owners and editors", () => {
    harness.role = "owner";
    const owner = renderHook(() => useTaskMove("task-1"));
    expect(harness.readTask).toHaveBeenLastCalledWith("task-1");
    owner.unmount();
    harness.role = "editor";
    renderHook(() => useTaskMove("task-1"));
    expect(harness.readTask).toHaveBeenLastCalledWith("task-1");
  });
});

describe("useTaskMoveSurroundings", () => {
  it("uses directory offline evidence, leaves unknown evidence indeterminate, and lets a ready session prove return", () => {
    const move = baseMove({
      chats: [{ chatId: "chat-1", sourceHostId: "host-a", state: "pending" }],
    });
    const source = remoteEntry("host-a", null);
    const unavailable = {
      ...source,
      transportDialability: "not-dialable" as const,
    };
    harness.directory = [
      {
        ...unavailable,
        remoteStatus: { ...source.remoteStatus, connectivity: "offline" },
      },
    ];
    const view = renderHook(() =>
      useTaskMoveSurroundings("task-1", move, null, true),
    );
    expect([...view.result.current.offlineHostIds]).toEqual(["host-a"]);
    expect([...view.result.current.onlineHostIds]).toEqual([]);

    harness.directory = [
      {
        ...unavailable,
        remoteStatus: { ...source.remoteStatus, connectivity: "unknown" },
      },
    ];
    view.rerender();
    expect([...view.result.current.offlineHostIds]).toEqual([]);
    expect([...view.result.current.onlineHostIds]).toEqual([]);

    harness.readyHostIds = new Set(["host-a"]);
    view.rerender();
    expect([...view.result.current.onlineHostIds]).toEqual(["host-a"]);
    expect([...view.result.current.offlineHostIds]).toEqual([]);
  });

  it("holds only agents in a turn busy, not background work", () => {
    harness.tiers = new Map([
      ["chat-turn", "turn"],
      ["chat-bg", "background"],
    ]);
    const view = renderHook(() =>
      useTaskMoveSurroundings("task-1", null, null, true),
    );
    expect([...view.result.current.busyChatIds]).toEqual(["chat-turn"]);
  });

  it("reads the task's chats only while there is a move", () => {
    const view = renderHook(
      ({ move }: { readonly move: TaskMove | null }) =>
        useTaskMoveSurroundings("task-1", move, null, true),
      { initialProps: { move: null as TaskMove | null } },
    );
    expect(view.result.current.agentTitles.size).toBe(0);

    view.rerender({ move: baseMove({}) });
    expect(view.result.current.agentTitles.get("chat-turn")).toBe("Turn");
    expect(view.result.current.agentHosts.get("chat-bg")).toBe("host-b");
    expect(view.result.current.agentAppearances.size).toBe(3);
  });

  it("returns empty session-backed maps when parked and inactive", () => {
    harness.tiers = new Map([["chat-turn", "turn"]]);
    const view = renderHook(() =>
      useTaskMoveSurroundings("task-1", baseMove({}), null, false),
    );
    expect([...view.result.current.busyChatIds]).toEqual([]);
    expect(view.result.current.agentTitles.size).toBe(0);
    expect(view.result.current.agentHosts.size).toBe(0);
  });
});

describe("useMovedChatPlacements", () => {
  it("reads host, owner, and highest ownerEpoch atomically from chatRecordRefs and skips reads when disabled", () => {
    harness.chatRecordRefsByKey = {
      stale: {
        chatId: "chat-a",
        ownerUserId: "user-a",
        hostId: "host-a1",
        ownerEpoch: 0,
        title: "Old",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: null,
      },
      fresh: {
        chatId: "chat-a",
        ownerUserId: "user-a",
        hostId: "host-a2",
        ownerEpoch: 2,
        title: "New",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: 1,
      },
    };
    const owners = {
      taskFromOwner: "env-b",
      destinationOwner: "user-a",
      fromOwnerByChatId: new Map<string, string>(),
    };
    const live = renderHook(() =>
      useMovedChatPlacements("task-1", true, owners),
    );
    expect(live.result.current.recordsLoaded).toBe(true);
    expect(live.result.current.placements.get("chat-a")).toEqual({
      hostId: "host-a2",
      ownerUserId: "user-a",
      ownerEpoch: 2,
    });
    expect(live.result.current.hostLineage.get("chat-a")).toEqual({
      lineageHostIds: new Set(["host-a1", "host-a2"]),
      foreignHostIds: new Set(),
    });
    live.unmount();
    const parked = renderHook(() =>
      useMovedChatPlacements("task-1", false, owners),
    );
    expect(parked.result.current.recordsLoaded).toBe(false);
    expect(parked.result.current.placements.size).toBe(0);
    expect(parked.result.current.hostLineage.size).toBe(0);
  });

  it("includes removedAt keys in hostLineage without promoting removed hosts to placements", () => {
    harness.chatRecordRefsRemovedAt = {
      [chatRecordKey("user-me", "host-a0", "chat-a")]: { seq: 1, watermark: 1 },
      [chatRecordKey("user-x", "host-staying", "chat-a")]: {
        seq: 2,
        watermark: 2,
      },
    };
    const view = renderHook(() =>
      useMovedChatPlacements("task-1", true, {
        taskFromOwner: "user-me",
        destinationOwner: "env-acme",
        fromOwnerByChatId: new Map<string, string>(),
      }),
    );
    expect(view.result.current.placements.size).toBe(0);
    expect(view.result.current.hostLineage.get("chat-a")).toEqual({
      lineageHostIds: new Set(["host-a0"]),
      foreignHostIds: new Set(["host-staying"]),
    });
  });

  it("classifies a collaborator chat's lineage against chat.fromOwnerUserId so the task owner's staying private same-id host lands in foreignHostIds", () => {
    harness.chatRecordRefsByKey = {
      collabMoving: {
        chatId: "chat-a",
        ownerUserId: "user-collab",
        hostId: "host-collab",
        ownerEpoch: 1,
        title: "Collab shared",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: null,
      },
      ownerStaying: {
        chatId: "chat-a",
        ownerUserId: "user-owner",
        hostId: "host-owner",
        ownerEpoch: 5,
        title: "Owner private",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: 2,
      },
      movedTarget: {
        chatId: "chat-a",
        ownerUserId: "env-new",
        hostId: "host-new",
        ownerEpoch: 2,
        title: "Collab moved",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: 1,
      },
    };
    harness.chatRecordRefsRemovedAt = {
      [chatRecordKey("user-collab", "host-collab-old", "chat-a")]: {
        seq: 1,
        watermark: 0,
      },
      [chatRecordKey("user-owner", "host-owner-old", "chat-a")]: {
        seq: 2,
        watermark: 4,
      },
    };
    const move = baseMove({
      from: { kind: "personal", userId: "user-owner" },
      to: { kind: "team", environmentId: "env-new" },
      targetHostId: "host-new",
      chats: [
        {
          chatId: "chat-a",
          state: "rekeyed",
          sourceHostId: "host-collab",
          fromOwnerUserId: "user-collab",
          ownerEpoch: 2,
        },
      ],
    });
    const view = renderHook(() =>
      useMovedChatPlacements("task-1", true, movedChatOwnersOf(move)),
    );
    expect(view.result.current.placements.get("chat-a")).toEqual({
      hostId: "host-new",
      ownerUserId: "env-new",
      ownerEpoch: 2,
    });
    expect(view.result.current.hostLineage.get("chat-a")).toEqual({
      lineageHostIds: new Set(["host-collab", "host-collab-old", "host-new"]),
      foreignHostIds: new Set(["host-owner", "host-owner-old"]),
    });
  });

  it("filters by destinationOwner before ranking and separates third-owner hosts into foreignHostIds", () => {
    harness.chatRecordRefsByKey = {
      sourceHost: {
        chatId: "chat-a",
        ownerUserId: "user-me",
        hostId: "host-a",
        ownerEpoch: 1,
        title: "Prior source",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: null,
      },
      stayingOtherOwner: {
        chatId: "chat-a",
        ownerUserId: "user-x",
        hostId: "host-x",
        ownerEpoch: 4,
        title: "Staying namesake",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: 2,
      },
      movedContinuation: {
        chatId: "chat-a",
        ownerUserId: "env-acme",
        hostId: "host-c",
        ownerEpoch: 3,
        title: "Moved continuation",
        publicId: null,
        pendingMove: false,
        listedHarnessId: null,
        runSettingsSummary: null,
        deltaSeq: 1,
      },
    };
    const view = renderHook(() =>
      useMovedChatPlacements("task-1", true, {
        taskFromOwner: "user-me",
        destinationOwner: "env-acme",
        fromOwnerByChatId: new Map<string, string>(),
      }),
    );
    expect(view.result.current.placements.get("chat-a")).toEqual({
      hostId: "host-c",
      ownerUserId: "env-acme",
      ownerEpoch: 3,
    });
    expect(view.result.current.hostLineage.get("chat-a")).toEqual({
      lineageHostIds: new Set(["host-a", "host-c"]),
      foreignHostIds: new Set(["host-x"]),
    });
  });
});
