import { QueryClientProvider } from "@tanstack/react-query";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { fixTablesKey, TableMap } from "@tiptap/pm/tables";
import { EditorContent } from "@tiptap/react";
import { useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import { readCollaborationRebind } from "@/editor-core/artifact-collaboration-rebind";
import type { CollaborationBinding } from "@/editor-core/prepare-collaboration-transaction";

import type {
  ViewportProbeWindow,
  ViewportResult,
} from "../../../browser-tests/support/artifact-handoff-viewport";
import { createPageQueryClient } from "./page-query-client";

type Scenario = "mermaid" | "table" | "index";

interface Tile {
  readonly binding: CollaborationBinding;
  readonly editor: Editor;
  readonly handoff: EditorHandoff;
  readonly scroller: HTMLDivElement;
}

interface ReadingPosition {
  readonly top: number;
  readonly scroll: number;
}

function element(name: string, children: Y.XmlElement[]): Y.XmlElement {
  const node = new Y.XmlElement(name);
  node.insert(0, children);
  return node;
}

function paragraph(text: string): Y.XmlElement {
  const node = new Y.XmlElement("paragraph");
  if (text !== "") node.insert(0, [new Y.XmlText(text)]);
  return node;
}

function getScenario(): Scenario {
  const value = new URLSearchParams(location.search).get("scenario");
  if (value === "mermaid" || value === "table" || value === "index")
    return value;
  throw new Error("Unknown viewport fixture");
}

const scenario = getScenario();
const base = new Y.Doc();
const row = (texts: readonly string[]) =>
  element(
    "tableRow",
    texts.map((text) => element("tableCell", [paragraph(text)])),
  );
const diagram = new Y.XmlElement("mermaidBlock");
diagram.setAttribute("code", "graph TD; A-->B");
const preface: Y.XmlElement[] = [];
if (scenario === "mermaid")
  preface.push(paragraph("A short introduction"), diagram);
if (scenario === "table") {
  preface.push(
    paragraph("Reading the artifact"),
    element("table", [row(["Cell A", ""]), row(["Cell C", ""])]),
  );
}
base
  .getXmlFragment("default")
  .insert(0, [
    ...preface,
    ...Array.from({ length: 36 }, (_, index) => paragraph(`Line ${index + 1}`)),
    paragraph("Tail"),
  ]);
const basis = Y.encodeStateVector(base);

function clone(source: Y.Doc): CollaborationBinding {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return {
    doc,
    fragment: doc.getXmlFragment("default"),
    awareness: new Awareness(doc),
  };
}

const tiles = new Map<string, Tile>();
const names =
  scenario === "table"
    ? ["handoff", "ordinary", "peer"]
    : ["handoff", "ordinary"];

export function Fixture({
  name,
  binding,
}: {
  readonly name: string;
  readonly binding: CollaborationBinding;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const registration = useRef<EditorHandoff | null>(null);
  const editor = useCollabTileEditor({
    ...binding,
    editable: true,
    user: { name: "Synthetic", color: "#112233" },
    onCommentShortcut: null,
    anchorScope: null,
    placeholderText: "Write",
    titlePlaceholderText: "Title",
    registerHandoff(handoff) {
      registration.current = handoff;
      return () => {
        registration.current = null;
      };
    },
  });
  useLayoutEffect(() => {
    if (
      editor !== null &&
      registration.current !== null &&
      scroller.current !== null
    ) {
      tiles.set(name, {
        binding,
        editor,
        handoff: registration.current,
        scroller: scroller.current,
      });
    }
  }, [binding, editor, name]);
  return (
    <div ref={scroller} className="scroller">
      <div className="surface">
        <EditorContent editor={editor} />
        {scenario === "index" ? (
          <nav className="index" aria-label="Linked artifacts">
            {Array.from({ length: 20 }, (_, index) => (
              <div key={index}>Ticket {index + 1}</div>
            ))}
          </nav>
        ) : null}
      </div>
    </div>
  );
}

function tile(name: string): Tile {
  const result = tiles.get(name);
  if (result === undefined) throw new Error(`Missing ${name} editor`);
  return result;
}

function readingTarget(instance: Tile): Element {
  const selector = scenario === "mermaid" ? ".tc-node-mermaid" : ".index";
  const target =
    scenario === "table"
      ? Array.from(instance.editor.view.dom.querySelectorAll("p")).find(
          (node) => node.textContent === "Line 7",
        )
      : instance.scroller.querySelector(selector);
  if (!target) throw new Error("Missing reading target");
  return target;
}

function measure(instance: Tile): ReadingPosition {
  return {
    top:
      readingTarget(instance).getBoundingClientRect().top -
      instance.scroller.getBoundingClientRect().top,
    scroll: instance.scroller.scrollTop,
  };
}

function topHit(instance: Tile) {
  const frame = instance.scroller.getBoundingClientRect();
  const content = instance.editor.view.dom.getBoundingClientRect();
  return instance.editor.view.posAtCoords({
    left: Math.max(frame.left, content.left) + 1,
    top: Math.max(frame.top, content.top) + 1,
  });
}

function selectCell(editor: Editor, index: number): void {
  const map = TableMap.get(editor.state.doc.child(1));
  editor.commands.setTextSelection(
    editor.state.doc.child(0).nodeSize + map.map[index] + 3,
  );
}

function peerUpdate(swap: Tile, ordinary: Tile): Uint8Array {
  if (scenario === "table") {
    for (const instance of [swap, ordinary]) {
      selectCell(instance.editor, 2);
      if (!instance.editor.commands.addRowAfter())
        throw new Error("Add row failed");
    }
    const peer = tile("peer");
    selectCell(peer.editor, 1);
    if (!peer.editor.commands.deleteColumn())
      throw new Error("Delete column failed");
    return Y.encodeStateAsUpdate(peer.binding.doc, basis);
  }

  const peer = clone(base);
  if (scenario === "index") {
    peer.fragment.insert(
      3,
      Array.from({ length: 8 }, (_, index) =>
        paragraph(`Peer note ${index + 1}`),
      ),
    );
  } else {
    const tail = peer.fragment.get(peer.fragment.length - 1);
    const text = tail instanceof Y.XmlElement ? tail.get(0) : undefined;
    if (!(text instanceof Y.XmlText))
      throw new Error("Expected a tail paragraph");
    text.insert(text.length, " edited by peer");
  }
  const update = Y.encodeStateAsUpdate(peer.doc, basis);
  peer.doc.destroy();
  return update;
}

function frames(): Promise<void> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

async function run(): Promise<ViewportResult> {
  const swap = tile("handoff");
  const ordinary = tile("ordinary");
  const view = swap.editor.view;
  const update = peerUpdate(swap, ordinary);
  let atomEdge = false;
  for (const instance of [swap, ordinary]) {
    const position = measure(instance).top;
    instance.scroller.scrollTop += position + 2;
  }
  if (scenario === "mermaid") {
    const start = Math.ceil(swap.scroller.scrollTop);
    for (let offset = 4; offset < 90; offset += 5) {
      swap.scroller.scrollTop = start + offset;
      const hit = topHit(swap);
      if (hit === null) continue;
      const near = TextSelection.near(view.state.doc.resolve(hit.pos)).head;
      if (
        Math.abs(view.coordsAtPos(near).top - view.coordsAtPos(hit.pos).top) >
        100
      ) {
        atomEdge = true;
        break;
      }
    }
    ordinary.scroller.scrollTop = swap.scroller.scrollTop;
  }
  await frames();
  const before = [swap, ordinary].map(measure);
  const indexMiss = scenario === "index" && topHit(swap) === null;
  const successor = clone(swap.binding.doc);
  Y.applyUpdate(successor.doc, update);
  if (!swap.handoff.drain()) throw new Error("Drain refused");
  const proposal = swap.handoff.prepareInstall(successor);
  if (proposal === null) throw new Error("Handoff refused");
  let repairAppended = false;
  swap.editor.on("transaction", ({ transaction, appendedTransactions }) => {
    if (readCollaborationRebind(transaction) !== undefined) {
      repairAppended = appendedTransactions.some(
        (appended) => appended.getMeta(fixTablesKey) !== undefined,
      );
    }
  });
  proposal.install();
  Y.applyUpdate(ordinary.binding.doc, update);
  await frames();
  return {
    before,
    after: [swap, ordinary].map(measure),
    retained: swap.editor.view === view,
    ownsSuccessor: swap.handoff.ownsBinding(successor),
    repairAppended,
    atomEdge,
    indexMiss,
  };
}

(window as ViewportProbeWindow).artifactHandoffViewport = {
  ready: () =>
    tiles.size === names.length &&
    (scenario !== "mermaid" ||
      document.querySelectorAll(".tc-node-mermaid").length === 2),
  run,
};
const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(
  <QueryClientProvider client={createPageQueryClient()}>
    {names.map((name) => (
      <Fixture key={name} name={name} binding={clone(base)} />
    ))}
  </QueryClientProvider>,
);
