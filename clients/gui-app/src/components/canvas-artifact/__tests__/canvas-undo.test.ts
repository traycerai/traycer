import { describe, expect, it } from "vitest";
import { canvasSubscribeClientFrameSchemaV11 } from "@traycer/protocol/host/epic/canvas-subscribe";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import { applyCanvasEdit, type CanvasEditFrame } from "../canvas-edit";
import type { CanvasRetypeChange } from "../canvas-inline-text-edit";
import type { RecordsCanvasLayoutStore } from "../records-canvas-layout-store";
import {
  BOARD,
  FakePeer,
  layout,
  NOTE,
  NOTE_AND_BOARD,
  openOn,
  type SentFrame,
} from "./canvas-peer-test-support";
import { canvasElement, textSelection } from "./canvas-edit-test-support";

type Store = RecordsCanvasLayoutStore;

/** A canvas with a page that has the board and a note on it. */
const START: CanvasLayoutSnapshot = {
  ...layout(
    { n: { ...NOTE.n, page: "p", color: "#ffee00" } },
    { "a.html": { ...BOARD["a.html"], page: "p" } },
  ),
  pages: [
    { id: "p", name: "First", pos: "C" },
    { id: "q", name: "Second", pos: "V" },
  ],
};

/** A computer that saves edits in the order they arrive, as the writer does. */
class Computer {
  private readonly records = new Set(["n", "p", "q"]);
  constructor(public canvas: CanvasLayoutSnapshot) {}

  save(frames: readonly SentFrame[]): void {
    for (const sent of frames) {
      const frame = canvasSubscribeClientFrameSchemaV11.parse(sent);
      expect(frame).toEqual(sent);
      if (frame.kind === "addNote" || frame.kind === "addPage") {
        const id = frame.kind === "addNote" ? frame.noteId : frame.pageId;
        const recordId = frame.recordId ?? id;
        // A record is created once, whether it is live or deleted by now.
        if (this.records.has(recordId)) continue;
        const after = applyCanvasEdit(this.canvas, frame);
        if (after !== this.canvas) this.records.add(recordId);
        this.canvas = after;
      } else {
        this.canvas = applyCanvasEdit(this.canvas, frame as CanvasEditFrame);
      }
    }
  }
}

function open(start: CanvasLayoutSnapshot): { store: Store; peer: FakePeer } {
  const peer = new FakePeer(1, "computer");
  const store = openOn(peer, NOTE_AND_BOARD);
  peer.last.snapshot(start, 10, 0);
  return { store, peer };
}

/** Positions of pages are the peer's to choose. */
function content(canvas: CanvasLayoutSnapshot): unknown {
  return {
    boards: canvas.boards,
    notes: canvas.notes,
    pages: canvas.pages.map(({ id, name }) => ({ id, name })),
  };
}

const removeNote = (store: Store): void => store.removeNotes(["n"]);
const undo = (store: Store): void => store.undo();
const redo = (store: Store): void => store.redo();
const text = (value: string) => (store: Store) => store.setNoteText("n", value);
const move = (store: Store): void =>
  store.moveItems(
    [{ boardPath: "a.html", x: 5, y: 6 }],
    [{ noteId: "n", x: 7, y: 8 }],
  );
const resize = (store: Store): void => {
  store.resizeBoard("a.html", { x: 1, y: 2, w: 300, h: 400 }, false);
};
const rename = (store: Store): void => store.renameBoard("a.html", "Home");
const addNote = (store: Store): void =>
  store.addNote("m", { type: "sticky", x: 3, y: 3, text: "", page: "p" });

describe("undo and redo", () => {
  it.each<[string, (store: Store) => void]>([
    ["text", text("new")],
    ["a move of several items", move],
    ["a resize", resize],
    ["the first title of a board", rename],
    [
      "a changed and a new field of a note",
      (store) => store.updateNote("n", { color: "#00ff00", size: 20 }, false),
    ],
    [
      "a line's end",
      (store) =>
        store.moveItems([], [{ noteId: "n", x: 1, y: 1, x2: 9, y2: 9 }]),
    ],
    ["an automatic fit", (store) => store.updateNote("n", { h: 40 }, true)],
    ["a new note", addNote],
    ["a deleted note", removeNote],
    ["a new page", (store) => store.addPage("r", "Third")],
    ["a page's name", (store) => store.renamePage("p", "Renamed")],
    ["a deleted page and what was on it", (store) => store.removePage("p")],
  ])("puts back %s, and makes it again", (_name, edit) => {
    const { store, peer } = open(START);
    const server = new Computer(START);
    expect(store.getSnapshot().canUndo).toBe(false);
    edit(store);
    const edited = content(store.getSnapshot().layout);
    expect(edited).not.toEqual(content(START));
    store.undo();
    expect(content(store.getSnapshot().layout)).toEqual(content(START));
    expect(store.getSnapshot()).toMatchObject({
      canUndo: false,
      canRedo: true,
    });
    const undone = peer.last.edits();
    server.save(undone);
    expect(content(server.canvas)).toEqual(content(START));
    store.redo();
    expect(content(store.getSnapshot().layout)).toEqual(edited);
    server.save(peer.last.edits().slice(undone.length));
    expect(content(server.canvas)).toEqual(edited);
  });

  it("restores a page in its old place", () => {
    const { store } = open(START);
    store.removePage("p");
    store.undo();
    expect(store.getSnapshot().layout.pages.map((page) => page.id)).toEqual([
      "p",
      "q",
    ]);
  });

  it("moves several items back in one edit", () => {
    const { store, peer } = open(START);
    move(store);
    store.undo();
    expect(peer.last.edits().map((frame) => frame.kind)).toEqual([
      "moveItems",
      "moveItems",
    ]);
  });

  it("leaves a field alone that someone else changed since", () => {
    const { store, peer } = open(START);
    store.updateNote("n", { text: "mine", color: "#00ff00" }, false);
    peer.last.snapshot(
      {
        ...START,
        notes: { n: { ...START.notes.n, text: "theirs", color: "#00ff00" } },
      },
      11,
      1,
    );
    store.undo();
    expect(store.getSnapshot().layout.notes.n).toMatchObject({
      text: "theirs",
      color: "#ffee00",
    });
  });

  it("takes the step before one that has nothing left to undo", () => {
    const { store, peer } = open(START);
    rename(store);
    text("mine")(store);
    const canvas = store.getSnapshot().layout;
    peer.last.snapshot(
      { ...canvas, notes: { n: { ...canvas.notes.n, text: "theirs" } } },
      11,
      2,
    );
    store.undo();
    expect(store.getSnapshot().layout.boards["a.html"].title).toBeUndefined();
    expect(store.getSnapshot()).toMatchObject({
      canUndo: false,
      canRedo: true,
    });
  });

  it("deletes a note it added, also when someone edited it since", () => {
    const { store, peer } = open(START);
    addNote(store);
    const canvas = store.getSnapshot().layout;
    peer.last.snapshot(
      { ...canvas, notes: { ...canvas.notes, m: { type: "sticky", x: 3 } } },
      11,
      1,
    );
    store.undo();
    expect(store.getSnapshot().layout.notes).not.toHaveProperty("m");
  });

  it("does not take an item off a page someone moved it to since", () => {
    const { store, peer } = open(START);
    store.removePage("p");
    const canvas = store.getSnapshot().layout;
    const theirs = { ...canvas.boards["a.html"], page: "q" };
    peer.last.snapshot({ ...canvas, boards: { "a.html": theirs } }, 11, 1);
    store.undo();
    const { boards, notes } = store.getSnapshot().layout;
    expect(boards["a.html"].page).toBe("q");
    expect(notes.n.page).toBe("p");
  });

  it("keeps the history over a drop and a change of peer, not a closed view", () => {
    const { store } = open(START);
    const other = new FakePeer(1, "other");
    text("new")(store);
    store.setPeer(null);
    store.undo();
    expect(store.getSnapshot().layout.notes.n.text).toBe("old");
    store.setPeer(other);
    other.last.snapshot(START, 11, 0);
    store.redo();
    expect(store.getSnapshot().layout.notes.n.text).toBe("new");
    store.leave();
    store.undo();
    expect(store.getSnapshot().layout.notes.n.text).toBe("new");
  });

  it("ends redo with a new edit", () => {
    const { store } = open(START);
    text("one")(store);
    store.undo();
    rename(store);
    expect(store.getSnapshot().canRedo).toBe(false);
  });
});

/** A board's text retyped, as it is sent before the element has an id. */
const RETYPE: CanvasRetypeChange = {
  selection: { ...textSelection(null, { tid: null }), boardPath: "a.html" },
  edit: {
    kind: "set-text-node",
    index: 0,
    text: "Uno",
    expectedText: "One",
  },
};

/** `RETYPE` aimed at the id its element got when it was saved. */
const SAVED_RETYPE: CanvasRetypeChange = {
  ...RETYPE,
  selection: { ...RETYPE.selection, element: canvasElement({ tid: "saved" }) },
};
const UNDONE_RETYPE: CanvasRetypeChange = {
  ...SAVED_RETYPE,
  edit: {
    kind: "set-text-node",
    index: 0,
    text: "One",
    expectedText: "Uno",
  },
};

function openWithTexts(): {
  store: Store;
  peer: FakePeer;
  texts: CanvasRetypeChange[];
} {
  const opened = open(START);
  const texts: CanvasRetypeChange[] = [];
  opened.store.sendTextsWith((change) => texts.push(change));
  return { ...opened, texts };
}

describe("undo and redo of a retyped text", () => {
  it("takes it in turn with the canvas's own edits", () => {
    const { store, peer, texts } = openWithTexts();
    store.recordText(RETYPE);
    store.settleText(RETYPE, "saved");
    move(store);

    store.undo();
    expect(peer.last.edits()).toHaveLength(2);
    expect(content(store.getSnapshot().layout)).toEqual(content(START));
    expect(texts).toEqual([]);
    store.undo();
    expect(texts).toEqual([UNDONE_RETYPE]);
    expect(peer.last.edits()).toHaveLength(2);

    store.redo();
    expect(texts).toEqual([UNDONE_RETYPE, SAVED_RETYPE]);
    expect(peer.last.edits()).toHaveLength(2);
    store.redo();
    expect(texts).toHaveLength(2);
    expect(peer.last.edits()).toHaveLength(3);
  });

  it("keeps its place when it is answered after a later edit", () => {
    const { store, texts } = openWithTexts();
    store.recordText(RETYPE);
    move(store);
    store.settleText(RETYPE, "saved");

    store.undo();
    expect(content(store.getSnapshot().layout)).toEqual(content(START));
    expect(texts).toEqual([]);
    store.undo();
    expect(texts).toEqual([UNDONE_RETYPE]);
  });

  it("leaves nothing to undo when it is not saved", () => {
    const { store } = openWithTexts();
    store.recordText(RETYPE);
    expect(store.getSnapshot().canUndo).toBe(true);

    store.settleText(RETYPE, null);

    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it.each<[string, readonly ((store: Store) => void)[]]>([
    ["undo", [undo]],
    ["redo", [undo, redo]],
  ])("tries the same %s again after it could not be sent", (_name, steps) => {
    const { store, texts } = openWithTexts();
    store.recordText(RETYPE);
    store.settleText(RETYPE, "saved");
    for (const step of steps) step(store);
    const unsent = texts.at(-1);
    if (unsent === undefined) throw new Error("no text was sent");

    store.putBackText(unsent);
    steps.at(-1)?.(store);

    expect(texts).toHaveLength(steps.length + 1);
    expect(texts.at(-1)).toEqual(unsent);
  });

  it("tries an unsent undo again after a later edit has ended redo", () => {
    const { store, texts } = openWithTexts();
    store.recordText(RETYPE);
    store.settleText(RETYPE, "saved");
    store.undo();
    move(store);

    store.putBackText(texts[0]);
    store.undo();

    expect(texts).toEqual([UNDONE_RETYPE, UNDONE_RETYPE]);
  });

  it("gives way to the step before it once its board is gone", () => {
    const { store, peer, texts } = openWithTexts();
    store.moveItems([], [{ noteId: "n", x: 7, y: 8 }]);
    store.recordText(RETYPE);
    store.settleText(RETYPE, "saved");
    peer.last.snapshot({ ...store.getSnapshot().layout, boards: {} }, 11, 1);

    store.undo();

    expect(store.getSnapshot().layout.notes.n).toMatchObject({ x: 0, y: 0 });
    expect(texts).toEqual([]);
  });

  it("ends redo", () => {
    const { store } = openWithTexts();
    move(store);
    store.undo();

    store.recordText(RETYPE);

    expect(store.getSnapshot().canRedo).toBe(false);
  });
});

describe("a connection lost with edits unanswered", () => {
  // Whatever part of them the computer had saved, it ends up where the person
  // left the canvas.
  it.each<[string, readonly ((store: Store) => void)[]]>([
    ["text and its undo", [text("one"), text("two"), undo]],
    ["text, undo and redo", [text("one"), undo, redo]],
    ["a move and its undo", [move, undo]],
    ["a move, a resize and both undone", [move, resize, undo, undo]],
    ["a resize, a move and one undone", [resize, move, undo]],
    ["a first title and its undo", [rename, undo]],
    ["a deleted note", [removeNote]],
    ["a deleted note and its undo", [removeNote, undo]],
    ["a deleted note, undo and redo", [removeNote, undo, redo]],
    ["a deleted note, undone twice", [removeNote, undo, redo, undo]],
    [
      "text on a note that is deleted and restored",
      [text("one"), move, removeNote, undo],
    ],
    [
      "a new note with text",
      [addNote, (store) => store.setNoteText("m", "hello")],
    ],
    [
      "a new note, all undone",
      [addNote, (store) => store.setNoteText("m", "hello"), undo, undo],
    ],
    [
      "a new note, undone and redone",
      [
        addNote,
        (store) => store.setNoteText("m", "hello"),
        undo,
        undo,
        redo,
        redo,
      ],
    ],
    ["a deleted page", [(store) => store.removePage("p")]],
    ["a deleted page and its undo", [(store) => store.removePage("p"), undo]],
    [
      "a renamed page, deleted and restored",
      [
        (store) => store.renamePage("p", "Renamed"),
        (store) => store.removePage("p"),
        undo,
      ],
    ],
    [
      "a deleted page, undo and redo",
      [(store) => store.removePage("p"), undo, redo],
    ],
    [
      "a deleted page, restored, and an item moved off it",
      [
        (store) => store.removePage("p"),
        undo,
        (store) => store.updateNote("n", { page: "q" }, false),
      ],
    ],
    [
      "an item moved to a new page that is then deleted",
      [
        (store) => store.addPage("r", "Third"),
        (store) => store.updateNote("n", { page: "r" }, false),
        (store) => store.removePage("r"),
      ],
    ],
    [
      "a deleted page, undone twice",
      [(store) => store.removePage("p"), undo, redo, undo],
    ],
    ["a deleted note, restored and edited", [removeNote, undo, text("later")]],
    [
      "a new page with a note, undone",
      [
        (store) => store.addPage("r", "Third"),
        (store) => store.updateNote("n", { page: "r" }, false),
        undo,
        undo,
      ],
    ],
  ])("ends right after %s", (_name, edits) => {
    const all = open(START);
    for (const edit of edits) edit(all.store);
    const count = all.peer.last.edits().length;
    for (let arrived = 0; arrived <= count; arrived += 1) {
      const { store, peer } = open(START);
      const server = new Computer(START);
      for (const edit of edits) edit(store);
      const wanted = content(store.getSnapshot().layout);
      server.save(peer.last.edits().slice(0, arrived));
      store.setPeer(null);
      store.setPeer(peer);
      peer.last.snapshot(server.canvas, 11, 0);
      expect(content(store.getSnapshot().layout), `shown, ${arrived}`).toEqual(
        wanted,
      );
      server.save(peer.last.edits());
      expect(content(server.canvas), `saved, ${arrived}`).toEqual(wanted);
    }
  });
});
