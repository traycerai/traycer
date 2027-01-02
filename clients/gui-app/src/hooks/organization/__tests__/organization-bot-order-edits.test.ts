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
    orderingAtDrop: undefined,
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

    edits.acknowledged(oldSave, undefined);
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
    edits.acknowledged(current, undefined);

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
      edits.acknowledged(current, undefined);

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
    edits.acknowledged(current, undefined);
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
    edits.acknowledged(current, undefined);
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
    edits.acknowledged(sorted, undefined);
    return edits;
  }

  it("is not settled at its answer by a view from before the newest one", () => {
    const edits = createBotOrderEdits();
    const onKept = vi.fn<(value: BotOrderSave) => void>();
    edits.onDropKept(onKept);
    edits.shown(["task-a"]);
    edits.begin(sorted);
    edits.settle(view([], [], []));
    const newest = view([order("task-a", "4", sorted.entries)], [], []);

    edits.acknowledged(sorted, newest);

    expect(edits.getSnapshot().saves.has("task-a")).toBe(true);
    edits.settle(newest);
    expect(onKept).toHaveBeenCalledExactlyOnceWith(sorted);
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
  });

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

describe("createBotOrderEdits after a send no answer came for", () => {
  const sorted: BotOrderSave = { ...save("task-a", "command-a"), sorted: true };
  const servedPast = view([order("task-a", "4", sorted.entries)], [], []);

  function waitingFor(saveValue: BotOrderSave): OrganizationView["pending"] {
    return [
      {
        commandIds: [saveValue.commandId],
        scope: `botOrder:${saveValue.taskId}`,
        status: "queued",
      },
    ];
  }

  function sent() {
    const edits = createBotOrderEdits();
    const onFailed = vi.fn<(value: BotOrderSave) => void>();
    const onKept = vi.fn<(value: BotOrderSave) => void>();
    edits.onFailed(onFailed);
    edits.onDropKept(onKept);
    edits.shown(["task-a"]);
    edits.begin(sorted);
    return { edits, onFailed, onKept };
  }

  it.each([
    [
      "names it waiting",
      view([order("task-a", "3", sorted.entries)], [], waitingFor(sorted)),
      true,
    ],
    ["serves it past with its entries", servedPast, true],
    [
      "names it failed",
      view(
        [order("task-a", "4", sorted.entries)],
        [failure(sorted)],
        waitingFor(sorted),
      ),
      false,
    ],
    [
      "serves it past with other entries",
      view([order("task-a", "4", sorted.shownBefore)], [], []),
      false,
    ],
    [
      "serves the old version",
      view([order("task-a", "3", sorted.entries)], [], []),
      false,
    ],
    ["does not serve the task", view([], [], []), false],
  ])(
    "reads whether a save out was taken from a view that %s",
    (_how, next, taken) => {
      const { edits } = sent();

      expect(edits.shownTaken(sorted.commandId, next)).toBe(taken);
    },
  );

  it("shows no save taken without a view, or for a command with none out", () => {
    const { edits } = sent();
    expect(edits.shownTaken(sorted.commandId, undefined)).toBe(false);

    expect(edits.shownTaken("command-other", servedPast)).toBe(false);
    edits.release(sorted);
    expect(edits.shownTaken(sorted.commandId, servedPast)).toBe(false);
  });

  it("releases the save in one update", () => {
    const { edits } = sent();
    const listener = vi.fn<() => void>();
    edits.subscribe(listener);

    edits.unanswered(sorted, undefined);

    expect(listener).toHaveBeenCalledOnce();
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
    expect([...edits.getSnapshot().custom]).toEqual([]);
  });

  it("goes to Custom in that update when the view already names it waiting", () => {
    const { edits } = sent();
    const waiting = view(
      [order("task-a", "3", sorted.entries)],
      [],
      waitingFor(sorted),
    );
    edits.settle(waiting);
    const listener = vi.fn<() => void>();
    edits.subscribe(listener);

    edits.unanswered(sorted, waiting);

    expect(listener).toHaveBeenCalledOnce();
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
    expect([...edits.getSnapshot().custom]).toEqual(["task-a"]);
  });

  it.each([
    [
      "serves the old version",
      view([order("task-a", "3", sorted.shownBefore)], [], []),
    ],
    ["does not serve the task", view([], [], [])],
    ["carries no orders", view(undefined, [], [])],
  ])("waits through a view that %s", (_how, next) => {
    const { edits, onKept } = sent();
    edits.unanswered(sorted, undefined);

    edits.settle(next);
    expect(onKept).not.toHaveBeenCalled();
    edits.settle(servedPast);

    expect(onKept).toHaveBeenCalledExactlyOnceWith(sorted);
  });

  it.each([
    ["its entries", sorted.entries, 1],
    ["other entries", sorted.shownBefore, 0],
  ])("ends at a newer version with %s", (_what, entries, keptCount) => {
    const { edits, onKept } = sent();
    edits.unanswered(sorted, undefined);

    edits.settle(view([order("task-a", "4", entries)], [], []));
    edits.settle(view([order("task-a", "5", sorted.entries)], [], []));

    expect(onKept).toHaveBeenCalledTimes(keptCount);
  });

  it("ends as failed when a view names it failed", () => {
    const { edits, onFailed, onKept } = sent();
    edits.unanswered(sorted, undefined);

    edits.settle(
      view([order("task-a", "3", sorted.entries)], [failure(sorted)], []),
    );
    edits.settle(servedPast);

    expect(onFailed).toHaveBeenCalledExactlyOnceWith(sorted);
    expect(edits.failed(sorted.commandId)).toBe(true);
    expect(onKept).not.toHaveBeenCalled();
  });

  it("becomes a save the host took when a view names it waiting", () => {
    const { edits, onKept } = sent();
    edits.unanswered(sorted, undefined);

    edits.settle(
      view([order("task-a", "3", sorted.entries)], [], waitingFor(sorted)),
    );
    expect([...edits.getSnapshot().custom]).toEqual(["task-a"]);
    // Taken, so any newer version keeps it, whatever it serves.
    edits.settle(view([order("task-a", "4", sorted.shownBefore)], [], []));

    expect(onKept).toHaveBeenCalledExactlyOnceWith(sorted);
    expect([...edits.getSnapshot().custom]).toEqual([]);
  });

  it("judges each of a task's saves", () => {
    const { edits, onFailed, onKept } = sent();
    edits.unanswered(sorted, undefined);
    const second: BotOrderSave = {
      ...sorted,
      commandId: "command-b",
      entries: ["me:c", "me:a"],
    };
    edits.begin(second);
    edits.unanswered(second, undefined);

    edits.settle(view([order("task-a", "4", second.entries)], [], []));
    edits.settle(
      view(
        [order("task-a", "3", sorted.entries)],
        [failure(sorted), failure(second)],
        [],
      ),
    );

    expect(onKept).toHaveBeenCalledExactlyOnceWith(second);
    // Both ended at the newer version, so neither is heard failed after it.
    expect(edits.failed(sorted.commandId)).toBe(false);
    expect(edits.failed(second.commandId)).toBe(false);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("is not settled by a view from before the one that shows it taken", () => {
    const { edits, onKept } = sent();
    edits.settle(view([], [], []));

    edits.unanswered(sorted, servedPast);

    expect(edits.getSnapshot().saves.has("task-a")).toBe(true);
    edits.settle(servedPast);
    expect(onKept).toHaveBeenCalledExactlyOnceWith(sorted);
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
  });

  it("is not settled by another save's answer before that view is given", () => {
    const { edits, onKept } = sent();
    edits.settle(view([], [], []));
    edits.unanswered(sorted, servedPast);
    const other = save("task-b", "command-b");
    edits.begin(other);

    edits.acknowledged(other, servedPast);

    expect(edits.getSnapshot().saves.has("task-a")).toBe(true);
    edits.settle(servedPast);
    expect(onKept).toHaveBeenCalledExactlyOnceWith(sorted);
  });

  it.each([
    [
      "names it failed",
      view([order("task-a", "3", sorted.entries)], [failure(sorted)], []),
      true,
    ],
    [
      "serves the task past it with another order",
      view([order("task-a", "4", sorted.shownBefore)], [], []),
      false,
    ],
  ])(
    "is ended by a newest view that %s, whatever is served later",
    (_how, newest, failed) => {
      const { edits, onKept } = sent();

      edits.unanswered(sorted, newest);
      edits.settle(view([order("task-a", "5", sorted.entries)], [], []));

      expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
      expect(edits.failed(sorted.commandId)).toBe(failed);
      expect(onKept).not.toHaveBeenCalled();
    },
  );

  it("is not heard as kept once the person orders the list", () => {
    const { edits, onKept } = sent();
    edits.unanswered(sorted, undefined);

    edits.ordered("task-a");
    edits.settle(servedPast);

    expect(onKept).not.toHaveBeenCalled();
  });

  it.each([
    ["before", true],
    ["after", false],
  ])("is forgotten by a reset %s the send ended", (_when, resetFirst) => {
    const { edits } = sent();
    if (resetFirst) edits.reset();
    edits.unanswered(sorted, undefined);
    if (!resetFirst) edits.reset();

    edits.settle(
      view([order("task-a", "3", sorted.entries)], [failure(sorted)], []),
    );

    expect(edits.failed(sorted.commandId)).toBe(false);
  });
});
