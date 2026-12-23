import { useTaskAwaitingFirstSession } from "@/stores/epics/use-new-task-handoff";
import { useNewTerminalPickerDisabled } from "./use-new-terminal-picker-disabled";
/**
 * Picker popover behind the Terminals panel "+" action. Top section picks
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
import { useCallback, useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  useColumnOverlayOffset,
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
  readonly inline?: boolean;
}

export function NewTerminalPicker(props: NewTerminalPickerProps) {
  const placement = useColumnOverlayPlacement("top");
  const mobile = useIsMobileViewport();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [horizontalFits, setHorizontalFits] = useState(true);
  const pickerPlacement = terminalPickerPlacement(
    props.inline === true,
    mobile,
    placement,
    horizontalFits,
  );
  const opening = useTaskAwaitingFirstSession(props.epicId);
  const { epicId, onLaunched, tabId } = props;
  const surfaceKey = useTabSurfaceKey("new-terminal", tabId);
  const { disabled, readDisabled } = useNewTerminalPickerDisabled(tabId);
  const awaitingSession = opening && !disabled;
  const menuOpen = usePanelHeaderMenuOpen(tabId, "terminals", "create");
  const [inlineOpen, setInlineOpen] = useState(false);
  const isOpen = (props.inline ? inlineOpen : menuOpen) && !opening;
  const offset = useColumnOverlayOffset(
    triggerRef,
    pickerPlacement.side === "bottom" ? undefined : pickerPlacement.side,
    isOpen,
  );
  const measurePlacement = useCallback(() => {
    const trigger = triggerRef.current;
    if (trigger === null) return;
    const rect = trigger.getBoundingClientRect();
    const panel = trigger
      .closest<HTMLElement>("[data-epic-sidebar-panel]")
      ?.getBoundingClientRect();
    const rootSize =
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize) ||
      16;
    const width = Math.min(window.innerWidth * 0.9, 28 * rootSize);
    // Leave room for the side offset and collision padding on either edge.
    const available =
      Math.max(
        panel?.left ?? rect.left,
        window.innerWidth - (panel?.right ?? rect.right),
      ) - 20;
    setHorizontalFits(available >= width);
  }, []);
  useEffect(() => {
    if (!isOpen || props.inline || mobile) return;
    measurePlacement();
    window.addEventListener("resize", measurePlacement);
    return () => window.removeEventListener("resize", measurePlacement);
  }, [isOpen, props.inline, mobile, measurePlacement]);
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const setIsOpen = useCallback(
    (open: boolean) => {
      if (props.inline) setInlineOpen(open);
      else setMenuOpen(tabId, "terminals", "create", open);
    },
    [props.inline, setMenuOpen, tabId],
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
      if (open && !props.inline && !mobile) measurePlacement();
      if (!open) dismissNewTerminalSandboxStage(surfaceKey);
      setIsOpen(open && !opening && !readDisabled());
    },
    [
      opening,
      readDisabled,
      setIsOpen,
      surfaceKey,
      props.inline,
      mobile,
      measurePlacement,
    ],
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
          size={props.inline ? "sm" : "icon-sm"}
          disabled={opening || disabled}
          retainEnabledAppearance={awaitingSession}
          aria-label="New terminal"
          data-testid={
            props.inline
              ? "epic-terminals-empty-add"
              : "epic-terminals-panel-add"
          }
        >
          <Plus className="size-4" />
          {props.inline ? "New terminal" : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        sideOffset={offset}
        layout="bare"
        side={pickerPlacement.side}
        align={pickerPlacement.align}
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
            onLaunch={handleLaunch}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function terminalPickerPlacement(
  inline: boolean,
  mobile: boolean,
  placement: {
    readonly side: "left" | "right";
    readonly align: "start" | "end";
  } | null,
  horizontalFits: boolean,
): {
  readonly side: "bottom" | "left" | "right";
  readonly align: "start" | "end";
} {
  if (inline) return { side: "bottom", align: "start" };
  if (mobile) return { side: "bottom", align: "end" };
  if (!horizontalFits) return { side: "bottom", align: "end" };
  return {
    side: placement?.side ?? "right",
    align: placement?.align ?? "start",
  };
}
