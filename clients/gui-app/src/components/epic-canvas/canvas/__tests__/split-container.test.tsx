import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SplitContainer,
  type SplitPaneComponentProps,
} from "@/components/epic-canvas/canvas/split-container";
import {
  rootPane,
  SPEC_B,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasState } from "@/stores/epics/canvas/types";

const TAB_ID = "tab-split";
const EMPTY_SIZES: EpicCanvasState["sizesByGroupId"] = {};

/** A pane with state of its own, which lasts only while it stays mounted. */
function DraftPane(props: SplitPaneComponentProps) {
  const [draft, setDraft] = useState("");
  return (
    <input
      aria-label={props.pane.id}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
    />
  );
}

/** The tab's tree, read from the store as the task's canvas reads it. */
function StoreSplitContainer() {
  const root = useEpicCanvasStore((s) => s.canvasByTabId[TAB_ID]?.root ?? null);
  const sizesByGroupId = useEpicCanvasStore(
    (s) => s.canvasByTabId[TAB_ID]?.sizesByGroupId ?? EMPTY_SIZES,
  );
  return (
    <SplitContainer
      root={root}
      sizesByGroupId={sizesByGroupId}
      PaneComponent={DraftPane}
      onResizeGroup={() => undefined}
    />
  );
}

function canvas(): EpicCanvasState {
  const state = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  if (state === undefined) throw new Error("expected the tab's canvas");
  return state;
}

/** Draws the tab's only pane and types into it; returns the pane's id. */
function renderLonePaneWithDraft(): string {
  const paneId = rootPane(canvas()).id;
  render(<StoreSplitContainer />);
  fireEvent.change(screen.getByRole("textbox", { name: paneId }), {
    target: { value: "half typed" },
  });
  return paneId;
}

function draftOf(paneId: string): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>("textbox", { name: paneId });
}

function resizeHandle(): HTMLElement | null {
  return screen.queryByRole("slider", { name: "Resize pane" });
}

describe("SplitContainer", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    const store = useEpicCanvasStore.getState();
    store.seedEpic("epic-split", { tabId: TAB_ID, name: "Task" }, []);
    store.ensureEmptyPaneInTab(TAB_ID);
  });

  afterEach(cleanup);

  it.each(["horizontal", "vertical"] as const)(
    "keeps a pane's state through a %s split and the close of the new pane",
    (direction) => {
      const keptPaneId = renderLonePaneWithDraft();
      expect(resizeHandle()).toBeNull();

      act(() => {
        useEpicCanvasStore
          .getState()
          .splitPaneEmptyInTab(TAB_ID, keptPaneId, direction);
      });

      expect(resizeHandle()).not.toBeNull();
      expect(draftOf(keptPaneId).value).toBe("half typed");

      // A split makes the pane it adds the active one.
      const addedPaneId = canvas().activePaneId ?? "";
      act(() => {
        useEpicCanvasStore.getState().closeCanvasPane(TAB_ID, addedPaneId);
      });

      expect(resizeHandle()).toBeNull();
      expect(draftOf(keptPaneId).value).toBe("half typed");
    },
  );

  it("keeps a pane's state when a pane is added on its left", () => {
    const keptPaneId = renderLonePaneWithDraft();

    act(() => {
      useEpicCanvasStore
        .getState()
        .splitPaneWithNode(TAB_ID, keptPaneId, "left", SPEC_B);
    });

    // The kept pane moved from first child to second.
    expect(screen.getAllByRole("textbox")[1]).toBe(draftOf(keptPaneId));
    expect(draftOf(keptPaneId).value).toBe("half typed");
  });
});
