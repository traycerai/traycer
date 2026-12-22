import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import { openCanvasRecordsSession } from "../canvas-records-sessions";
import { BOARD, FakePeer, layout, NOTE } from "./canvas-peer-test-support";
import { canvasTask } from "./canvas-task-test-support";

vi.mock(
  "@/lib/registries/epic-session-registry",
  async () => (await import("./canvas-task-test-support")).canvasTaskRegistry,
);

const opened: { readonly release: () => void }[] = [];
function open(epicId: string) {
  const canvas = openCanvasRecordsSession(epicId, "canvas");
  opened.push(canvas);
  return canvas;
}

/** A canvas on a computer that has not answered the edit of its note. */
function openWithUnansweredEdit(epicId: string) {
  const computer = new FakePeer(1, "computer");
  canvasTask.serve(computer);
  const canvas = open(epicId);
  computer.last.snapshot(layout(NOTE, BOARD), 10, 0);
  canvas.store.setNoteText("n", "mine");
  return { computer, ...canvas };
}

describe("a canvas with edits its peer has not answered", () => {
  let registry: OpenEpicSessionRegistry;
  beforeEach(() => {
    registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    canvasTask.reset();
    canvasTask.registry = registry;
  });
  afterEach(() => {
    registry.disposeAll();
    for (const canvas of opened.splice(0)) canvas.release();
  });

  it("is asked about on quit, update and tab close until the edits are answered", () => {
    const changes = vi.fn();
    registry.subscribe(changes);
    const { computer } = openWithUnansweredEdit("quit");

    const row: unknown = expect.objectContaining({
      epicId: "quit",
      isDirty: true,
      queueSize: 0,
      unsyncable: true,
    });
    expect(registry.getUnsyncedEdits()).toEqual([row]);
    expect(registry.unsyncableWork()).toEqual([row]);
    expect(registry.hasUnsyncedEdits("quit")).toBe(true);
    expect(registry.canPark("quit")).toBe(false);
    expect(changes).toHaveBeenCalledTimes(1);

    computer.last.snapshot(layout(NOTE, BOARD), 11, 1);
    expect(registry.getUnsyncedEdits()).toEqual([]);
    expect(registry.hasUnsyncedEdits("quit")).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it("still delivers after the canvas was closed and its peer went away", () => {
    const { computer, release } = openWithUnansweredEdit("closed");
    release();
    canvasTask.serve(null);
    expect(registry.hasUnsyncedEdits("closed")).toBe(true);

    const pool = new FakePeer(1, "pool");
    canvasTask.serve(pool);
    pool.last.snapshot(layout(NOTE, BOARD), 12, 0);
    expect(pool.last.edits()).toEqual([
      expect.objectContaining({ kind: "updateNote", patch: { text: "mine" } }),
    ]);
    pool.last.snapshot(layout(NOTE, BOARD), 13, 1);
    expect(registry.hasUnsyncedEdits("closed")).toBe(false);
    expect(pool.last.closed).toBe(true);
    expect(computer.last.closed).toBe(true);
  });

  it("asks again on the next peer until that one has saved them", () => {
    const { computer } = openWithUnansweredEdit("moved");
    computer.last.savedSnapshot(layout(NOTE, BOARD), 10, 1);
    expect(registry.hasUnsyncedEdits("moved")).toBe(false);
    expect(registry.canPark("moved")).toBe(false);

    const next = new FakePeer(1, "other computer");
    canvasTask.serve(next);
    expect(registry.hasUnsyncedEdits("moved")).toBe(true);
    next.last.snapshot(layout(NOTE, BOARD), 10, 0);
    expect(next.last.edits()).toHaveLength(1);
    expect(registry.hasUnsyncedEdits("moved")).toBe(true);
    next.last.savedSnapshot(layout(NOTE, BOARD), 10, 1);
    expect(registry.hasUnsyncedEdits("moved")).toBe(false);
  });

  it("shows them again when the canvas is opened again", () => {
    const first = openWithUnansweredEdit("reopened");
    first.release();
    const second = open("reopened");
    expect(second.store).toBe(first.store);
    expect(second.store.getSnapshot().layout.notes.n.text).toBe("mine");
    expect(first.computer.opens).toHaveLength(1);
  });

  it.each([
    [
      "discarded",
      (from: OpenEpicSessionRegistry) => from.drainUnsyncedEdits("lost"),
    ],
    [
      "discarded with the tab",
      (from: OpenEpicSessionRegistry) => from.release("lost", "discard", null),
    ],
    [
      "discarded to move the task",
      (from: OpenEpicSessionRegistry) => from.discardCanvasEdits("lost"),
    ],
    ["ended by sign-out", (from: OpenEpicSessionRegistry) => from.disposeAll()],
  ])("never sends edits that were %s", (_how, lose) => {
    const { store } = openWithUnansweredEdit("lost");
    lose(registry);
    expect(registry.hasUnsyncedEdits("lost")).toBe(false);
    expect(store.getSnapshot().layout.notes.n.text).toBe("old");

    const next = new FakePeer(1, "pool");
    canvasTask.serve(next);
    next.last.snapshot(layout(NOTE, BOARD), 12, 0);
    expect(next.last.edits()).toEqual([]);
  });

  it("stops asking when the next peer no longer lets the person edit", () => {
    openWithUnansweredEdit("viewer").release();
    const next = new FakePeer(1, "pool");
    canvasTask.serve(next);
    next.last.readOnlySnapshot(layout(NOTE, BOARD), 12);
    expect(next.last.edits()).toEqual([]);
    expect(registry.hasUnsyncedEdits("viewer")).toBe(false);
  });

  it("drops them, and stops asking, when the canvas is deleted", () => {
    const { computer, release } = openWithUnansweredEdit("deleted");
    computer.last.status("reconnecting", null, null, null);
    canvasTask.deleteCanvas();
    release();
    expect(registry.hasUnsyncedEdits("deleted")).toBe(false);
    expect(computer.last.closed).toBe(true);
  });

  it("drops them when the canvas is deleted after it was closed", () => {
    const { computer, release } = openWithUnansweredEdit("deleted later");
    computer.last.status("reconnecting", null, null, null);
    release();
    expect(registry.hasUnsyncedEdits("deleted later")).toBe(true);
    canvasTask.deleteCanvas();
    expect(registry.hasUnsyncedEdits("deleted later")).toBe(false);
    expect(computer.last.closed).toBe(true);
  });

  it("keeps them for a canvas the next peer does not know yet", () => {
    const { computer, release } = openWithUnansweredEdit("unknown");
    computer.last.status("reconnecting", null, null, null);
    release();
    const pool = new FakePeer(1, "pool");
    canvasTask.artifacts = {};
    canvasTask.serve(pool);
    canvasTask.changeTask();
    pool.last.recordsUnavailable();
    expect(registry.hasUnsyncedEdits("unknown")).toBe(true);

    canvasTask.artifacts = { canvas: {} };
    canvasTask.changeTask();
    pool.last.snapshot(layout(NOTE, BOARD), 10, 0);
    expect(pool.last.edits()).toMatchObject([{ patch: { text: "mine" } }]);
    pool.last.snapshot(layout(NOTE, BOARD), 11, 1);
    expect(registry.hasUnsyncedEdits("unknown")).toBe(false);
  });
});
