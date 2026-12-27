import { useEffect, useRef, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { Editor, type TiptapEditorHTMLElement } from "@tiptap/core";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ComposerPromptEditor } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { CommentComposer } from "@/components/comments/comment-composer";
import {
  ARTIFACT_EDITOR_CONTENT_CLASS,
  buildArtifactExtensions,
} from "@/editor-core/extensions/build-artifact-extensions";
import { createAppQueryClient } from "@/lib/query-client";
import "@/index.css";
import "@/editor-core/styles/editor.css";

/**
 * One of the three editors a person writes in, picked by `?surface=`, in a box
 * as narrow as on a phone. `browser-tests/editor-keys.spec.ts` presses the keys.
 */
interface ProbeWindow extends Window {
  /** Puts this document into the editor, with the cursor and focus at `at`. */
  __writeEditor?: (content: JsonContent, at: number) => void;
}
const probeWindow: ProbeWindow = window;
probeWindow.__writeEditor = (content, at) => {
  const editor = document.querySelector<TiptapEditorHTMLElement>(
    '[contenteditable="true"]',
  )?.editor;
  if (editor === undefined) throw new Error("no editor");
  editor.commands.setContent(content);
  editor.commands.setTextSelection(at);
  editor.view.focus();
};

const EMPTY: JsonContent = { type: "doc", content: [{ type: "paragraph" }] };
const queryClient = createAppQueryClient();

function ArtifactBox(): ReactElement {
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (boxRef.current === null) return;
    const doc = new Y.Doc();
    const editor = new Editor({
      element: boxRef.current,
      editorProps: { attributes: { class: ARTIFACT_EDITOR_CONTENT_CLASS } },
      extensions: buildArtifactExtensions({
        doc,
        fragment: doc.getXmlFragment("default"),
        awareness: new Awareness(doc),
        user: { name: "Percy", color: "#16a34a" },
        onCommentShortcut: null,
        placeholderText: "Write",
        titlePlaceholderText: "Title",
      }),
    });
    return () => {
      editor.destroy();
    };
  }, []);
  return <div ref={boxRef} />;
}

function MessageBox(): ReactElement {
  const [pickerStore] = useState(() => createComposerPickerStore());
  return (
    <ComposerPromptEditor
      ref={null}
      initialContent={EMPTY}
      initialSelection={null}
      pickerStore={pickerStore}
      placeholder="Message"
      editorClassName="min-h-16 w-full"
      isActive
      disabled={false}
      slashProviderId="claude"
      hasPastedImageBytes={null}
      ingestPastedComposerImages={null}
      stabilizeImageAttachmentCaret={false}
      onDocumentChange={() => undefined}
      onUserInput={() => undefined}
      onSelectionChange={() => undefined}
      onSubmit={() => undefined}
      onPaste={() => undefined}
      onDragOver={() => undefined}
      onDrop={() => undefined}
      onKeyDown={undefined}
      onFocus={() => undefined}
      onBlur={() => undefined}
      onEditorReady={null}
    />
  );
}

function CommentBox(): ReactElement {
  return (
    <CommentComposer
      epicId="editor-keys"
      hostClient={null}
      initialContent={null}
      placeholder="Comment"
      focusOnMount={false}
      submitLabel="Save"
      isPending={false}
      onSubmit={() => Promise.resolve()}
      onCancel={null}
      leadingActions={null}
      className={undefined}
    />
  );
}

export function Fixture(): ReactElement {
  const surface = new URLSearchParams(window.location.search).get("surface");
  return (
    <QueryClientProvider client={queryClient}>
      <div className="w-75 p-2.5">
        {surface === "message" ? <MessageBox /> : null}
        {surface === "artifact" ? <ArtifactBox /> : null}
        {surface === "comment" ? <CommentBox /> : null}
      </div>
    </QueryClientProvider>
  );
}

const container = document.getElementById("root");
if (container !== null) createRoot(container).render(<Fixture />);
