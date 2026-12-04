import { act, renderHook, waitFor } from "@testing-library/react";
import { Plugin } from "@tiptap/pm/state";
import { describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { registerEditorInputDrain } from "@/editor-core/editor-input-drain";
import { observeEditorHandoff } from "@/editor-core/editor-handoff-events";
import { beginArtifactImageSettlement } from "@/hooks/artifacts/artifact-image-settlement-barrier";
import { artifactCaretAwarenessKey } from "@/editor-core/extensions/build-artifact-extensions";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "../use-collab-tile-editor";

function body(text: string) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const paragraph = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  content.insert(0, text);
  paragraph.insert(0, [content]);
  fragment.insert(0, [paragraph]);
  return { doc, fragment, awareness: new Awareness(doc) };
}

describe("collaborative tile editor handoff", () => {
  it("rebuilds on the successor when a handoff listener throws", async () => {
    const first = body("outgoing");
    const second = body("successor");
    const user = { name: "Synthetic", color: "#112233" };
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...first,
        editable: true,
        user,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff: (value) => {
          handoff.current = value;
          return () => {
            handoff.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor");
    const prepared = handoff.current.prepareInstall(second);
    if (prepared === null) throw new Error("Expected prepared handoff");
    const stop = observeEditorHandoff(editor, () => {
      throw new Error("Synthetic listener failure");
    });
    act(() => {
      try {
        prepared.install();
      } catch (error) {
        prepared.fallback(error);
      }
    });
    stop();
    await waitFor(() => expect(hook.result.current).not.toBe(editor));
    expect(hook.result.current?.state.doc.textContent).toBe("successor");
    hook.unmount();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });
  it("detaches the old fragment before awareness teardown can mutate it", async () => {
    const first = body("outgoing");
    const second = body("successor");
    const user = { name: "Synthetic", color: "#112233" };
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...first,
        editable: true,
        user,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff: (value) => {
          handoff.current = value;
          return () => {
            handoff.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor");
    document.body.append(editor.view.dom);
    act(() => editor.view.focus());
    const prepared = handoff.current.prepareInstall(second);
    if (prepared === null) throw new Error("Expected prepared handoff");
    let callbacks = 0;
    const onAwareness = () => {
      callbacks += 1;
      const paragraph = first.fragment.get(0);
      if (!(paragraph instanceof Y.XmlElement))
        throw new Error("Expected paragraph");
      const text = paragraph.get(0);
      if (!(text instanceof Y.XmlText)) throw new Error("Expected text");
      text.insert(0, "late ");
    };
    first.awareness.on("update", onAwareness);
    act(() => prepared.install());
    first.awareness.off("update", onAwareness);
    expect(callbacks).toBeGreaterThan(0);
    expect(editor.state.doc.textContent).toBe("successor");
    act(() => {
      editor.commands.insertContent("!");
    });
    expect(second.fragment.toJSON()).toContain("successor");
    expect(second.fragment.toJSON()).not.toContain("late outgoing");
    hook.unmount();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("falls back if teardown tries to dispatch a document transaction", async () => {
    const first = body("outgoing");
    const second = body("successor");
    const user = { name: "Synthetic", color: "#112233" };
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...first,
        editable: true,
        user,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff: (value) => {
          handoff.current = value;
          return () => {
            handoff.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor");
    document.body.append(editor.view.dom);
    act(() => editor.view.focus());
    const prepared = handoff.current.prepareInstall(second);
    if (prepared === null) throw new Error("Expected prepared handoff");
    const onAwareness = () =>
      editor.view.dispatch(editor.view.state.tr.insertText("bad"));
    first.awareness.on("update", onAwareness);
    let fault: unknown;
    act(() => {
      try {
        prepared.install();
      } catch (error) {
        fault = error;
        prepared.fallback(error);
      }
    });
    first.awareness.off("update", onAwareness);
    expect(fault).toBeInstanceOf(Error);
    await waitFor(() => expect(hook.result.current).not.toBe(editor));
    expect(hook.result.current?.state.doc.textContent).toBe("successor");
    expect(second.fragment.toJSON()).not.toContain("bad");
    hook.unmount();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });
  it("keeps its editor and view through an editable flip and a registered swap", async () => {
    const first = body("Alpha one");
    const second = body("Alpha two");
    const user = { name: "Synthetic", color: "#112233" };
    const handoff: { current: EditorHandoff | null } = { current: null };
    const registerHandoff = (value: EditorHandoff) => {
      handoff.current = value;
      return () => {
        handoff.current = null;
      };
    };
    const hook = renderHook(
      ({ editable, binding }) =>
        useCollabTileEditor({
          ...binding,
          editable,
          user,
          onCommentShortcut: null,
          anchorScope: null,
          placeholderText: "Start",
          titlePlaceholderText: "Title",
          registerHandoff,
        }),
      { initialProps: { editable: true, binding: first } },
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null) throw new Error("Expected editor");
    const view = editor.view;
    const dom = view.dom;
    document.body.append(view.dom);
    act(() => view.focus());
    const text = view.dom.querySelector("p")?.firstChild;
    if (text === undefined || text === null) throw new Error("Expected text");
    window.getSelection()?.setBaseAndExtent(text, 3, text, 3);
    hook.rerender({ editable: false, binding: first });
    expect(hook.result.current).toBe(editor);
    expect(editor.isEditable).toBe(false);
    hook.rerender({ editable: true, binding: first });
    expect(editor.isEditable).toBe(true);
    expect(window.getSelection()?.anchorOffset).toBe(3);
    expect(view.hasFocus()).toBe(true);
    if (handoff.current === null)
      throw new Error("Expected handoff registration");
    const activeHandoff: EditorHandoff = handoff.current;
    const settled = vi.fn();
    const unsubscribe = activeHandoff.onInputSettled(settled);
    const unregisterDrain = registerEditorInputDrain(editor, () => false);
    expect(activeHandoff.drain()).toBe(false);
    await act(() => {
      unregisterDrain();
      return Promise.resolve();
    });
    expect(settled).toHaveBeenCalled();
    settled.mockClear();
    const finishImage = beginArtifactImageSettlement(editor);
    expect(activeHandoff.drain()).toBe(false);
    act(() => {
      view.dispatch(view.state.tr.insertText("!", 2));
      finishImage();
    });
    expect(settled).toHaveBeenCalled();
    expect(JSON.stringify(first.fragment.toJSON())).toContain("A!lpha one");
    unsubscribe();
    expect(activeHandoff.ownsBinding(first)).toBe(true);
    expect(activeHandoff.ownsBinding(second)).toBe(false);
    expect(
      activeHandoff.ownsBinding({ ...first, awareness: second.awareness }),
    ).toBe(false);
    expect(activeHandoff.drain()).toBe(true);
    const prepared = activeHandoff.prepareInstall(second);
    if (prepared === null) throw new Error("Expected prepared handoff");
    act(() => prepared.install());
    hook.rerender({ editable: true, binding: first });
    expect(hook.result.current).toBe(editor);
    expect(view.state.doc.textContent).toBe("Alpha two");
    hook.rerender({ editable: true, binding: second });
    expect(activeHandoff.ownsBinding(first)).toBe(false);
    expect(activeHandoff.ownsBinding(second)).toBe(true);
    expect(hook.result.current).toBe(editor);
    expect(editor.view).toBe(view);
    expect(view.dom).toBe(dom);
    expect(view.state.doc.textContent).toBe("Alpha two");
    expect(second.awareness.getLocalState()?.cursor).toBeDefined();
    act(() => {
      view.dispatch(view.state.tr.insertText("!", 4));
    });
    expect(JSON.stringify(second.fragment.toJSON())).toContain("Alp!ha two");
    hook.unmount();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("rebuilds a registered editor when a document changes without an install", async () => {
    const first = body("Alpha one");
    const second = body("Alpha two");
    const user = { name: "Synthetic", color: "#112233" };
    const hook = renderHook(
      ({ binding }) =>
        useCollabTileEditor({
          ...binding,
          editable: true,
          user,
          onCommentShortcut: null,
          anchorScope: null,
          placeholderText: "Start",
          titlePlaceholderText: "Title",
          registerHandoff: () => () => {},
        }),
      { initialProps: { binding: first } },
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const previous = hook.result.current;
    hook.rerender({ binding: second });
    await waitFor(() => expect(hook.result.current).not.toBe(previous));
    expect(hook.result.current?.state.doc.textContent).toBe("Alpha two");
    const oldSuccessor = hook.result.current;
    const replacementAwareness = new Awareness(second.doc);
    hook.rerender({ binding: { ...second, awareness: replacementAwareness } });
    await waitFor(() => expect(hook.result.current).not.toBe(oldSuccessor));
    const rebuilt = hook.result.current;
    if (rebuilt === null) throw new Error("Expected rebuilt editor");
    expect(artifactCaretAwarenessKey.getState(rebuilt.state)).toBe(
      replacementAwareness,
    );
    hook.unmount();
    first.awareness.destroy();
    second.awareness.destroy();
    replacementAwareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("rebuilds on the secured successor after installation throws", async () => {
    const first = body("Before");
    const second = body("Before carried");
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
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff,
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const oldEditor = hook.result.current;
    if (oldEditor === null || handoff.current === null)
      throw new Error("Expected editor and handoff");
    let armed = false;
    act(() => {
      oldEditor.registerPlugin(
        new Plugin({
          view: () => {
            if (armed) throw new Error("Synthetic installation failure");
            return {};
          },
        }),
      );
    });
    const activeHandoff: EditorHandoff = handoff.current;
    const prepared = activeHandoff.prepareInstall(second);
    if (prepared === null) throw new Error("Expected prepared handoff");
    armed = true;
    act(() => {
      try {
        prepared.install();
      } catch (error) {
        prepared.fallback(error);
      }
    });
    await waitFor(() => expect(hook.result.current).not.toBe(oldEditor));
    const nextEditor = hook.result.current;
    if (nextEditor === null) throw new Error("Expected replacement editor");
    expect(nextEditor.state.doc.textContent).toBe("Before carried");
    expect(JSON.stringify(second.fragment.toJSON())).toContain(
      "Before carried",
    );
    hook.unmount();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("refuses while composing and retries received input after the final transaction", async () => {
    const first = body("Alpha");
    const second = body("Alpha remote");
    const user = { name: "Synthetic", color: "#112233" };
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...first,
        editable: true,
        user,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff: (value) => {
          handoff.current = value;
          return () => {
            handoff.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor");
    const active = handoff.current;
    const answers: boolean[] = [];
    const settled = vi.fn(() => {
      const prepared = active.prepareInstall(second);
      answers.push(prepared !== null);
      prepared?.dispose();
    });
    const stop = active.onInputSettled(settled);
    act(() => {
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
      editor.view.dom.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          isComposing: true,
          inputType: "insertCompositionText",
        }),
      );
      editor.view.dom.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          isComposing: true,
          inputType: "insertCompositionText",
        }),
      );
      editor.view.dispatch(editor.view.state.tr.insertText("x", 2));
      expect(active.drain()).toBe(false);
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "x" }),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(active.drain()).toBe(true);
    expect(answers.at(-1)).toBe(true);
    act(() => {
      editor.view.dom.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          inputType: "insertFromComposition",
        }),
      );
      editor.view.dom.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertFromComposition",
        }),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(active.drain()).toBe(true);
    expect(answers.at(-1)).toBe(false);
    act(() => editor.view.dispatch(editor.view.state.tr.insertText("y", 3)));
    await waitFor(() => expect(answers.at(-1)).toBe(true));
    expect(first.fragment.toJSON()).toContain("xy");
    stop();
    hook.unmount();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("keeps a changed-node preparation blocked across a remote update", async () => {
    const first = body("Alpha");
    const second = body("Different");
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
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff,
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor and handoff");
    const activeHandoff: EditorHandoff = handoff.current;
    const answers: boolean[] = [];
    const settled = vi.fn(() => {
      const prepared = activeHandoff.prepareInstall(second);
      answers.push(prepared !== null);
      prepared?.dispose();
    });
    const unsubscribe = activeHandoff.onInputSettled(settled);
    act(() => {
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
      expect(activeHandoff.drain()).toBe(false);
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "x" }),
      );
    });
    expect(activeHandoff.drain()).toBe(true);
    await act(async () => {
      await Promise.resolve();
    });
    expect(answers.at(-1)).toBe(true);
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(first.doc));
    const basis = Y.encodeStateVector(first.doc);
    const paragraph = remote.getXmlFragment("default").get(0);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("Expected remote paragraph");
    const remoteText = paragraph.get(0);
    if (!(remoteText instanceof Y.XmlText))
      throw new Error("Expected remote text");
    remoteText.insert(remoteText.length, " remote");
    act(() => {
      editor.view.dom.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          inputType: "insertText",
        }),
      );
      Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(remote, basis));
      editor.view.dom.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertText" }),
      );
    });
    expect(activeHandoff.drain()).toBe(true);
    await act(async () => {
      await Promise.resolve();
    });
    expect(answers.at(-1)).toBe(false);
    act(() => editor.view.dispatch(editor.view.state.tr.insertText("!", 3)));
    await waitFor(() => expect(answers.at(-1)).toBe(true));
    expect(activeHandoff.drain()).toBe(true);
    expect(JSON.stringify(first.fragment.toJSON())).toContain("Al!pha");
    unsubscribe();
    hook.unmount();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
    remote.destroy();
  });

  it("wakes after a cancelled composition even if a remote edit rendered during it", async () => {
    const first = body("Alpha");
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
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff,
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor and handoff");
    const activeHandoff = handoff.current;
    const settled = vi.fn();
    const unsubscribe = activeHandoff.onInputSettled(settled);
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(first.doc));
    const basis = Y.encodeStateVector(first.doc);
    const paragraph = remote.getXmlFragment("default").get(0);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("Expected paragraph");
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error("Expected text");
    text.insert(text.length, " remote");
    act(() => {
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
      Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(remote, basis));
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "" }),
      );
    });
    await waitFor(() => expect(activeHandoff.drain()).toBe(true));
    expect(settled).toHaveBeenCalled();
    expect(editor.state.doc.textContent).toBe("Alpha remote");
    unsubscribe();
    hook.unmount();
    first.awareness.destroy();
    first.doc.destroy();
    remote.destroy();
  });
});
