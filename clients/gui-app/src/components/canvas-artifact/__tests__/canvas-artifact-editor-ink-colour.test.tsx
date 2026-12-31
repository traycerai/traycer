import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import {
  ARTIFACT_ID,
  storeFromFixture,
  type FixtureCanvasStore,
} from "./canvas-fixtures";

// The real React Flow runs, so a note's bar is in the page only while the note
// is selected, as in the app.

const RED = "#e45454";
const TOOL_KEYS = {
  sticky: "KeyN",
  title: "KeyT",
  rect: "KeyR",
  oval: "KeyO",
  line: "KeyL",
  arrow: "KeyA",
  pen: "KeyP",
} as const;
type DrawingTool = keyof typeof TOOL_KEYS;
const FROM = { button: 0, pointerId: 1, clientX: 10, clientY: 10 };
const TO = { pointerId: 1, clientX: 110, clientY: 90 };

/** The editor on a canvas holding one mark, one Note and one Text. */
function mountEditor(): FixtureCanvasStore {
  const store = storeFromFixture({
    pages: [{ id: "page-1", name: "Flow" }],
    boards: {},
    notes: {},
    order: [],
  });
  store.addNote("mark", { type: "rect" });
  store.addNote("note", { type: "sticky", text: "start here" });
  store.addNote("label", { type: "title", text: "Total" });
  render(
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
    </TooltipProvider>,
  );
  return store;
}

/** Selects a note, so its bar shows. */
function select(id: string): Element {
  const node = document.querySelector(
    `.react-flow__node[data-id="note:${id}"]`,
  );
  if (node === null) throw new Error(`no note ${id} on the canvas`);
  fireEvent.click(node);
  return node;
}

/** Selects a note and presses one of its bar's swatches. */
function pickColour(id: string, swatch: string): void {
  select(id);
  fireEvent.click(screen.getByRole("button", { name: swatch }));
}

function pressCanvasKey(code: string): void {
  fireEvent.keyDown(screen.getByRole("application", { name: "Canvas" }), {
    code,
  });
}

/** Takes a tool up and drags with it, without letting go. */
function startStroke(tool: DrawingTool): HTMLElement {
  pressCanvasKey(TOOL_KEYS[tool]);
  const layer = screen.getByLabelText(`Draw ${tool}`);
  fireEvent.pointerDown(layer, FROM);
  fireEvent.pointerMove(layer, TO);
  return layer;
}

/** Draws with a tool and returns what that added to the canvas. */
function draw(store: FixtureCanvasStore, tool: DrawingTool): CanvasNote {
  const before = new Set(Object.keys(store.getSnapshot().layout.notes));
  fireEvent.pointerUp(startStroke(tool), TO);
  const added = Object.entries(store.getSnapshot().layout.notes).filter(
    ([id]) => !before.has(id),
  );
  if (added.length !== 1) throw new Error(`the ${tool} drew no one item`);
  return added[0][1];
}

function colourOf(
  store: FixtureCanvasStore,
  id: "mark" | "note" | "label",
): string | undefined {
  return store.getSnapshot().layout.notes[id].color;
}

afterEach(cleanup);

describe("the colour a new drawing starts in", () => {
  it("is the one last given to a drawing, whichever tool draws it", () => {
    const store = mountEditor();

    pickColour("mark", "Drawing colour: Red");

    expect(colourOf(store, "mark")).toBe(RED);
    const drawn = (["rect", "oval", "line", "arrow", "pen"] as const).map(
      (tool) => draw(store, tool),
    );
    expect(drawn.map((note) => [note.type, note.color])).toEqual([
      ["rect", RED],
      ["oval", RED],
      ["line", RED],
      ["arrow", RED],
      ["pen", RED],
    ]);
  });

  it("is not given to a new Note or Text", () => {
    const store = mountEditor();
    pickColour("mark", "Drawing colour: Red");

    expect(draw(store, "sticky").color).toBeUndefined();
    expect(draw(store, "title").color).toBeUndefined();
  });

  it("does not come from a recoloured Note or Text", () => {
    const store = mountEditor();

    pickColour("note", "Note colour: Yellow");
    pickColour("label", "Text colour: Blue");

    expect([colourOf(store, "note"), colourOf(store, "label")]).toEqual([
      "#fff3a3",
      "#5086e8",
    ]);
    expect(draw(store, "rect").color).toBeUndefined();
  });

  it("is the foreground again once Default is picked", () => {
    const store = mountEditor();
    pickColour("mark", "Drawing colour: Red");

    pickColour("mark", "Drawing colour: Default");

    expect(draw(store, "rect").color).toBe("var(--foreground)");
  });

  it("is not taken from a press on a mark that is already gone", () => {
    const store = mountEditor();
    select("mark");
    const red = screen.getByRole("button", { name: "Drawing colour: Red" });
    // The mark is removed as the press arrives: this listener runs ahead of
    // the bar's own, with the bar not yet drawn again.
    red.addEventListener("click", () => store.removeNotes(["mark"]));

    fireEvent.click(red);

    expect(store.getSnapshot().layout.notes).not.toHaveProperty("mark");
    expect(draw(store, "rect").color).toBeUndefined();
  });
});

describe("a press on a swatch of a mark's bar", () => {
  /** What the canvas has sent to be saved: each edit is a step for Undo. */
  function editsSent(store: FixtureCanvasStore): number {
    return store.peer.last.edits().length;
  }

  it("writes nothing for the colour the mark already shows", () => {
    const store = mountEditor();
    const seeded = editsSent(store);

    // With no colour of its own, it shows Default.
    pickColour("mark", "Drawing colour: Default");
    expect(editsSent(store)).toBe(seeded);

    pickColour("mark", "Drawing colour: Red");
    expect(editsSent(store)).toBe(seeded + 1);

    pickColour("mark", "Drawing colour: Red");
    expect(editsSent(store)).toBe(seeded + 1);
  });

  it("goes by the mark's colour at the press, not the one its bar shows", () => {
    const store = mountEditor();
    pickColour("mark", "Drawing colour: Red");
    const red = screen.getByRole("button", { name: "Drawing colour: Red" });
    const before = editsSent(store);
    // The mark turns blue as the press arrives: this listener runs ahead of
    // the bar's own, with the bar still showing red.
    red.addEventListener("click", () =>
      store.updateNote("mark", { color: "#5086e8" }, false),
    );

    fireEvent.click(red);

    // The blue, then the press's red over it.
    expect(editsSent(store)).toBe(before + 2);
    expect(colourOf(store, "mark")).toBe(RED);
  });
});

describe("the bar of a selected drawing", () => {
  it("is down while a drawing tool is armed, whose layer lies over it", () => {
    mountEditor();
    const node = select("mark");
    const bar = (): HTMLElement | null =>
      screen.queryByRole("toolbar", { name: "Drawing formatting" });
    expect(bar()).not.toBeNull();

    pressCanvasKey(TOOL_KEYS.rect);
    expect(node.classList).toContain("selected");
    expect(bar()).toBeNull();

    pressCanvasKey("KeyV");
    expect(bar()).not.toBeNull();
  });
});

describe("the preview of a drawing still being dragged", () => {
  it.each([
    { what: "a line in red", tool: "line", shape: "line", stroke: RED },
    { what: "an arrow in red", tool: "arrow", shape: "line", stroke: RED },
    {
      what: "a pen stroke in red",
      tool: "pen",
      shape: "polyline",
      stroke: RED,
    },
    // The box only marks out the area, so it keeps its own colour.
    {
      what: "a rectangle's box as before",
      tool: "rect",
      shape: "rect",
      stroke: "var(--primary)",
    },
  ] as const)("shows $what", ({ tool, shape, stroke }) => {
    mountEditor();
    pickColour("mark", "Drawing colour: Red");

    const preview = startStroke(tool).querySelector(shape);

    expect(preview?.getAttribute("stroke")).toBe(stroke);
  });

  it("shows a line in the foreground before any colour is picked", () => {
    mountEditor();

    const preview = startStroke("line").querySelector("line");

    expect(preview?.getAttribute("stroke")).toBe("var(--foreground)");
  });
});
