import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { useArtifactHeadingMetrics } from "../use-artifact-heading-metrics";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "../use-collab-tile-editor";

function body(blocks: [string, string][]) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const text = blocks.map(([type, value]) => {
    const element = new Y.XmlElement(type);
    if (type === "heading") element.setAttribute("level", 1 as never);
    const content = new Y.XmlText(value);
    element.insert(0, [content]);
    fragment.insert(fragment.length, [element]);
    return content;
  });
  return { doc, fragment, awareness: new Awareness(doc), text };
}

async function open(first: {
  doc: Y.Doc;
  fragment: Y.XmlFragment;
  awareness: Awareness;
  text: Y.XmlText[];
}) {
  const user = { name: "Synthetic", color: "#112233" };
  const handoff: { current: EditorHandoff | null } = { current: null };
  const registerHandoff = (value: EditorHandoff) => {
    handoff.current = value;
    return () => {
      handoff.current = null;
    };
  };
  const hook = renderHook(() =>
    useCollabTileEditor({
      ...first,
      editable: true,
      user,
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
      registerHandoff,
    }),
  );
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const editor = hook.result.current;
  if (editor === null || handoff.current === null)
    throw new Error("Missing editor");
  document.body.append(editor.view.dom);
  act(() => editor.view.focus());
  return { hook, editor, handoff: handoff.current };
}

function prepare(
  handoff: EditorHandoff,
  binding: {
    doc: Y.Doc;
    fragment: Y.XmlFragment;
    awareness: Awareness;
    text: Y.XmlText[];
  },
) {
  const proposal = handoff.prepareInstall(binding);
  if (proposal === null) throw new Error("No proposal");
  return proposal;
}

it("keeps retrying correctly after a remote update between input and drain in a later textblock", async () => {
  const first = body([
    ["paragraph", "Alpha"],
    ["paragraph", "Beta"],
  ]);
  const remote = new Y.Doc();
  const { hook, editor, handoff } = await open(first);
  try {
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(first.doc));
    const basis = Y.encodeStateVector(first.doc);
    const remoteBlock = remote.getXmlFragment("default").get(0) as Y.XmlElement;
    const remoteText = remoteBlock.get(0) as Y.XmlText;
    remoteText.insert(0, "Peer ");
    const text = editor.view.dom.querySelectorAll("p")[1]?.firstChild;
    if (!(text instanceof Text)) throw new Error("Expected second paragraph");
    act(() => {
      window.getSelection()?.setBaseAndExtent(text, 4, text, 4);
      editor.view.dom.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertText",
          data: "!",
          bubbles: true,
          cancelable: true,
        }),
      );
      Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(remote, basis));
      editor.view.dom.dispatchEvent(
        new InputEvent("input", {
          inputType: "insertText",
          data: "!",
          bubbles: true,
        }),
      );
    });
    expect(editor.getText()).toBe("Peer Alpha\n\nBeta");
    const end = editor.state.doc.content.size - 1;
    act(() => editor.view.dispatch(editor.state.tr.insertText("!", end)));
    expect(first.text[1]?.toString()).toBe("Beta!");
    expect(handoff.drain()).toBe(true);
  } finally {
    hook.unmount();
    first.doc.destroy();
    remote.destroy();
  }
});

it("refreshes a mounted artifact outline when the retained editor changes document", async () => {
  const first = body([["heading", "Alpha"]]);
  const next = body([["heading", "Bravo"]]);
  const { hook, editor, handoff } = await open(first);
  const refreshRef = { current: () => {} };
  const metrics = renderHook(() =>
    useArtifactHeadingMetrics({
      editor,
      refreshRef,
      scroller: null,
      side: "right",
    }),
  );
  try {
    expect(metrics.result.current.outline.map(({ label }) => label)).toEqual([
      "Alpha",
    ]);
    const proposal = prepare(handoff, next);
    act(() => proposal.install());
    expect(editor.state.doc.firstChild?.textContent).toBe("Bravo");
    expect(metrics.result.current.outline.map(({ label }) => label)).toEqual([
      "Bravo",
    ]);
  } finally {
    metrics.unmount();
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it("destroys the retained view when the same outgoing observer throws during installation and release", async () => {
  const first = body([["paragraph", "Old"]]);
  const next = body([["paragraph", "Next"]]);
  const { hook, editor, handoff } = await open(first);
  const proposal = prepare(handoff, next);
  const observer = () => {
    throw new Error("Synthetic repeat awareness fault");
  };
  first.awareness.on("update", observer);
  try {
    let fallbackError = false;
    act(() => {
      try {
        proposal.install();
      } catch (error) {
        try {
          proposal.fallback(error);
        } catch {
          fallbackError = true;
        }
      }
    });
    await waitFor(() => expect(hook.result.current?.getText()).toBe("Next"));
    expect(hook.result.current).not.toBe(editor);
    expect({ destroyed: editor.isDestroyed, fallbackError }).toEqual({
      destroyed: true,
      fallbackError: false,
    });
  } finally {
    first.awareness.off("update", observer);
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it("preserves a block inserted after preparation even if a transaction listener sets selection", async () => {
  const first = body([["paragraph", "Old"]]);
  const next = body([["paragraph", "Next"]]);
  const { hook, editor, handoff } = await open(first);
  const proposal = prepare(handoff, next);
  let edited = false;
  const onAwareness = () => {
    if (edited) return;
    edited = true;
    const peerBlock = new Y.XmlElement("paragraph");
    peerBlock.insert(0, [new Y.XmlText("Peer")]);
    next.fragment.insert(0, [peerBlock]);
  };
  first.awareness.on("update", onAwareness);
  let notified = false;
  const onTransaction = () => {
    notified = true;
    editor.commands.setTextSelection(2);
    editor.off("transaction", onTransaction);
  };
  editor.on("transaction", onTransaction);
  try {
    act(() => {
      try {
        proposal.install();
      } catch (error) {
        proposal.fallback(error);
      }
    });
    expect(edited).toBe(true);
    expect(notified).toBe(false);
    expect(next.fragment.toJSON()).toBe(
      "<paragraph>Peer</paragraph><paragraph>Next</paragraph>",
    );
    await waitFor(() =>
      expect(hook.result.current?.getText()).toBe("Peer\n\nNext"),
    );
  } finally {
    editor.off("transaction", onTransaction);
    first.awareness.off("update", onAwareness);
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});
