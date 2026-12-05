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

function viewportBody(tail: string) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const paragraph = (text: string) => {
    const node = new Y.XmlElement("paragraph");
    node.insert(0, [new Y.XmlText(text)]);
    return node;
  };
  const diagram = new Y.XmlElement("mermaidBlock");
  diagram.setAttribute("code", "graph TD; A-->B");
  fragment.insert(0, [
    paragraph("A short introduction"),
    diagram,
    ...Array.from({ length: 25 }, (_, index) => paragraph(`Line ${index + 1}`)),
    paragraph(tail),
  ]);
  return { doc, fragment, awareness: new Awareness(doc) };
}

describe("collaborative tile editor handoff", () => {
  it.each(["editor", "linked-artifact index"])(
    "preserves the browser's scroll adjustment over the %s",
    async (surface) => {
      const outgoing = body("Old body");
      const successor = body("A longer successor body");
      const scroller = document.createElement("div");
      const registration: { handoff: EditorHandoff | null } = { handoff: null };
      const hook = renderHook(() =>
        useCollabTileEditor({
          ...outgoing,
          editable: true,
          user: { name: "Synthetic", color: "#112233" },
          onCommentShortcut: null,
          anchorScope: null,
          placeholderText: "Start",
          titlePlaceholderText: "Title",
          scrollContainerRef: { current: scroller },
          registerHandoff(handoff) {
            registration.handoff = handoff;
            return () => {
              registration.handoff = null;
            };
          },
        }),
      );
      await waitFor(() =>
        expect(hook.result.current?.state.doc.textContent).toBe("Old body"),
      );
      const editor = hook.result.current;
      const handoff = registration.handoff;
      if (editor === null || handoff === null)
        throw new Error("Expected editor handoff");
      document.body.append(scroller);
      const index = document.createElement("aside");
      index.textContent = "Linked artifacts";
      scroller.append(editor.view.dom, index);
      Object.defineProperty(scroller, "clientHeight", { value: 220 });
      scroller.scrollTop = 646;
      const nativeOffset = 998;
      const inEditor = surface === "editor";
      vi.spyOn(editor.view, "posAtCoords").mockReturnValue(
        inEditor ? { pos: 1, inside: 0 } : null,
      );
      const before = editor.state.doc;
      const coords = vi
        .spyOn(editor.view, "coordsAtPos")
        .mockImplementation(() => {
          if (editor.state.doc === before)
            return { top: 20, bottom: 40, left: 0, right: 100 };
          // Reading the mapped geometry flushes native anchoring. A small
          // remaining delta still needs to be applied to the new scroll offset.
          scroller.scrollTop = nativeOffset;
          return { top: 26, bottom: 46, left: 0, right: 100 };
        });
      const applyNativeScroll = () => {
        scroller.scrollTop = nativeOffset;
      };
      if (!inEditor) editor.on("transaction", applyNativeScroll);
      try {
        const proposal = handoff.prepareInstall(successor);
        if (proposal === null) throw new Error("Expected prepared install");
        act(() => proposal.install());
        expect(editor.state.doc.textContent).toBe("A longer successor body");
        expect(scroller.scrollTop).toBe(
          inEditor ? nativeOffset + 6 : nativeOffset,
        );
        if (!inEditor) expect(coords).not.toHaveBeenCalled();
      } finally {
        editor.off("transaction", applyNativeScroll);
        hook.unmount();
        outgoing.doc.destroy();
        successor.doc.destroy();
        scroller.remove();
      }
    },
  );

  it("keeps the viewport anchor on the hit side of an untouched Mermaid atom", async () => {
    const first = viewportBody("Unchanged tail");
    const successor = viewportBody("Edited tail");
    const user = { name: "Synthetic", color: "#112233" };
    const handoff: { current: EditorHandoff | null } = { current: null };
    const scroller = document.createElement("div");
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...first,
        editable: true,
        user,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        scrollContainerRef: { current: scroller },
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
      throw new Error("Expected editor handoff");
    document.body.append(scroller);
    scroller.append(editor.view.dom);
    Object.defineProperty(scroller, "clientHeight", { value: 220 });
    scroller.scrollTop = 63;
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({
      left: 0,
      right: 220,
      top: 0,
      bottom: 220,
      width: 220,
      height: 220,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(editor.view.dom, "getBoundingClientRect").mockReturnValue({
      left: 0,
      right: 220,
      top: 0,
      bottom: 2200,
      width: 220,
      height: 2200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const chartPosition = editor.state.doc.child(0).nodeSize;
    const hit = vi
      .spyOn(editor.view, "posAtCoords")
      .mockReturnValue({ pos: chartPosition, inside: chartPosition });
    const coords = vi
      .spyOn(editor.view, "coordsAtPos")
      .mockImplementation((position) => {
        const top = position === chartPosition + 1 ? 436 : 200;
        return { top, bottom: top + 20, left: 0, right: 100 };
      });
    const retained = editor;
    try {
      const prepared = handoff.current.prepareInstall(successor);
      if (prepared === null) throw new Error("Expected prepared install");
      act(() => prepared.install());
      expect(hit).toHaveBeenCalledTimes(1);
      expect(coords.mock.calls[0]?.[0]).toBe(chartPosition);
      expect(coords.mock.calls.at(-1)?.[0]).toBe(chartPosition);
      expect(scroller.scrollTop).toBe(63);
      expect(hook.result.current).toBe(retained);
      expect(editor.state.doc.child(1).attrs.code).toBe("graph TD; A-->B");
      expect(editor.state.doc.textContent).toContain("Edited tail");
    } finally {
      hook.unmount();
      first.awareness.destroy();
      successor.awareness.destroy();
      first.doc.destroy();
      successor.doc.destroy();
      scroller.remove();
    }
  });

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
    expect(answers.at(-1)).toBe(true);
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
    expect(answers.at(-1)).toBe(true);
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
