import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { EditorContent, type Editor } from "@tiptap/react";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { fixTablesKey, TableMap } from "@tiptap/pm/tables";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { readArtifactDocument } from "@/editor-core/read-artifact-document";
import { useCollabTileEditor, type EditorHandoff } from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import type { CollaborationBinding } from "@/editor-core/prepare-collaboration-transaction";

function paragraph(text: string) {
  const node = new Y.XmlElement("paragraph");
  if (text.length > 0) node.insert(0, [new Y.XmlText(text)]);
  return node;
}
function element(name: string, children: Y.XmlElement[]) {
  const node = new Y.XmlElement(name);
  node.insert(0, children);
  return node;
}
function body(nodes: Y.XmlElement[]): CollaborationBinding {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, nodes);
  return { doc, fragment, awareness: new Awareness(doc) };
}
function completeTableBody() {
  const cell = (text: string) => element("tableCell", [paragraph(text)]);
  const row = (texts: string[]) => element("tableRow", texts.map(cell));
  return body([
    paragraph("Reading the artifact"),
    element("table", [row(["Cell A", ""]), row(["Cell C", ""])]),
    ...Array.from({ length: 25 }, (_, index) => paragraph(`Line ${index + 1}`)),
    paragraph("Tail"),
  ]);
}
function paragraphText(fragment: Y.XmlFragment, index: number): Y.XmlText {
  const block = fragment.get(index);
  if (!(block instanceof Y.XmlElement)) throw new Error("Expected paragraph element");
  const text = block.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("Expected paragraph text");
  return text;
}
function clone(source: CollaborationBinding) {
  const copy = body([]);
  Y.applyUpdate(copy.doc, Y.encodeStateAsUpdate(source.doc));
  return copy;
}
const tableBase = completeTableBody();
const tableBasis = Y.encodeStateVector(tableBase.doc);
const originals = {
  swap: clone(tableBase),
  control: clone(tableBase),
  peer: clone(tableBase),
  typing: body([paragraph("Outgoing")]),
};
const user = { name: "Synthetic", color: "#112233" };
type Tile = { editor: Editor; handoff: EditorHandoff; scroller: HTMLDivElement };
const tiles = new Map<string, Tile>();
function Fixture({ name, binding }: { name: string; binding: CollaborationBinding }) {
  const scroller = useRef<HTMLDivElement>(null);
  const registration = useRef<EditorHandoff | null>(null);
  const editor = useCollabTileEditor({
    ...binding, editable: true, user, onCommentShortcut: null, anchorScope: null,
    placeholderText: "Write", titlePlaceholderText: "Title",
    scrollContainerRef: scroller,
    registerHandoff: (handoff) => {
      registration.current = handoff;
      return () => { registration.current = null; };
    },
  });
  useLayoutEffect(() => {
    if (editor !== null && registration.current !== null && scroller.current !== null)
      tiles.set(name, { editor, handoff: registration.current, scroller: scroller.current });
  }, [editor, name]);
  return <div ref={scroller} className="scroller"><EditorContent editor={editor} /></div>;
}
function read(name: string) {
  const value = tiles.get(name);
  if (value === undefined) throw new Error(`Missing tile ${name}`);
  return value;
}
function install(tile: Tile, candidate: CollaborationBinding) {
  if (!tile.handoff.drain()) throw new Error("Input drain refused");
  const prepared = tile.handoff.prepareInstall(candidate);
  if (prepared === null) throw new Error("Install preparation refused");
  prepared.install();
}
function selectTableCell(editor: Editor, tableIndex: number) {
  const table = editor.state.doc.child(1);
  const offset = editor.state.doc.child(0).nodeSize;
  editor.commands.setTextSelection(offset + TableMap.get(table).map[tableIndex] + 3);
}
function anchor(tile: Tile) {
  const { editor, scroller } = tile;
  const rect = scroller.getBoundingClientRect();
  const contentRect = editor.view.dom.getBoundingClientRect();
  const hit = editor.view.posAtCoords({
    left: Math.max(rect.left, contentRect.left) + 1,
    top: Math.max(rect.top, contentRect.top) + 1,
  });
  if (hit === null) throw new Error("No viewport hit");
  return hit.pos;
}
function anchorElement(tile: Tile): HTMLParagraphElement {
  const paragraph = Array.from(tile.editor.view.dom.querySelectorAll("p"))
    .find((node) => node.textContent === "Line 7");
  if (!paragraph) throw new Error("Missing anchor paragraph");
  return paragraph;
}
function topInScroller(tile: Tile) {
  return anchorElement(tile).getBoundingClientRect().top - tile.scroller.getBoundingClientRect().top;
}
function setReadingPosition(tile: Tile) {
  tile.scroller.scrollTop += topInScroller(tile) + 2;
}
function projection(binding: CollaborationBinding, editor: Editor) {
  return readArtifactDocument(binding.fragment, editor.schema, {
    omitElements: new Set(),
    trackNode: undefined,
  });
}
function compare(left: ProseMirrorNode, right: ProseMirrorNode) {
  return {
    directEq: left.eq(right),
    sameTopNodeType: left.type === right.type,
    jsonEqual: JSON.stringify(left.toJSON()) === JSON.stringify(right.toJSON()),
    sameSchemaEq: left.eq(left.type.schema.nodeFromJSON(right.toJSON())),
  };
}
function captureTransactions(editor: Editor, events: object[]) {
  const capture = ({ transaction, appendedTransactions }: {
    transaction: Transaction;
    appendedTransactions: readonly Transaction[];
  }) => {
    if (!transaction.docChanged) return;
    events.push({
      root: transaction.doc.toJSON(),
      rootSteps: transaction.steps.map((step) => step.toJSON()),
      syncMeta: transaction.getMeta(ySyncPluginKey),
      appended: appendedTransactions.map((appended) => ({
        doc: appended.doc.toJSON(),
        tableRepair: appended.getMeta(fixTablesKey) !== undefined,
        steps: appended.steps.map((step) => step.toJSON()),
      })),
    });
  };
  editor.on("transaction", capture);
  return () => editor.off("transaction", capture);
}
let next: CollaborationBinding | null = null;
let originalRoot: HTMLElement | null = null;
const editableMutations: (string | null)[] = [];
let observer: MutationObserver | null = null;

Object.assign(window, {
  ready: () => tiles.size === 4,
  tableViewport: () => {
    const swap = read("swap");
    const control = read("control");
    const atMount = compare(swap.editor.state.doc, control.editor.state.doc);
    const peer = read("peer");
    for (const tile of [swap, control]) {
      selectTableCell(tile.editor, 2);
      if (!tile.editor.commands.addRowAfter()) throw new Error("Add Row failed");
    }
    selectTableCell(peer.editor, 1);
    if (!peer.editor.commands.deleteColumn()) throw new Error("Delete Column failed");
    setReadingPosition(swap);
    setReadingPosition(control);
    const before = swap.scroller.scrollTop;
    const controlBefore = control.scroller.scrollTop;
    const beforeLineTop = topInScroller(swap);
    const controlBeforeLineTop = topInScroller(control);
    const beforeHit = anchor(swap);
    let rootMap: number | null = null;
    let followedMap: number | null = null;
    const onTransaction = ({ transaction, appendedTransactions }) => {
      if (!transaction.docChanged) return;
      rootMap = transaction.mapping.map(beforeHit);
      followedMap = rootMap;
      for (const appended of appendedTransactions) followedMap = appended.mapping.map(followedMap);
    };
    const candidate = clone(originals.swap);
    const frame = Y.encodeStateAsUpdate(originals.peer.doc, tableBasis);
    Y.applyUpdate(candidate.doc, frame);
    const rowSizes = (table: Y.XmlElement) => table.toArray().map((row) => row instanceof Y.XmlElement ? row.length : null);
    const candidateTable = candidate.fragment.get(1);
    if (!(candidateTable instanceof Y.XmlElement)) throw new Error("Expected table in candidate");
    const rawRowSizes = rowSizes(candidateTable);
    const beforeDoc = swap.editor.state.doc;
    const ordinaryBeforeDoc = control.editor.state.doc;
    const rawSuccessor = projection(candidate, swap.editor);
    const rawOrdinary = (() => {
      const inspect = clone(originals.control);
      Y.applyUpdate(inspect.doc, frame);
      const doc = projection(inspect, control.editor);
      inspect.doc.destroy();
      return doc;
    })();
    const handoffEvents: object[] = [];
    const ordinaryEvents: object[] = [];
    const stopHandoffCapture = captureTransactions(swap.editor, handoffEvents);
    const stopOrdinaryCapture = captureTransactions(control.editor, ordinaryEvents);
    swap.editor.on("transaction", onTransaction);
    install(swap, candidate);
    swap.editor.off("transaction", onTransaction);
    Y.applyUpdate(originals.control.doc, frame);
    stopHandoffCapture();
    stopOrdinaryCapture();
    const finalHandoff = swap.editor.state.doc;
    const finalOrdinary = control.editor.state.doc;
    const successorProjection = projection(candidate, swap.editor);
    const ordinaryProjection = projection(originals.control, control.editor);
    const afterLineTop = topInScroller(swap);
    const actual = swap.scroller.scrollTop;
    const corrected =
      rootMap === null || followedMap === null ? null :
        actual + swap.editor.view.coordsAtPos(followedMap).top -
          swap.editor.view.coordsAtPos(rootMap).top;
    return {
      before, after: actual, corrected, controlBefore, controlAfter: control.scroller.scrollTop,
      beforeLineTop, afterLineTop, controlBeforeLineTop, controlAfterLineTop: topInScroller(control),
      beforeHit, rootMap, followedMap, equalFinalDoc: swap.editor.state.doc.eq(control.editor.state.doc),
      equalBeforeAfter: swap.editor.state.doc.eq(beforeDoc),
      rawRowSizes,
      normalizedRowSizes: rowSizes(candidateTable),
      normalizedProblem: TableMap.get(swap.editor.state.doc.child(1)).problems,
      equality: {
        atMount,
        beforePeer: compare(beforeDoc, ordinaryBeforeDoc),
        rawMerge: compare(rawSuccessor, rawOrdinary),
        finalArms: compare(finalHandoff, finalOrdinary),
        handoffVsSuccessor: compare(finalHandoff, successorProjection),
        ordinaryVsProjection: compare(finalOrdinary, ordinaryProjection),
        finalProjections: compare(successorProjection, ordinaryProjection),
      },
      docs: {
        handoffBefore: beforeDoc.toJSON(),
        ordinaryBefore: ordinaryBeforeDoc.toJSON(),
        rawSuccessor: rawSuccessor.toJSON(),
        rawOrdinary: rawOrdinary.toJSON(),
        finalHandoff: finalHandoff.toJSON(),
        finalOrdinary: finalOrdinary.toJSON(),
        successorProjection: successorProjection.toJSON(),
        ordinaryProjection: ordinaryProjection.toJSON(),
      },
      handoffEvents,
      ordinaryEvents,
      ordinaryProblem: TableMap.get(control.editor.state.doc.child(1)).problems,
      retained: read("swap").editor === swap.editor, ownsSuccessor: swap.handoff.ownsBinding(candidate),
    };
  },
  focusTyping: () => {
    const tile = read("typing");
    const { editor } = tile;
    originalRoot = editor.view.dom;
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.view.focus();
    observer = new MutationObserver((records) => {
      for (const record of records) editableMutations.push(record.oldValue);
    });
    observer.observe(originalRoot, { attributes: true, attributeOldValue: true, attributeFilter: ["contenteditable"] });
    return editor.view.hasFocus() && editor.view.editable;
  },
  handoffTyping: () => {
    const tile = read("typing");
    if (!tile.handoff.drain()) throw new Error("Input drain refused");
    const drained = paragraphText(originals.typing.fragment, 0).toJSON();
    if (drained !== "Outgoing!") throw new Error(`Outgoing key was not captured: ${drained}`);
    next = body([paragraph("Peer insertion"), paragraph(drained)]);
    install(tile, next);
    return { drained, focused: tile.editor.view.hasFocus(), editable: tile.editor.view.editable, sameRoot: tile.editor.view.dom === originalRoot };
  },
  typingResult: () => {
    const tile = read("typing");
    return {
      outgoing: paragraphText(originals.typing.fragment, 0).toJSON(),
      successor: next === null ? null : paragraphText(next.fragment, 1).toJSON(),
      editor: tile.editor.state.doc.textContent,
      focus: tile.editor.view.hasFocus(),
      editable: tile.editor.view.editable,
      wasEverNonEditable: editableMutations.some((state) => state !== "true"),
      ownsSuccessor: next !== null && tile.handoff.ownsBinding(next),
    };
  },
});
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    {Object.entries(originals).map(([name, binding]) => <Fixture key={name} name={name} binding={binding} />)}
  </QueryClientProvider>,
);
