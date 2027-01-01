import { describe, expect, it, vi } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import {
  createBotOrderEdits,
  heldBotOrder,
  type BotOrderSave,
} from "../organization-bot-order-edits";

function save(taskId: string, commandId: string): BotOrderSave {
  return {
    taskId,
    commandId,
    version: "3",
    entries: ["me:b", "me:a"],
    shownBefore: ["me:a", "me:b"],
    sorted: false,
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
  entries: ReadonlyArray<string>,
): NonNullable<OrganizationView["botOrders"]>[number] {
  return { taskId, version, entries: [...entries] };
}

function failure(
  saveValue: BotOrderSave,
): OrganizationView["failures"][number] {
  return {
    commandIds: [saveValue.commandId],
    scope: `botOrder:${saveValue.taskId}`,
    reason: "conflict",
    message: "conflict",
  };
}

describe("createBotOrderEdits lifecycle", () => {
  it("keeps the sending lock when the task is hidden", () => {
    const edits = createBotOrderEdits();
    const current = save("task-a", "command-a");
    edits.shown(["task-a"]);
    expect(edits.begin(current)).toBe(true);

    edits.shown([]);

    expect(edits.begin(save("task-a", "command-b"))).toBe(false);
    expect(edits.getSnapshot().saves.get("task-a")?.save).toBe(current);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toBeNull();
  });

  it("releases only the current save and ignores late acknowledgement after reset", () => {
    const edits = createBotOrderEdits();
    const onFailed = vi.fn<(current: BotOrderSave) => void>();
    edits.onFailed(onFailed);
    const oldSave = save("task-a", "command-old");
    edits.shown(["task-a"]);
    expect(edits.begin(oldSave)).toBe(true);

    edits.reset();
    const current = save("task-a", "command-new");
    expect(edits.begin(current)).toBe(true);
    edits.release(oldSave);
    expect(edits.getSnapshot().saves.get("task-a")?.save).toBe(current);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toEqual(
      current.entries,
    );

    edits.acknowledged(oldSave);
    edits.settle(
      view(
        [order("task-a", oldSave.version, oldSave.entries)],
        [failure(oldSave)],
        [],
      ),
    );
    expect(onFailed).not.toHaveBeenCalled();
    expect(edits.failed(oldSave.commandId)).toBe(false);
    expect(edits.getSnapshot().saves.get("task-a")?.save).toBe(current);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toEqual(
      current.entries,
    );
  });

  it("drops only the shown task's hold and keeps its lock", () => {
    const edits = createBotOrderEdits();
    const current = save("task-a", "command-a");
    edits.shown(["task-a"]);
    edits.begin(current);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toEqual(
      current.entries,
    );

    edits.shown(["task-b"]);

    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toBeNull();
    expect(edits.getSnapshot().saves.get("task-a")?.save).toBe(current);
    expect(edits.begin(save("task-a", "command-b"))).toBe(false);
    edits.shown(["task-a"]);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toBeNull();
  });

  it("awaits the registered reader and resolves immediately without one", async () => {
    const edits = createBotOrderEdits();
    const readResult = Promise.withResolvers<void>();
    const read = vi.fn(() => readResult.promise);
    const releaseReader = edits.registerRead(["task-a", "task-b"], read);
    let completed = false;
    const pendingRead = edits.read("task-b").then(() => {
      completed = true;
    });

    expect(read).toHaveBeenCalledOnce();
    expect(completed).toBe(false);
    readResult.resolve();
    await pendingRead;
    expect(completed).toBe(true);

    releaseReader();
    await expect(edits.read("task-a")).resolves.toBeUndefined();
  });

  it("keeps a pending read across reset and ignores its old save release", async () => {
    const edits = createBotOrderEdits();
    const pendingRead = Promise.withResolvers<void>();
    edits.registerRead(["task-a"], () => pendingRead.promise);
    const oldSave = save("task-a", "command-old");
    edits.shown(["task-a"]);
    edits.begin(oldSave);
    const read = edits.read("task-a");

    edits.reset();
    const current = save("task-a", "command-new");
    edits.begin(current);
    pendingRead.resolve();
    await read;
    edits.release(oldSave);

    expect(edits.getSnapshot().saves.get("task-a")?.save).toBe(current);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toEqual(
      current.entries,
    );
  });

  it("restores a failed acknowledged projection exactly once", () => {
    const edits = createBotOrderEdits();
    const current = save("task-a", "command-a");
    const onFailed = vi.fn<(current: BotOrderSave) => void>();
    edits.onFailed(onFailed);
    edits.begin(current);
    edits.acknowledged(current);

    edits.settle(
      view(
        [order("task-a", current.version, current.entries)],
        [failure(current)],
        [],
      ),
    );

    expect(onFailed).toHaveBeenCalledExactlyOnceWith(current);
    expect(edits.failed(current.commandId)).toBe(true);
  });

  it.each([
    ["omitted", []],
    ["served with other entries", [order("task-a", "3", ["me:x"])]],
  ] as const)(
    "does not restore a failed save when its order is %s",
    (label, orders) => {
      const edits = createBotOrderEdits();
      const current = save("task-a", `command-${label}`);
      const onFailed = vi.fn<(value: BotOrderSave) => void>();
      edits.onFailed(onFailed);
      edits.begin(current);
      edits.acknowledged(current);

      edits.settle(view([...orders], [failure(current)], []));

      expect(onFailed).not.toHaveBeenCalled();
      expect(edits.failed(current.commandId)).toBe(true);
    },
  );

  it("forgets an acknowledged save at a newer version before a later failure", () => {
    const edits = createBotOrderEdits();
    const current = save("task-a", "command-a");
    const onFailed = vi.fn<(value: BotOrderSave) => void>();
    edits.onFailed(onFailed);
    edits.begin(current);
    edits.acknowledged(current);
    edits.settle(view([order("task-a", "4", current.entries)], [], []));

    edits.settle(
      view(
        [order("task-a", current.version, current.entries)],
        [failure(current)],
        [],
      ),
    );

    expect(onFailed).not.toHaveBeenCalled();
    expect(edits.failed(current.commandId)).toBe(false);
  });

  it("tracks unconfirmed and projected answers independently", () => {
    const edits = createBotOrderEdits();
    edits.answered(["task-a", "task-b"], false, ["task-b"]);
    expect(edits.getSnapshot().unconfirmed).toEqual(
      new Set(["task-a", "task-b"]),
    );
    expect(edits.getSnapshot().projected).toEqual(new Set(["task-b"]));

    edits.answered(["task-a", "task-b"], true, []);

    expect(edits.getSnapshot().unconfirmed.size).toBe(0);
    expect(edits.getSnapshot().projected.size).toBe(0);
  });

  it("reset clears saves and answer state but leaves mounted readers", async () => {
    const edits = createBotOrderEdits();
    const current = save("task-a", "command-a");
    let reads = 0;
    edits.registerRead(["task-a"], () => {
      reads += 1;
      return Promise.resolve();
    });
    edits.begin(current);
    edits.acknowledged(current);
    edits.settle(
      view([order("task-a", "3", current.entries)], [failure(current)], []),
    );
    edits.answered(["task-b"], false, ["task-b"]);
    expect(edits.failed(current.commandId)).toBe(true);

    edits.reset();

    expect(edits.getSnapshot().saves.size).toBe(0);
    expect(edits.getSnapshot().unconfirmed.size).toBe(0);
    expect(edits.getSnapshot().projected.size).toBe(0);
    expect(edits.failed(current.commandId)).toBe(false);
    await edits.read("task-a");
    expect(reads).toBe(1);
  });
});

describe("createBotOrderEdits after the host took a save", () => {
  const sorted: BotOrderSave = { ...save("task-a", "command-a"), sorted: true };

  function taken() {
    const edits = createBotOrderEdits();
    edits.shown(["task-a"]);
    edits.begin(sorted);
    edits.acknowledged(sorted);
    return edits;
  }

  it("holds it through views that don't show it", () => {
    const edits = taken();

    edits.settle(view([order("task-a", "3", sorted.shownBefore)], [], []));
    edits.settle(view(undefined, [], []));

    expect(edits.getSnapshot().saves.get("task-a")?.save).toBe(sorted);
    expect(heldBotOrder(edits.getSnapshot(), "task-a")).toEqual(sorted.entries);
  });

  it.each([
    [
      "shows it",
      view([order("task-a", "3", sorted.entries)], [], []),
      ["task-a"],
    ],
    ["serves a newer version", view([order("task-a", "4", [])], [], []), []],
    ["no longer serves the task", view([], [], []), []],
    [
      "reports it failed",
      view([order("task-a", "3", sorted.entries)], [failure(sorted)], []),
      [],
    ],
  ])("releases it in one update when a view %s", (_how, next, custom) => {
    const edits = taken();
    const listener = vi.fn<() => void>();
    edits.subscribe(listener);

    edits.settle(next);

    expect(listener).toHaveBeenCalledOnce();
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
    expect([...edits.getSnapshot().custom]).toEqual(custom);
  });
});
