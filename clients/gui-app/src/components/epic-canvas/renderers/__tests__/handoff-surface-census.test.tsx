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
import { observeEditorHandoff } from "@/editor-core/editor-handoff-events";
import {
  ArtifactLinkPopover,
  ARTIFACT_LINK_CREATE_EVENT,
} from "@/editor-core/links/artifact-link-popover";
import { CellSelection } from "@tiptap/pm/tables";
import { ArtifactToolbar } from "@/editor-core/toolbar/artifact-toolbar";
import { applyCommentDecorationSnapshot } from "@/editor-core/extensions/comment-decorations-extension";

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

it.each(["remote", "handoff"] as const)(
  "retires a create form when the selected entire paragraph is replaced: %s",
  async (mode) => {
    const first = body("Alpha target", "Tail");
    const next = body("Bravo target", "Tail");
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
    const coords = vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({
      left: 10,
      right: 12,
      top: 10,
      bottom: 20,
    });
    try {
      act(() => {
        editor.view.focus();
        editor.commands.setTextSelection({ from: 1, to: 6 });
        editor.view.dom.dispatchEvent(new Event(ARTIFACT_LINK_CREATE_EVENT));
      });
      const url = await screen.findByRole<HTMLInputElement>("textbox", {
        name: "Link URL",
      });
      fireEvent.change(url, { target: { value: "#synthetic-link" } });
      if (mode === "remote") {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
        const basis = Y.encodeStateVector(first.doc);
        peer.transact(() => {
          const fragment = peer.getXmlFragment("default");
          fragment.delete(0, 1);
          fragment.insert(0, [paragraph("Bravo target")]);
        });
        act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
      } else {
        expect(handoff.drain()).toBe(true);
        const prepared = handoff.prepareInstall(next);
        if (prepared === null) throw new Error("Missing proposal");
        act(() => prepared.install());
      }
      const form = url.closest("form");
      if (form !== null && form.isConnected) fireEvent.submit(form);
      expect({
        keptForm: form?.isConnected ?? false,
        linkCount: editor.view.dom.querySelectorAll("a[data-link-href]").length,
        body: editor.getText(),
      }).toEqual({
        keptForm: false,
        linkCount: 0,
        body: "Bravo target\n\nTail",
      });
    } finally {
      coords.mockRestore();
      view.unmount();
      hook.unmount();
      first.doc.destroy();
      next.doc.destroy();
      peer.destroy();
    }
  },
);

it("refreshes the real toolbar formatting controls when the successor presents marked text", async () => {
  const first = body("Alpha target");
  const next = body("Alpha target");
  const text = (next.fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
  text.format(0, 5, { bold: {} });
  const { hook, editor, handoff } = await open(first);
  const coords = vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({
    left: 10,
    right: 12,
    top: 10,
    bottom: 20,
  });
  const view = render(
    <>
      <EditorContent editor={editor} />
      <ArtifactToolbar
        className={undefined}
        editor={editor}
        scrollTarget={null}
        commentAction={null}
        quoteAction={null}
        suppressBubbleMenu={false}
      />
    </>,
  );
  try {
    act(() => {
      editor.view.focus();
      editor.commands.setTextSelection({ from: 1, to: 6 });
    });
    const button = await screen.findByRole("button", { name: "Bold" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    const prepared = handoff.prepareInstall(next);
    if (prepared === null) throw new Error("Missing proposal");
    act(() => prepared.install());
    expect(editor.isActive("bold")).toBe(true);
    expect(
      screen.getByRole("button", { name: "Bold" }).getAttribute("aria-pressed"),
    ).toBe("true");
  } finally {
    view.unmount();
    coords.mockRestore();
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it("keeps visible resolved-thread and draft decorations in the installed state", async () => {
  const first = body("Alpha target");
  const next = body("Alpha target");
  for (const binding of [first, next]) {
    const text = (binding.fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    text.format(0, 5, { threadAnchor: { threadId: "synthetic-thread" } });
  }
  const { hook, editor, handoff } = await open(first);
  try {
    act(() =>
      applyCommentDecorationSnapshot(editor, {
        activeThreadId: null,
        hoverThreadId: null,
        flashThreadId: null,
        liveThreadIds: new Set(["synthetic-thread"]),
        resolvedThreadIds: new Set(["synthetic-thread"]),
        draftRange: { from: 7, to: 13 },
      }),
    );
    expect(
      editor.view.dom.querySelector('[data-resolved="true"]')?.textContent,
    ).toBe("Alpha");
    expect(
      editor.view.dom.querySelector(".thread-anchor-draft")?.textContent,
    ).toBe("target");
    const prepared = handoff.prepareInstall(next);
    if (prepared === null) throw new Error("Missing proposal");
    act(() => prepared.install());
    expect({
      resolved: editor.view.dom.querySelector('[data-resolved="true"]')
        ?.textContent,
      draft: editor.view.dom.querySelector(".thread-anchor-draft")?.textContent,
    }).toEqual({ resolved: "Alpha", draft: "target" });
  } finally {
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it("reports the outcome of the tracked late-awareness fault independently of the notification assertion", async () => {
  const first = body("Old");
  const next = body("Next");
  const { hook, editor, handoff } = await open(first);
  const proposal = handoff.prepareInstall(next);
  if (proposal === null) throw new Error("Missing proposal");
  let edited = false;
  const onAwareness = () => {
    if (edited) return;
    edited = true;
    next.fragment.insert(0, [paragraph("Peer")]);
  };
  first.awareness.on("update", onAwareness);
  const outcomes: string[] = [];
  const stop = observeEditorHandoff(editor, (documents) => {
    outcomes.push(documents?.failed ? "failed" : "success");
    editor.commands.setTextSelection(2);
  });
  try {
    act(() => {
      try {
        proposal.install();
      } catch (error) {
        proposal.fallback(error);
      }
    });
    expect({
      edited,
      body: editor.isDestroyed
        ? hook.result.current?.getText()
        : editor.getText(),
      written: next.fragment.toJSON(),
    }).toEqual({
      edited: true,
      body: "Peer\n\nNext",
      written: "<paragraph>Peer</paragraph><paragraph>Next</paragraph>",
    });
    expect(outcomes).toEqual(["failed"]);
  } finally {
    stop();
    first.awareness.off("update", onAwareness);
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it.each(["remote", "handoff"] as const)(
  "does not move a stale pre-replacement drag over the successor: %s",
  async (mode) => {
    const first = body("Alpha target", "Tail");
    const next = body("Bravo target", "Tail");
    const peer = new Y.Doc();
    const { hook, editor, handoff } = await open(first);
    const view = render(<EditorContent editor={editor} />);
    const hit = vi
      .spyOn(editor.view, "posAtCoords")
      .mockReturnValue({ pos: 2, inside: 0 });
    const coords = vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({
      left: 10,
      right: 12,
      top: 10,
      bottom: 20,
    });
    const clipboard = new Map<string, string>();
    const dataTransfer = {
      files: [],
      effectAllowed: "uninitialized",
      clearData: () => clipboard.clear(),
      setData: (key: string, value: string) => clipboard.set(key, value),
      getData: (key: string) => clipboard.get(key) ?? "",
    };
    try {
      act(() => {
        editor.view.focus();
        editor.commands.setTextSelection({ from: 1, to: 6 });
      });
      const target = editor.view.dom.querySelector("p");
      if (target === null) throw new Error("Missing target");
      fireEvent.dragStart(target, { dataTransfer });
      expect(clipboard.get("text/plain")).toBe("Alpha");
      expect(editor.view.dragging?.slice.content.firstChild?.textContent).toBe(
        "Alpha",
      );
      if (mode === "remote") {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
        const basis = Y.encodeStateVector(first.doc);
        peer.transact(() => {
          const fragment = peer.getXmlFragment("default");
          fragment.delete(0, 1);
          fragment.insert(0, [paragraph("Bravo target")]);
        });
        act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
      } else {
        const prepared = handoff.prepareInstall(next);
        if (prepared === null) throw new Error("Missing proposal");
        act(() => prepared.install());
      }
      hit.mockReturnValue({
        pos: editor.state.doc.content.size - 1,
        inside: 14,
      });
      fireEvent.drop(editor.view.dom, { dataTransfer });
      const newFirstParagraph = editor.state.doc.firstChild?.textContent;
      expect(newFirstParagraph).toBe("Bravo target");
      if (mode === "handoff")
        expect(editor.getText()).toBe("Bravo target\n\nTail");
    } finally {
      coords.mockRestore();
      hit.mockRestore();
      view.unmount();
      hook.unmount();
      first.doc.destroy();
      next.doc.destroy();
      peer.destroy();
    }
  },
);

it("leaves a known successor update intact when failure notification dispatches a selection change", async () => {
  const first = body("Old");
  const next = body("Next");
  const { hook, editor, handoff } = await open(first);
  const proposal = handoff.prepareInstall(next);
  if (proposal === null) throw new Error("Missing proposal");
  const outcomes: string[] = [];
  const stop = observeEditorHandoff(editor, (documents) => {
    outcomes.push(documents?.failed ? "failed" : "success");
    editor.commands.setTextSelection(2);
  });
  try {
    next.fragment.insert(0, [paragraph("Peer")]);
    act(() => {
      try {
        proposal.install();
      } catch (error) {
        proposal.fallback(error);
      }
    });
    expect(outcomes).toEqual(["failed"]);
    expect(next.fragment.toJSON()).toEqual(
      "<paragraph>Peer</paragraph><paragraph>Next</paragraph>",
    );
    await waitFor(() =>
      expect(hook.result.current?.getText()).toBe("Peer\n\nNext"),
    );
  } finally {
    stop();
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it("keeps a focused rectangular table selection on a changed successor", async () => {
  const first = body();
  const next = body("Intro");
  function table() {
    const table = new Y.XmlElement("table");
    const rows = [
      ["AA", "BB"],
      ["CC", "DD"],
    ].map((names) => {
      const row = new Y.XmlElement("tableRow");
      row.insert(
        0,
        names.map((name) => {
          const cell = new Y.XmlElement("tableCell");
          cell.insert(0, [paragraph(name)]);
          return cell;
        }),
      );
      return row;
    });
    table.insert(0, rows);
    return table;
  }
  first.fragment.insert(0, [table()]);
  next.fragment.insert(1, [table()]);
  const { hook, editor, handoff } = await open(first);
  const view = render(<EditorContent editor={editor} />);
  try {
    const offsets: number[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "tableCell") offsets.push(pos);
    });
    const before = CellSelection.create(
      editor.state.doc,
      offsets[3],
      offsets[0],
    );
    act(() => {
      editor.view.focus();
      editor.view.dispatch(editor.state.tr.setSelection(before));
    });
    expect(editor.view.dom.querySelectorAll(".selectedCell")).toHaveLength(4);
    expect(handoff.drain()).toBe(true);
    expect(editor.state.selection).toBeInstanceOf(CellSelection);
    const prepared = handoff.prepareInstall(next);
    if (prepared === null) throw new Error("Missing proposal");
    act(() => prepared.install());
    expect(editor.state.selection).toBeInstanceOf(CellSelection);
    expect(editor.view.dom.querySelectorAll(".selectedCell")).toHaveLength(4);
  } finally {
    view.unmount();
    hook.unmount();
    first.doc.destroy();
    next.doc.destroy();
  }
});

it.each(["remote", "handoff"] as const)(
  "retains a dirty link field and adopts the successor value of its untouched field: %s",
  async (mode) => {
    const first = body("Alpha target");
    const next = body("Alpha target");
    const peer = new Y.Doc();
    function mark(fragment: Y.XmlFragment, href: string) {
      const block = fragment.get(0);
      if (!(block instanceof Y.XmlElement))
        throw new Error("Missing paragraph");
      const text = block.get(0);
      if (!(text instanceof Y.XmlText)) throw new Error("Missing text");
      text.format(0, 5, { link: { href } });
    }
    mark(first.fragment, "#old-href");
    mark(next.fragment, "#peer-href");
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
    const coords = vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({
      left: 10,
      right: 12,
      top: 10,
      bottom: 20,
    });
    try {
      act(() => {
        editor.view.focus();
        editor.commands.setTextSelection(3);
        editor.view.dom.dispatchEvent(new Event(ARTIFACT_LINK_CREATE_EVENT));
      });
      const url = await screen.findByRole<HTMLInputElement>("textbox", {
        name: "Link URL",
      });
      expect(url.value).toBe("#old-href");
      fireEvent.change(
        screen.getByRole("textbox", { name: "Link display text" }),
        {
          target: { value: "Alpha revised" },
        },
      );
      if (mode === "remote") {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
        const basis = Y.encodeStateVector(first.doc);
        mark(peer.getXmlFragment("default"), "#peer-href");
        act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
      } else {
        const prepared = handoff.prepareInstall(next);
        if (prepared === null) throw new Error("Missing proposal");
        act(() => prepared.install());
      }
      const input = screen.getByRole<HTMLInputElement>("textbox", {
        name: "Link URL",
      });
      const form = input.closest("form");
      if (form === null) throw new Error("Missing form");
      fireEvent.submit(form);
      const anchor = editor.view.dom.querySelector("a[data-link-href]");
      expect({
        text: anchor?.textContent,
        href: anchor?.getAttribute("data-link-href"),
      }).toEqual({
        text: "Alpha revised",
        href: "#peer-href",
      });
    } finally {
      coords.mockRestore();
      view.unmount();
      hook.unmount();
      first.doc.destroy();
      next.doc.destroy();
      peer.destroy();
    }
  },
);

it.each(["remote", "handoff"] as const)(
  "does not open a different link from a pending hover after offsets move: %s",
  async (mode) => {
    const first = body("A", "Alpha link");
    const next = body("Bravo synthetic link", "Alpha link");
    const peer = new Y.Doc();
    function mark(
      fragment: Y.XmlFragment,
      paragraphIndex: number,
      href: string,
    ) {
      const block = fragment.get(paragraphIndex);
      if (!(block instanceof Y.XmlElement))
        throw new Error("Missing paragraph");
      const text = block.get(0);
      if (!(text instanceof Y.XmlText)) throw new Error("Missing text");
      text.format(0, text.length, { link: { href } });
    }
    mark(first.fragment, 1, "#original");
    mark(next.fragment, 0, "#unrelated");
    mark(next.fragment, 1, "#original");
    const { hook, editor, handoff } = await open(first);
    const onOpenChange = vi.fn();
    const view = render(
      <>
        <EditorContent editor={editor} />
        <ArtifactLinkPopover
          editor={editor}
          editable
          scrollContainer={null}
          openLink={() => undefined}
          onOpenChange={onOpenChange}
        />
      </>,
    );
    const coords = vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({
      left: 10,
      right: 12,
      top: 10,
      bottom: 20,
    });
    const hit = vi
      .spyOn(editor.view, "posAtCoords")
      .mockReturnValue({ pos: 5, inside: 3 });
    try {
      await waitFor(() =>
        expect(
          editor.view.dom.querySelector('a[data-link-href="#original"]'),
        ).not.toBeNull(),
      );
      const original = editor.view.dom.querySelector(
        'a[data-link-href="#original"]',
      );
      if (original === null) throw new Error("Missing link");
      vi.useFakeTimers();
      fireEvent.pointerOver(original);
      expect(onOpenChange).not.toHaveBeenCalled();
      if (mode === "remote") {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(first.doc));
        const basis = Y.encodeStateVector(first.doc);
        peer.transact(() => {
          const fragment = peer.getXmlFragment("default");
          fragment.delete(0, 1);
          fragment.insert(0, [paragraph("Bravo synthetic link")]);
          mark(fragment, 0, "#unrelated");
        });
        act(() => Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(peer, basis)));
      } else {
        const prepared = handoff.prepareInstall(next);
        if (prepared === null) throw new Error("Missing proposal");
        act(() => prepared.install());
      }
      expect(
        editor.view.dom.querySelector('a[data-link-href="#original"]'),
      ).toBe(original);
      await act(() => vi.advanceTimersByTimeAsync(600));
      expect(screen.queryByText("#unrelated")).toBeNull();
      expect(onOpenChange).not.toHaveBeenCalledWith(true);
    } finally {
      vi.useRealTimers();
      hit.mockRestore();
      coords.mockRestore();
      view.unmount();
      hook.unmount();
      first.doc.destroy();
      next.doc.destroy();
      peer.destroy();
    }
  },
);
