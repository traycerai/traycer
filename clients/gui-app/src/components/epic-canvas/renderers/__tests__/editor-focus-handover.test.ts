import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEditorFocusScope,
  type EditorFocusHandover,
} from "../editor-focus-handover";

const cleanups: Array<() => void> = [];

function mountEditor(content: string): Editor {
  return mountEditorIn(content, document.body);
}

function mountEditorIn(content: string, container: HTMLElement): Editor {
  const element = document.createElement("div");
  container.appendChild(element);
  const editor = new Editor({
    element,
    extensions: [StarterKit],
    content,
  });
  cleanups.push(() => {
    if (!editor.isDestroyed) editor.destroy();
    element.remove();
  });
  return editor;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function focusAndType(handover: EditorFocusHandover): Editor {
  const editor = mountEditor("<p>hello</p>");
  handover.observe(editor, () => true);
  editor.commands.setTextSelection(1);
  editor.view.dom.focus();
  expect(document.activeElement).toBe(editor.view.dom);
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  editor.commands.insertContent(" world");
  expect(editor.state.selection.from).toBe(12);
  return editor;
}

function remount(handover: EditorFocusHandover): Editor {
  const editor = mountEditor("<p>hello world and more</p>");
  handover.observe(editor, () => true);
  handover.restore(editor);
  expect(document.activeElement).toBe(editor.view.dom);
  return editor;
}

describe("createEditorFocusScope", () => {
  it("restores the caret the editor had at unmount, not at focus time", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const scope = createEditorFocusScope();
    cleanups.push(scope.clear);
    const handover = scope.forTile("t");

    const first = focusAndType(handover);
    first.unmount();

    expect(remount(handover).state.selection.from).toBe(12);
  });

  it("keeps a capture() that read a browser range ahead of the view state", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const scope = createEditorFocusScope();
    cleanups.push(scope.clear);
    const handover = scope.forTile("t");

    const first = focusAndType(handover);
    const text = first.view.dom.querySelector("p")?.firstChild;
    if (text === null || text === undefined) throw new Error("no text node");
    document.getSelection()?.collapse(text, 3);
    expect(first.state.selection.from).toBe(12);

    handover.capture(first);
    first.unmount();

    expect(remount(handover).state.selection.from).toBe(4);
  });

  it("captures a browser range ahead of the view state on involuntary focusout", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const scope = createEditorFocusScope();
    cleanups.push(scope.clear);
    const handover = scope.forTile("t");

    const first = focusAndType(handover);
    const text = first.view.dom.querySelector("p")?.firstChild;
    if (text === null || text === undefined) throw new Error("no text node");
    document.getSelection()?.setBaseAndExtent(text, 2, text, 5);
    expect(first.state.selection.from).toBe(12);

    const posSpy = vi.spyOn(first.view, "posAtDOM");
    // Simulate an involuntary DOM blur to document.body (e.g. temporary detach/inert).
    document.body.tabIndex = -1;
    document.body.focus();
    // `focusout` captured the ahead-of-state browser range once (anchor + head).
    expect(posSpy).toHaveBeenCalledTimes(2);
    posSpy.mockClear();

    await Promise.resolve();
    expect(document.activeElement).toBe(first.view.dom);
    expect(first.state.selection.from).toBe(3);
    expect(first.state.selection.to).toBe(6);
    // Refocusing inside restore() does not walk posAtDOM again on focusin.
    expect(posSpy).toHaveBeenCalledTimes(0);
  });

  it("captures a browser range ahead of the view state when observe tears down a live view", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const scope = createEditorFocusScope();
    cleanups.push(scope.clear);
    const handover = scope.forTile("t");

    const editor = mountEditor("<p>hello world</p>");
    const stopObserving = handover.observe(editor, () => true);
    editor.commands.setTextSelection(12);
    editor.view.dom.focus();

    const text = editor.view.dom.querySelector("p")?.firstChild;
    if (text === null || text === undefined) throw new Error("no text node");
    document.getSelection()?.collapse(text, 5);
    expect(editor.state.selection.from).toBe(12);
    expect(editor.view.isDestroyed).toBe(false);

    stopObserving();
    editor.destroy();

    expect(remount(handover).state.selection.from).toBe(6);
  });

  it("does not walk posAtDOM on focusin across click, Tab, tab switch, or another editor while preserving selection and scroll", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const scope = createEditorFocusScope();
    cleanups.push(scope.clear);

    const outsideButton = document.createElement("button");
    document.body.appendChild(outsideButton);
    cleanups.push(() => outsideButton.remove());

    const scroller = document.createElement("div");
    scroller.style.height = "120px";
    scroller.style.overflowY = "auto";
    document.body.appendChild(scroller);
    cleanups.push(() => scroller.remove());

    const handoverA = scope.forTile("tile-a");
    const handoverB = scope.forTile("tile-b");
    const editorA = mountEditorIn(
      "<p>alpha one</p><p>beta two</p><p>gamma three</p>",
      scroller,
    );
    const editorB = mountEditor("<p>other editor</p>");
    handoverA.observe(editorA, () => true);
    handoverB.observe(editorB, () => true);

    scroller.scrollTop = 180;
    editorA.view.dispatch(
      editorA.state.tr.setSelection(
        TextSelection.create(editorA.state.doc, 2, 7),
      ),
    );

    const paragraphs = editorA.view.dom.querySelectorAll("p");
    const firstText = paragraphs[0]?.firstChild;
    const thirdText = paragraphs[2]?.firstChild;
    if (!firstText || !thirdText) throw new Error("missing paragraph text");
    // Browser already holds a selection inside the editor as focus arrives.
    document.getSelection()?.setBaseAndExtent(firstText, 1, firstText, 6);

    const posSpyA = vi.spyOn(editorA.view, "posAtDOM");
    const posSpyB = vi.spyOn(editorB.view, "posAtDOM");

    // 1. Tab / programmatic focus from an outside control into editorA.
    outsideButton.focus();
    posSpyA.mockClear();
    editorA.view.dom.focus();
    expect(document.activeElement).toBe(editorA.view.dom);
    expect(posSpyA).toHaveBeenCalledTimes(0);
    expect(editorA.state.selection.from).toBe(2);
    expect(editorA.state.selection.to).toBe(7);
    expect(scroller.scrollTop).toBe(180);

    // 2. Pointer click into paragraph 3 from outside: browser places DOM caret and fires focusin.
    outsideButton.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    outsideButton.focus();
    posSpyA.mockClear();
    editorA.view.dom.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    editorA.view.dom.focus();
    document.getSelection()?.collapse(thirdText, 4);
    editorA.view.dom.dispatchEvent(
      new FocusEvent("focusin", { bubbles: true }),
    );
    expect(posSpyA).toHaveBeenCalledTimes(0);
    expect(document.getSelection()?.anchorNode).toBe(thirdText);
    expect(document.getSelection()?.anchorOffset).toBe(4);
    expect(scroller.scrollTop).toBe(180);

    // 3. Switching focus to another editor and back.
    posSpyA.mockClear();
    posSpyB.mockClear();
    editorB.view.dom.focus();
    expect(document.activeElement).toBe(editorB.view.dom);
    expect(posSpyB).toHaveBeenCalledTimes(0);
    editorA.view.dom.focus();
    expect(document.activeElement).toBe(editorA.view.dom);
    expect(posSpyA).toHaveBeenCalledTimes(0);
    expect(scroller.scrollTop).toBe(180);

    // 4. Tab switch away (capture) and back (restore): capture reads DOM once, restore's focusin walks 0 times.
    document.getSelection()?.collapse(thirdText, 3);
    posSpyA.mockClear();
    handoverA.capture(editorA);
    expect(posSpyA).toHaveBeenCalledTimes(2);
    posSpyA.mockClear();
    document.body.tabIndex = -1;
    document.body.focus();
    // Returning to the tab calls restore() -> view.focus() -> focusin.
    posSpyA.mockClear();
    handoverA.restore(editorA);
    expect(document.activeElement).toBe(editorA.view.dom);
    expect(posSpyA).toHaveBeenCalledTimes(0);
    expect(scroller.scrollTop).toBe(180);
  });
});
