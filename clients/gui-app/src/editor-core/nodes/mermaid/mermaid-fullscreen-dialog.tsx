import { Copy, Download, Share2, X } from "lucide-react";
import { useRef } from "react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Kbd } from "@/components/ui/kbd";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { PanZoomSvgViewer } from "./pan-zoom-svg-viewer";

export interface MermaidFullscreenDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly svg: string;
  readonly code: string;
  readonly title: string;
  readonly onCopyCode: () => void;
  /** `null` where this device has no download destination at all. */
  readonly onDownloadPng: (() => void) | null;
  /**
   * Hands the PNG to the OS share sheet, or `null` where the shell owns no
   * chooser and Download is already the only route out.
   */
  readonly onSharePng: (() => void) | null;
  readonly downloadDisabled: boolean;
}

/**
 * Fullscreen mermaid preview. Same dialog shell as the wireframe variant -
 * title + Copy + Download + Close in the header. Body delegates to
 * `PanZoomSvgViewer` for read-only pan, zoom, fit, and keyboard control.
 */
export function MermaidFullscreenDialog(props: MermaidFullscreenDialogProps) {
  const {
    open,
    onOpenChange,
    svg,
    code,
    title,
    onCopyCode,
    onDownloadPng,
    onSharePng,
    downloadDisabled,
  } = props;
  const ariaLabel =
    code.split("\n").find((l) => l.trim().length > 0) ?? "Mermaid diagram";
  const contentRef = useRef<HTMLDivElement>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={contentRef}
        layout="banded"
        showCloseButton={false}
        className="w-[min(95vw,80rem)] sm:max-w-none max-w-[95vw] h-[min(90vh,60rem)] max-h-[90vh] overflow-hidden flex flex-col"
        // The dialog takes focus itself. Radix would give it to Copy code, the
        // first header button, whose tooltip opens on that focus as if it had
        // been pressed, and the next Escape only closes the tooltip. Tab still
        // reaches the header buttons.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          contentRef.current?.focus();
        }}
      >
        <DialogHeader className="flex flex-row items-center justify-between gap-2 shrink-0">
          <DialogTitle size="sm" className="truncate">
            {title}
          </DialogTitle>
          <div className="flex items-center gap-1">
            <TooltipWrapper
              label="Copy code"
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={onCopyCode}
                aria-label="Copy code"
              >
                <Copy className="size-4" aria-hidden="true" />
              </Button>
            </TooltipWrapper>
            {onSharePng === null ? null : (
              <TooltipWrapper
                label="Share PNG"
                side="top"
                sideOffset={undefined}
                align={undefined}
              >
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={onSharePng}
                  aria-label="Share PNG"
                  disabled={downloadDisabled}
                >
                  <Share2 className="size-4" aria-hidden="true" />
                </Button>
              </TooltipWrapper>
            )}
            {onDownloadPng === null ? null : (
              <TooltipWrapper
                label="Download PNG"
                side="top"
                sideOffset={undefined}
                align={undefined}
              >
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={onDownloadPng}
                  aria-label="Download PNG"
                  disabled={downloadDisabled}
                >
                  <Download className="size-4" aria-hidden="true" />
                </Button>
              </TooltipWrapper>
            )}
            <TooltipWrapper
              label={
                <>
                  Close
                  <ShortcutHint>
                    {" "}
                    <Kbd>Esc</Kbd>
                  </ShortcutHint>
                </>
              }
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <DialogClose asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Close fullscreen preview"
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </DialogClose>
            </TooltipWrapper>
          </div>
        </DialogHeader>
        <div className="flex-1 min-h-0 bg-canvas tc-node-mermaid__fullscreen-body">
          {svg.length > 0 ? (
            <PanZoomSvgViewer
              svg={svg}
              source="trusted"
              ariaLabel={ariaLabel}
              className={undefined}
            />
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
