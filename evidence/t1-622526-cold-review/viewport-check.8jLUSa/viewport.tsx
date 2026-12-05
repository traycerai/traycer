import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { EditorContent, type Editor } from "@tiptap/react";
import type { Transaction } from "@tiptap/pm/state";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { readCollaborationRebind } from "@/editor-core/artifact-collaboration-rebind";
import { useCollabTileEditor, type EditorHandoff } from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import type { CollaborationBinding } from "@/editor-core/prepare-collaboration-transaction";

function paragraph(text: string) {
  const node = new Y.XmlElement("paragraph");
  node.insert(0, [new Y.XmlText(text)]);
  return node;
}
function body(source: Y.Doc | undefined): CollaborationBinding {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  if (source === undefined) {
    fragment.insert(0, Array.from({ length: 36 }, (_, index) => paragraph("Line " + (index + 1))));
  } else {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  }
  return { doc, fragment, awareness: new Awareness(doc) };
}
const peer = body(undefined);
const basis = Y.encodeStateVector(peer.doc);
const cases = [
  { id: "insert", target: "Line 16", insert: 4, remove: 0, at: 3 },
  { id: "delete", target: "Line 16", insert: 0, remove: 5, at: 4 },
  { id: "grow", target: "Line 16", insert: 0, remove: 0, at: 4 },
  { id: "index", target: "index", insert: 8, remove: 0, at: 3 },
] as const;
const instances = new Map<string, {
  editor: Editor;
  handoff: EditorHandoff;
  scroller: HTMLDivElement;
  binding: CollaborationBinding;
}>();
const inputs = cases.flatMap(({ id }) =>
  ["swap", "control"].map((mode) => ({ name: id + "-" + mode, binding: body(peer.doc) })),
);
const user = { name: "Synthetic", color: "#123456" };

function Fixture({ binding, name }: { binding: CollaborationBinding; name: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  const registration = useRef<EditorHandoff | null>(null);
  const editor = useCollabTileEditor({
    ...binding, editable: true, user, onCommentShortcut: null, anchorScope: null,
    placeholderText: "Write", titlePlaceholderText: "Title", scrollContainerRef: scroller,
    registerHandoff: (handoff) => {
      registration.current = handoff;
      return () => { registration.current = null; };
    },
  });
  useLayoutEffect(() => {
    if (editor !== null && registration.current !== null && scroller.current !== null)
      instances.set(name, { editor, handoff: registration.current, scroller: scroller.current, binding });
  }, [editor, name, binding]);
  return (
    <div ref={scroller} className="scroller">
      <div className="surface">
        <div><EditorContent editor={editor} /></div>
        <nav className="index" aria-label="Linked artifacts">
          {Array.from({ length: 20 }, (_, index) => <div key={index}>Ticket {index + 1}</div>)}
        </nav>
      </div>
    </div>
  );
}

function instance(name: string) {
  const result = instances.get(name);
  if (result === undefined) throw new Error("Missing " + name);
  return result;
}
function anchorTop(tile: ReturnType<typeof instance>, target: string): number {
  const anchor = target === "index"
    ? tile.scroller.querySelector(".index")
    : Array.from(tile.editor.view.dom.querySelectorAll("p")).find((node) => node.textContent === target);
  if (!anchor) throw new Error("Missing target " + target);
  return anchor.getBoundingClientRect().top - tile.scroller.getBoundingClientRect().top;
}
function readingPosition(tile: ReturnType<typeof instance>, target: string) {
  const top = anchorTop(tile, target);
  tile.scroller.scrollTop += top + 2;
}
function measure(tile: ReturnType<typeof instance>, target: string) {
  return { top: anchorTop(tile, target), scroll: tile.scroller.scrollTop };
}
function frames(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

async function runTest() {
  const results = [];
  for (const scenario of cases) {
    const swap = instance(scenario.id + "-swap");
    const control = instance(scenario.id + "-control");
    swap.scroller.scrollIntoView({ block: "nearest" });
    for (const tile of [swap, control]) readingPosition(tile, scenario.target);
    await frames();
    const before = [swap, control].map((tile) => measure(tile, scenario.target));
    const edit = body(peer.doc);
    if (scenario.id === "grow") {
      const intro = edit.fragment.get(scenario.at);
      const text = intro instanceof Y.XmlElement ? intro.get(0) : null;
      if (!(text instanceof Y.XmlText)) throw new Error("No introductory text");
      text.insert(text.length, " more details".repeat(70));
    }
    if (scenario.remove > 0) edit.fragment.delete(scenario.at, scenario.remove);
    if (scenario.insert > 0) {
      const blocks = Array.from({ length: scenario.insert }, (_, n) => paragraph("Peer note " + n));
      edit.fragment.insert(scenario.at, blocks);
    }
    const frame = Y.encodeStateAsUpdate(edit.doc, basis);
    const candidate = body(swap.binding.doc);
    Y.applyUpdate(candidate.doc, frame);
    const { view } = swap.editor;
    const prior = view.posAtCoords({
      left: Math.max(swap.scroller.getBoundingClientRect().left, view.dom.getBoundingClientRect().left) + 1,
      top: Math.max(swap.scroller.getBoundingClientRect().top, view.dom.getBoundingClientRect().top) + 1,
    });
    const prepared = swap.handoff.drain() ? swap.handoff.prepareInstall(candidate) : null;
    if (prepared === null) throw new Error("Handoff refused");
    const trace: Array<{ mapped: number | null; measured: { top: number; scroll: number } | null }> = [];
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (readCollaborationRebind(transaction) === undefined) return;
      trace.push({
        mapped: prior === null ? null : transaction.mapping.map(prior.pos),
        measured: scenario.id === "index" ? null : measure(swap, scenario.target),
      });
    };
    swap.editor.on("transaction", onTransaction);
    prepared.install();
    swap.editor.off("transaction", onTransaction);
    Y.applyUpdate(control.binding.doc, frame);
    await frames();
    results.push({
      scenario: scenario.id,
      before,
      duringSwap: trace,
      after: [swap, control].map((tile) => measure(tile, scenario.target)),
      prior,
      sameDoc: JSON.stringify(swap.editor.state.doc.toJSON()) === JSON.stringify(control.editor.state.doc.toJSON()),
      retained: swap.editor.view === view,
      ownsSuccessor: swap.handoff.ownsBinding(candidate),
    });
  }
  return results;
}
Object.assign(window, { ready: () => instances.size === inputs.length, runTest });
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    {inputs.map((input) => <Fixture key={input.name} {...input} />)}
  </QueryClientProvider>,
);
