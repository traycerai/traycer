import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "../use-collab-tile-editor";

function body(first: string, second: string) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  for (const text of [first, second]) {
    const paragraph = new Y.XmlElement("paragraph");
    const content = new Y.XmlText();
    content.insert(0, text);
    paragraph.insert(0, [content]);
    fragment.insert(fragment.length, [paragraph]);
  }
  return { doc, fragment, awareness: new Awareness(doc) };
}

describe("unread main editor input during handoff", () => {
  it("does not treat an unread formatting change as an empty composition", async () => {
    const first = body("Alpha", "Beta");
    const next = body("Alpha remote", "Beta");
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
    act(() => {
      editor.view.focus();
      const paragraph = editor.view.dom.querySelector("p");
      if (paragraph === null) throw new Error("Expected paragraph");
      editor.view.dom.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          data: "",
          inputType: "insertFromComposition",
        }),
      );
      paragraph.innerHTML = "<strong>Alpha</strong>";
      editor.view.dom.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          data: "",
          inputType: "insertFromComposition",
        }),
      );
      expect(handoff.current?.prepareInstall(next)).toBeNull();
    });
    await waitFor(() =>
      expect(
        editor.state.doc.firstChild?.firstChild?.marks.some(
          (mark) => mark.type.name === "bold",
        ),
      ).toBe(true),
    );
    hook.unmount();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });

  it("admits a changed successor after an empty composition input with no DOM change", async () => {
    const first = body("Alpha", "Beta");
    const next = body("Alpha remote", "Beta");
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
    act(() => {
      editor.view.focus();
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
      editor.view.dom.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          data: "",
          inputType: "insertFromComposition",
        }),
      );
      editor.view.dom.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          data: "",
          inputType: "insertFromComposition",
        }),
      );
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "" }),
      );
    });
    const prepared = handoff.current.prepareInstall(next);
    expect(prepared).not.toBeNull();
    prepared?.dispose();
    hook.unmount();
    first.awareness.destroy();
    next.awareness.destroy();
    first.doc.destroy();
    next.doc.destroy();
  });

  it.each([
    ["identical", "Alpha", "Beta"],
    ["other paragraph changed", "Alpha", "Beta remote"],
    ["same text changed", "Alpha remote", "Beta"],
  ])(
    "preserves input once when the successor is %s",
    async (_scenario, firstText, secondText) => {
      const first = body("Alpha", "Beta");
      const next = body(firstText, secondText);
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
      const view = editor.view;
      document.body.append(view.dom);
      act(() => {
        view.focus();
        view.dom.dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true }),
        );
        view.dom.dispatchEvent(
          new CompositionEvent("compositionend", { bubbles: true, data: "" }),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      const outgoingBefore = Y.encodeStateAsUpdate(first.doc);
      const text = view.dom.querySelector("p")?.firstChild;
      if (!(text instanceof Text)) throw new Error("Expected text node");
      window
        .getSelection()
        ?.setBaseAndExtent(text, text.length, text, text.length);
      const sameNodeChanged = firstText.includes("remote");
      act(() => {
        view.dom.dispatchEvent(
          new InputEvent("beforeinput", {
            bubbles: true,
            data: "!",
            inputType: "insertText",
          }),
        );
        text.data = "Alpha!";
        view.dom.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            data: "!",
            inputType: "insertText",
          }),
        );
        const prepared = handoff.current?.prepareInstall(next);
        if (sameNodeChanged) {
          expect(prepared).toBeNull();
        } else {
          if (prepared === null || prepared === undefined)
            throw new Error("Expected prepared install");
          prepared.install();
        }
      });
      if (sameNodeChanged) {
        await waitFor(() => expect(first.fragment.toJSON()).toContain("!"));
        const carried = body("Alpha! remote", "Beta");
        const prepared = handoff.current.prepareInstall(carried);
        if (prepared === null) throw new Error("Expected retry install");
        act(() => prepared.install());
        expect(carried.fragment.toJSON()).toContain("!");
        carried.awareness.destroy();
        carried.doc.destroy();
      } else {
        await waitFor(() =>
          expect(editor.state.doc.textContent).toContain("!"),
        );
        expect(Y.encodeStateAsUpdate(first.doc)).toEqual(outgoingBefore);
        expect(next.fragment.toJSON()).toContain("!");
      }
      expect(editor.view).toBe(view);
      expect(editor.state.doc.textContent.match(/!/g)).toHaveLength(1);
      if (firstText.includes("remote"))
        expect(editor.state.doc.textContent).toContain("remote");
      hook.unmount();
      first.awareness.destroy();
      next.awareness.destroy();
      first.doc.destroy();
      next.doc.destroy();
    },
  );
});
