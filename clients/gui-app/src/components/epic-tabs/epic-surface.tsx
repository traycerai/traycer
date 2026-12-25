import { useEffect, useLayoutEffect, type ReactNode } from "react";
import { EpicRouteSessionBody } from "@/components/epic-canvas/epic-route-session-body";
import { MobileEpicHeaderActionsBinder } from "@/components/epic-canvas/mobile/epic-mobile-header-actions";
import { ArtifactFolderActivationBridge } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { remeasureTileSurfaceGeometry } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useArrangementValue } from "@/lib/layout-overrides";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { EpicSurfaceRoute } from "@/components/epic-tabs/epic-surface-route";
import { useEpicSurfaceAddress } from "@/components/epic-tabs/epic-surface-route-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
import { browserGuestCssSheetAnchorName } from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { EpicSessionProvider } from "@/providers/epic-session-provider";
import { AgentBrowserPip } from "@/components/epic-canvas/pip/agent-browser-pip";
import { BrowserSessionsProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import { SimulatorCatalogProvider } from "@/components/epic-canvas/renderers/simulator-catalog-provider";
import { ChangeHostDialogMount } from "@/components/epic-canvas/renderers/change-host-dialog-mount";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import { useMessageBoxOnlyGuard } from "@/components/epic-tabs/task-create-pending";
import { cn } from "@/lib/utils";

interface EpicSurfaceProps {
  readonly epicId: string;
  readonly tabId: string;
}

/**
 * One independently retained Epic pane: sidebar and canvas share its session.
 *
 * Reads neither whether it is shown nor the page address: both change in every
 * task switch, and what reads them here draws the whole pane again. The readers
 * are small and ask for themselves (`EpicSurfaceRoute`, `usePaneVisible`).
 */
export function EpicSurface(props: EpicSurfaceProps) {
  const isMobile = useIsMobileViewport();
  const assistantTask = useIsAssistantTask(props.epicId);
  const sidebarSide = useArrangementValue("sidebarSide");
  // Phones present one full-screen surface at a time: the epic sidebar
  // (artifact/chat/terminal tree + resize rail) is dropped below md so the
  // pane container spans the full width. Its navigation re-homes into the
  // mobile tile switcher. Desktop (>=768px) is unaffected.
  // The assistant's task has none at any width: its one chat is the screen.
  const sidebarColumn =
    isMobile || assistantTask ? null : (
      <EpicSidebarColumn
        epicId={props.epicId}
        tabId={props.tabId}
        side={sidebarSide}
      />
    );
  return (
    <>
      <EpicSessionProvider epicId={props.epicId} tabId={props.tabId}>
        <EpicViewTabContext.Provider value={props.tabId}>
          <BrowserSessionsProvider epicId={props.epicId}>
            <SimulatorCatalogProvider epicId={props.epicId}>
              {/* Registers the mobile header's right actions (the tab switcher
                  trigger) for this epic PANE - focused or merely retained - so a
                  focus switch onto an already-retained tab resolves its trigger
                  in that same commit, with no register-on-focus gap. Which pane's
                  entry the header shows is resolution's call, keyed by the tab
                  layout's focused ref rather than the route - so the trigger also
                  appears on a phone cold restore, where the layout restores the
                  tab but the router boots at `/`, leaving the route-active
                  effects below unmounted. Self-gates on mobile, so desktop
                  registers nothing either way. */}
              <MobileEpicHeaderActionsBinder
                epicId={props.epicId}
                tabId={props.tabId}
              />
              <ArtifactFolderActivationBridge tabId={props.tabId} />
              <EpicSurfaceRoute epicId={props.epicId} tabId={props.tabId}>
                <EpicSurfaceSheets
                  tabId={props.tabId}
                  sidebarSide={sidebarSide}
                  sidebar={sidebarColumn}
                >
                  <EpicRouteSessionBody
                    epicId={props.epicId}
                    tabId={props.tabId}
                  />
                </EpicSurfaceSheets>
                <AgentBrowserPip
                  epicId={props.epicId}
                  viewTabId={props.tabId}
                />
                <SurfaceBotSettingsDialog epicId={props.epicId} />
                <ChangeHostDialogMount tabId={props.tabId} />
              </EpicSurfaceRoute>
            </SimulatorCatalogProvider>
          </BrowserSessionsProvider>
        </EpicViewTabContext.Provider>
      </EpicSessionProvider>
      <EpicSurfaceVisibilityReport epicId={props.epicId} tabId={props.tabId} />
    </>
  );
}

/**
 * Reports visibility for the agent-tab-surfacing pipeline: PiP auto-surfacing
 * only arms while this epic is the visible surface. Renderer parking rolls
 * the same per-epic set up with a debounce - see `lib/epics/epic-parking.ts`,
 * which keys its ENTRIES on the open tab rather than on this surface, so a
 * tab past the retention pool (unmounted, therefore never reporting here)
 * still parks. All this owes it is the visibility edge.
 */
function EpicSurfaceVisibilityReport(props: EpicSurfaceProps): null {
  const { epicId, tabId } = props;
  const { visible } = useTabSurfaceActivity();
  useEffect(() => {
    setEpicSurfaceVisibility(epicId, tabId, visible);
    return () => {
      setEpicSurfaceVisibility(epicId, tabId, false);
    };
  }, [epicId, tabId, visible]);
  return null;
}

/**
 * Usage opens on the task's own route and not before: a Send makes the surface
 * active while the page is still the draft's.
 */
function SurfaceBotSettingsDialog(props: {
  readonly epicId: string;
}): ReactNode {
  const { focused } = useTabSurfaceActivity();
  const onOwnRoute = useEpicSurfaceAddress() !== null;
  const usageActive = focused && onOwnRoute;
  return (
    <BotSettingsDialogMount epicId={props.epicId} usageActive={usageActive} />
  );
}

/**
 * The epic surface, edge to edge with no enclosing box: the sidebar column
 * (the panel pane) on `sidebarSide` and the content pane beside it. Only the
 * epic canvas inside the content pane draws a border.
 */
export function EpicSurfaceSheets(props: {
  readonly tabId: string;
  readonly sidebarSide: EdgeSide;
  readonly sidebar: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const { tabId, sidebarSide, sidebar } = props;
  // The chat's message box may be drawn here or in its hosted record
  // (`StableTileSurfaceHost`): both take the guard.
  const messageBoxOnly = useMessageBoxOnlyGuard(tabId);
  // Hosted chat bodies (`StableTileSurfaceHost`) paint at rects the geometry
  // coordinator reads inside a ResizeObserver callback, and a ResizeObserver
  // reports SIZE changes only. Moving the sidebar to the other side moves the
  // content sheet by the panel's width without resizing it, so without this
  // the chat body stays at its old x, drawn over the panel - the
  // same position-only move `TopLevelTabHost` handles for "Reverse views".
  // Layout effect: the re-read has to see this commit's order before paint.
  useLayoutEffect(() => {
    remeasureTileSurfaceGeometry();
  }, [sidebarSide]);
  return (
    <div
      data-shell-sheet="task"
      style={{ anchorName: browserGuestCssSheetAnchorName(tabId) }}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-row md:overflow-clip",
        messageBoxOnly.className,
      )}
      data-epic-surface={tabId}
      onFocusCapture={messageBoxOnly.onFocusCapture}
    >
      {/* DOM order follows `sidebarSide`, never CSS `order`, so
          focus and reading order track what is on screen. Split panes each
          render an `EpicSurface`, so both follow the one global side. */}
      {sidebarSide === "right" ? null : sidebar}
      <div
        data-epic-content-pane
        className="relative flex min-h-0 min-w-0 flex-1 flex-col md:overflow-clip md:bg-canvas"
      >
        {props.children}
      </div>
      {sidebarSide === "right" ? sidebar : null}
    </div>
  );
}
