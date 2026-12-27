import { useEffect, useRef, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { Editor } from "@tiptap/core";
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import {
  ARTIFACT_EDITOR_CONTENT_CLASS,
  buildArtifactExtensions,
} from "@/editor-core/extensions/build-artifact-extensions";
import {
  prepareGuardedCollaborationTransaction,
  type CollaborationBinding,
} from "@/editor-core/prepare-collaboration-transaction";
import "@/editor-core/styles/editor.css";

interface SelectionSnapshot {
  readonly from: number;
  readonly to: number;
  readonly headBlock: number;
  readonly headOffset: number;
  readonly anchorOffset: number;
  readonly domSelectionText: string;
}

interface CollabCaretLineEndFixture {
  readonly setPeerCursor: (
    peerIndex: number,
    blockIndex: number,
    offset: number | null,
  ) => void;
  readonly rebind: () => void;
  readonly selection: () => SelectionSnapshot;
  readonly paragraphText: (blockIndex: number) => string;
  readonly extendToLineEnd: () => {
    readonly text: string;
    readonly collapsed: boolean;
  };
}

declare global {
  interface Window {
    __collabCaretLineEndFixture?: CollabCaretLineEndFixture;
  }
}

const ROWS = [
  "alpha first",
  "mitte zwei one",
  "word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 word11 word12",
] as const;

const PEER_USERS = [
  { name: "Olive", color: "#2563eb" },
  { name: "Sam", color: "#dc2626" },
] as const;

function paragraph(text: string): Y.XmlElement {
  const element = new Y.XmlElement("paragraph");
  if (text !== "") element.insert(0, [new Y.XmlText(text)]);
  return element;
}

function makeBinding(rows: readonly string[]): CollaborationBinding {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, rows.map(paragraph));
  const awareness = new Awareness(doc);
  return { doc, fragment, awareness };
}

export function Fixture(): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;

    let current = makeBinding(ROWS);
    const peers = PEER_USERS.map((user) => ({
      user,
      binding: makeBinding(ROWS),
    }));
    const disposers: (() => void)[] = [];

    const editor = new Editor({
      element: host,
      editorProps: {
        attributes: { class: ARTIFACT_EDITOR_CONTENT_CLASS },
      },
      extensions: buildArtifactExtensions({
        ...current,
        user: { name: "Percy", color: "#16a34a" },
        onCommentShortcut: null,
        placeholderText: "Write",
        titlePlaceholderText: "Title",
      }),
    });

    const setPeerCursor = (
      peerIndex: number,
      blockIndex: number,
      offset: number | null,
    ): void => {
      const peer = peers.at(peerIndex);
      if (peer === undefined)
        throw new Error(`Unknown peer ${String(peerIndex)}`);
      if (offset === null) {
        peer.binding.awareness.setLocalState({
          user: peer.user,
          cursor: null,
          cursorText: null,
        });
      } else {
        const block = peer.binding.fragment.get(blockIndex);
        if (!(block instanceof Y.XmlElement))
          throw new Error(`Missing block ${String(blockIndex)}`);
        const text = block.get(0);
        const rel =
          text instanceof Y.XmlText
            ? Y.createRelativePositionFromTypeIndex(text, offset, -1)
            : Y.createRelativePositionFromTypeIndex(block, 0, -1);
        peer.binding.awareness.setLocalState({
          user: peer.user,
          cursor: { anchor: rel, head: rel },
          cursorText: {
            anchor: { path: [blockIndex], offset },
            head: { path: [blockIndex], offset },
          },
        });
      }
      applyAwarenessUpdate(
        current.awareness,
        encodeAwarenessUpdate(peer.binding.awareness, [
          peer.binding.doc.clientID,
        ]),
        "remote",
      );
    };

    const rebind = (): void => {
      const successor = makeBinding(ROWS);
      const prepared = prepareGuardedCollaborationTransaction(
        editor,
        successor,
        { name: "Percy", color: "#16a34a" },
        {
          assertFresh: () => undefined,
          withWriteback: (write) => write(),
        },
      );
      if (prepared === null) throw new Error("Rebind refused");
      disposers.push(prepared.dispose);
      const previous = current;
      current = successor;
      editor.view.dispatch(prepared.transaction);
      previous.awareness.destroy();
      previous.doc.destroy();
    };

    window.__collabCaretLineEndFixture = {
      setPeerCursor,
      rebind,
      selection: () => {
        const { selection } = editor.state;
        return {
          from: selection.from,
          to: selection.to,
          headBlock: selection.$head.index(0),
          headOffset: selection.$head.parentOffset,
          anchorOffset: selection.$anchor.parentOffset,
          domSelectionText: window.getSelection()?.toString() ?? "",
        };
      },
      paragraphText: (blockIndex: number) =>
        editor.state.doc.child(blockIndex).textContent,
      extendToLineEnd: () => {
        const domSelection = window.getSelection();
        if (domSelection === null) throw new Error("Missing window selection");
        domSelection.modify("extend", "forward", "lineboundary");
        return {
          text: domSelection.toString(),
          collapsed: domSelection.isCollapsed,
        };
      },
    };

    return () => {
      delete window.__collabCaretLineEndFixture;
      editor.destroy();
      for (const dispose of disposers.splice(0)) dispose();
      current.awareness.destroy();
      current.doc.destroy();
      for (const peer of peers) {
        peer.binding.awareness.destroy();
        peer.binding.doc.destroy();
      }
    };
  }, []);

  return <div id="editor-host" ref={hostRef} />;
}

const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(<Fixture />);
