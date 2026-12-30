import {
  useContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { MoreHorizontal } from "lucide-react";
import { ArtifactTileRow } from "@/components/artifacts/artifact-tile-row";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { preserveFocusOnCanvasMenuClose } from "./canvas-model";
import type { CanvasFrameEvents } from "./canvas-frame";
import { CanvasShareButtonContext } from "./canvas-surface-context";
import { CanvasZoomItems, type CanvasZoomModel } from "./canvas-toolbar";

/** A canvas's controls on the phone, where it is only viewed. */
export function CanvasPhoneControls(props: {
  /** The canvas page's name, with the list of pages and boards behind it. */
  readonly pages: ReactNode;
  readonly events: CanvasFrameEvents | null;
  readonly zoom: CanvasZoomModel;
}) {
  const shareButton = useContext(CanvasShareButtonContext);
  return (
    <ArtifactTileRow label="Canvas controls">
      <div className="flex min-w-0 flex-1">{props.pages}</div>
      {props.events?.renderToolbarControls?.(null)}
      {shareButton}
      <PhoneMoreMenu container={null}>
        <ZoomLabel zoom={props.zoom} />
        <CanvasZoomItems zoom={props.zoom} />
      </PhoneMoreMenu>
    </ArtifactTileRow>
  );
}

/**
 * The "…" that ends a canvas's row, and a board's in full view. Modal: where a
 * canvas is drawn under the app's page, only a modal menu hears a touch on it
 * and closes.
 */
export function PhoneMoreMenu(props: {
  readonly container: HTMLElement | null;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <OutsidePressCatcher open={open} />
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="More actions"
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        onCloseAutoFocus={preserveFocusOnCanvasMenuClose}
        align="end"
        container={props.container}
      >
        {props.children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Takes the whole tap that closes a list or menu over a phone's canvas. The list goes
 * as the finger lands, and without this the rest of the tap would open the
 * board under it, or comment there.
 */
export function OutsidePressCatcher(props: { readonly open: boolean }) {
  const phone = useIsMobileViewport();
  const [pressed, setPressed] = useState(false);
  if (!phone || (!props.open && !pressed)) return null;
  const release = (): void => setPressed(false);
  return (
    <div
      aria-hidden="true"
      className="pointer-events-auto fixed inset-0 z-40"
      // In the capture phase: the canvas takes the focus there, which closes the
      // list and would unmount this before a later handler could hold it.
      // Only the main button's press ends in the click that lets it go.
      onPointerDownCapture={(event) => setPressed(event.button === 0)}
      // A mouse down would focus the canvas beneath the menu as it closes,
      // making that look like a later press that took the keyboard.
      onMouseDown={(event) => event.preventDefault()}
      onClick={release}
      onPointerCancel={release}
    />
  );
}

function ZoomLabel({ zoom }: { readonly zoom: CanvasZoomModel }) {
  const percent = useSyncExternalStore(zoom.seen.subscribe, () =>
    Math.round(zoom.seen.current().zoom * 100),
  );
  return <DropdownMenuLabel>{`Zoom ${String(percent)}%`}</DropdownMenuLabel>;
}
