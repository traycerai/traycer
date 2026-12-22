/**
 * Named carets between two computers. Each builds its own Yjs doc of the same
 * document, so the sender's own cursor position means nothing on the other.
 */
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { DecorationSet } from "@tiptap/pm/view";
import { yCursorPluginKey } from "@tiptap/y-tiptap";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import { buildArtifactExtensions } from "../extensions/build-artifact-extensions";

const REMOTE = "remote";

const cleanups: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  // The caret library shares one queue between editors; a dropped timer would
  // leave it stuck for the next test.
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

/** The caret library draws changed carets in a timeout. */
function drawCarets(): void {
  vi.advanceTimersByTime(1);
}

function paragraph(text: string): Y.XmlElement {
  const element = new Y.XmlElement("paragraph");
  if (text !== "") element.insert(0, [new Y.XmlText(text)]);
  return element;
}

interface Computer {
  readonly editor: Editor;
  readonly awareness: Awareness;
  readonly select: (anchor: number, head: number) => void;
  /** An edit that reaches this computer from another one. */
  readonly receive: (edit: (body: Y.XmlFragment) => void) => void;
  /** Where this computer draws the cursor of `other`. */
  readonly caretOf: (other: Computer) => number | null;
}

function drawnIn(editor: Editor): DecorationSet {
  const drawn: unknown = yCursorPluginKey.getState(editor.state);
  if (!(drawn instanceof DecorationSet)) throw new Error("No cursor plugin");
  return drawn;
}

/** One computer: a doc seeded on its own, with an editor open on it. */
function computer(name: string, paragraphs: readonly string[]): Computer {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, paragraphs.map(paragraph));
  const awareness = new Awareness(doc);
  const editor = new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment,
      awareness,
      user: { name, color: "#112233" },
      onCommentShortcut: null,
      placeholderText: "Start",
      titlePlaceholderText: "Title",
    }),
  });
  vi.spyOn(editor.view, "hasFocus").mockReturnValue(true);
  cleanups.push(() => {
    editor.destroy();
    awareness.destroy();
    doc.destroy();
  });
  const select = (anchor: number, head: number) =>
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, anchor, head),
      ),
    );
  return {
    editor,
    awareness,
    select,
    receive: (edit: (body: Y.XmlFragment) => void) =>
      doc.transact(() => edit(fragment), REMOTE),
    caretOf: (other) => {
      const key = String(other.awareness.clientID);
      const carets = drawnIn(editor).find(
        undefined,
        undefined,
        (spec: { readonly key?: unknown }) => spec.key === key,
      );
      return carets.at(0)?.from ?? null;
    },
  };
}

/** Passes presence on, and counts the messages `from` sends. */
function pass(from: Computer, to: Computer): { sent: number } {
  const link = { sent: 0 };
  from.awareness.on(
    "update",
    (
      change: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown,
    ) => {
      if (origin === REMOTE) return;
      link.sent += 1;
      applyAwarenessUpdate(
        to.awareness,
        encodeAwarenessUpdate(from.awareness, [
          ...change.added,
          ...change.updated,
          ...change.removed,
        ]),
        REMOTE,
      );
    },
  );
  return link;
}

function pair(paragraphs: readonly string[]) {
  const ada = computer("Ada", paragraphs);
  const bo = computer("Bo", paragraphs);
  pass(bo, ada);
  return { ada, bo, fromAda: pass(ada, bo) };
}

const TEXT = ["Alpha words", "Bravo words", "Charlie words"];
/** Inside "Bravo", after "Br": the first block takes 13 positions. */
const IN_BRAVO = 16;

describe("a caret on a separately seeded copy", () => {
  it("stands inside the same word in both directions, with the person's name", () => {
    const { ada, bo } = pair(TEXT);
    ada.select(IN_BRAVO, IN_BRAVO);
    bo.select(4, 4);

    drawCarets();
    expect(bo.caretOf(ada)).toBe(IN_BRAVO);
    expect(ada.caretOf(bo)).toBe(4);
    expect(
      bo.editor.view.dom.querySelector(".collaboration-carets__label")
        ?.textContent,
    ).toBe("Ada");
    ada.select(IN_BRAVO + 2, IN_BRAVO + 2);
    drawCarets();
    expect(bo.caretOf(ada)).toBe(IN_BRAVO + 2);
  });

  it.each([
    ["an empty block", ["Alpha", "", "Charlie"], 8],
    ["the start of the document", TEXT, 1],
    ["the start of a later block", TEXT, 14],
    ["the end of a block", TEXT, 12],
    ["the end of the document", TEXT, 40],
  ])("stands at %s", (_place, paragraphs, position) => {
    const { ada, bo } = pair(paragraphs);
    ada.select(position, position);
    drawCarets();
    expect(bo.caretOf(ada)).toBe(position);
  });

  it("shows both ends of a selection", () => {
    const { ada, bo } = pair(TEXT);
    ada.select(3, IN_BRAVO);
    drawCarets();
    expect(bo.caretOf(ada)).toBe(IN_BRAVO);
    const drawn = drawnIn(bo.editor);
    expect(
      drawn.find().some(({ from, to }) => from === 3 && to === IN_BRAVO),
    ).toBe(true);
  });

  it("publishes the place and the person, and none of the document's text", () => {
    const { ada } = pair(TEXT);
    ada.select(3, IN_BRAVO);
    const state = ada.awareness.getLocalState();
    expect(state).toMatchObject({
      user: { name: "Ada", color: "#112233" },
      cursorText: {
        anchor: { path: [0], offset: 2 },
        head: { path: [1], offset: 2 },
      },
    });
    expect(JSON.stringify(state)).not.toMatch(/Alpha|Bravo|words/);
  });

  it.each(["sender", "receiver"] as const)(
    "follows an edit above it that reaches the %s first",
    (first) => {
      const { ada, bo } = pair(TEXT);
      ada.select(IN_BRAVO, IN_BRAVO);
      drawCarets();
      expect(bo.caretOf(ada)).toBe(IN_BRAVO);
      const above = (body: Y.XmlFragment) =>
        body.insert(0, [paragraph("Newer")]);

      for (const reached of first === "sender" ? [ada, bo] : [bo, ada])
        reached.receive(above);

      drawCarets();
      expect(bo.caretOf(ada)).toBe(IN_BRAVO + 7);
      expect(ada.editor.state.selection.head).toBe(IN_BRAVO + 7);
    },
  );

  it("corrects itself when the typed text arrives, without another message", () => {
    const { ada, bo, fromAda } = pair(TEXT);
    ada.select(12, 12);
    ada.editor.view.dispatch(ada.editor.state.tr.insertText(" more"));
    // The text is not there yet: the caret waits at the end of the block.
    drawCarets();
    expect(bo.caretOf(ada)).toBe(12);
    const { sent } = fromAda;

    bo.receive((body) => {
      const block = body.get(0);
      if (!(block instanceof Y.XmlElement)) throw new Error("No block");
      const text = block.get(0);
      if (!(text instanceof Y.XmlText)) throw new Error("No text");
      text.insert(text.length, " more");
    });

    drawCarets();
    expect(bo.caretOf(ada)).toBe(17);
    expect(fromAda.sent).toBe(sent);
  });

  it("draws nothing in a block the other computer lacks, until it has it", () => {
    const ada = computer("Ada", [...TEXT, "Delta"]);
    const bo = computer("Bo", TEXT);
    pass(ada, bo);
    ada.select(3, 3);
    drawCarets();
    expect(bo.caretOf(ada)).toBe(3);

    ada.select(45, 45);
    drawCarets();
    expect(bo.caretOf(ada)).toBeNull();

    bo.receive((body) => body.insert(3, [paragraph("Delta")]));
    drawCarets();
    expect(bo.caretOf(ada)).toBe(45);
  });

  it("goes when the person closes the document", () => {
    const { ada, bo } = pair(TEXT);
    ada.select(IN_BRAVO, IN_BRAVO);
    drawCarets();
    expect(bo.caretOf(ada)).toBe(IN_BRAVO);
    ada.editor.destroy();
    drawCarets();
    expect(bo.caretOf(ada)).toBeNull();
  });

  it("draws nothing for a place that is not one, and still draws the others", () => {
    const { ada, bo } = pair(TEXT);
    const stranger = computer("Cy", TEXT);
    stranger.select(3, 3);
    stranger.awareness.setLocalState({
      ...stranger.awareness.getLocalState(),
      cursorText: { anchor: { path: [-1], offset: "2" }, head: null },
    });
    applyAwarenessUpdate(
      bo.awareness,
      encodeAwarenessUpdate(stranger.awareness, [stranger.awareness.clientID]),
      REMOTE,
    );
    ada.select(3, 3);
    drawCarets();
    expect(bo.caretOf(ada)).toBe(3);
    expect(bo.awareness.getStates().get(stranger.awareness.clientID)).toEqual(
      expect.objectContaining({ user: { name: "Cy", color: "#112233" } }),
    );
    expect(bo.caretOf(stranger)).toBeNull();
  });
});
