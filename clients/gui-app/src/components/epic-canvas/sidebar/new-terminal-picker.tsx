import { useTaskAwaitingFirstSession } from "@/stores/epics/use-new-task-handoff";
import { useNewTerminalPickerDisabled } from "./use-new-terminal-picker-disabled";
/**
 * Picker popover of the Terminals panel header, behind the chevron beside
 * its "+" (behind the "+" itself on the phone). Top section picks
 * the host (machine); below it the shared worktree folder list shows
 * everything already bound to the epic. A default row is auto-selected on
 * open (primary workspace, skipping any the host disabled, falling back to the
 * first selectable row); selecting a folder stages it; the footer launch action
 * opens a raw terminal tab bound to that row's host, with the row's
 * `runningDir` persisted as the PTY working directory.
 *
 * Host+folder selection itself lives in `NewTerminalPickerBody`.
 * `PopoverContent` only mounts this body while `isOpen`, so its state
 * (explicit row, launch latch) starts fresh every open without an imperative
 * reset. CMD-T uses the inline opener's own fuzzy workspace sub-page.
 */
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { ChevronDown, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  useColumnOverlayGeometry,
  useColumnOverlayPlacement,
} from "@/components/layout/column-edge-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { NewTerminalPickerBody } from "@/components/epic-canvas/sidebar/new-terminal-picker-body";
import { useTabSurfaceKey } from "@/hooks/host/use-surface-host-pin";
import {
  mintNewEpicTerminalTile,
  type TerminalLaunchTarget,
} from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  usePanelHeaderMenuOpen,
  usePanelHeaderMenuStore,
} from "@/stores/epics/panel-header-menu-store";
import { isHostSwitcherListInteraction } from "@/components/settings/host-scope/host-switcher-portal";
import { dismissNewTerminalSandboxStage } from "@/lib/sandboxes/staged-sandbox-close";
import { tileIntent } from "@/lib/canvas/tile-open/intent";

interface NewTerminalPickerProps {
  readonly epicId: string;
  readonly tabId: string;
  /**
   * Fired synchronously right after a terminal is launched (before the popover
   * closes). The desktop sidebar passes `null`; the mobile switcher sheet uses
   * it to close itself so the new terminal lands as the visible tile.
   */
  readonly onLaunched: (() => void) | null;
  /** Beside the "+" that opens a terminal at once, a chevron opens this. */
  readonly besidePlus?: boolean;
}

export function NewTerminalPicker(props: NewTerminalPickerProps) {
  const placement = useColumnOverlayPlacement("top");
  const mobile = useIsMobileViewport();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const opening = useTaskAwaitingFirstSession(props.epicId);
  const { epicId, onLaunched, tabId } = props;
  const surfaceKey = useTabSurfaceKey("new-terminal", tabId);
  const { disabled, readDisabled } = useNewTerminalPickerDisabled(tabId);
  const awaitingSession = opening && !disabled;
  const menuOpen = usePanelHeaderMenuOpen(tabId, "terminals", "create");
  const isOpen = menuOpen && !opening;
  const geometry = useColumnOverlayGeometry({
    trigger: triggerRef,
    content: contentRef,
    preferred: mobile ? undefined : placement?.side,
    open: isOpen,
    minimumWidthRem: 28,
  });
  // The "+" and the empty panel's button open this too, when they find no
  // place for a terminal, and the focus goes back to the one pressed. Read
  // before the content mounts and takes it.
  const openerRef = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (isOpen) openerRef.current = document.activeElement;
  }, [isOpen]);
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const setIsOpen = useCallback(
    (open: boolean) => {
      setMenuOpen(tabId, "terminals", "create", open);
    },
    [setMenuOpen, tabId],
  );
  // The picker's `PopoverContent` (a modal Radix popover) un-presents by
  // unmounting when its pane is backgrounded, which silently resets the cmdk
  // folder-search query inside `WorktreeFolderListBody` while the root stays
  // logically open. Dismiss the picker on focus loss (the approved semantic) so
  // it never reappears as a logically-open root with reset content.
  const paneFocused = usePaneFocused();
  const [focusedLastRender, setFocusedLastRender] = useState(paneFocused);
  if (paneFocused !== focusedLastRender) {
    setFocusedLastRender(paneFocused);
    if (!paneFocused) setIsOpen(false);
  }
  const { openTile } = useEpicTileNavigation();

  const handleOpenChange = useCallback(
    (open: boolean) => {
      // `PopoverContent` mounts `NewTerminalPickerBody` only while open, so
      // the explicit-row reset and double-launch latch that used to be reset
      // here now start fresh with the body itself.
      if (!open) dismissNewTerminalSandboxStage(surfaceKey);
      setIsOpen(open && !opening && !readDisabled());
    },
    [opening, readDisabled, setIsOpen, surfaceKey],
  );

  const handleLaunch = useCallback(
    (target: TerminalLaunchTarget) => {
      openTile(
        tileIntent(
          mintNewEpicTerminalTile({ ...target, epicId }),
          { tabId },
          "explicit",
          "direct_ui",
        ),
        "user",
      );
      setIsOpen(false);
      if (onLaunched !== null) onLaunched();
    },
    [openTile, epicId, tabId, setIsOpen, onLaunched],
  );

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="muted"
          size={props.besidePlus ? "icon-xs" : "icon-sm"}
          disabled={opening || disabled}
          retainEnabledAppearance={awaitingSession}
          aria-label={props.besidePlus ? "New terminal in…" : "New terminal"}
          data-testid={
            props.besidePlus
              ? "epic-terminals-panel-choose"
              : "epic-terminals-panel-add"
          }
        >
          {props.besidePlus ? (
            <ChevronDown className="size-3" />
          ) : (
            <Plus className="size-4" />
          )}
        </Button>
      </PopoverTrigger>
      <NewTerminalPickerContent
        contentRef={contentRef}
        openerRef={openerRef}
        mobile={mobile}
        geometry={geometry}
        preferredAlign={placement?.align ?? "start"}
        isOpen={isOpen}
        epicId={epicId}
        surfaceKey={surfaceKey}
        onLaunch={handleLaunch}
      />
    </Popover>
  );
}

function NewTerminalPickerContent({
  contentRef,
  openerRef,
  mobile,
  geometry,
  preferredAlign,
  isOpen,
  epicId,
  surfaceKey,
  onLaunch,
}: {
  readonly contentRef: RefObject<HTMLDivElement | null>;
  readonly openerRef: RefObject<Element | null>;
  readonly mobile: boolean;
  readonly geometry: {
    readonly side: "left" | "right" | "bottom";
    readonly offset: number;
  };
  readonly preferredAlign: "start" | "end";
  readonly isOpen: boolean;
  readonly epicId: string;
  readonly surfaceKey: string;
  readonly onLaunch: (target: TerminalLaunchTarget) => void;
}) {
  let align = preferredAlign;
  if (mobile || geometry.side === "bottom") align = "end";
  return (
    <PopoverContent
      ref={contentRef}
      sideOffset={geometry.offset}
      layout="bare"
      side={mobile ? "bottom" : geometry.side}
      align={align}
      className="w-[min(90vw,28rem)]"
      data-testid="new-terminal-picker-popover"
      // The host picker's list is a nested Radix popover: it portals OUTSIDE
      // this content, so every click in it arrives here as an interaction
      // from outside. Dismissing on those would close the panel the picker
      // exists to scope, and no host could ever be chosen from it.
      onInteractOutside={(event) => {
        if (isHostSwitcherListInteraction(event.target)) {
          event.preventDefault();
        }
      }}
      onCloseAutoFocus={(event) => {
        const opener = openerRef.current;
        if (!(opener instanceof HTMLButtonElement) || !opener.isConnected)
          return;
        event.preventDefault();
        opener.focus({ preventScroll: true });
      }}
      // The workspace search focuses itself when present. While it is still
      // loading, let Radix put keyboard focus on the first available control.
      onOpenAutoFocus={(event) => {
        const content = event.currentTarget;
        if (
          content instanceof HTMLElement &&
          content.querySelector('[data-slot="command-input"]') !== null
        ) {
          event.preventDefault();
        }
      }}
    >
      {isOpen ? (
        <NewTerminalPickerBody
          epicId={epicId}
          surfaceKey={surfaceKey}
          autoFocusSearch
          onLaunch={onLaunch}
        />
      ) : null}
    </PopoverContent>
  );
}
