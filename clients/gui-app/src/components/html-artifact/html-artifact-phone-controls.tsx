import { use, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, House, Minus, MoreHorizontal, Plus } from "lucide-react";
import { ArtifactTileRow } from "@/components/artifacts/artifact-tile-row";
import {
  TileBarLeadingSlotContext,
  TileBarSlotContext,
  TileSlotContext,
} from "@/components/epic-canvas/mobile/tile-bar-slot-context";
import { useHistoryBackStep } from "@/lib/history-navigation/use-history-back-step";
import { ActualSizeGlyph } from "@/components/epic-canvas/zoom-controls/zoom-controls";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSystemBackClaim } from "@/lib/system-back-claims";

const ZOOM_STEP = 1.2;

/** Back and Home's state on an artifact with another page to be on. */
export interface PageNavigationState {
  readonly canGoBack: boolean;
  readonly canGoHome: boolean;
}

interface PhoneControlsProps {
  /** Back and Home's state, or `null` for an artifact of one page. */
  readonly pages: PageNavigationState | null;
  readonly pageName: string;
  readonly onBack: () => void;
  readonly onHome: () => void;
  readonly zoom: { readonly ready: boolean; readonly scale: number };
  readonly onScale: (scale: number) => void;
  readonly toolbarControls: ReactNode;
  readonly versionItem: ReactNode;
  readonly menuItems: ReactNode;
}

/**
 * The controls of an HTML artifact's tile on the phone. An artifact of several
 * pages has a row that names the page on show; one page needs no naming, so
 * its controls go in the tile's own bar.
 */
export function HtmlArtifactPhoneControls(props: PhoneControlsProps) {
  const barSlot = use(TileBarSlotContext);
  const barLeadingSlot = use(TileBarLeadingSlotContext);
  // A secondary-slot tile writes no route, so global Back would navigate the
  // primary tile away while this artifact stays on screen.
  const onHistoryBack = useHistoryBackStep(
    use(TileSlotContext) !== "secondary",
  );
  const paneFocused = usePaneFocused();
  const canGoBackPage = props.pages?.canGoBack === true;
  // The phone's Back goes back a page before it leaves the artifact.
  useSystemBackClaim(paneFocused && canGoBackPage, props.onBack);
  const backAction = canGoBackPage ? props.onBack : onHistoryBack;
  const backButton =
    backAction === null ? null : (
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Back"
        onClick={backAction}
      >
        <ArrowLeft />
      </Button>
    );
  const controls = (
    <>
      {props.toolbarControls}
      <PhoneMoreActions {...props} />
    </>
  );
  if (props.pages === null && barSlot !== null) {
    return (
      <>
        {barLeadingSlot === null
          ? null
          : createPortal(backButton, barLeadingSlot)}
        {createPortal(controls, barSlot)}
      </>
    );
  }
  return (
    <ArtifactTileRow label="HTML artifact controls">
      {backButton}
      <span className="min-w-0 flex-1 truncate px-1 text-ui-sm">
        {props.pageName}
      </span>
      {controls}
    </ArtifactTileRow>
  );
}

function PhoneMoreActions(props: PhoneControlsProps) {
  const { pages, zoom, onScale } = props;
  const percent = Math.round(zoom.scale * 100);
  return (
    <DropdownMenu modal={false}>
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
      <DropdownMenuContent align="end" className="min-w-52">
        {pages === null ? null : (
          <DropdownMenuItem disabled={!pages.canGoHome} onSelect={props.onHome}>
            <House />
            Home
          </DropdownMenuItem>
        )}
        {props.versionItem}
        <DropdownMenuSeparator className="first:hidden" />
        <DropdownMenuItem
          disabled={!zoom.ready || zoom.scale >= 4}
          onSelect={(event) => {
            // The menu stays open for the next step.
            event.preventDefault();
            onScale(Math.min(4, zoom.scale * ZOOM_STEP));
          }}
        >
          <Plus />
          Zoom in
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!zoom.ready || zoom.scale <= 0.25}
          onSelect={(event) => {
            event.preventDefault();
            onScale(Math.max(0.25, zoom.scale / ZOOM_STEP));
          }}
        >
          <Minus />
          Zoom out
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!zoom.ready || percent === 100}
          onSelect={() => onScale(1)}
        >
          <ActualSizeGlyph />
          Actual size
          <DropdownMenuShortcut>{`${String(percent)}%`}</DropdownMenuShortcut>
        </DropdownMenuItem>
        {props.menuItems === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            {props.menuItems}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
