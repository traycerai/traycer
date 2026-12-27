import { Copy, Maximize2, Pencil } from "lucide-react";
import { ToolbarButton } from "../../toolbar/toolbar-button";
import { BlockFloatingToolbar } from "../shared/block-floating-toolbar";

export interface WireframeBlockToolbarProps {
  readonly onOpenFullscreen: () => void;
  readonly onEditSource: (() => void) | null;
  readonly onCopyHtml: () => void;
}

export function WireframeBlockToolbar(props: WireframeBlockToolbarProps) {
  const { onOpenFullscreen, onCopyHtml, onEditSource } = props;
  return (
    <BlockFloatingToolbar label="Wireframe block actions">
      {onEditSource ? (
        <ToolbarButton
          icon={<Pencil className="size-4" aria-hidden="true" />}
          label="Edit source"
          active={false}
          onClick={onEditSource}
          className="tc-editor-toolbar-button"
        />
      ) : null}
      <ToolbarButton
        icon={<Maximize2 className="size-4" aria-hidden="true" />}
        label="Fullscreen"
        active={false}
        onClick={onOpenFullscreen}
        className="tc-editor-toolbar-button"
      />
      <ToolbarButton
        icon={<Copy className="size-4" aria-hidden="true" />}
        label="Copy HTML"
        active={false}
        onClick={onCopyHtml}
        className="tc-editor-toolbar-button"
      />
    </BlockFloatingToolbar>
  );
}
