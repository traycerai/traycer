import { useScopedTaskLoss } from "@/stores/epics/scoped-task-loss";
import { BlockedTaskNotice } from "@/components/environments/denied-task-link-notice";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { EpicRouteSessionBody } from "@/components/epic-canvas/epic-route-session-body";
import { MobileEpicHeaderActionsBinder } from "@/components/epic-canvas/mobile/epic-mobile-header-actions";
import { ArtifactFolderActivationBridge } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { SidebarKeybindingBridge } from "@/components/epic-canvas/sidebar/sidebar-keybinding-bridge";
import { EpicSurfaceContainerContext } from "@/components/epic-tabs/epic-surface-container-context";
import { remeasureTileSurfaceGeometry } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useRetireImportedUnseen } from "@/hooks/session-import/use-retire-imported-unseen";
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
import { TaskChatsWindowMount } from "@/components/chat-role-change/task-chats-window";
import { BotSettingsWindow } from "@/components/task-bots/bot-settings-window";
import { useMessageBoxOnlyGuard } from "@/components/epic-tabs/task-create-pending";
import { useEpicTabInTopLevelSplit } from "@/stores/tabs/tab-split-mode";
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
  // Every open path - list click, palette, deep link - mounts this surface.
  useRetireImportedUnseen(props.epicId);
  const isMobile = useIsMobileViewport();
  const inTopLevelSplit = useEpicTabInTopLevelSplit(props.tabId);
  const inSideBySide = !isMobile && inTopLevelSplit;
  const sidebarSide = useArrangementValue("sidebarSide");
  const check = useScopedTaskLoss((state) => state.entries.get(props.epicId));
  // Keep the session being verified, but remove every protected surface
  // together, including the sidebar and the phone's retained header actions.
  if (check)
    return (
      <EpicSessionProvider epicId={props.epicId} tabId={props.tabId}>
        <BlockedTaskNotice check={check} />
      </EpicSessionProvider>
    );
  // Phones and side-by-side tasks drop the inline epic sidebar column so the
  // task canvas gets the full pane width. On phones navigation re-homes into
  // the mobile tile switcher; in desktop side-by-side view the same modal
  // task panel drawer opens in front of the task pane.
  const sidebarColumn =
    isMobile || inSideBySide ? null : (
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
              <MobileEpicHeaderActionsBinder tabId={props.tabId} />
              <ArtifactFolderActivationBridge tabId={props.tabId} />
              <EpicSurfaceRoute epicId={props.epicId} tabId={props.tabId}>
                <EpicSurfaceSheets
                  tabId={props.tabId}
                  sidebarSide={sidebarSide}
                  sidebar={sidebarColumn}
                  inSideBySide={inSideBySide}
                >
                  <EpicRouteSessionBody
                    epicId={props.epicId}
                    tabId={props.tabId}
                  />
                </EpicSurfaceSheets>
                {inSideBySide ? (
                  <SidebarKeybindingBridge tabId={props.tabId} />
                ) : null}
                <AgentBrowserPip
                  epicId={props.epicId}
                  viewTabId={props.tabId}
                />
                <SurfaceBotSettingsDialog epicId={props.epicId} />
                <TaskChatsWindowMount
                  epicId={props.epicId}
                  tabId={props.tabId}
                />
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
  return <BotSettingsWindow epicId={props.epicId} usageActive={usageActive} />;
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
  readonly inSideBySide?: boolean;
}): ReactNode {
  const { tabId, sidebarSide, sidebar, inSideBySide } = props;
  const [surfaceElement, setSurfaceElement] = useState<HTMLDivElement | null>(
    null,
  );
  // The chat's message box may be drawn here or in its hosted record
  // (`StableTileSurfaceHost`): both take the guard.
  const messageBoxOnly = useMessageBoxOnlyGuard(tabId);
  // Hosted chat bodies (`StableTileSurfaceHost`) paint at rects the geometry
  // coordinator reads inside a ResizeObserver callback, and a ResizeObserver
  // reports SIZE changes only. Moving the sidebar to the other side or
  // entering/leaving side-by-side mode moves the content sheet without
  // necessarily resizing it, so without this the chat body stays at its old
  // rect. Layout effect: the re-read has to see this commit's order before paint.
  useLayoutEffect(() => {
    remeasureTileSurfaceGeometry();
  }, [sidebarSide, inSideBySide]);
  return (
    <div
      ref={setSurfaceElement}
      data-shell-sheet="task"
      style={{ anchorName: browserGuestCssSheetAnchorName(tabId) }}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-row md:overflow-clip",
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
        <EpicSurfaceContainerContext value={surfaceElement}>
          {props.children}
        </EpicSurfaceContainerContext>
      </div>
      {sidebarSide === "right" ? sidebar : null}
    </div>
  );
}
