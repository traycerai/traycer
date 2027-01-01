import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { registerEditorInputDrain } from "@/editor-core/editor-input-drain";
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
  it("falls back on an outgoing fragment mutation during awareness teardown", async () => {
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
    act(() => {
      try {
        prepared.install();
      } catch (error) {
        prepared.fallback(error);
      }
    });
    first.awareness.off("update", onAwareness);
    expect(callbacks).toBeGreaterThan(0);
    await waitFor(() => expect(hook.result.current).not.toBe(editor));
    expect(hook.result.current?.state.doc.textContent).toBe("successor");
    expect(second.fragment.toJSON()).toContain("successor");
    expect(second.fragment.toJSON()).not.toContain("late outgoing");
    hook.unmount();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("falls back if an install transaction listener tries to dispatch a document transaction", async () => {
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
    const onTransaction = () =>
      editor.view.dispatch(editor.view.state.tr.insertText("bad"));
    editor.on("transaction", onTransaction);
    let fault: unknown;
    act(() => {
      try {
        prepared.install();
      } catch (error) {
        fault = error;
        prepared.fallback(error);
      }
    });
    editor.off("transaction", onTransaction);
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
    expect(second.awareness.getLocalState()?.cursor).toBeTruthy();
    act(() => view.dom.blur());
    expect(second.awareness.getLocalState()).toMatchObject({
      cursor: null,
      cursorText: null,
    });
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

  it("wakes a later handoff on settlement of the document the editor adopted", async () => {
    const first = body("Alpha one");
    const second = body("Alpha two");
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
    const active = handoff.current;
    if (editor === null || active === null)
      throw new Error("Expected editor handoff");
    const woke = vi.fn();
    const unsubscribe = active.onInputSettled(woke);
    const prepared = active.prepareInstall(second);
    if (prepared === null) throw new Error("Expected prepared handoff");
    act(() => prepared.install());
    expect(editor.state.doc.textContent).toBe("Alpha two");
    woke.mockClear();

    const finishImage = beginArtifactImageSettlement(editor);
    expect(active.drain()).toBe(false);
    act(() => finishImage());
    expect(woke).toHaveBeenCalledTimes(1);
    expect(active.drain()).toBe(true);
    unsubscribe();
    hook.unmount();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("keeps one callback reachable on the old document when a sibling moves to a successor", async () => {
    const first = body("Alpha one");
    const second = body("Alpha two");
    const user = { name: "Synthetic", color: "#112233" };
    const handoffs: EditorHandoff[] = [];
    const mount = () =>
      renderHook(() =>
        useCollabTileEditor({
          ...first,
          editable: true,
          user,
          onCommentShortcut: null,
          anchorScope: null,
          placeholderText: "Start",
          titlePlaceholderText: "Title",
          registerHandoff: (value) => {
            handoffs.push(value);
            return () => {};
          },
        }),
      );
    const mover = mount();
    const stayer = mount();
    await waitFor(() => {
      expect(mover.result.current).not.toBeNull();
      expect(stayer.result.current).not.toBeNull();
    });
    const movingEditor = mover.result.current;
    const stayingEditor = stayer.result.current;
    const movingHandoff = handoffs.at(0);
    const stayingHandoff = handoffs.at(-1);
    if (
      movingEditor === null ||
      stayingEditor === null ||
      movingHandoff === undefined ||
      stayingHandoff === undefined
    )
      throw new Error("Expected two registered editors");
    const wake = vi.fn();
    const stopMoving = movingHandoff.onInputSettled(wake);
    const stopStaying = stayingHandoff.onInputSettled(wake);
    const prepared = movingHandoff.prepareInstall(second);
    if (prepared === null) throw new Error("Expected prepared handoff");
    act(() => prepared.install());
    expect(movingEditor.state.doc.textContent).toBe("Alpha two");
    expect(stayingEditor.state.doc.textContent).toBe("Alpha one");

    act(() => beginArtifactImageSettlement(stayingEditor)());
    expect(wake).toHaveBeenCalledTimes(1);
    act(() => beginArtifactImageSettlement(movingEditor)());
    expect(wake).toHaveBeenCalledTimes(2);
    stopMoving();
    stopStaying();
    mover.unmount();
    stayer.unmount();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("keeps a managed live editor and rebuilds only destroyed or unmanaged bindings", async () => {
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
    const managedEditor = hook.result.current;
    hook.rerender({ binding: second });
    expect(hook.result.current).toBe(managedEditor);

    first.doc.destroy();
    hook.rerender({ binding: second });
    await waitFor(() => expect(hook.result.current).not.toBe(managedEditor));
    expect(hook.result.current?.state.doc.textContent).toBe("Alpha two");
    const rebuilt = hook.result.current;
    if (rebuilt === null) throw new Error("Expected rebuilt editor");
    expect(artifactCaretAwarenessKey.getState(rebuilt.state)).toBe(
      second.awareness,
    );
    hook.unmount();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();

    const legacyFirst = body("Legacy one");
    const legacySecond = body("Legacy two");
    const legacy = renderHook(
      ({ binding }) =>
        useCollabTileEditor({
          ...binding,
          editable: true,
          user,
          onCommentShortcut: null,
          anchorScope: null,
          placeholderText: "Start",
          titlePlaceholderText: "Title",
        }),
      { initialProps: { binding: legacyFirst } },
    );
    await waitFor(() => expect(legacy.result.current).not.toBeNull());
    const unmanagedEditor = legacy.result.current;
    legacy.rerender({ binding: legacySecond });
    await waitFor(() =>
      expect(legacy.result.current).not.toBe(unmanagedEditor),
    );
    expect(legacy.result.current?.state.doc.textContent).toBe("Legacy two");
    legacy.unmount();
    legacyFirst.awareness.destroy();
    legacySecond.awareness.destroy();
    legacyFirst.doc.destroy();
    legacySecond.doc.destroy();
  });

  it("refuses while composing and admits a no-op input", async () => {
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
    await waitFor(() => expect(answers.at(-1)).toBe(true));
    expect(active.drain()).toBe(true);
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
    expect(active.drain()).toBe(true);
    const answersBeforeTyping = answers.length;
    act(() => editor.view.dispatch(editor.view.state.tr.insertText("y", 3)));
    await waitFor(() => {
      expect(answers.length).toBeGreaterThan(answersBeforeTyping);
      expect(answers.at(-1)).toBe(true);
    });
    expect(first.fragment.toJSON()).toContain("xy");
    stop();
    hook.unmount();
    first.awareness.destroy();
    second.awareness.destroy();
    first.doc.destroy();
    second.doc.destroy();
  });

  it("admits a no-op input after a remote update", async () => {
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
    await waitFor(() => expect(answers.at(-1)).toBe(true));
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
    const answersBeforeRemoteUpdate = answers.length;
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
    await waitFor(() => {
      expect(answers.length).toBeGreaterThan(answersBeforeRemoteUpdate);
      expect(answers.at(-1)).toBe(true);
    });
    const answersBeforeTyping = answers.length;
    act(() => editor.view.dispatch(editor.view.state.tr.insertText("!", 3)));
    await waitFor(() => {
      expect(answers.length).toBeGreaterThan(answersBeforeTyping);
      expect(answers.at(-1)).toBe(true);
    });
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
