import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import { openCanvasRecordsSession } from "../canvas-records-sessions";
import type { RecordsCanvasLayoutStore } from "../records-canvas-layout-store";
import { BOARD, FakePeer, layout, NOTE } from "./canvas-peer-test-support";
import { canvasTask } from "./canvas-task-test-support";

vi.mock(
  "@/lib/registries/epic-session-registry",
  async () => (await import("./canvas-task-test-support")).canvasTaskRegistry,
);

describe("releasing a canvas edited on a computer that is offline", () => {
  let registry: OpenEpicSessionRegistry;
  let computer: FakePeer;
  let canvas: {
    readonly store: RecordsCanvasLayoutStore;
    readonly release: () => void;
  };
  beforeEach(() => {
    registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    canvasTask.reset();
    canvasTask.registry = registry;
    computer = new FakePeer(1, "computer");
    canvasTask.serve(computer);
    canvas = openCanvasRecordsSession("task", "canvas");
    computer.last.snapshot(layout(NOTE, BOARD), 10, 0);
    canvas.store.setNoteText("n", "mine");
  });
  afterEach(() => {
    canvas.release();
    // Ends the session the unanswered edit would otherwise keep.
    canvasTask.reset();
    registry.disposeAll();
  });

  const save = () => {
    const saved = { n: { ...NOTE.n, text: "mine" } };
    computer.last.savedSnapshot(layout(saved, BOARD), 10, 1);
  };

  it("has nothing left to lose once the computer has saved the edit", () => {
    save();
    canvas.release();

    expect(registry.hasUnsyncedEdits("task")).toBe(false);
  });

  it("keeps an unsaved edit through release and reopen, until it is saved", () => {
    const { store } = canvas;
    canvas.release();
    expect(registry.hasUnsyncedEdits("task")).toBe(true);

    canvas = openCanvasRecordsSession("task", "canvas");
    expect(canvas.store).toBe(store);
    expect(canvas.store.getLatestLayout().notes.n.text).toBe("mine");
    expect(canvas.store.hasUnsavedEdits()).toBe(true);

    save();
    expect(registry.hasUnsyncedEdits("task")).toBe(false);
  });
});
