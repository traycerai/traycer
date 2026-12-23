import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";
import { useCanvasClipboard } from "./use-canvas-clipboard";
import { useCanvasSelectionStore } from "./canvas-selection-store";

export function CanvasClipboardBoundary(props: {
  readonly artifactId: string;
  readonly registry: CanvasFrameRegistry;
  readonly children: ReactNode;
}) {
  const clipboard = useCanvasClipboard(props.artifactId, props.registry);
  return (
    <div
      className="relative h-full w-full"
      onPaste={(event) => {
        if (props.registry.view?.play || props.registry.view?.commenting)
          return;
        if (useCanvasSelectionStore.getState().additionalElements.length === 0)
          clipboard.onPaste(event);
      }}
      onCopy={(event) => {
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest("input,textarea,[contenteditable=true]")
        )
          return;
        const selection = useCanvasSelectionStore.getState().selection;
        if (
          selection?.artifactId !== props.artifactId ||
          useCanvasSelectionStore.getState().additionalElements.length > 0
        )
          return;
        event.preventDefault();
        if (selection.textRange !== null) {
          event.clipboardData.setData("text/plain", selection.textRange.quote);
          return;
        }
        void clipboard.copy();
      }}
    >
      {props.children}
      {clipboard.message === null ? null : (
        <div
          role="status"
          className="absolute bottom-2 left-2 z-30 flex max-w-sm items-center gap-2 rounded-md border bg-popover p-2 text-ui-xs"
        >
          <span>{clipboard.message}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => clipboard.setMessage(null)}
          >
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}
