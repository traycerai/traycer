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
import { CellSelection } from "@tiptap/pm/tables";

function paragraph(value: string) {
  const block = new Y.XmlElement("paragraph");
  if (value !== "") block.insert(0, [new Y.XmlText(value)]);
  return block;
}
interface CollaborationBody {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  readonly awareness: Awareness;
}

function body(...values: string[]): CollaborationBody {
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

function table(...values: string[]) {
  const result = new Y.XmlElement("table");
  const row = new Y.XmlElement("tableRow");
  row.insert(
    0,
    values.map((value) => {
      const cell = new Y.XmlElement("tableCell");
      cell.insert(0, [paragraph(value)]);
      return cell;
    }),
  );
  result.insert(0, [row]);
  return result;
}

it("can hand off when a selected rectangle's endpoints are in different successor tables", async () => {
  const first = body();
  first.fragment.insert(0, [table("Alpha first", "Bravo second")]);
  const next = body();
  next.fragment.insert(0, [table("Alpha first"), table("Bravo second")]);
  const { hook, editor, handoff } = await open(first);
  const view = render(<EditorContent editor={editor} />);
  try {
    const offsets: number[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "tableCell") offsets.push(pos);
    });
    act(() =>
      editor.view.dispatch(
        editor.state.tr.setSelection(
          CellSelection.create(editor.state.doc, offsets[0], offsets[1]),
        ),
      ),
    );
    expect(handoff.drain()).toBe(true);
    const proposal = handoff.prepareInstall(next);
    expect(proposal, "valid successor with two separate tables").not.toBeNull();
    if (proposal === null) throw new Error("Missing proposal");
    act(() => proposal.install());
    expect(editor.view.dom.querySelectorAll("table")).toHaveLength(2);
  } finally {
    view.unmount();
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it.each(["remote", "handoff", "same-text-after-remote"] as const)(
  "keeps a pending create link URL with an insertion inside its selected text: %s",
  async (mode) => {
    const first = body("Alpha target");
    const next = body("Alxpha target");
    const peer = new Y.Doc();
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
    const coords = vi
      .spyOn(editor.view, "coordsAtPos")
      .mockReturnValue({ left: 10, right: 12, top: 10, bottom: 20 });
    try {
      act(() => {
        editor.view.focus();
        editor.commands.setTextSelection({ from: 1, to: 6 });
        editor.view.dom.dispatchEvent(new Event(ARTIFACT_LINK_CREATE_EVENT));
      });
      const url = await screen.findByRole<HTMLInputElement>("textbox", {
        name: "Link URL",
      });
      fireEvent.change(url, { target: { value: "#kept-draft" } });
      if (mode !== "handoff") {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
        const basis = Y.encodeStateVector(first.doc);
        const block = peer.getXmlFragment("default").get(0);
        if (!(block instanceof Y.XmlElement)) throw new Error("Missing block");
        const text = block.get(0);
        if (!(text instanceof Y.XmlText)) throw new Error("Missing text");
        text.insert(2, "x");
        act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
        expect(url.isConnected).toBe(true);
        expect(
          screen.getByRole<HTMLInputElement>("textbox", {
            name: "Link display text",
          }).value,
        ).toBe("Alxpha");
      }
      if (mode !== "remote") {
        expect(handoff.drain()).toBe(true);
        const proposal = handoff.prepareInstall(next);
        if (proposal === null) throw new Error("Missing proposal");
        act(() => proposal.install());
      }
      const form = url.closest("form");
      expect({
        formConnected: form?.isConnected ?? false,
        url: url.value,
      }).toEqual({ formConnected: true, url: "#kept-draft" });
      if (form === null) throw new Error("Missing form");
      fireEvent.submit(form);
      const link = editor.view.dom.querySelector("a[data-link-href]");
      expect([link?.textContent, link?.getAttribute("data-link-href")]).toEqual(
        ["Alxpha", "#kept-draft"],
      );
    } finally {
      coords.mockRestore();
      view.unmount();
      hook.unmount();
      peer.destroy();
      first.doc.destroy();
      next.doc.destroy();
    }
  },
);

function install(handoff: EditorHandoff, next: CollaborationBody) {
  expect(handoff.drain()).toBe(true);
  const proposal = handoff.prepareInstall(next);
  if (proposal === null) throw new Error("Missing proposal");
  act(() => proposal.install());
}

it.each(["ordinary", "handoff"] as const)(
  "keeps the typed link URL when its emoji label survives: %s",
  async (mode) => {
    const first = body("Alpha 😀 target");
    const next = body("Alpha 😀 target");
    const { hook, editor, handoff } = await open(first);
    const mounted = render(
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
    const coords = vi
      .spyOn(editor.view, "coordsAtPos")
      .mockReturnValue({ left: 10, right: 12, top: 10, bottom: 20 });
    try {
      act(() => {
        editor.view.focus();
        editor.commands.setTextSelection({ from: 1, to: 9 });
        editor.view.dom.dispatchEvent(new Event(ARTIFACT_LINK_CREATE_EVENT));
      });
      const url = await screen.findByRole<HTMLInputElement>("textbox", {
        name: "Link URL",
      });
      fireEvent.change(url, { target: { value: "#synthetic-draft" } });
      if (mode === "handoff") install(handoff, next);
      else act(() => first.fragment.insert(1, [paragraph("Synthetic tail")]));
      expect(screen.queryByRole("textbox", { name: "Link URL" })).toBe(url);
      expect(url.value).toBe("#synthetic-draft");
      const form = url.closest("form");
      if (form === null) throw new Error("Expected form");
      fireEvent.submit(form);
      expect(
        editor.view.dom.querySelector("a[data-link-href]")?.textContent,
      ).toBe("Alpha 😀");
    } finally {
      coords.mockRestore();
      mounted.unmount();
      hook.unmount();
      first.doc.destroy();
      next.doc.destroy();
    }
  },
);
