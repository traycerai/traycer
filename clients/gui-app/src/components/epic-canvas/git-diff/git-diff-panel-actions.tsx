import { use, useCallback, useRef, useState, type ReactNode } from "react";
import { FolderTree, List, MoreHorizontal } from "lucide-react";
import type { LeftPanelHeaderSlotProps } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  GitDiffRefreshContext,
  RegisterRefreshContext,
  type GitDiffRefresh,
} from "./git-diff-panel-refresh";
import { RefreshIcon } from "@/components/refresh-icon";
import {
  selectGitPanelEpicState,
  useGitPanelStore,
} from "@/stores/epics/git-panel-store";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  usePanelHeaderMenuOpen,
  usePanelHeaderMenuStore,
} from "@/stores/epics/panel-header-menu-store";
import {
  useColumnOverlayGeometry,
  useColumnOverlayPlacement,
} from "@/components/layout/column-edge-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

// The header and body are siblings. Each section owns its own refresh action
// because two tabs of one task may be looking at different hosts.
export function GitDiffPanelRefreshProvider(props: {
  readonly children: ReactNode;
}) {
  const [refresh, setRefresh] = useState<GitDiffRefresh | null>(null);
  return (
    <RegisterRefreshContext.Provider value={setRefresh}>
      <GitDiffRefreshContext.Provider value={refresh}>
        {props.children}
      </GitDiffRefreshContext.Provider>
    </RegisterRefreshContext.Provider>
  );
}

/**
 * The Git Diff panel's overflow-menu items and the mutations behind them. Every
 * container that hosts the menu mounts these - the sidebar header below, and the
 * phone body header, which has no panel header to hang a slot from. Placement is
 * the container's business; what the menu DOES is not.
 */
function GitDiffPanelMenuItems(props: { readonly epicId: string }): ReactNode {
  const listLayout = useGitPanelStore(
    (s) => selectGitPanelEpicState(props.epicId)(s).listLayout,
  );
  const refresh = use(GitDiffRefreshContext);
  const layoutToggleLabel =
    listLayout === "sections" ? "Switch to tree view" : "Switch to list view";

  const handleToggleLayout = useCallback(() => {
    const nextLayout = listLayout === "sections" ? "tree" : "sections";
    useGitPanelStore.getState().setListLayout(props.epicId, nextLayout);
  }, [listLayout, props.epicId]);

  return (
    <>
      <DropdownMenuItem
        onSelect={handleToggleLayout}
        data-testid="git-diff-panel-layout-toggle"
      >
        {listLayout === "sections" ? (
          <FolderTree className="size-4" />
        ) : (
          <List className="size-4" />
        )}
        {layoutToggleLabel}
      </DropdownMenuItem>
      <DropdownMenuItem
        onSelect={refresh?.trigger}
        disabled={refresh === null || refresh.refreshing}
        data-testid="git-diff-panel-refresh"
      >
        <RefreshIcon refreshing={refresh?.refreshing ?? false} />
        Refresh
      </DropdownMenuItem>
    </>
  );
}

export function GitDiffPanelActions(props: LeftPanelHeaderSlotProps) {
  const menuOpen = usePanelHeaderMenuOpen(props.tabId, "git-diff", "more");
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const placement = useColumnOverlayPlacement("top");
  const mobile = useIsMobileViewport();
  const geometry = useColumnOverlayGeometry({
    trigger: triggerRef,
    content: contentRef,
    preferred: mobile ? undefined : placement?.side,
    open: menuOpen,
    minimumWidthRem: 8,
  });
  const handleMenuOpenChange = useCallback(
    (open: boolean) => {
      setMenuOpen(props.tabId, "git-diff", "more", open);
    },
    [props.tabId, setMenuOpen],
  );

  return (
    <DropdownMenu open={menuOpen} onOpenChange={handleMenuOpenChange}>
      <TooltipWrapper
        label="More Git diff actions"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label="More Git diff actions"
            data-testid="git-diff-panel-more"
            className="shrink-0"
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        ref={contentRef}
        side={mobile ? undefined : geometry.side}
        sideOffset={geometry.offset}
        align={
          mobile || geometry.side === "bottom"
            ? "end"
            : (placement?.align ?? "start")
        }
        className="w-max"
      >
        <GitDiffPanelMenuItems epicId={props.epicId} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The same overflow menu, for the phone tab switcher - which mounts the panel
 * BODY alone, with no left-panel header to carry the Actions slot. Without it
 * the list-layout toggle and the manual refresh have no reachable trigger on a
 * phone at all. The items and their mutations are the sidebar's; only the
 * trigger's home differs.
 *
 * Open state is local rather than the panel-header menu store: that store exists
 * to survive a collapsing sidebar section, and there is no such section here.
 */
export function GitDiffPanelInlineActions(props: {
  readonly epicId: string;
}): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          aria-label="More Git diff actions"
          data-testid="git-diff-panel-more"
          className="shrink-0"
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        // No `max-w-*` here: the primitive owns `max-w-safe-dvw`, and CSS
        // allows one width clamp per element, so a cap named by the caller
        // DISPLACES the safe-area one instead of tightening it.
        className="min-w-0"
      >
        <GitDiffPanelMenuItems epicId={props.epicId} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
