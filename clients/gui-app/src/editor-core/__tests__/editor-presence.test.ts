/**
 * A text editor's presence on its body lasts exactly as long as the editor.
 *
 * Other windows keep their copy of a body loaded while some client announces
 * a `user` on it, and the body's `Awareness` stays alive after its last
 * editor closes (the lease bridge lingers). The caret extension sets `user`
 * and never clears it, so the editor withdraws it on destroy, unless another
 * editor still shares that `Awareness`.
 */
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { buildArtifactExtensions } from "../extensions/build-artifact-extensions";

const USER = { name: "Ada", color: "#112233" };

const docs: Y.Doc[] = [];
afterEach(() => {
  for (const doc of docs.splice(0)) doc.destroy();
});

function residentBody(): { doc: Y.Doc; awareness: Awareness } {
  const doc = new Y.Doc();
  docs.push(doc);
  return { doc, awareness: new Awareness(doc) };
}

function openEditor(body: { doc: Y.Doc; awareness: Awareness }): Editor {
  return new Editor({
    extensions: buildArtifactExtensions({
      doc: body.doc,
      fragment: body.doc.getXmlFragment("default"),
      awareness: body.awareness,
      user: USER,
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
  });
}

describe("a text editor's presence on its body", () => {
  it("is announced while the editor is open and withdrawn when it closes, while the body stays loaded", () => {
    const body = residentBody();
    const editor = openEditor(body);

    expect(body.awareness.getLocalState()).toMatchObject({ user: USER });

    editor.destroy();

    const state = body.awareness.getLocalState();
    expect(state, "the body's presence is still live").not.toBeNull();
    expect(state).toMatchObject({ user: null });
  });

  it("stays while another editor on the same body is still open", () => {
    const body = residentBody();
    const first = openEditor(body);
    const second = openEditor(body);

    first.destroy();
    expect(body.awareness.getLocalState()).toMatchObject({ user: USER });

    second.destroy();
    expect(body.awareness.getLocalState()).toMatchObject({ user: null });
  });
});
