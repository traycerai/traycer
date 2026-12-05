import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { EditorContent, type Editor } from "@tiptap/react";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { TextSelection } from "@tiptap/pm/state";
import { useCollabTileEditor, type EditorHandoff } from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import type { CollaborationBinding } from "@/editor-core/prepare-collaboration-transaction";

function createBody(lastLine: string): CollaborationBinding {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const paragraph = (text: string) => {
    const node = new Y.XmlElement("paragraph");
    node.insert(0, [new Y.XmlText(text)]);
    return node;
  };
  const diagram = new Y.XmlElement("mermaidBlock");
  diagram.setAttribute("code", "graph TD; A-->B");
  fragment.insert(0, [paragraph("A short introduction"), diagram,
    ...Array.from({ length: 25 }, (_, i) => paragraph(`Line ${i + 1}`)),
    paragraph(lastLine)]);
  return { doc, fragment, awareness: new Awareness(doc) };
}

const outgoing = createBody("Unchanged tail");
const ordinary = createBody("Unchanged tail");
const successor = createBody("Edited tail");
type FixtureName = "ordinary" | "swap";
const instances = new Map<FixtureName, { editor: Editor; handoff: EditorHandoff; scroller: HTMLDivElement }>();
function Fixture({ binding, name }: { binding: CollaborationBinding; name: FixtureName }) {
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
    scrollContainerRef: scroller,
    registerHandoff: (handoff) => {
      registration.current = handoff;
      return () => { registration.current = null; };
    },
  });
  useLayoutEffect(() => {
    if (editor !== null && registration.current !== null && scroller.current !== null)
      instances.set(name, { editor, handoff: registration.current, scroller: scroller.current });
  }, [editor, name]);
  return <div ref={scroller} className="scroller"><EditorContent editor={editor} /></div>;
}

function inspectAnchor(editor: Editor, scroller: HTMLDivElement) {
  const { view } = editor;
  const rect = scroller.getBoundingClientRect();
  const contentRect = view.dom.getBoundingClientRect();
  const pos = view.posAtCoords({
    left: Math.max(rect.left, contentRect.left) + 1,
    top: Math.max(rect.top, contentRect.top) + 1,
  });
  if (pos === null) return null;
  const head = TextSelection.near(view.state.doc.resolve(pos.pos)).head;
  return { pos, head, difference: view.coordsAtPos(head).top - view.coordsAtPos(pos.pos).top };
}

Object.assign(window, {
  ready: () => instances.size === 2 && document.querySelectorAll(".tc-node-mermaid").length === 2,
  checkViewport: () => {
    const swap = instances.get("swap");
    const control = instances.get("ordinary");
    if (swap === undefined || control === undefined) throw new Error("missing fixtures");
    const chart = swap.editor.view.dom.querySelector(".tc-node-mermaid");
    if (!(chart instanceof HTMLElement)) throw new Error("missing chart");
    const chartOffset = chart.getBoundingClientRect().top - swap.scroller.getBoundingClientRect().top;
    let before = 0;
    let anchor = null;
    for (let y = Math.ceil(chartOffset) + 4; y < chartOffset + 90; y += 5) {
      swap.scroller.scrollTop = y;
      anchor = inspectAnchor(swap.editor, swap.scroller);
      if (anchor !== null && Math.abs(anchor.difference) > 100) {
        before = swap.scroller.scrollTop;
        break;
      }
    }
    if (before === 0) throw new Error(`no chart-edge hit ${JSON.stringify(anchor)}`);
    control.scroller.scrollTop = before;
    const controlBefore = control.scroller.scrollTop;
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(ordinary.doc));
    const basis = Y.encodeStateVector(ordinary.doc);
    const peerBody = peer.getXmlFragment("default");
    const tail = peerBody.get(peerBody.length - 1);
    if (!(tail instanceof Y.XmlElement)) throw new Error("missing peer tail");
    const text = tail.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error("missing peer tail text");
    peer.transact(() => {
      text.delete(0, text.length);
      text.insert(0, "Edited tail");
    });
    Y.applyUpdate(ordinary.doc, Y.encodeStateAsUpdate(peer, basis));
    if (!swap.handoff.drain()) throw new Error("drain refused");
    const prepared = swap.handoff.prepareInstall(successor);
    if (prepared === null) throw new Error("prepare refused");
    prepared.install();
    return {
      anchor,
      before,
      after: swap.scroller.scrollTop,
      controlBefore,
      controlAfter: control.scroller.scrollTop,
      sameContent: swap.editor.state.doc.toJSON().content.every(
        (node: object, i: number) => JSON.stringify(node) === JSON.stringify(control.editor.state.doc.toJSON().content[i]),
      ),
      retained: instances.get("swap")?.editor === swap.editor,
      ownsSuccessor: swap.handoff.ownsBinding(successor),
    };
  },
});
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}><Fixture binding={outgoing} name="swap" /><Fixture binding={ordinary} name="ordinary" /></QueryClientProvider>,
);
