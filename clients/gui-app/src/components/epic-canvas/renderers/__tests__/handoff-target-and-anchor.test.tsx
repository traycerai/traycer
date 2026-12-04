import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  notifyEditorHandoff,
  observeEditorHandoff,
} from "@/editor-core/editor-handoff-events";
import { flushEditorDOM } from "@/editor-core/flush-editor-dom";
import { findUniqueDraftQuote } from "@/lib/comments/draft-body-projection";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "../use-collab-tile-editor";

function body(...values: string[]) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  for (const value of values) {
    const paragraph = new Y.XmlElement("paragraph");
    if (value !== "") paragraph.insert(0, [new Y.XmlText(value)]);
    fragment.insert(fragment.length, [paragraph]);
  }
  return { doc, fragment, awareness: new Awareness(doc) };
}

async function open(first: {
  doc: Y.Doc;
  fragment: Y.XmlFragment;
  awareness: Awareness;
}) {
  const registration: { current: EditorHandoff | null } = { current: null };
  const user = { name: "Synthetic", color: "#112233" };
  const hook = renderHook(() =>
    useCollabTileEditor({
      ...first,
      user,
      editable: true,
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
      registerHandoff: (handoff) => {
        registration.current = handoff;
        return () => {
          registration.current = null;
        };
      },
    }),
  );
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const editor = hook.result.current;
  const handoff = registration.current;
  if (editor === null || handoff === null) throw new Error("Missing editor");
  document.body.append(editor.view.dom);
  act(() => editor.view.focus());
  return { hook, editor, handoff };
}

it("finds an otherwise unique quote ending at the start of the next paragraph", async () => {
  const first = body("Alpha", "Beta");
  const { hook, editor } = await open(first);
  try {
    const doc = editor.state.doc;
    const quote = doc.textBetween(1, 8, " ");
    expect(quote).toBe("Alpha ");
    expect(findUniqueDraftQuote(doc, quote)).toEqual({ from: 1, to: 8 });
  } finally {
    hook.unmount();
    first.doc.destroy();
  }
});

it("commits a replacement to the other paragraph when the real editor is left to flush", async () => {
  const first = body("Alpha", "Btea");
  const { hook, editor } = await open(first);
  try {
    const view = editor.view;
    act(() => {
      const caret = view.dom.querySelectorAll("p")[0]?.firstChild;
      const target = view.dom.querySelectorAll("p")[1]?.firstChild;
      if (!(caret instanceof Text) || !(target instanceof Text))
        throw new Error("Missing text");
      window.getSelection()?.setBaseAndExtent(caret, 2, caret, 2);
      const before = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: false,
        inputType: "insertReplacementText",
        data: "Beta",
      });
      const range = new StaticRange({
        startContainer: target,
        startOffset: 0,
        endContainer: target,
        endOffset: target.length,
      });
      Object.defineProperty(before, "getTargetRanges", {
        value: () => [range],
      });
      view.dom.dispatchEvent(before);
      target.data = "Beta";
      view.dom.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertReplacementText",
          data: "Beta",
        }),
      );
      expect(view.state.doc.lastChild?.textContent).toBe("Btea");
    });
    await waitFor(() =>
      expect(first.fragment.toJSON()).toContain("<paragraph>Beta</paragraph>"),
    );
  } finally {
    hook.unmount();
    first.doc.destroy();
  }
});

it("refreshes the visible placeholder when a retained editor's hint changes", async () => {
  const first = body("");
  const user = { name: "Synthetic", color: "#112233" };
  const hook = renderHook(
    ({ placeholderText }) =>
      useCollabTileEditor({
        ...first,
        user,
        editable: true,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText,
        titlePlaceholderText: "Title",
      }),
    { initialProps: { placeholderText: "Synthetic hint" } },
  );
  try {
    await waitFor(() =>
      expect(
        hook.result.current?.view.dom
          .querySelector("p")
          ?.getAttribute("data-placeholder"),
      ).toBe("Synthetic hint"),
    );
    const editor = hook.result.current;
    hook.rerender({ placeholderText: "" });
    expect(hook.result.current).toBe(editor);
    expect(
      editor?.view.dom.querySelector("p")?.getAttribute("data-placeholder") ??
        "",
    ).toBe("");
  } finally {
    hook.unmount();
    first.doc.destroy();
  }
});

it("has a callable ProseMirror DOM reader and fails closed when absent", async () => {
  const first = body("Alpha");
  const { hook, editor } = await open(first);
  try {
    expect(flushEditorDOM(editor.view)).toBe(true);
    expect(flushEditorDOM({} as typeof editor.view)).toBe(false);
  } finally {
    hook.unmount();
    first.doc.destroy();
  }
});

it("applies a synchronous subscriber mutation on an ordinary live editor", async () => {
  const first = body("Next");
  const { hook, editor } = await open(first);
  const stopWriter = observeEditorHandoff(editor, () => {
    const peer = new Y.XmlElement("paragraph");
    peer.insert(0, [new Y.XmlText("Peer")]);
    first.fragment.insert(0, [peer]);
  });
  const stopSelection = observeEditorHandoff(editor, () => {
    editor.commands.setTextSelection(2);
  });
  try {
    act(() => notifyEditorHandoff(editor, undefined));
    expect(first.fragment.toJSON()).toContain("Peer");
  } finally {
    stopSelection();
    stopWriter();
    hook.unmount();
    first.doc.destroy();
  }
});

it("applies the same subscriber mutation after a retained handoff", async () => {
  const first = body("Old");
  const next = body("Next");
  const { hook, editor, handoff } = await open(first);
  const prepared = handoff.prepareInstall(next);
  if (prepared === null) throw new Error("Missing preparation");
  const stopWriter = observeEditorHandoff(editor, () => {
    const peer = new Y.XmlElement("paragraph");
    peer.insert(0, [new Y.XmlText("Peer")]);
    next.fragment.insert(0, [peer]);
  });
  const stopSelection = observeEditorHandoff(editor, () => {
    editor.commands.setTextSelection(2);
  });
  try {
    act(() => prepared.install());
    expect(next.fragment.toJSON()).toContain("Peer");
    expect(editor.getText()).toBe("Peer\n\nNext");
  } finally {
    stopSelection();
    stopWriter();
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it("flushes a replacement target away from the caret before the cut", async () => {
  const first = body("Alpha", "Btea");
  const { hook, editor, handoff } = await open(first);
  try {
    const view = editor.view;
    act(() => {
      const caret = view.dom.querySelectorAll("p")[0]?.firstChild;
      const target = view.dom.querySelectorAll("p")[1]?.firstChild;
      if (!(caret instanceof Text) || !(target instanceof Text))
        throw new Error("Missing text");
      window.getSelection()?.setBaseAndExtent(caret, 2, caret, 2);
      const event = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: false,
        inputType: "insertReplacementText",
        data: "Beta",
      });
      const range = new StaticRange({
        startContainer: target,
        startOffset: 0,
        endContainer: target,
        endOffset: target.length,
      });
      Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
      view.dom.dispatchEvent(event);
      target.data = "Beta";
      view.dom.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertReplacementText",
          data: "Beta",
        }),
      );
      expect(view.state.doc.lastChild?.textContent).toBe("Btea");
      expect(handoff.drain()).toBe(true);
      expect(first.fragment.toJSON()).toContain("<paragraph>Beta</paragraph>");
    });
  } finally {
    hook.unmount();
    first.doc.destroy();
  }
});
