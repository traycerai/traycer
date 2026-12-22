import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUnsyncedCloseDialog } from "@/components/layout/dialogs/use-unsynced-close-dialog";
import { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import type { HeaderTab } from "@/stores/tabs/types";
import { openCanvasRecordsSession } from "../canvas-records-sessions";
import type { RecordsCanvasLayoutStore } from "../records-canvas-layout-store";
import { BOARD, FakePeer, layout, NOTE } from "./canvas-peer-test-support";
import { canvasTask } from "./canvas-task-test-support";

vi.mock(
  "@/lib/registries/epic-session-registry",
  async () => (await import("./canvas-task-test-support")).canvasTaskRegistry,
);

const TAB: HeaderTab = {
  kind: "epic",
  id: "tab",
  epicId: "task",
  hostId: "computer",
  name: "Task",
  route: "/epics/task/tab",
  icon: null,
  canClose: true,
  canDuplicate: true,
  canOpenInNewWindow: true,
  appearance: null,
};

function CloseButton({ onClose }: { readonly onClose: () => void }) {
  const { promptOrConfirm, dialog } = useUnsyncedCloseDialog();
  return (
    <>
      {dialog}
      <button
        type="button"
        onClick={() => {
          if (!promptOrConfirm(TAB, onClose)) onClose();
        }}
      >
        Close tab
      </button>
    </>
  );
}

describe("closing the tab of a canvas edited on a computer that is offline", () => {
  let registry: OpenEpicSessionRegistry;
  let computer: FakePeer;
  let canvas: {
    readonly store: RecordsCanvasLayoutStore;
    readonly release: () => void;
  };
  const onClose = vi.fn();
  beforeEach(() => {
    onClose.mockClear();
    registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    canvasTask.reset();
    canvasTask.registry = registry;
    computer = new FakePeer(1, "computer");
    canvasTask.serve(computer);
    canvas = openCanvasRecordsSession("task", "canvas");
    computer.last.snapshot(layout(NOTE, BOARD), 10, 0);
    canvas.store.setNoteText("n", "mine");
    render(<CloseButton onClose={onClose} />);
  });
  afterEach(() => {
    cleanup();
    registry.disposeAll();
    canvas.release();
  });

  const pressClose = () => fireEvent.click(screen.getByText("Close tab"));
  const question = () => screen.queryByTestId("epic-tab-unsynced-dialog");
  const save = () => {
    const saved = { n: { ...NOTE.n, text: "mine" } };
    computer.last.savedSnapshot(layout(saved, BOARD), 10, 1);
  };

  it("asks nothing once the computer has saved the edit", () => {
    save();
    pressClose();
    expect(question()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("asks while the computer has not saved the edit, and stops when it has", () => {
    pressClose();
    expect(question()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    act(save);
    expect(question()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});
