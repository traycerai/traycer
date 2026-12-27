import { useEffect } from "react";
import { EditorOverlayPortal } from "../../editor-overlay-portal";
import {
  observeEditorOverlay,
  readEditorOverlayAnchor,
} from "../../editor-overlay-scope";
import { useCallback, useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { BlockErrorBoundary } from "../shared/block-error-boundary";
import { WireframeBlockToolbar } from "./wireframe-block-toolbar";
import { WireframeFullscreenDialog } from "./wireframe-fullscreen-dialog";
import { WireframeIframe } from "./wireframe-iframe";

/**
 * NodeView for an embedded UI preview. Two surfaces:
 *
 *  1. Inline: auto-sizing iframe with a floating toolbar.
 *  2. Fullscreen: modal dialog with a larger iframe + Copy HTML.
 *
 * The `htmlContent` attr is the full document body. Anything less than
 * a complete HTML fragment still renders - the browser fills in `<html>`
 * + `<head>` implicitly - but the auto-height measurement is less
 * accurate because `<body>` might not exist yet.
 */
export function WireframeNodeView(props: NodeViewProps) {
  const { node, selected, editor } = props;
  const htmlContent =
    (node.attrs as { htmlContent?: string }).htmlContent ?? "";
  const title = (node.attrs as { title?: string }).title ?? "UI Preview";

  return (
    <NodeViewWrapper
      className={cn("tc-node-wireframe", selected && "is-selected")}
    >
      <WireframePreview
        editor={editor}
        title={title}
        htmlContent={htmlContent}
        editSource={null}
      />
    </NodeViewWrapper>
  );
}

export function WireframePreview({
  editor,
  title,
  htmlContent,
  editSource,
}: {
  readonly editor: NodeViewProps["editor"];
  readonly title: string;
  readonly htmlContent: string;
  readonly editSource: (() => void) | null;
}) {
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  useEffect(
    () => observeEditorOverlay(editor, () => () => setFullscreenOpen(false)),
    [editor],
  );
  const openFullscreen = () =>
    readEditorOverlayAnchor(editor, () => setFullscreenOpen(true));

  const handleCopy = useCallback(() => {
    if (typeof navigator === "undefined") return;
    void navigator.clipboard.writeText(htmlContent).then(() => {
      toast.success("HTML copied to clipboard");
    });
  }, [htmlContent]);

  const empty = htmlContent.trim().length === 0;

  return (
    <BlockErrorBoundary title="Wireframe block crashed" onCopy={handleCopy}>
      <EditorOverlayPortal editor={editor}>
        <WireframeBlockToolbar
          onOpenFullscreen={openFullscreen}
          onCopyHtml={handleCopy}
          onEditSource={editSource}
        />
      </EditorOverlayPortal>

      <div className="tc-node-wireframe__preview">
        {empty ? (
          <div className="tc-node-block__skeleton" aria-hidden="true">
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          </div>
        ) : (
          <WireframeIframe
            htmlContent={htmlContent}
            title={title}
            className=""
            mode="auto"
          />
        )}
      </div>

      <EditorOverlayPortal editor={editor}>
        <WireframeFullscreenDialog
          open={fullscreenOpen}
          onOpenChange={setFullscreenOpen}
          htmlContent={htmlContent}
          title={title}
        />
      </EditorOverlayPortal>
    </BlockErrorBoundary>
  );
}
