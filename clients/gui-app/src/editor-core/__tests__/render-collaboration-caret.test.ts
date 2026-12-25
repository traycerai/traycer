import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import { renderCollaborationCaret } from "../awareness/render-collaboration-caret";
import { buildArtifactExtensions } from "../extensions/build-artifact-extensions";
import {
  prepareGuardedCollaborationTransaction,
  type CollaborationBinding,
} from "../prepare-collaboration-transaction";

const WORD_JOINER = "\u2060";
const REMOTE = "remote";

function paragraph(text: string): Y.XmlElement {
  const element = new Y.XmlElement("paragraph");
  if (text !== "") element.insert(0, [new Y.XmlText(text)]);
  return element;
}

function makeBinding(paragraphs: readonly string[]): CollaborationBinding {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, paragraphs.map(paragraph));
  const awareness = new Awareness(doc);
  return { doc, fragment, awareness };
}

function pushRemoteCaret(params: {
  readonly from: CollaborationBinding;
  readonly to: Awareness;
  readonly user: { readonly name: string; readonly color: string };
  readonly blockIndex: number;
  readonly offset: number;
}): void {
  const { from, to, user, blockIndex, offset } = params;
  const block = from.fragment.get(blockIndex);
  if (!(block instanceof Y.XmlElement)) throw new Error("Missing block");
  const text = block.get(0);
  const rel =
    text instanceof Y.XmlText
      ? Y.createRelativePositionFromTypeIndex(text, offset, -1)
      : Y.createRelativePositionFromTypeIndex(block, 0, -1);
  from.awareness.setLocalState({
    user,
    cursor: { anchor: rel, head: rel },
    cursorText: {
      anchor: { path: [blockIndex], offset },
      head: { path: [blockIndex], offset },
    },
  });
  applyAwarenessUpdate(
    to,
    encodeAwarenessUpdate(from.awareness, [from.doc.clientID]),
    REMOTE,
  );
}

function assertCaretHasLeadingWordJoiner(
  root: ParentNode,
  expectedName: string,
): void {
  const caret = root.querySelector<HTMLElement>(".collaboration-carets__caret");
  expect(caret).not.toBeNull();
  if (caret === null) return;
  const label = caret.querySelector<HTMLElement>(
    ".collaboration-carets__label",
  );
  expect(label).not.toBeNull();
  expect(label?.textContent).toBe(expectedName);
  expect(caret.childNodes).toHaveLength(2);
  expect(caret.firstChild?.nodeType).toBe(Node.TEXT_NODE);
  expect(caret.firstChild?.textContent).toBe(WORD_JOINER);
  expect(caret.lastChild).toBe(label);
}

describe("renderCollaborationCaret", () => {
  const cleanups: (() => void)[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it("prepends only a leading U+2060 word joiner and preserves sanitization", () => {
    const valid = renderCollaborationCaret({
      name: "Olive",
      color: "#2563eb",
    });
    const label = valid.querySelector(".collaboration-carets__label");
    expect(valid.classList.contains("collaboration-carets__caret")).toBe(true);
    expect(valid.style.borderColor).toBe("rgb(37, 99, 235)");
    expect(valid.childNodes).toHaveLength(2);
    expect(valid.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(valid.firstChild?.textContent).toBe(WORD_JOINER);
    expect(valid.lastChild).toBe(label);
    expect(label?.textContent).toBe("Olive");

    const invalid = renderCollaborationCaret({
      name: "Olive",
      color: "red; background: url(javascript:alert(1))",
    });
    expect(invalid.style.borderColor).toBe("transparent");
  });

  it("is used on initial mount and after a guarded collaboration rebind", () => {
    const rows = ["alpha first", "mitte zwei one"];
    const local = makeBinding(rows);
    const peer = makeBinding(rows);
    const editor = new Editor({
      extensions: buildArtifactExtensions({
        ...local,
        user: { name: "Percy", color: "#16a34a" },
        onCommentShortcut: null,
        placeholderText: "Write",
        titlePlaceholderText: "Title",
      }),
    });
    cleanups.push(() => {
      editor.destroy();
      local.awareness.destroy();
      local.doc.destroy();
      peer.awareness.destroy();
      peer.doc.destroy();
    });

    pushRemoteCaret({
      from: peer,
      to: local.awareness,
      user: { name: "Olive", color: "#2563eb" },
      blockIndex: 1,
      offset: 0,
    });
    vi.advanceTimersByTime(1);
    assertCaretHasLeadingWordJoiner(editor.view.dom, "Olive");

    const successor = makeBinding(rows);
    cleanups.push(() => {
      successor.awareness.destroy();
      successor.doc.destroy();
    });
    const prepared = prepareGuardedCollaborationTransaction(
      editor,
      successor,
      { name: "Percy", color: "#16a34a" },
      {
        assertFresh: () => undefined,
        withWriteback: (write) => write(),
      },
    );
    expect(prepared).not.toBeNull();
    if (prepared === null) return;
    cleanups.push(prepared.dispose);
    editor.view.dispatch(prepared.transaction);
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 14)),
    );

    pushRemoteCaret({
      from: peer,
      to: successor.awareness,
      user: { name: "Olive", color: "#2563eb" },
      blockIndex: 1,
      offset: 0,
    });
    vi.advanceTimersByTime(1);
    assertCaretHasLeadingWordJoiner(editor.view.dom, "Olive");
  });
});
