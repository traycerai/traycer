import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import type { PermissionRole } from "@/lib/epic-collaborator-roles";

const harness = vi.hoisted(() => ({
  role: null as PermissionRole | "viewer" | null,
  readTask: vi.fn(),
  read: undefined as
    | { readonly kind: "move"; readonly move: TaskMove | null }
    | undefined,
  requested: [] as string[],
  replaced: vi.fn(),
  tiers: new Map<string, string>(),
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicPermissionRole: () => harness.role,
  useEpicAgentActivityTiers: () => harness.tiers,
  useEpicArtifactRecords: () => [
    { type: "chat", id: "chat-turn", name: "Turn", hostId: "host-a" },
    { type: "chat", id: "chat-bg", name: "Background", hostId: "host-b" },
    { type: "chat", id: "chat-idle", name: "Idle", hostId: "host-a" },
  ],
}));
vi.mock("@/hooks/chats/use-chat-continue-here", () => ({
  replaceMovedChatTabs: harness.replaced,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === "host-box" ? { label: "build-box-01" } : null,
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
vi.mock("@/hooks/task-move/use-task-move-calls", () => ({
  useTaskMoveQuery: (taskId: string | null) => {
    harness.readTask(taskId);
    return { data: harness.read };
  },
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [{ hostId: "host-a" }, { hostId: "host-b" }, { hostId: "host-old" }],
  }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  readHostMethodSupport: (hostId: string) =>
    hostId === "host-old" ? false : undefined,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useHostClient: () => null,
}));
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/binding-host-client")>()),
  resolveNamedHostClient: (_binding: null, hostId: string) => ({
    request: (method: string) => {
      harness.requested.push(`${hostId}:${method}`);
      return Promise.resolve({});
    },
  }),
}));

const {
  useMovedChatOffer,
  useTaskMove,
  useTaskMoveNudge,
  useTaskMoveSurroundings,
} = await import("../use-task-move-progress");

const DONE: TaskMove = {
  moveId: "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f",
  from: { kind: "personal", userId: "user-me" },
  to: { kind: "team", environmentId: "env-acme" },
  targetHostId: "host-box",
  state: "done",
  endReason: "moved",
  chats: [{ chatId: "chat-turn", state: "rekeyed" }],
  folders: [],
};

beforeEach(() => {
  harness.role = null;
  harness.readTask.mockClear();
  harness.requested.length = 0;
  harness.read = undefined;
  harness.replaced.mockReset();
  harness.tiers = new Map();
});

afterEach(() => {
  cleanup();
});

describe("useTaskMove", () => {
  it.each([
    ["owner", "task-1"],
    ["editor", "task-1"],
    ["viewer", null],
  ] as const)("a %s reads the move of task: %s", (role, asked) => {
    harness.role = role;
    renderHook(() => useTaskMove("task-1"));
    expect(harness.readTask).toHaveBeenCalledWith(asked);
  });
});

describe("useTaskMoveNudge", () => {
  it("asks each computer that is in the directory and has the method, once", () => {
    const view = renderHook(() =>
      useTaskMoveNudge("task-1", [
        "host-a",
        "host-b",
        "host-a",
        "host-old",
        "host-unknown",
      ]),
    );
    view.result.current();
    expect(harness.requested).toEqual([
      "host-a:epic.move.nudge",
      "host-b:epic.move.nudge",
    ]);
  });
});

describe("useTaskMoveSurroundings", () => {
  it("holds only agents in a turn busy, not background work", () => {
    harness.tiers = new Map([
      ["chat-turn", "turn"],
      ["chat-bg", "background"],
    ]);
    const view = renderHook(() =>
      useTaskMoveSurroundings("task-1", null, null),
    );
    expect([...view.result.current.busyChatIds]).toEqual(["chat-turn"]);
  });
});

describe("useMovedChatOffer", () => {
  function offer(chatId: string, sourceHostId: string) {
    return renderHook(() =>
      useMovedChatOffer("task-1", chatId, sourceHostId, "Turn"),
    ).result.current;
  }

  it("offers the new computer by name for a chat the finished move took, and opening swaps the tab there", () => {
    harness.role = "owner";
    harness.read = { kind: "move", move: DONE };
    const found = offer("chat-turn", "host-a");
    expect(found?.label).toBe("build-box-01");
    found?.open();
    expect(harness.replaced).toHaveBeenCalledWith({
      epicId: "task-1",
      chatId: "chat-turn",
      sourceHostId: "host-a",
      ownerHostId: "host-box",
      name: "Turn",
    });
  });

  it("offers nothing for a chat the move did not take, one already on the target, or a move still running", () => {
    harness.role = "owner";
    harness.read = { kind: "move", move: DONE };
    expect(offer("chat-idle", "host-a")).toBeNull();
    expect(offer("chat-turn", "host-box")).toBeNull();
    harness.read = { kind: "move", move: { ...DONE, state: "preparing" } };
    expect(offer("chat-turn", "host-a")).toBeNull();
  });
});
