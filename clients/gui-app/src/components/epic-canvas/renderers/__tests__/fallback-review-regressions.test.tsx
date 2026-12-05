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
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import {
  ArtifactLinkPopover,
  ARTIFACT_LINK_CREATE_EVENT,
} from "@/editor-core/links/artifact-link-popover";
import { draftRangeTextMatches } from "@/lib/comments/draft-body-projection";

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
  const registration: { current: EditorHandoff | null } = { current: null };
  const registerHandoff = (value: EditorHandoff) => {
    registration.current = value;
    return () => {
      registration.current = null;
    };
  };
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
        registerHandoff,
      }),
    { initialProps: { binding: first } },
  );
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const editor = hook.result.current;
  if (editor === null || registration.current === null)
    throw new Error("Missing editor");
  return { hook, editor, registration, handoff: registration.current };
}

it("drains pending native text before projecting a successor blockquote", async () => {
  const first = body("Alpha");
  const next = body();
  const { hook, editor, handoff } = await open(first);
  document.body.append(editor.view.dom);
  try {
    const text = editor.view.dom.querySelector("p")?.firstChild;
    if (!(text instanceof Text)) throw new Error("Missing text");
    act(() => {
      editor.view.focus();
      window.getSelection()?.setBaseAndExtent(text, 5, text, 5);
      text.data = "Alpha!";
      expect(first.fragment.toJSON()).toBe("<paragraph>Alpha</paragraph>");
      expect(handoff.drain()).toBe(true);
      expect(first.fragment.toJSON()).toBe("<paragraph>Alpha!</paragraph>");
      const quote = new Y.XmlElement("blockquote");
      quote.insert(0, [paragraph("Alpha!")]);
      next.fragment.insert(0, [quote]);
      const prepared = handoff.prepareInstall(next);
      if (prepared === null) throw new Error("Missing proposal");
      prepared.install();
    });
    expect(editor.getHTML()).toContain(
      "<blockquote><p>Alpha!</p></blockquote>",
    );
  } finally {
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it("rebuilds on a secured replacement with the same Y.Doc even before React adopts its binding", async () => {
  const first = body("Outgoing");
  const fragment = first.doc.getXmlFragment("successor");
  fragment.insert(0, [paragraph("Secured")]);
  const next = {
    doc: first.doc,
    fragment,
    awareness: new Awareness(first.doc),
  };
  const { hook, editor, handoff, registration } = await open(first);
  const onTransaction = () => {
    throw new Error("Synthetic subscriber fault");
  };
  editor.on("transaction", onTransaction);
  try {
    const prepared = handoff.prepareInstall(next);
    if (prepared === null) throw new Error("Missing proposal");
    act(() => {
      try {
        prepared.install();
      } catch (error) {
        prepared.fallback(error);
      }
    });
    await waitFor(() => {
      expect(hook.result.current).not.toBe(editor);
      expect(hook.result.current).not.toBeNull();
    });
    expect({
      ownsSecured: registration.current?.ownsBinding(next),
      editorBody: hook.result.current?.getText(),
    }).toEqual({ ownsSecured: true, editorBody: "Secured" });
  } finally {
    editor.off("transaction", onTransaction);
    hook.unmount();
    next.awareness.destroy();
    first.doc.destroy();
  }
});

it.each(["remote", "handoff"] as const)(
  "keeps link creation targeted on the selected text through a %s prepend",
  async (mode) => {
    const first = body("Alpha target");
    const next = body("Peer block", "Alpha target");
    const peer = new Y.Doc();
    const { hook, editor, handoff } = await open(first);
    const openLink = () => undefined;
    const onOpenChange = () => undefined;
    const view = render(
      <>
        <EditorContent editor={editor} />
        <ArtifactLinkPopover
          editor={editor}
          editable
          scrollContainer={null}
          openLink={openLink}
          onOpenChange={onOpenChange}
        />
      </>,
    );
    vi.spyOn(editor.view, "coordsAtPos").mockImplementation(() => ({
      left: 10,
      right: 12,
      top: 10,
      bottom: 20,
    }));
    try {
      act(() => {
        editor.view.focus();
        editor.commands.setTextSelection({ from: 1, to: 6 });
        editor.view.dom.dispatchEvent(new Event(ARTIFACT_LINK_CREATE_EVENT));
      });
      const url = await screen.findByRole<HTMLInputElement>("textbox", {
        name: "Link URL",
      });
      fireEvent.change(url, { target: { value: "#synthetic-target" } });
      fireEvent.change(
        screen.getByRole("textbox", { name: "Link display text" }),
        { target: { value: "Alpha revised" } },
      );
      expect(document.activeElement).toBe(url);
      if (mode === "remote") {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
        const basis = Y.encodeStateVector(first.doc);
        peer.getXmlFragment("default").insert(0, [paragraph("Peer block")]);
        act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
      } else {
        expect(handoff.drain()).toBe(true);
        const prepared = handoff.prepareInstall(next);
        if (prepared === null) throw new Error("Missing proposal");
        act(() => prepared.install());
        hook.rerender({ binding: next });
        expect(hook.result.current).toBe(editor);
      }
      await act(async () => {});
      const form = url.closest("form");
      if (form === null || !form.isConnected)
        throw new Error("Expected retained link form");
      fireEvent.submit(form);
      const actual = [...editor.view.dom.querySelectorAll("a")].map(
        (anchor) => anchor.textContent,
      );
      expect({ links: actual, text: editor.getText() }).toEqual({
        links: ["Alpha revised"],
        text: "Peer block\n\nAlpha revised target",
      });
    } finally {
      view.unmount();
      hook.unmount();
      first.doc.destroy();
      next.doc.destroy();
      peer.destroy();
      vi.restoreAllMocks();
    }
  },
);

it("validates a selected range starting at an empty paragraph boundary", async () => {
  const first = body("", "Alpha");
  const { hook, editor } = await open(first);
  try {
    const doc = editor.state.doc;
    const range = { from: 1, to: 8 };
    const quote = doc.textBetween(range.from, range.to, " ");
    expect(quote).toBe(" Alpha");
    expect(draftRangeTextMatches(doc, { ...range, quotedText: quote })).toBe(
      true,
    );
  } finally {
    hook.unmount();
    first.doc.destroy();
  }
});

it("withdraws successor presence when the retained editor faults and its tile closes before a rebuild mounts", async () => {
  const first = body("Outgoing");
  const next = body("Secured");
  const { hook, handoff } = await open(first);
  const prepared = handoff.prepareInstall(next);
  if (prepared === null) throw new Error("Missing proposal");
  const onPresence = () => {
    next.awareness.off("update", onPresence);
    next.fragment.insert(0, [paragraph("Peer")]);
  };
  next.awareness.on("update", onPresence);
  try {
    act(() => {
      expect(() => {
        try {
          prepared.install();
        } catch (error) {
          prepared.fallback(error);
          throw error;
        }
      }).toThrow("Binding changed during handoff");
      hook.unmount();
    });
    expect(next.fragment.toJSON()).toBe(
      "<paragraph>Peer</paragraph><paragraph>Secured</paragraph>",
    );
    expect(next.awareness.getLocalState()?.user ?? null).toBeNull();
  } finally {
    next.awareness.off("update", onPresence);
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});
