import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import {
  BOT_ORDER_OUTCOME_READ_DELAYS_MS,
  createBotOrderEdits,
  heldBotOrder,
  newerBotOrderVersion,
  type BotOrderSave,
} from "../organization-bot-order-edits";

function save(taskId: string, commandId: string): BotOrderSave {
  return {
    taskId,
    commandId,
    version: "3",
    entries: ["me:b", "me:a"],
    shownBefore: ["me:a", "me:b"],
  };
}

function view(
  botOrders: OrganizationView["botOrders"] | undefined,
  failures: OrganizationView["failures"],
  pending: OrganizationView["pending"],
): OrganizationView {
  return {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending,
    failures,
    ...(botOrders === undefined ? {} : { botOrders }),
  };
}

function order(
  taskId: string,
  version: string,
): NonNullable<OrganizationView["botOrders"]>[number] {
  return { taskId, version, entries: ["me:b", "me:a"] };
}

async function settleMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createBotOrderEdits lifecycle", () => {
  it("begins once per task while a command is sending", () => {
    const edits = createBotOrderEdits();
    edits.shown(["task-a"]);
    const current = save("task-a", "command-a");
    expect(edits.begin(current)).toBe(true);
    expect(edits.begin(save("task-a", "command-b"))).toBe(false);
    expect(edits.begin(save("task-b", "command-c"))).toBe(true);
    expect(edits.getSnapshot().saves.size).toBe(2);
  });

  it("accepts the command, releases the sending lock, and keeps the shown drop", () => {
    const edits = createBotOrderEdits();
    edits.shown(["task-a"]);
    const current = save("task-a", "command-a");
    edits.begin(current);
    edits.accept(current);
    expect(edits.begin(save("task-a", "command-b"))).toBe(true);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toEqual(
      current.entries,
    );
  });

  it("refuses a command, drops the hold, marks unconfirmed, and stops after an answer", async () => {
    vi.useFakeTimers();
    const edits = createBotOrderEdits();
    edits.shown(["task-a"]);
    let reads = 0;
    edits.registerRefresh(["task-a"], () => {
      reads += 1;
      return Promise.resolve(undefined);
    });
    const current = save("task-a", "command-a");
    edits.begin(current);
    edits.refuse(current);
    await settleMicrotasks();
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toBeNull();
    expect(edits.getSnapshot().unconfirmed.has("task-a")).toBe(true);
    expect(reads).toBe(1);
    edits.answered(["task-a"], true);
    expect(edits.getSnapshot().unconfirmed.has("task-a")).toBe(false);
    await vi.advanceTimersByTimeAsync(BOT_ORDER_OUTCOME_READ_DELAYS_MS[0]);
    expect(reads).toBe(1);
  });

  it("settles acknowledged saves only on a newer or unserved order", () => {
    const edits = createBotOrderEdits();
    edits.registerRefresh(["task-a"], () => Promise.resolve(undefined));
    const current = save("task-a", "command-a");
    edits.begin(current);
    edits.accept(current);
    edits.settle(view([order("task-a", "3")], [], []));
    expect(edits.getSnapshot().saves.has("task-a")).toBe(true);
    edits.settle(view(undefined, [], []));
    expect(edits.getSnapshot().saves.has("task-a")).toBe(true);
    edits.settle(view([order("task-a", "4")], [], []));
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
    edits.answered(["task-a"], true);

    const unserved = save("task-a", "command-b");
    edits.begin(unserved);
    edits.accept(unserved);
    edits.settle(view([], [], []));
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
  });

  it("acknowledges a host failure by restoring, unconfirming, and reading the order", async () => {
    vi.useFakeTimers();
    const edits = createBotOrderEdits();
    const onFailed = vi.fn<(save: BotOrderSave) => void>();
    edits.onFailed(onFailed);
    edits.shown(["task-a"]);
    let reads = 0;
    edits.registerRefresh(["task-a"], () => {
      reads += 1;
      return Promise.resolve(undefined);
    });
    const current = save("task-a", "command-a");
    edits.begin(current);
    edits.accept(current);
    edits.settle(
      view(
        [order("task-a", "3")],
        [
          {
            commandIds: [current.commandId],
            scope: "botOrder:task-a",
            reason: "conflict",
            message: "conflict",
          },
        ],
        [],
      ),
    );
    await settleMicrotasks();
    expect(onFailed).toHaveBeenCalledWith(current);
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toBeNull();
    expect(edits.getSnapshot().unconfirmed.has("task-a")).toBe(true);
    expect(reads).toBeGreaterThan(0);
  });

  it("holds a dropped order only while its task is shown", () => {
    const edits = createBotOrderEdits();
    const current = save("task-a", "command-a");
    edits.shown(["task-a"]);
    edits.begin(current);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toEqual(
      current.entries,
    );
    edits.shown(["task-b"]);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toBeNull();
    edits.shown(["task-a"]);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toBeNull();

    const hidden = save("task-c", "command-c");
    edits.begin(hidden);
    expect(heldBotOrder(edits.getSnapshot(), "task-c")).toBeNull();
  });

  it("backs off reads, skips a pending command, and stops when a carried order settles", async () => {
    vi.useFakeTimers();
    const edits = createBotOrderEdits();
    let reads = 0;
    edits.registerRefresh(["task-a"], () => {
      reads += 1;
      return Promise.resolve(undefined);
    });
    edits.settle(
      view(
        [order("task-a", "3")],
        [],
        [
          {
            commandIds: ["command-a"],
            scope: "botOrder:task-a",
            status: "queued",
          },
        ],
      ),
    );
    const current = save("task-a", "command-a");
    edits.begin(current);
    edits.accept(current);
    await settleMicrotasks();
    expect(reads).toBe(0);
    await vi.advanceTimersByTimeAsync(BOT_ORDER_OUTCOME_READ_DELAYS_MS[0]);
    expect(reads).toBe(0);
    edits.settle(view([order("task-a", "3")], [], []));
    await vi.advanceTimersByTimeAsync(BOT_ORDER_OUTCOME_READ_DELAYS_MS[1]);
    await settleMicrotasks();
    expect(reads).toBe(1);
    edits.answered(["task-a"], true);
    edits.settle(view([order("task-a", "4")], [], []));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reads).toBe(1);
  });

  it("stops awaiting a task with no registered request and reset clears read timers", async () => {
    vi.useFakeTimers();
    const edits = createBotOrderEdits();
    edits.shown(["task-a"]);
    const current = save("task-a", "command-a");
    edits.begin(current);
    edits.accept(current);
    await settleMicrotasks();
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);

    let reads = 0;
    edits.registerRefresh(["task-a"], () => {
      reads += 1;
      return Promise.resolve(undefined);
    });
    const refused = save("task-a", "command-b");
    edits.begin(refused);
    edits.refuse(refused);
    await settleMicrotasks();
    expect(reads).toBe(1);
    edits.reset();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reads).toBe(1);
    expect(edits.getSnapshot().saves.size).toBe(0);
    expect(edits.getSnapshot().unconfirmed.size).toBe(0);
  });

  it("compares decimal versions by value", () => {
    expect(newerBotOrderVersion("10", "9")).toBe(true);
    expect(newerBotOrderVersion("3", "3")).toBe(false);
    expect(newerBotOrderVersion("2", "10")).toBe(false);
  });
});
