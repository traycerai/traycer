import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

afterEach(cleanup);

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

  it.each(["rect", "oval", "line", "arrow", "pen", "image"] as const)(
    "shows no toolbar for a %s",
    (type) => {
      mountToolbar({ type });
      expect(screen.queryByRole("toolbar")).toBeNull();
    },
  );
});

describe("CanvasNoteToolbar colour", () => {
  // The same swatch fills a sticky and colours a title's text. Default resets
  // to the surface's own colour: the card for a sticky, else the foreground.
  it.each([
    ["sticky", "Note colour", "var(--card)"],
    ["title", "Text colour", "var(--foreground)"],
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
});
