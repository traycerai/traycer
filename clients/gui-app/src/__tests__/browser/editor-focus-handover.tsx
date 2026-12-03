import {
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { createRoot } from "react-dom/client";
import { EditorContent, type Editor } from "@tiptap/react";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { EditorFocusBoundary } from "@/components/epic-canvas/renderers/editor-focus-boundary";
import { createEditorFocusScope } from "@/components/epic-canvas/renderers/editor-focus-handover";
import { useCollabTileEditor } from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import { useNativeDivScrollRestoration } from "@/hooks/scroll/use-native-div-scroll-restoration";
import {
  EpicSessionPresentationContext,
  type EpicSessionPresentation,
} from "@/lib/registries/epic-session-registry";
import "@/index.css";
import "@/editor-core/styles/editor.css";

/**
 * ONE DOCUMENT'S EDITOR, REPLACED OR MADE UNWRITABLE UNDER A PERSON'S FOCUS.
 *
 * The production hook `useCollabTileEditor` over the artifact bundle, inside
 * the production `EditorFocusBoundary`, with the same hand-over the tile keeps.
 * A new source is a new Y.Doc whose content is written before the editor is
 * built, as a document that arrives from another server is. `suspend` is the
 * tile's `registerBodyWriter` callback. A text box sits outside the document
 * and the editor sits in the same native scroll restoration hook as the tile.
 * `browser-tests/editor-focus-handover.spec.ts` drives it with trusted input.
 */
const PARAGRAPH_COUNT = 60;

function initialParagraphs(long: boolean): readonly string[] {
  const body = ["alpha beta gamma delta"];
  if (long) {
    for (let index = 1; index <= PARAGRAPH_COUNT; index += 1) {
      body.push(
        `Paragraph ${String(index)} of a long document, with enough words to take a line of its own in the page.`,
      );
    }
  }
  return body;
}

interface Source {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  readonly awareness: Awareness;
}

function sourceOf(paragraphs: readonly string[]): Source {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(
    0,
    paragraphs.map((words) => {
      const paragraph = new Y.XmlElement("paragraph");
      const text = new Y.XmlText();
      text.insert(0, words);
      paragraph.insert(0, [text]);
      return paragraph;
    }),
  );
  return { doc, fragment, awareness: new Awareness(doc) };
}

function paragraphsOf(editor: Editor): readonly string[] {
  const paragraphs: string[] = [];
  editor.state.doc.forEach((node) => paragraphs.push(node.textContent));
  return paragraphs;
}

interface FixtureState {
  readonly editorFocused: boolean;
  readonly from: number;
  readonly to: number;
  readonly paragraphs: readonly string[];
  readonly scrollTop: number;
  readonly scrollTopWithoutEditor: number | null;
  readonly editable: boolean;
}

interface FixtureApi {
  /** The caret goes after the first occurrence of `text`, with the focus. */
  readonly placeAfter: (text: string) => void;
  /** Scrolls the editor's container to `top`, without moving the caret. */
  readonly scrollTo: (top: number) => void;
  readonly setEstablishing: (value: boolean) => void;
  /** The tile's writer callback: the editor is made unwritable, or writable. */
  readonly suspend: (suspended: boolean) => void;
  /** A new Y.Doc with the same text and `before` as paragraphs ahead of it. */
  readonly swap: (before: readonly string[]) => void;
  readonly state: () => FixtureState;
  readonly editors: () => number;
}

declare global {
  interface Window {
    __focusFixture?: FixtureApi;
  }
}

const user = { name: "U", color: "#ef4444" };
const isWriteSealed = () => false;

export function Pane(): ReactElement {
  const [establishing, setEstablishing] = useState(false);
  const presentation: EpicSessionPresentation = {
    kind: establishing ? "establishing" : "ready",
    originalHostId: "host-a",
    targetHostId: "host-b",
    retry: () => {},
    openOnOriginalHost: () => {},
  };
  return (
    <EpicSessionPresentationContext value={presentation}>
      <FocusFixture setEstablishing={setEstablishing} />
    </EpicSessionPresentationContext>
  );
}

function FocusFixture(props: {
  readonly setEstablishing: (value: boolean) => void;
}): ReactElement {
  const available = use(EpicSessionPresentationContext)?.kind === "ready";
  const { setEstablishing } = props;
  const long = new URLSearchParams(window.location.search).has("long");
  const handover = useMemo(
    () => createEditorFocusScope().forTile("focus-fixture"),
    [],
  );
  const [source, setSource] = useState<Source>(() =>
    sourceOf(initialParagraphs(long)),
  );
  const scroller = useRef<HTMLDivElement | null>(null);
  const latest = useRef<Editor | null>(null);
  const built = useRef(0);
  const scrollTopWithoutEditor = useRef<number | null>(null);
  const editor = useCollabTileEditor({
    doc: source.doc,
    fragment: source.fragment,
    awareness: source.awareness,
    editable: true,
    user,
    onCommentShortcut: null,
    anchorScope: null,
    placeholderText: "Write something",
    titlePlaceholderText: "Title",
  });
  const { scrollContainerRef, onScroll } = useNativeDivScrollRestoration(
    "focus-fixture",
    editor !== null,
  );
  const setScroller = useCallback(
    (element: HTMLDivElement | null) => {
      scroller.current = element;
      scrollContainerRef(element);
    },
    [scrollContainerRef],
  );

  useLayoutEffect(() => {
    if (editor === null) {
      scrollTopWithoutEditor.current = scroller.current?.scrollTop ?? null;
      return;
    }
    latest.current = editor;
    built.current += 1;
  }, [editor]);

  useLayoutEffect(() => {
    const api: FixtureApi = {
      placeAfter: (text) => {
        const current = latest.current;
        if (current === null) throw new Error("no editor");
        let position = -1;
        current.state.doc.descendants((node, pos) => {
          if (position >= 0 || !node.isText) return true;
          const at = (node.text ?? "").indexOf(text);
          if (at >= 0) position = pos + at + text.length;
          return true;
        });
        if (position < 0) throw new Error(`Text not found: ${text}`);
        current.chain().focus().setTextSelection(position).run();
      },
      scrollTo: (top) => {
        if (scroller.current !== null) scroller.current.scrollTop = top;
      },
      setEstablishing,
      suspend: (suspended) => {
        const current = latest.current;
        if (current === null) throw new Error("no editor");
        // What `registerBodyWriter`'s callback does in the tile.
        if (suspended) handover.capture(current);
        current.setEditable(!suspended, false);
        if (!suspended) handover.restore(current);
      },
      swap: (before) => {
        const current = latest.current;
        if (current === null) throw new Error("no editor");
        scrollTopWithoutEditor.current = null;
        setSource(sourceOf([...before, ...paragraphsOf(current)]));
      },
      state: () => {
        const current = latest.current;
        if (current === null) throw new Error("no editor");
        return {
          editorFocused: current.view.hasFocus(),
          from: current.state.selection.from,
          to: current.state.selection.to,
          paragraphs: paragraphsOf(current),
          scrollTop: scroller.current?.scrollTop ?? 0,
          scrollTopWithoutEditor: scrollTopWithoutEditor.current,
          editable: current.isEditable,
        };
      },
      editors: () => built.current,
    };
    window.__focusFixture = api;
    return () => {
      delete window.__focusFixture;
    };
  }, [handover, setEstablishing]);
  return (
    <div style={{ padding: 16 }}>
      <input
        data-testid="outside-field"
        aria-label="A field outside the document"
        style={{ display: "block", marginBottom: 8, width: 240 }}
      />
      <div data-testid="canvas" inert={!available}>
        <div
          ref={setScroller}
          onScroll={onScroll}
          data-testid="scroller"
          data-artifact-editor-scroll=""
          style={{ height: 320, overflow: "auto", border: "1px solid #888" }}
        >
          {editor === null ? null : (
            <EditorFocusBoundary
              editor={editor}
              handover={handover}
              available={available}
              isWriteSealed={isWriteSealed}
            >
              <EditorContent editor={editor} />
            </EditorFocusBoundary>
          )}
        </div>
      </div>
    </div>
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");
createRoot(container).render(<Pane />);
