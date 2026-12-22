import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { TaskMoveSetupRecord } from "../task-move-setup-store";
import {
  latestLandedSetupRecord,
  taskMoveSetupRecordKey,
  useTaskMoveSetupStore,
} from "../task-move-setup-store";

type SaveRecord = Omit<
  TaskMoveSetupRecord,
  "dismissed" | "landed" | "pausedThreads" | "updatedAt"
>;
const baseRecord: SaveRecord = {
  userId: "user-me",
  taskId: "task-1",
  moveId: "move-1",
  destinationKind: "team",
  destinationEnvironmentId: "env-acme",
  destinationLabel: "Acme",
  targetHostId: "host-box",
  targetHostLabel: "Build box",
  targetIsSandbox: true,
  snapshot: {
    movingBots: [{ chatId: "chat-1", title: "Bot" }],
    secrets: [{ key: "API_KEY", botIds: ["chat-1"] }],
    mcpServers: [
      {
        name: "MCP",
        catalogueId: null,
        endpointHash: "a".repeat(64),
        hostname: "mcp.example",
        botIds: ["chat-1"],
      },
    ],
  },
};

function clearStore(): void {
  useTaskMoveSetupStore.setState({
    records: new Map(),
    dismissedKeys: new Set(),
    saveRecord: useTaskMoveSetupStore.getState().saveRecord,
    markLanded: useTaskMoveSetupStore.getState().markLanded,
    discardPending: useTaskMoveSetupStore.getState().discardPending,
    dismiss: useTaskMoveSetupStore.getState().dismiss,
  });
}
function save(input: SaveRecord): void {
  useTaskMoveSetupStore.getState().saveRecord(input);
}
function land(userId: string, taskId: string, moveId: string): void {
  useTaskMoveSetupStore
    .getState()
    .markLanded({ userId, taskId, moveId, pausedThreads: [] });
}

beforeEach(() => {
  window.localStorage.clear();
  clearStore();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("task move setup store", () => {
  it("writes only v2 storage and removes legacy raw-URL v1 records on upgrade", async () => {
    window.localStorage.setItem(
      "traycer.task-move-setup.v1",
      JSON.stringify({
        records: [
          {
            ...baseRecord,
            snapshot: {
              ...baseRecord.snapshot,
              mcpServers: [
                {
                  name: "MCP",
                  url: "https://private.example/raw/path",
                  botIds: ["chat-1"],
                },
              ],
            },
          },
        ],
      }),
    );
    vi.resetModules();
    const fresh = await import("../task-move-setup-store");
    expect(fresh.useTaskMoveSetupStore.getState().records.size).toBe(0);
    expect(
      window.localStorage.getItem("traycer.task-move-setup.v1"),
    ).toBeNull();
    fresh.useTaskMoveSetupStore.getState().saveRecord(baseRecord);
    expect(window.localStorage.getItem("traycer.task-move-setup.v2")).toContain(
      "endpointHash",
    );
    expect(fresh.useTaskMoveSetupStore.getState().records.size).toBe(1);
  });

  it("isolates accounts and bounds persisted records to the newest hundred", () => {
    save(baseRecord);
    save({ ...baseRecord, userId: "user-other" });
    expect(
      useTaskMoveSetupStore
        .getState()
        .records.has(taskMoveSetupRecordKey("user-me", "task-1", "move-1")),
    ).toBe(true);
    expect(
      useTaskMoveSetupStore
        .getState()
        .records.has(taskMoveSetupRecordKey("user-other", "task-1", "move-1")),
    ).toBe(true);
    clearStore();
    for (let index = 0; index < 102; index += 1) {
      save({ ...baseRecord, moveId: `move-${String(index)}` });
    }
    const stored = window.localStorage.getItem("traycer.task-move-setup.v2");
    if (stored === null) throw new Error("expected persisted records");
    const envelope = z
      .object({ records: z.array(z.unknown()) })
      .parse(JSON.parse(stored));
    expect(envelope.records).toHaveLength(100);
  });

  it("does not persist identical landing state twice", () => {
    save(baseRecord);
    const pausedThreads = [
      { chatId: "chat-1", provider: "slack" as const, scopeLabel: "#eng" },
    ];
    useTaskMoveSetupStore.getState().markLanded({
      userId: "user-me",
      taskId: "task-1",
      moveId: "move-1",
      pausedThreads,
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    useTaskMoveSetupStore.getState().markLanded({
      userId: "user-me",
      taskId: "task-1",
      moveId: "move-1",
      pausedThreads,
    });
    expect(setItem).not.toHaveBeenCalled();
  });

  it("does not resurrect an older setup after the newest landed move was dismissed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    save({ ...baseRecord, moveId: "move-old" });
    land("user-me", "task-1", "move-old");
    vi.setSystemTime(new Date("2026-01-01T00:00:01.000Z"));
    save({ ...baseRecord, moveId: "move-new" });
    land("user-me", "task-1", "move-new");
    useTaskMoveSetupStore.getState().dismiss("user-me", "task-1", "move-new");
    expect(
      latestLandedSetupRecord(
        useTaskMoveSetupStore.getState().records,
        useTaskMoveSetupStore.getState().dismissedKeys,
        "user-me",
        "task-1",
      ),
    ).toBeNull();
    vi.useRealTimers();
  });

  it("discards a pending record without removing a landed setup", () => {
    save(baseRecord);
    useTaskMoveSetupStore
      .getState()
      .discardPending("user-me", "task-1", "move-1");
    expect(useTaskMoveSetupStore.getState().records.size).toBe(0);
    save({ ...baseRecord, moveId: "move-landed" });
    land("user-me", "task-1", "move-landed");
    useTaskMoveSetupStore
      .getState()
      .discardPending("user-me", "task-1", "move-landed");
    expect(
      useTaskMoveSetupStore
        .getState()
        .records.has(
          taskMoveSetupRecordKey("user-me", "task-1", "move-landed"),
        ),
    ).toBe(true);
  });
});
