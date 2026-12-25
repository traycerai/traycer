import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCanvasPageOpener } from "@/lib/canvas-page";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import {
  ARTIFACT_ID,
  storeFromFixture,
  type FixtureCanvasStore,
} from "./canvas-fixtures";

function emptyCanvas(): FixtureCanvasStore {
  return storeFromFixture({
    pages: [{ id: "page-1", name: "Flow" }],
    boards: {},
    notes: {},
    order: [],
  });
}

function editor(store: FixtureCanvasStore) {
  return (
    <TooltipProvider>
      <CanvasArtifactEditor
        artifactId={ARTIFACT_ID}
        store={store}
        user={{ name: "Ada", color: "#112233" }}
        sourceForBoard={() => null}
        boardFiles={null}
        frameEvents={null}
        liveSlotBudget={0}
        boardByteLengths={null}
      />
    </TooltipProvider>
  );
}

/**
 * The real editor with its canvas drawn in a canvas page: what is done to the
 * canvas happens in the page, and the editor's own handlers, in the app's
 * page, decide on it.
 */
function mountEditor(store: FixtureCanvasStore) {
  const host = document.createElement("iframe");
  document.documentElement.append(host);
  const view = host.contentDocument?.defaultView;
  if (view === null || view === undefined) throw new Error("no page window");
  setCanvasPageOpener(() => ({
    document: view.document,
    postToFrame: () => undefined,
    setTouchAreas: () => undefined,
    setSharpness: () => undefined,
    close: () => undefined,
  }));
  render(editor(store));
  const pane = view.document.querySelector(".react-flow__pane");
  if (pane === null) throw new Error("no canvas pane in the page");
  return { view, pane };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.runAllTimers();
  setCanvasPageOpener(null);
  document.documentElement.querySelector(":scope > iframe")?.remove();
  vi.useRealTimers();
});

describe("<CanvasArtifactEditor /> wheeled in a canvas page", () => {
  it.each([
    { where: "on plain canvas", optsOut: false, ctrlKey: false, takes: true },
    {
      where: "inside a box that keeps its wheel",
      optsOut: true,
      ctrlKey: false,
      takes: false,
    },
    {
      where: "as a pinch inside a box that keeps its wheel",
      optsOut: true,
      ctrlKey: true,
      takes: true,
    },
  ])("takes a wheel $where: $takes", ({ optsOut, ctrlKey, takes }) => {
    const { view, pane } = mountEditor(emptyCanvas());
    const target = view.document.createElement("div");
    const wrapper = view.document.createElement("div");
    if (optsOut) wrapper.className = "canvas-nowheel";
    wrapper.append(target);
    pane.append(wrapper);
    // The wheel the editor is handed in the app's page.
    let handed: WheelEvent | null = null;
    const heard = (event: WheelEvent): void => {
      handed = event;
    };
    window.addEventListener("wheel", heard, true);

    target.dispatchEvent(
      new view.WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: 40,
        ctrlKey,
      }),
    );
    window.removeEventListener("wheel", heard, true);

    expect(handed).toMatchObject({ defaultPrevented: takes });
  });
});

/** The editor's container, which takes the keyboard for the canvas. */
function surface(): HTMLElement {
  return screen.getByRole("application", { name: "Canvas" });
}

/** Shows the box around `pane`, as the layer does once it is measured: a hidden box takes no focus. */
function showBox(pane: Element): HTMLElement {
  const box = pane.closest<HTMLElement>("[tabindex='-1']");
  if (box === null) throw new Error("no box around the canvas pane");
  box.style.display = "block";
  return box;
}

function press(target: Element, view: Window & typeof globalThis): void {
  act(() => {
    target.dispatchEvent(
      new view.PointerEvent("pointerdown", { bubbles: true, button: 0 }),
    );
  });
}

describe("<CanvasArtifactEditor /> pressed", () => {
  // The page lets go of what it held to the box pressed in, whose keys reach
  // the editor's listeners; focusing the page's window alone would leave them
  // on a board's frame.
  it("takes the focus and leaves the canvas page's on the box pressed in, for a press on its canvas", () => {
    const { view, pane } = mountEditor(emptyCanvas());
    const box = showBox(pane);
    const held = view.document.createElement("button");
    pane.append(held);
    held.focus();
    expect(view.document.activeElement).toBe(held);

    press(pane, view);

    // The app's own focus then names the frame hosting the page in jsdom, so
    // it is the page's focus that shows where the keyboard went.
    expect(view.document.activeElement).toBe(box);
  });

  it("takes the focus alone where the canvas is in the app's page", () => {
    render(editor(emptyCanvas()));
    const pane = document.querySelector(".react-flow__pane");
    if (pane === null) throw new Error("no canvas pane");
    const focused = vi
      .spyOn(window, "focus")
      .mockImplementation(() => undefined);

    press(pane, window);

    expect(document.activeElement).toBe(surface());
    expect(focused).not.toHaveBeenCalled();
    focused.mockRestore();
  });

  it("leaves the page's focus on that box too, for a note there left with Escape", () => {
    const store = emptyCanvas();
    store.addNote("note-1", { type: "sticky", x: 0, y: 0, text: "one" });
    const { view, pane } = mountEditor(store);
    const box = showBox(pane);
    const page = within(view.document.body);
    fireEvent.doubleClick(page.getByText("one"));
    const field = page.getByLabelText("Sticky note text");
    fireEvent.change(field, { target: { value: "two" } });

    fireEvent.keyDown(field, { code: "Escape" });
    expect(store.getSnapshot().layout.notes["note-1"].text).toBe("two");
    expect(view.document.activeElement).toBe(box);
  });
});
