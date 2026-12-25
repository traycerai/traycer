import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import {
  CanvasNodeContext,
  type CanvasNodeActions,
} from "../canvas-node-context";
import { CanvasNoteToolbar } from "../canvas-note-toolbar";

// The toolbar floats over its node in the flow, which these tests do without.
vi.mock("@xyflow/react", () => ({
  NodeToolbar: (props: { readonly children: ReactNode }) => props.children,
  Position: { Top: "top" },
}));

const NOTE_ID = "note-7";

type UpdateNote = (id: string, patch: CanvasNote) => void;

function mountToolbar(note: CanvasNote): Mock<UpdateNote> {
  const updateNote = vi.fn<UpdateNote>();
  const actions: CanvasNodeActions = {
    viewOnly: false,
    selectionEnabled: true,
    panMode: false,
    onAddError: () => undefined,
    sourceForBoard: () => null,
    frameEvents: null,
    renameBoard: () => undefined,
    startPlay: () => undefined,
    stopPlay: () => undefined,
    playingBoard: null,
    commentMode: false,
    fullscreenPath: null,
    navigation: {},
    resize: () => undefined,
    setNoteText: () => undefined,
    removeNote: () => undefined,
    updateNote,
    editingNote: null,
    setEditingNote: () => undefined,
    growNoteHeight: () => undefined,
    fitBoardHeight: () => undefined,
    fullscreen: () => undefined,
    textHistory: {
      recordText: () => undefined,
      settleText: () => undefined,
    },
  };
  render(
    <CanvasNodeContext.Provider value={actions}>
      <CanvasNoteToolbar id={NOTE_ID} note={note} visible />
    </CanvasNodeContext.Provider>,
  );
  return updateNote;
}

const SIZE_BUTTONS = [
  "Small text",
  "Medium text",
  "Large text",
  "Extra large text",
] as const;
const INK_SWATCHES = ["Default", "Grey", "Red", "Blue", "Green", "Purple"];
const NOTE_SWATCHES = ["Default", "Yellow", "Pink", "Blue", "Green", "Purple"];

afterEach(cleanup);

describe("CanvasNoteToolbar controls", () => {
  const noteBar = { bar: "Note formatting", sizes: SIZE_BUTTONS };
  const drawingBar = {
    bar: "Drawing formatting",
    sizes: [],
    colourGroup: "Drawing colour",
    swatches: INK_SWATCHES,
  };

  it.each([
    {
      ...noteBar,
      type: "sticky",
      colourGroup: "Note colour",
      swatches: NOTE_SWATCHES,
    },
    {
      ...noteBar,
      type: "title",
      colourGroup: "Text colour",
      swatches: INK_SWATCHES,
    },
    { ...drawingBar, type: "rect" },
    { ...drawingBar, type: "oval" },
    { ...drawingBar, type: "line" },
    { ...drawingBar, type: "arrow" },
    { ...drawingBar, type: "pen" },
  ] as const)(
    "$type gets the $bar bar",
    ({ type, bar, sizes, colourGroup, swatches }) => {
      mountToolbar({ type });
      const toolbar = screen.getByRole("toolbar", { name: bar });

      expect(
        within(toolbar)
          .getAllByRole("button")
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual([
        ...sizes,
        ...swatches.map((swatch) => `${colourGroup}: ${swatch}`),
      ]);
      expect(
        within(toolbar).getByRole("group", { name: colourGroup }),
      ).toBeTruthy();
    },
  );
});

describe("CanvasNoteToolbar text size", () => {
  it.each([
    ["sticky", [14, 18, 24, 32]],
    ["title", [20, 30, 40, 56]],
  ] as const)("maps S, M, L and XL to the %s point sizes", (type, sizes) => {
    const updateNote = mountToolbar({ type, text: "Hi" });
    SIZE_BUTTONS.forEach((name, index) => {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(updateNote).toHaveBeenLastCalledWith(NOTE_ID, {
        size: sizes[index],
      });
    });
    expect(updateNote).toHaveBeenCalledTimes(SIZE_BUTTONS.length);
  });

  it("shows no toolbar for an image", () => {
    mountToolbar({ type: "image" });
    expect(screen.queryByRole("toolbar")).toBeNull();
  });
});

describe("CanvasNoteToolbar colour", () => {
  // The same swatch fills a sticky and colours a title's text. Default resets
  // to the surface's own colour: the card for a sticky, else the foreground.
  it.each([
    ["sticky", "Note colour", "var(--card)"],
    ["title", "Text colour", "var(--foreground)"],
    ["rect", "Drawing colour", "var(--foreground)"],
  ] as const)(
    "labels a %s's swatches %s and writes only the colour",
    (type, role, defaultColor) => {
      const updateNote = mountToolbar({ type });
      fireEvent.click(screen.getByRole("button", { name: `${role}: Blue` }));
      fireEvent.click(screen.getByRole("button", { name: /Default$/ }));
      expect(updateNote).toHaveBeenCalledTimes(2);
      const [blue, reset] = updateNote.mock.calls;
      expect(blue[0]).toBe(NOTE_ID);
      expect(Object.keys(blue[1])).toEqual(["color"]);
      expect(blue[1].color).not.toBe(defaultColor);
      expect(reset).toEqual([NOTE_ID, { color: defaultColor }]);
    },
  );

  // `type` is optional on a note, and one without it is a Note.
  it("shows Default pressed for a note with no type and no colour", () => {
    mountToolbar({ text: "Hi" });

    const fill = screen.getByRole("button", { name: "Note colour: Default" });

    expect(fill.getAttribute("aria-pressed")).toBe("true");
  });

  // Whether a press changes anything is for the editor, which has the item as
  // it is by then; this bar may be a render behind.
  it("passes on a press of the swatch it shows as pressed", () => {
    const updateNote = mountToolbar({ type: "line", color: "#e45454" });
    const pressed = screen.getByRole("button", { name: "Drawing colour: Red" });
    expect(pressed.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(pressed);

    expect(updateNote).toHaveBeenCalledExactlyOnceWith(NOTE_ID, {
      color: "#e45454",
    });
  });
});
