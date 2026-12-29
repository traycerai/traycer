import { commentDecorationsPluginKey } from "../../extensions/comment-decorations-extension";
import { observeArtifactEditorEditable } from "../../editor-editability";
import {
  readEditorOverlayAnchor,
  useEditorOverlayState,
} from "../../editor-overlay-scope";
import { MermaidPreview } from "../mermaid/mermaid-node-view";
import { WireframePreview } from "../wireframe/wireframe-node-view";
import { Check, Copy } from "lucide-react";
import {
  useSyncExternalStore,
  useCallback,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  NodeViewContent,
  NodeViewWrapper,
  type NodeViewProps,
} from "@tiptap/react";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { cn } from "@/lib/utils";

export function ArtifactCodeBlockNodeView(props: NodeViewProps): ReactNode {
  const language: unknown = props.node.attrs.language;
  if (language === "mermaid" || language === "wireframe") {
    return <DiagramFence {...props} language={language} />;
  }
  return <CodeSource code={props.node.textContent} preview={null} />;
}

function DiagramFence({
  editor,
  getPos,
  node,
  language,
}: NodeViewProps & { readonly language: "mermaid" | "wireframe" }) {
  const subscribe = useCallback(
    (notify: () => void) => observeArtifactEditorEditable(editor, notify),
    [editor],
  );
  const editable = useSyncExternalStore(
    subscribe,
    () => editor.isEditable,
    () => false,
  );
  const inside = useEditorOverlayState(editor, () => {
    // The selection already belongs to the new document when the node view
    // still has its previous props, especially after typing at the very end.
    const { $head } = editor.state.selection;
    if (
      editor.isFocused &&
      $head.parent.type.name === "codeBlock" &&
      $head.before() === getPos()
    )
      return true;
    // Keep the draft's anchor measured when focus moves to the composer.
    const draft = commentDecorationsPluginKey.getState(editor.state)?.snapshot
      .draftRange;
    if (!draft) return false;
    const pos = getPos();
    if (typeof pos !== "number" || draft.to <= pos + 1) return false;
    const current = editor.state.doc.nodeAt(pos);
    return current !== null && draft.from < pos + current.nodeSize - 1;
  });
  function editSource() {
    readEditorOverlayAnchor(editor, () => {
      const pos = getPos();
      if (
        editor.isEditable &&
        typeof pos === "number" &&
        editor.state.doc.nodeAt(pos)?.eq(node)
      )
        editor.commands.focus(pos + 1);
    });
  }
  const code = node.textContent;
  const edit = editable ? editSource : null;
  const preview =
    editable && inside ? null : (
      <div
        contentEditable={false}
        className={
          language === "mermaid" ? "tc-node-mermaid" : "tc-node-wireframe"
        }
      >
        {language === "mermaid" ? (
          <MermaidPreview
            editor={editor}
            activeCode={code}
            editable={editable}
            editing={false}
            handleToggleEdit={editSource}
          >
            {null}
          </MermaidPreview>
        ) : (
          <WireframePreview
            editor={editor}
            htmlContent={code}
            title="UI Preview"
            editSource={edit}
          />
        )}
      </div>
    );
  return <CodeSource code={code} preview={preview} />;
}

// Keep ProseMirror's content DOM mounted across focus changes.
function CodeSource({
  code,
  preview,
}: {
  readonly code: string;
  readonly preview: ReactNode;
}) {
  const { copied, copy } = useClipboardCopy({
    resetMs: 2000,
    onSuccess: null,
    onError: null,
  });
  const handleCopy = useCallback(() => copy(code), [copy, code]);
  const preserveEditorSelection = useCallback(
    (event: MouseEvent<HTMLButtonElement>): void => event.preventDefault(),
    [],
  );

  return (
    <NodeViewWrapper className="group/artifact-code relative">
      {preview}
      <button
        hidden={preview !== null}
        type="button"
        contentEditable={false}
        onMouseDown={preserveEditorSelection}
        onClick={handleCopy}
        aria-label={copied ? "Copied" : "Copy code"}
        className={cn(
          "absolute top-1.5 right-1.5 z-10 inline-flex size-7 items-center justify-center rounded-md",
          "border border-border bg-popover text-muted-foreground shadow-sm transition-all",
          "opacity-0 group-hover/artifact-code:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
          "hover:bg-accent hover:text-foreground",
          "focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
        )}
      >
        {copied ? (
          <Check className="size-3.5" aria-hidden />
        ) : (
          <Copy className="size-3.5" aria-hidden />
        )}
      </button>
      <pre hidden={preview !== null}>
        <NodeViewContent<"code"> as="code" />
      </pre>
    </NodeViewWrapper>
  );
}
