import { describe, expect, it } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import {
  createBotOrderEdits,
  type BotOrderSave,
} from "../organization-bot-order-edits";

function save(taskId: string, commandId: string): BotOrderSave {
  return { taskId, commandId, version: "3", entries: ["me:b", "me:a"] };
}

function view(
  botOrders: OrganizationView["botOrders"],
  failures: OrganizationView["failures"],
): OrganizationView {
  return {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures,
    botOrders,
  };
}

const noFailures: OrganizationView["failures"] = [];

describe("createBotOrderEdits", () => {
  it("locks once per task and lets another task begin independently", () => {
    const edits = createBotOrderEdits();
    const first = save("task-a", "command-a");
    expect(edits.begin(first)).toBe(true);
    expect(edits.begin(save("task-a", "command-b"))).toBe(false);
    expect(edits.begin(save("task-b", "command-c"))).toBe(true);
    expect(edits.getSnapshot().saves.size).toBe(2);
  });

  it("holds a begun order, leaves its save locked, then ends it", () => {
    const edits = createBotOrderEdits();
    const current = save("task-a", "command-a");
    edits.begin(current);
    expect(edits.getSnapshot().saves.get("task-a")?.holds).toBe(true);
    edits.leave(current);
    expect(edits.getSnapshot().saves.get("task-a")).toMatchObject({
      save: current,
      holds: false,
    });
    expect(edits.begin(save("task-a", "command-b"))).toBe(false);
    edits.end(current);
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
  });

  it("ignores an ended save and a different save object for the same task", () => {
    const edits = createBotOrderEdits();
    const oldSave = save("task-a", "command-a");
    edits.begin(oldSave);
    edits.end(oldSave);
    const current = save("task-a", "command-b");
    edits.begin(current);
    edits.accept(oldSave);
    edits.leave(oldSave);
    edits.end(oldSave);
    const otherObject = { ...current };
    edits.accept(otherObject);
    edits.leave(otherObject);
    edits.end(otherObject);
    expect(edits.getSnapshot().saves.get("task-a")).toEqual({
      save: current,
      holds: true,
      accepted: false,
    });
  });

  it("settles an accepted save when the served version changes", () => {
    const edits = createBotOrderEdits();
    const current = save("task-a", "command-a");
    edits.begin(current);
    edits.accept(current);
    edits.settle(
      view(
        [{ taskId: "task-a", version: "3", entries: [...current.entries] }],
        noFailures,
      ),
    );
    expect(edits.getSnapshot().saves.has("task-a")).toBe(true);
    edits.settle(
      view(
        [{ taskId: "task-a", version: "4", entries: [...current.entries] }],
        noFailures,
      ),
    );
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
  });

  it("settles an accepted save when its task is no longer served", () => {
    const edits = createBotOrderEdits();
    const current = save("task-a", "command-a");
    edits.begin(current);
    edits.accept(current);
    edits.settle(view([], noFailures));
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
  });

  it("settles an accepted save when its command fails", () => {
    const edits = createBotOrderEdits();
    const current = save("task-a", "command-a");
    edits.begin(current);
    edits.accept(current);
    edits.settle(
      view(
        [{ taskId: "task-a", version: "3", entries: [...current.entries] }],
        [
          {
            commandIds: [current.commandId],
            scope: "botOrder:task-a",
            reason: "conflict",
            message: "conflict",
          },
        ],
      ),
    );
    expect(edits.getSnapshot().saves.has("task-a")).toBe(false);
  });

  it("does not settle a save before the command is accepted", () => {
    const edits = createBotOrderEdits();
    const current = save("task-a", "command-a");
    edits.begin(current);
    edits.settle(view([], noFailures));
    expect(edits.getSnapshot().saves.has("task-a")).toBe(true);
  });

  it("tracks which task orders were answered", () => {
    const edits = createBotOrderEdits();
    edits.answered(["task-a", "task-b"], false);
    expect(edits.getSnapshot().unconfirmed).toEqual(
      new Set(["task-a", "task-b"]),
    );
    edits.answered(["task-a"], true);
    expect(edits.getSnapshot().unconfirmed).toEqual(new Set(["task-b"]));
  });

  it("refreshes only while a registered request holds the task", async () => {
    const edits = createBotOrderEdits();
    let refreshes = 0;
    const release = edits.registerRefresh(["task-a"], () => {
      refreshes += 1;
      return Promise.resolve(undefined);
    });
    await edits.refresh("task-a");
    release();
    await edits.refresh("task-a");
    expect(refreshes).toBe(1);
  });

  it("resets saves and unconfirmed tasks", () => {
    const edits = createBotOrderEdits();
    edits.begin(save("task-a", "command-a"));
    edits.answered(["task-b"], false);
    edits.reset();
    expect(edits.getSnapshot().saves.size).toBe(0);
    expect(edits.getSnapshot().unconfirmed.size).toBe(0);
  });
});
