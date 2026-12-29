import {
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { DetailedViewMenuItem } from "@/components/epic-canvas/canvas/tab-strip";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useTabPresented } from "@/components/epic-canvas/mobile/use-tab-presented";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { TaskBotsSearchDraftScope } from "@/components/task-bots/task-panel/task-bots-search-draft-scope";
import {
  TaskPanel,
  TaskPanelLoading,
} from "@/components/task-bots/task-panel/task-panel";
import {
  TaskPanelDrawerCloseThenContext,
  TaskPanelDrawerContext,
  TaskPanelDrawerFrontItemsContext,
} from "@/components/task-bots/task-panel/task-panel-drawer-context";
import {
  Sheet,
  SheetContent,
  SheetRegionContent,
  SheetTitle,
} from "@/components/ui/sheet";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipsOnVisibleFocusContext } from "@/components/ui/tooltip-wrapper";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { useKeyboardFocusLayoutWithin } from "@/hooks/ui/use-keyboard-focus-layout";
import { readMobileTwoTilesFit } from "@/hooks/ui/use-mobile-layout-form";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import { usesModalTaskPanel } from "@/stores/tabs/tab-split-mode";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  drawerPanelForTaskPanelView,
  useTaskPanelStore,
} from "@/stores/task-bots/task-panel-store";

export interface TaskPanelDrawerRegion {
  readonly container: HTMLElement | null;
  readonly side: EdgeSide;
}

interface MobileTaskPanelDrawerProps {
  readonly epicId: string;
  readonly tabId: string;
  /**
   * The tile this drawer belongs to. Where two show, each has its own: the
   * second's opens from that tile's header and for the comments of its artifact,
   * and a pick in it lands there; the first's opens for everything else.
   */
  readonly slot: MobileTileSlot;
  /**
   * The tile on screen in that slot, `null` while none is; the drawer gives way
   * when it changes, but not to the artifact it was opened for.
   */
  readonly frontInstanceId: string | null;
  /**
   * The chat that tile shows, with the host its tile is bound to and the
   * tile's instance, whose session its menu reads; `null` for any other tile
   * and while none is on screen.
   */
  readonly frontChat: {
    readonly chatId: string;
    readonly hostId: string;
    readonly instanceId: string;
  } | null;
  /**
   * When set (desktop side-by-side view), the drawer portals into this task's
   * own container region instead of the full window, sliding from `side` over
   * only that task pane.
   */
  readonly region?: TaskPanelDrawerRegion;
}

/**
 * The task's panel as a modal drawer: the "In this task" panel in a drawer
 * over the task (from the window edge on mobile, or scoped in front of the
 * task pane in desktop side-by-side view). It opens wherever the app opens
 * the panel (`showTaskPanel`, shortcut, or trigger button), and closes on its
 * own close, a click beside it, once something it opened takes the screen, and
 * once the task leaves view.
 */
export function MobileTaskPanelDrawer(
  props: MobileTaskPanelDrawerProps,
): ReactNode {
  // In mobile mode the sheet portals out of the task's box to document.body,
  // so only the focused tab presents it. In side-by-side mode both halves of
  // the split are visible on screen simultaneously, so presentation follows
  // pane visibility and closes whenever the split group leaves view.
  const tabPresented = useTabPresented(props.tabId);
  const paneVisible = usePaneVisible();
  const presented = props.region !== undefined ? paneVisible : tabPresented;
  return presented ? <PresentedTaskPanelDrawer {...props} /> : null;
}

function PresentedTaskPanelDrawer(
  props: MobileTaskPanelDrawerProps,
): ReactNode {
  const { epicId, tabId, slot, frontChat, region } = props;
  const open = useMobileTaskPanelStore(
    (state) =>
      state.openTabId === tabId && (state.openedFrom ?? "primary") === slot,
  );
  const setOpen = useMobileTaskPanelStore((state) => state.setOpen);
  // Its own only: the two tiles' drawers share the open flag.
  const close = useCallback(() => {
    const { openedFrom } = useMobileTaskPanelStore.getState();
    if ((openedFrom ?? "primary") === slot) setOpen(tabId, false);
  }, [setOpen, slot, tabId]);
  const afterClose = useRef<(() => void) | null>(null);
  const closeThen = useCallback(
    (then: () => void) => {
      afterClose.current = then;
      close();
    },
    [close],
  );
  useEffect(() => {
    if (open) afterClose.current = null;
  }, [open]);
  // An open with no target takes the first tile, which is the first's own.
  const pickTarget = useMemo(
    () => (slot === "secondary" ? { tabId, slot } : null),
    [slot, tabId],
  );
  // Drawn only while its task is on screen, so leaving the task closes it
  // rather than leaving it to open over the next visit; so does its tile
  // leaving the screen. Another drawer of the first tile can follow at once, as
  // when a tile replaces an empty pane, and takes over one opened for its tile.
  useEffect(
    () => () => {
      if (
        !usesModalTaskPanel(tabId) ||
        !isTaskInFront(tabId) ||
        !isOpenedFor(artifactOnScreen(tabId, slot))
      )
        close();
    },
    [close, slot, tabId],
  );
  useCloseOnFrontTileChange(props, close);
  useApplyPendingView(epicId, tabId);
  const sessionReady = useMaybeOpenEpicHandle() !== null;
  const handoff = useNewTaskHandoff(epicId);
  // A task being repointed keeps its handle but takes no input; the drawer
  // portals out of the canvas's inert box, so it goes inert itself.
  const presentation = use(EpicSessionPresentationContext);
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  // On a phone's side the keyboard leaves room for the list alone.
  const typing = useKeyboardFocusLayoutWithin(content);

  const sharedContentProps = {
    "data-testid": "mobile-task-panel-drawer",
    inert: readOnly,
    ref: setContent,
    // Escape in a text field with text in it is the field's: it clears
    // the field, and the drawer stays. Radix hears the key on the document
    // before the field does, so the field cannot stop it on its own.
    onEscapeKeyDown: (event: KeyboardEvent) => {
      if (isFieldWithText(event.target)) event.preventDefault();
    },
    // The drawer itself takes the focus: the first control in it is the
    // panel's menu, whose tooltip would open with the drawer.
    onOpenAutoFocus: (event: Event) => {
      if (content === null) return;
      event.preventDefault();
      content.focus({ preventScroll: true });
    },
    onFocusReturnComplete: () => {
      const then = afterClose.current;
      afterClose.current = null;
      then?.();
    },
  };

  const body = (
    <>
      <SheetTitle className="sr-only">In this task</SheetTitle>
      <TaskPanelDrawerContext value={close}>
        <TaskPanelDrawerFrontItemsContext
          value={
            frontChat === null ? null : (
              <DetailedViewMenuItem chat={frontChat} onSwitched={close} />
            )
          }
        >
          {/* A tap that closes a menu hands the focus back to its button,
              whose label would open with it and stay up over the list. */}
          <TooltipsOnVisibleFocusContext value>
            {/* Not a column: its menus open under their buttons. */}
            <ColumnEdgeContext.Provider value={null}>
              <SidebarProvider
                defaultOpen
                // On mobile the keyboard covers the home indicator, whose room
                // is then the list's.
                className={
                  region !== undefined
                    ? "h-full min-h-0 w-full flex-col"
                    : "h-full min-h-0 w-full flex-col mb-[max(0px,calc(var(--spacing-safe-bottom)-var(--keyboard-inset)))]"
                }
              >
                <MobileTileOpenTargetContext value={pickTarget}>
                  <TaskPanelDrawerCloseThenContext value={closeThen}>
                    <TaskBotsSearchDraftScope>
                      {sessionReady || handoff !== null ? (
                        <TaskPanel key={epicId} epicId={epicId} tabId={tabId} />
                      ) : (
                        <TaskPanelLoading
                          key={epicId}
                          epicId={epicId}
                          tabId={tabId}
                        />
                      )}
                    </TaskBotsSearchDraftScope>
                  </TaskPanelDrawerCloseThenContext>
                </MobileTileOpenTargetContext>
              </SidebarProvider>
            </ColumnEdgeContext.Provider>
          </TooltipsOnVisibleFocusContext>
        </TaskPanelDrawerFrontItemsContext>
      </TaskPanelDrawerContext>
    </>
  );

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        setOpen(tabId, next);
      }}
    >
      {region !== undefined ? (
        <SheetRegionContent
          container={region.container}
          side={region.side}
          aria-describedby={undefined}
          {...sharedContentProps}
        >
          {body}
        </SheetRegionContent>
      ) : (
        <SheetContent
          side="right"
          showCloseButton={false}
          className="group/task-drawer gap-0 data-[side=right]:w-[87%]"
          data-typing={typing}
          data-mobile-shell-touch-scope=""
          {...sharedContentProps}
        >
          {body}
        </SheetContent>
      )}
    </Sheet>
  );
}

/**
 * The artifact the tile in that slot shows now, whatever has been drawn. A
 * phone with room for one tile has nothing in the second.
 */
function artifactOnScreen(tabId: string, slot: MobileTileSlot): string | null {
  if (slot === "secondary" && !readMobileTwoTilesFit()) return null;
  const { canvasByTabId, mobileSecondaryTileByTabId } =
    useEpicCanvasStore.getState();
  const canvas = canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const primary = selectMobileTile(canvas);
  const tile =
    slot === "primary"
      ? primary
      : selectMobileSecondaryTile(
          canvas,
          mobileSecondaryTileByTabId[tabId],
          primary,
        );
  return tile?.ref.id ?? null;
}

function isOpenedFor(artifactId: string | null): boolean {
  const { openedForArtifactId } = useMobileTaskPanelStore.getState();
  return artifactId !== null && artifactId === openedForArtifactId;
}

function isTaskInFront(tabId: string): boolean {
  const focused = selectHostFocusedRef(useTabsStore.getState());
  return focused?.kind === "epic" && focused.id === tabId;
}

/**
 * Closes the drawer once a different tile is on screen, unless that tile brings
 * the artifact the drawer was opened for.
 */
function useCloseOnFrontTileChange(
  {
    tabId,
    slot,
    frontInstanceId,
  }: Pick<MobileTaskPanelDrawerProps, "tabId" | "slot" | "frontInstanceId">,
  close: () => void,
): void {
  const shown = useRef<{
    readonly frontInstanceId: string | null;
    readonly artifactId: string | null;
  } | null>(null);
  useEffect(() => {
    const before = shown.current;
    if (before?.frontInstanceId === frontInstanceId) return;
    const artifactId = artifactOnScreen(tabId, slot);
    shown.current = { frontInstanceId, artifactId };
    if (before === null) return;
    if (artifactId === before.artifactId || !isOpenedFor(artifactId)) close();
  }, [close, frontInstanceId, slot, tabId]);
}

/**
 * Shows the view asked for before this task's tab existed (a card's "Open the
 * full panel" on a task not yet open), with its threads filter, and opens the
 * drawer for it, as the desktop's panel does for its column.
 */
function useApplyPendingView(epicId: string, tabId: string): void {
  const pending = useTaskPanelStore((state) =>
    Object.hasOwn(state.pendingViewByEpicId, epicId)
      ? state.pendingViewByEpicId[epicId]
      : null,
  );
  useEffect(() => {
    if (pending === null) return;
    const store = useTaskPanelStore.getState();
    const request = store.takePendingView(epicId);
    if (request === null) return;
    if (request.threadFilter !== null) {
      store.setThreadFilter(tabId, request.threadFilter);
    }
    useLeftPanelStore
      .getState()
      .setActivePanelId(tabId, drawerPanelForTaskPanelView(request.view));
    useMobileTaskPanelStore.getState().setOpen(tabId, true);
  }, [epicId, pending, tabId]);
}

function isFieldWithText(target: EventTarget | null): boolean {
  return (
    (target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement) &&
    target.value.length > 0
  );
}
