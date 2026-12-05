import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { EditorContent } from "@tiptap/react";
import { expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { useCollabTileEditor } from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import {
  ArtifactLinkPopover,
  ARTIFACT_LINK_CREATE_EVENT,
} from "@/editor-core/links/artifact-link-popover";

function paragraph(value: string) {
  const block = new Y.XmlElement("paragraph");
  if (value !== "") block.insert(0, [new Y.XmlText(value)]);
  return block;
}
function body(...values: string[]) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, values.map(paragraph));
  return { doc, fragment, awareness: new Awareness(doc) };
}
async function open(first: {
  doc: Y.Doc;
  fragment: Y.XmlFragment;
  awareness: Awareness;
}) {
  const user = { name: "Synthetic", color: "#112233" };
  const hook = renderHook(
    ({ binding }) =>
      useCollabTileEditor({
        ...binding,
        editable: true,
        user,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Write",
        titlePlaceholderText: "Title",
      }),
    { initialProps: { binding: first } },
  );
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const editor = hook.result.current;
  if (editor === null) throw new Error("Missing editor");
  return { hook, editor };
}

function inlineText(fragment: Y.XmlFragment) {
  const block = fragment.get(0);
  if (!(block instanceof Y.XmlElement)) throw new Error("Missing paragraph");
  const text = block.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("Missing text");
  return text;
}

it.each(["remote"] as const)(
  "keeps typed URL on an untouched link with two independent edits around it: %s",
  async (mode) => {
    const first = body("left Alpha right");
    const peer = new Y.Doc();
    const candidate =
      mode === "handoff-shared-lineage"
        ? {
            doc: peer,
            fragment: peer.getXmlFragment("default"),
            awareness: new Awareness(peer),
          }
        : body("north Alpha south");
    try {
      inlineText(first.fragment).format(5, 5, { link: { href: "#seed" } });
      inlineText(candidate.fragment).format(6, 5, {
        link: { href: "#seed" },
      });
      const { hook, editor, handoff } = await open(first);
      const view = render(
        <>
          <EditorContent editor={editor} />
          <ArtifactLinkPopover
            editor={editor}
            editable
            scrollContainer={null}
            openLink={() => undefined}
            onOpenChange={() => undefined}
          />
        </>,
      );
      const coords = vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({
        left: 10,
        right: 12,
        top: 10,
        bottom: 20,
      });
      try {
        act(() => {
          editor.view.focus();
          editor.commands.setTextSelection(8);
          editor.view.dom.dispatchEvent(new Event(ARTIFACT_LINK_CREATE_EVENT));
        });
        const input = await screen.findByRole<HTMLInputElement>("textbox", {
          name: "Link URL",
        });
        fireEvent.change(input, { target: { value: "#unsent" } });
        expect(input.value).toBe("#unsent");

        Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
        const basis = Y.encodeStateVector(first.doc);
        peer.transact(() => {
          const text = inlineText(peer.getXmlFragment("default"));
          text.delete(11, 5);
          text.insert(11, "south");
          text.delete(0, 4);
          text.insert(0, "north");
        });
        act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
        expect(editor.state.doc.textContent).toBe("north Alpha south");
        expect(editor.view.dom.querySelector("a")?.textContent).toBe("Alpha");
        const retained = screen.queryByRole<HTMLInputElement>("textbox", {
          name: "Link URL",
        });
        expect(retained?.value).toBe("#unsent");
        const form = retained?.closest("form");
        if (!form) throw new Error("Missing link form");
        fireEvent.submit(form);
        expect(
          editor.view.dom.querySelector('a[data-link-href="#unsent"]')
            ?.textContent,
        ).toBe("Alpha");
      } finally {
        coords.mockRestore();
        view.unmount();
        hook.unmount();
      }
    } finally {
      first.awareness.destroy();
      candidate.awareness.destroy();
      first.doc.destroy();
      if (candidate.doc !== peer) candidate.doc.destroy();
      peer.destroy();
    }
  },
);

it.each(["remote"] as const)(
  "keeps a focused caret inside a surviving word across independent peer edits: %s",
  async (mode) => {
    const first = body("left Alpha right");
    const peer = new Y.Doc();
    const candidate = {
      doc: peer,
      fragment: peer.getXmlFragment("default"),
      awareness: new Awareness(peer),
    };
    const { hook, editor, handoff } = await open(first);
    const view = render(<EditorContent editor={editor} />);
    const coords = vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({
      left: 10,
      right: 12,
      top: 10,
      bottom: 20,
    });
    try {
      act(() => {
        editor.view.focus();
        editor.commands.setTextSelection(8);
      });
      expect(editor.state.selection.head).toBe(8);
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
      const basis = Y.encodeStateVector(first.doc);
      peer.transact(() => {
        const text = inlineText(candidate.fragment);
        text.delete(11, 5);
        text.insert(11, "south");
        text.delete(0, 4);
        text.insert(0, "north");
      });
      act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
      act(() => editor.view.dispatch(editor.state.tr.insertText("!")));
      expect(editor.state.doc.textContent).toBe("north Al!pha south");
      const written = mode === "remote" ? first.fragment : candidate.fragment;
      expect(inlineText(written).toString()).toBe("north Al!pha south");
    } finally {
      coords.mockRestore();
      view.unmount();
      hook.unmount();
      first.awareness.destroy();
      candidate.awareness.destroy();
      first.doc.destroy();
      peer.destroy();
    }
  },
);
