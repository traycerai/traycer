import { describe, expect, it } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import {
  createBotOrderEdits,
  type BotOrderEdits,
  type BotOrderSave,
} from "../organization-bot-order-edits";

const TASK = "task-a";

function drop(commandId: string, sorted: boolean): BotOrderSave {
  return {
    taskId: TASK,
    commandId,
    version: "3",
    entries: ["me:b", "me:a"],
    shownBefore: ["me:a", "me:b"],
    sorted,
  };
}

function view(
  version: string,
  entries: ReadonlyArray<string>,
  failed: ReadonlyArray<string>,
): OrganizationView {
  return {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: failed.map((commandId) => ({
      commandIds: [commandId],
      scope: `botOrder:${TASK}`,
      reason: "conflict",
      message: "conflict",
    })),
    botOrders: [{ taskId: TASK, version, entries: [...entries] }],
  };
}

function shownEdits(): {
  readonly edits: BotOrderEdits;
  readonly kept: BotOrderSave[];
} {
  const edits = createBotOrderEdits();
  edits.shown([TASK]);
  const kept: BotOrderSave[] = [];
  edits.onSortedDropKept((save) => kept.push(save));
  return { edits, kept };
}

const custom = (edits: BotOrderEdits) => edits.getSnapshot().custom.has(TASK);

describe("a drop on a sorted Bots list", () => {
  it("draws the task in Custom while its save is out, and returns the sort when the save is refused", () => {
    const { edits, kept } = shownEdits();
    const save = drop("command-a", true);
    edits.begin(save);
    expect(custom(edits)).toBe(true);
    const heard: boolean[] = [];
    edits.subscribe(() => heard.push(custom(edits)));
    edits.release(save);
    // The snapshot that drops the held order is the one that ends Custom.
    expect(heard).toEqual([false]);
    expect(kept).toEqual([]);
  });

  it("is kept once when the pool applied its save", () => {
    const { edits, kept } = shownEdits();
    const save = drop("command-a", true);
    edits.begin(save);
    edits.kept(save);
    edits.release(save);
    edits.kept(save);
    expect(kept).toEqual([save]);
    expect(custom(edits)).toBe(false);
  });

  it("stays Custom while the view shows the save the host took, and returns the sort when that save fails", () => {
    const { edits, kept } = shownEdits();
    const save = drop("command-a", true);
    edits.begin(save);
    edits.acknowledged(save, undefined);
    edits.release(save);
    // Released before the view shows the save: the served order is still the
    // one before the drop, so the list is not Custom over it.
    expect(custom(edits)).toBe(false);
    edits.settle(view(save.version, save.entries, []));
    expect(custom(edits)).toBe(true);
    edits.settle(view(save.version, save.entries, [save.commandId]));
    expect(custom(edits)).toBe(false);
    expect(kept).toEqual([]);
  });

  it("is kept once the view serves the task past the save the host took", () => {
    const { edits, kept } = shownEdits();
    const save = drop("command-a", true);
    edits.begin(save);
    edits.acknowledged(save, undefined);
    edits.release(save);
    edits.settle(view(save.version, save.entries, []));
    expect(kept).toEqual([]);
    edits.settle(view("4", save.entries, []));
    expect(kept).toEqual([save]);
    expect(custom(edits)).toBe(false);
  });

  it("leaves a task the window does not show in its sort while the save is out", () => {
    const edits = createBotOrderEdits();
    edits.begin(drop("command-a", true));
    expect(custom(edits)).toBe(false);
  });

  it("stops drawing Custom, and is not kept, once the person orders the list again", () => {
    const { edits, kept } = shownEdits();
    const save = drop("command-a", true);
    edits.begin(save);
    edits.ordered(TASK);
    expect(custom(edits)).toBe(false);
    edits.kept(save);
    edits.release(save);
    expect(kept).toEqual([]);
  });

  it("does nothing of this for a drop on a list in Custom", () => {
    const { edits, kept } = shownEdits();
    const save = drop("command-a", false);
    edits.begin(save);
    expect(custom(edits)).toBe(false);
    edits.kept(save);
    expect(kept).toEqual([]);
  });
});
