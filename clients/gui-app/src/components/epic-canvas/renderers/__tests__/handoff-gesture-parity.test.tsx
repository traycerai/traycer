import {
  act,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { CellSelection } from "@tiptap/pm/tables";
import { EditorContent } from "@tiptap/react";
import { expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "../use-collab-tile-editor";

type UpdatePath = "remote" | "swap";
type BodyKind = "table" | "text";

function paragraph(text: string): Y.XmlElement {
  const node = new Y.XmlElement("paragraph");
  node.insert(0, [new Y.XmlText(text)]);
  return node;
}

function makeBody(kind: BodyKind, tail: string) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const first = new Y.XmlElement("table");
  if (kind === "table") {
    const row = new Y.XmlElement("tableRow");
    row.insert(
      0,
      ["One", "Two", "Three"].map((label, index) => {
        const cell = new Y.XmlElement("tableCell");
        if (index === 0)
          Reflect.apply(cell.setAttribute.bind(cell), cell, [
            "colwidth",
            [100],
          ]);
        cell.insert(0, [paragraph(label)]);
        return cell;
      }),
    );
    first.insert(0, [row]);
  }
  fragment.insert(0, [
    kind === "table" ? first : paragraph("Alpha target"),
    paragraph(tail),
  ]);
  return { doc, fragment, awareness: new Awareness(doc) };
}

const remoteIntake = Symbol("remote intake");

function applyRemoteTailEdit(outgoing: Y.Doc): void {
  const peer = new Y.Doc();
  try {
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(outgoing));
    const basis = Y.encodeStateVector(peer);
    const tail = peer.getXmlFragment("default").get(1);
    const text = tail instanceof Y.XmlElement ? tail.get(0) : null;
    if (!(text instanceof Y.XmlText)) throw new Error("Expected tail text");
    text.insert(text.length, " server");
    Y.applyUpdate(outgoing, Y.encodeStateAsUpdate(peer, basis), remoteIntake);
  } finally {
    peer.destroy();
  }
}

async function exercise<Outcome>(
  kind: BodyKind,
  path: UpdatePath,
  gesture: (editor: Editor, changeDocument: () => void) => Outcome,
) {
  const outgoing = makeBody(kind, "Tail");
  const successor = makeBody(kind, "Tail server");
  const handoff: { current: EditorHandoff | null } = { current: null };
  const registerHandoff = (current: EditorHandoff) => {
    handoff.current = current;
    return () => {
      handoff.current = null;
    };
  };
  const hook = renderHook(() =>
    useCollabTileEditor({
      ...outgoing,
      editable: true,
      user: { name: "Gesture fixture", color: "#112233" },
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
      registerHandoff,
    }),
  );
  try {
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    const registered = handoff.current;
    if (editor === null || registered === null)
      throw new Error("Expected a mounted editor and handoff");
    const mounted = render(<EditorContent editor={editor} />);
    try {
      const retained = editor.view;
      const outgoingBytes = Y.encodeStateAsUpdate(outgoing.doc);
      const outgoingWrites: Uint8Array[] = [];
      const successorWrites: Uint8Array[] = [];
      outgoing.doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin !== remoteIntake) outgoingWrites.push(update);
      });
      successor.doc.on("update", (update: Uint8Array) => {
        successorWrites.push(update);
      });
      const outcome = gesture(editor, () => {
        expect(outgoingWrites).toHaveLength(0);
        if (path === "remote") {
          act(() => applyRemoteTailEdit(outgoing.doc));
        } else {
          expect(registered.drain()).toBe(true);
          const prepared = registered.prepareInstall(successor);
          if (prepared === null) throw new Error("Expected a prepared swap");
          act(() => prepared.install());
        }
        expect(editor.view).toBe(retained);
        expect(editor.state.doc.lastChild?.textContent).toBe("Tail server");
        expect(outgoingWrites).toHaveLength(0);
        expect(successorWrites).toHaveLength(0);
      });
      if (path === "swap") {
        expect(outgoingWrites).toHaveLength(0);
        expect(Y.encodeStateAsUpdate(outgoing.doc)).toEqual(outgoingBytes);
      }
      const active = path === "swap" ? successor : outgoing;
      return {
        outcome,
        body: active.fragment.toJSON(),
        writes: (path === "swap" ? successorWrites : outgoingWrites).length,
      };
    } finally {
      mounted.unmount();
    }
  } finally {
    hook.unmount();
    outgoing.doc.destroy();
    successor.doc.destroy();
    vi.restoreAllMocks();
  }
}

function mouseWithButtonHeld(clientX: number): MouseEvent {
  const event = new MouseEvent("mousemove", { clientX, buttons: 1 });
  Object.defineProperty(event, "which", { value: 1 });
  return event;
}

it("commits a held resize to the same successor column once", async () => {
  const resize = (editor: Editor, changeDocument: () => void) => {
    const cell = editor.view.dom.querySelector("td");
    if (cell === null) throw new Error("Expected a resize handle cell");
    const width = () => editor.view.dom.querySelector("col")?.style.width;
    vi.spyOn(cell, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 100, 30),
    );
    vi.spyOn(editor.view, "posAtCoords").mockReturnValue({
      pos: 4,
      inside: 3,
      affinity: 0,
    });
    fireEvent.mouseMove(cell, { clientX: 100 });
    fireEvent.mouseDown(cell, { button: 0, buttons: 1, clientX: 100 });
    fireEvent(window, mouseWithButtonHeld(140));
    try {
      expect(width()).toBe("140px");
      changeDocument();
      fireEvent(window, mouseWithButtonHeld(160));
      const whileHeld = width();
      fireEvent.mouseUp(window, { clientX: 160 });
      const persisted: unknown[] = [];
      editor.state.doc.firstChild?.firstChild?.forEach((node) => {
        persisted.push(node.attrs.colwidth);
      });
      return { whileHeld, final: width(), persisted };
    } finally {
      fireEvent.mouseUp(window, { clientX: 160 });
    }
  };

  const swap = await exercise("table", "swap", resize);
  expect(swap).toMatchObject({
    outcome: {
      whileHeld: "160px",
      final: "160px",
      persisted: [[160], null, null],
    },
    writes: 1,
  });
  expect(swap.body).toMatch(
    /<tablecell [^>]*colwidth="160"[^>]*><paragraph>One<\/paragraph>/,
  );
});

it("extends and completes a held cell rectangle without writing the body", async () => {
  const select = (editor: Editor, changeDocument: () => void) => {
    const offsets: number[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "tableCell") offsets.push(pos);
    });
    vi.spyOn(editor.view, "posAtCoords").mockImplementation(({ left }) => {
      const pos = offsets.at(left - 1);
      return pos === undefined
        ? null
        : { pos: pos + 2, inside: pos + 1, affinity: 0 };
    });
    const cells = editor.view.dom.querySelectorAll("td");
    fireEvent.mouseDown(cells[0], { button: 0, buttons: 1, clientX: 1 });
    fireEvent.mouseMove(cells[1], { buttons: 1, clientX: 2 });
    try {
      expect(editor.state.selection).toEqual(
        CellSelection.create(editor.state.doc, offsets[0], offsets[1]),
      );
      changeDocument();
      fireEvent.mouseMove(cells[2], { buttons: 1, clientX: 3 });
      fireEvent.mouseUp(cells[2], { button: 0, clientX: 3 });
      expect(editor.state.selection).toEqual(
        CellSelection.create(editor.state.doc, offsets[0], offsets[2]),
      );
    } finally {
      fireEvent.mouseUp(document);
    }
  };
  const swap = await exercise("table", "swap", select);
  expect(swap.writes).toBe(0);
});

it("moves a native text drag within the retained editor once", async () => {
  const drag = (editor: Editor, changeDocument: () => void) => {
    const source = editor.view.dom.querySelector("p");
    if (source === null) throw new Error("Expected text drag source");
    const clipboard = new Map<string, string>();
    const dataTransfer = {
      files: [],
      effectAllowed: "uninitialized",
      clearData: () => clipboard.clear(),
      setData: (format: string, data: string) => clipboard.set(format, data),
      getData: (format: string) => clipboard.get(format) ?? "",
    };
    const hit = vi.spyOn(editor.view, "posAtCoords").mockReturnValue({
      pos: 2,
      inside: 0,
      affinity: 0,
    });
    act(() => {
      editor.view.focus();
      editor.commands.setTextSelection({ from: 1, to: 6 });
    });
    fireEvent.dragStart(source, { dataTransfer });
    expect(dataTransfer.getData("text/plain")).toBe("Alpha");
    try {
      changeDocument();
      const atCut: unknown = editor.state.selection.toJSON();
      const end = editor.state.doc.content.size - 1;
      hit.mockReturnValue({
        pos: end,
        inside: editor.state.doc.child(0).nodeSize,
        affinity: 0,
      });
      fireEvent.drop(editor.view.dom, { dataTransfer });
      return { atCut, text: editor.getText() };
    } finally {
      fireEvent.dragEnd(source, { dataTransfer });
    }
  };

  const remote = await exercise("text", "remote", drag);
  const swap = await exercise("text", "swap", drag);
  expect(swap).toEqual(remote);
  expect(swap.writes).toBe(1);
  expect(swap.outcome.text).toBe(" target\n\nTail serverAlpha");
  expect(swap.body).toBe(
    "<paragraph> target</paragraph><paragraph>Tail serverAlpha</paragraph>",
  );
});
