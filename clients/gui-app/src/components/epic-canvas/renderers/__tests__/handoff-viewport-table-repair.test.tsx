import { act, renderHook, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { fixTablesKey, TableMap } from "@tiptap/pm/tables";
import { expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { readCollaborationRebind } from "@/editor-core/artifact-collaboration-rebind";
import type { CollaborationBinding } from "@/editor-core/prepare-collaboration-transaction";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "../use-collab-tile-editor";

function element(
  name: string,
  children: readonly Y.XmlElement[],
): Y.XmlElement {
  const node = new Y.XmlElement(name);
  node.insert(0, [...children]);
  return node;
}

function paragraph(text: string): Y.XmlElement {
  const node = new Y.XmlElement("paragraph");
  if (text !== "") node.insert(0, [new Y.XmlText(text)]);
  return node;
}

function cloneBody(source: Y.Doc): CollaborationBinding {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return {
    doc,
    fragment: doc.getXmlFragment("default"),
    awareness: new Awareness(doc),
  };
}

async function openTile(
  binding: CollaborationBinding,
  scroller: HTMLDivElement,
) {
  const registration: { handoff: EditorHandoff | null } = { handoff: null };
  const hook = renderHook(() =>
    useCollabTileEditor({
      ...binding,
      editable: true,
      user: { name: "Synthetic", color: "#112233" },
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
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
    expect(hook.result.current?.state.doc.child(1).type.name).toBe("table"),
  );
  const editor = hook.result.current;
  const handoff = registration.handoff;
  if (editor === null || handoff === null)
    throw new Error("Expected a mounted table editor");
  document.body.append(scroller);
  scroller.append(editor.view.dom);
  return { editor, handoff, hook };
}

function selectCell(editor: Editor, index: number): void {
  const table = editor.state.doc.child(1);
  const tablePosition = editor.state.doc.child(0).nodeSize;
  editor.commands.setTextSelection(
    tablePosition + TableMap.get(table).map[index] + 3,
  );
}

function lineSeven(doc: ProseMirrorNode): number {
  let position: number | undefined;
  doc.forEach((node, offset) => {
    if (node.textContent === "Line 7") position = offset + 1;
  });
  if (position === undefined) throw new Error("Missing viewport paragraph");
  return position;
}

it("keeps the reading position through tableEditing's appended repair", async () => {
  const base = new Y.Doc();
  const row = (texts: readonly string[]) =>
    element(
      "tableRow",
      texts.map((text) => element("tableCell", [paragraph(text)])),
    );
  base
    .getXmlFragment("default")
    .insert(0, [
      paragraph("Reading the artifact"),
      element("table", [row(["Cell A", ""]), row(["Cell C", ""])]),
      ...Array.from({ length: 25 }, (_, index) =>
        paragraph(`Line ${index + 1}`),
      ),
      paragraph("Tail"),
    ]);
  const basis = Y.encodeStateVector(base);
  const outgoing = cloneBody(base);
  const peer = cloneBody(base);
  const scroller = document.createElement("div");
  const peerContainer = document.createElement("div");
  const tile = await openTile(outgoing, scroller);
  const peerTile = await openTile(peer, peerContainer);
  let successor: CollaborationBinding | undefined;
  try {
    act(() => {
      selectCell(tile.editor, 2);
      expect(tile.editor.commands.addRowAfter()).toBe(true);
      selectCell(peerTile.editor, 1);
      expect(peerTile.editor.commands.deleteColumn()).toBe(true);
    });
    successor = cloneBody(outgoing.doc);
    Y.applyUpdate(successor.doc, Y.encodeStateAsUpdate(peer.doc, basis));
    const table = successor.fragment.get(1);
    if (!(table instanceof Y.XmlElement))
      throw new Error("Expected successor table");
    expect(
      table
        .toArray()
        .map((node) => (node instanceof Y.XmlElement ? node.length : null)),
    ).toEqual([1, 1, 2]);

    const view = tile.editor.view;
    const beforeHit = lineSeven(view.state.doc);
    Object.defineProperty(scroller, "clientHeight", { value: 220 });
    scroller.scrollTop = beforeHit * 4 + 2;
    const beforeScroll = scroller.scrollTop;
    const topAt = (position: number) => position * 4 - scroller.scrollTop;
    const beforeTop = topAt(beforeHit);
    const hit = vi
      .spyOn(view, "posAtCoords")
      .mockReturnValue({ pos: beforeHit, inside: beforeHit - 1 });
    const coords = vi
      .spyOn(view, "coordsAtPos")
      .mockImplementation((position) => {
        const top = topAt(position);
        return { top, bottom: top + 20, left: 0, right: 100 };
      });
    const changes: {
      transaction: Transaction;
      appended: readonly Transaction[];
    }[] = [];
    tile.editor.on("transaction", ({ transaction, appendedTransactions }) => {
      if (readCollaborationRebind(transaction) !== undefined) {
        changes.push({ transaction, appended: appendedTransactions });
      }
    });

    expect(tile.handoff.drain()).toBe(true);
    const proposal = tile.handoff.prepareInstall(successor);
    if (proposal === null) throw new Error("Expected prepared successor");
    act(() => proposal.install());

    expect(changes).toHaveLength(1);
    const { transaction, appended } = changes[0];
    expect(appended).toHaveLength(1);
    expect(appended[0].getMeta(fixTablesKey)).toEqual({ fixTables: true });
    expect(TableMap.get(view.state.doc.child(1)).problems).toBeNull();
    const rootOnly = transaction.mapping.map(beforeHit);
    const repaired = appended[0].mapping.map(rootOnly);
    const finalAnchor = lineSeven(view.state.doc);
    expect(repaired).toBe(finalAnchor);
    expect(rootOnly).not.toBe(finalAnchor);
    expect(hit).toHaveBeenCalledTimes(1);
    expect(coords.mock.calls.at(-1)?.[0]).toBe(finalAnchor);
    expect(scroller.scrollTop).toBe(
      beforeScroll + (finalAnchor - beforeHit) * 4,
    );
    expect(topAt(finalAnchor)).toBe(beforeTop);
    expect(tile.editor.view).toBe(view);
    expect(tile.handoff.ownsBinding(successor)).toBe(true);
  } finally {
    tile.hook.unmount();
    peerTile.hook.unmount();
    scroller.remove();
    peerContainer.remove();
    base.destroy();
    outgoing.doc.destroy();
    peer.doc.destroy();
    successor?.doc.destroy();
  }
});
