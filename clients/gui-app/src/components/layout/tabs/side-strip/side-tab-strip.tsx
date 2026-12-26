import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type TransitionEvent,
} from "react";
import { flushSync } from "react-dom";
import { SheetJoinBridge } from "../sheet-join";
import { useLayoutSurface } from "@/components/layout-editor/use-layout-surface";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import {
  HOVER_CARD_OPEN_DELAY_MS,
  HoverCardGroup,
} from "@/components/ui/hover-card";
import { TooltipProvider } from "@/components/ui/tooltip";
import { isFramelessDesktop } from "@/components/layout/header/title-bar-drag";
import { useMobileDrawerTaskPainted } from "@/components/layout/shell/mobile-drawer-history-state";
import { SidebarTaskHistory } from "@/components/layout/shell/sidebar-task-history";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { registerDynamicActionHandler } from "@/lib/keybindings/dispatch";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { useStatusBarVisible } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useTitleBarDraggingSuppressed } from "@/stores/layout/title-bar-drag-store";
import { useTabsStore } from "@/stores/tabs/store";
import { fixedSystemTabItemId } from "@/stores/tabs/fixed-system-tabs";
import {
  FixedSystemItemsContext,
  NO_FIXED_SYSTEM_ITEMS,
} from "./fixed-system-items";
import {
  MobileSidebarRoomContext,
  useMobileStripForm,
  type MobileStripForm,
  useSetMobileSidebarDocked,
  useSideStripCollapseOffered,
  useSideStripDrawnCollapsed,
} from "../mobile-strip-form-context";
import {
  useTabStripController,
  type TabStripController,
} from "../tab-strip-controller";
import { TabStripIndicatorScope } from "../tab-strip-indicator-scope";
import { PhoneStripResizeHandle } from "./phone-strip-resize-handle";
import { SideStripFoot } from "./side-strip-foot";
import { SideStripResizeHandle } from "./side-strip-resize-handle";
import { SideStripRowList } from "./side-strip-row-list";
import type { HeaderTab } from "@/stores/tabs/types";
import { TaskList } from "./task-list";
import { TaskListChatIndicatorScope } from "./task-summary-bots";
import { TaskNeedsYouCountsScope } from "./task-needs-you-counts-scope";
import { SideStripSkeleton } from "./side-strip-skeleton";
import { SideStripTopBlock } from "./side-strip-top-block";
import { StripNeedsYouScope } from "./strip-needs-you-scope";
import { StripSectionsScope } from "./strip-sections-scope";
import type { SideTabRowVariant } from "./side-tab-row";
import {
  SIDE_STRIP_MAX_WIDTH_CLASS,
  SIDE_STRIP_RAIL_WIDTH_PX,
  SIDE_STRIP_TITLE_ROW_MIN_WIDTH_CLASS,
  SIDE_STRIP_TOP_LABEL_DELAY_MS,
} from "./side-strip-tokens";

const DRAG_REGION_CLASS = "[-webkit-app-region:drag]";
const NO_DRAG_REGION_CLASS = "[-webkit-app-region:no-drag]";

/**
 * The task tabs as a vertical strip at the left or right edge:
 * the header's leading actions in the top block, the rows in a scrolling
 * column, the header's trailing actions in the foot, and a resize handle on
 * the content-facing edge.
 *
 * It never returns `null`: with no tabs, no Home and the landing route
 * only the row list is empty, and before the windows bridge hydrates the rows
 * are placeholders while the top block and the foot are live.
 *
 * `ownsTitleBar` is true only on macOS with the strip at the left, where the
 * top block's first row is the window's title bar.
 *
 * In the phone shell the strip is open or hidden, never a rail, and its toggle
 * puts it away. Its width is the width rule's answer: beside the content, the
 * person's own width as far as the room allows, with a handle to change it.
 * The foot clears the home indicator when no status bar sits under the strip.
 */
export function SideTabStrip(props: {
  readonly edge: EdgeSide;
  readonly ownsTitleBar: boolean;
}): ReactNode {
  const { edge, ownsTitleBar } = props;
  const controller = useTabStripController();
  const hydrated = useWindowsBridgeHydrated();
  const persistedStripCount = useTabsStore((state) => state.stripOrder.length);
  const mobileForm = useMobileStripForm();
  // The desktop list's rail and sections leave out the items drawn as fixed
  // rows; the phone shell draws no such rows.
  const fixedSystemItems = useFixedSystemItemIds(
    mobileForm === null,
    controller.tracyItemIds,
  );
  const collapsed = useSideStripDrawnCollapsed();
  const storedWidthPx = useSideTabStripStore((state) => state.widthPx);
  const mobileRoom = useContext(MobileSidebarRoomContext);
  const widthPx = mobileRoom === null ? storedWidthPx : mobileRoom.widthPx;
  const collapseOffered = useSideStripCollapseOffered();
  const clearsHomeIndicator = useStripClearsHomeIndicator();
  const variant: SideTabRowVariant = collapsed ? "collapsed" : "expanded";
  const stripRef = useRef<HTMLElement | null>(null);
  const widthEasing = useCollapseWidthEasing(stripRef);
  const stopWidthEasing = widthEasing.stop;
  // The keyboard's collapse is instant (L-165); only this strip registers it,
  // so the action exists exactly while the tabs are at the side.
  useEffect(() => {
    if (!collapseOffered) return undefined;
    return registerDynamicActionHandler("app.tabs.vertical.collapse", () => {
      stopWidthEasing();
      const { collapsed, setCollapsed } = useSideTabStripStore.getState();
      setCollapsed(!collapsed);
    });
  }, [collapseOffered, stopWidthEasing]);
  const dragClass = useStripDragClass();
  const hideSidebar = useHideMobileSidebar();
  const onToggleCollapsed = collapseOffered ? widthEasing.toggle : null;
  const surfaceRef = useLayoutSurface("topBar");
  const bindStrip = useCallback(
    (node: HTMLElement | null) => {
      stripRef.current = node;
      surfaceRef(node);
    },
    [surfaceRef],
  );
  return (
    <ColumnEdgeContext.Provider value={edge}>
      {/* One clock for every row's and tile's card, the home row's included.
          The first waits for the pointer to rest, so one passing over the
          list on its way elsewhere opens none; the next one along replaces it. */}
      <HoverCardGroup openDelayMs={HOVER_CARD_OPEN_DELAY_MS}>
        <nav
          ref={bindStrip}
          aria-label="Tasks"
          data-testid="side-tab-strip"
          data-edge={edge}
          data-collapsed={collapsed}
          onTransitionEnd={widthEasing.settle}
          onTransitionCancel={widthEasing.settle}
          className={cn(
            "group/strip relative flex h-full min-h-0 shrink-0 flex-col bg-canvas text-canvas-foreground md:bg-transparent",
            // Docked in the phone shell, the width rule has already fitted it.
            collapsed || mobileForm === "expanded"
              ? undefined
              : SIDE_STRIP_MAX_WIDTH_CLASS,
            // The rail never gets narrower than the traffic lights need,
            // and the expanded strip never narrower than the lights plus the title
            // row's controls.
            ownsTitleBar &&
              (collapsed
                ? "wco:min-w-[var(--window-leading-inset)]"
                : SIDE_STRIP_TITLE_ROW_MIN_WIDTH_CLASS),
            // The collapse button and a handle drag's snap-point crossing ease
            // the width once; everything else changes it instantly (L-165).
            widthEasing.easing &&
              "transition-[width] duration-(--panel-motion-duration) ease-spring",
            dragClass,
            clearsHomeIndicator && "pb-safe-bottom",
          )}
          style={{ width: collapsed ? SIDE_STRIP_RAIL_WIDTH_PX : widthPx }}
        >
          <StripNeedsYouScope controller={controller}>
            {/* The pointer crosses these controls on its way to the list, so
                their labels wait longer than the app's, and each waits again
                after another has shown: a sweep along the row opens none. */}
            <TooltipProvider
              delayDuration={SIDE_STRIP_TOP_LABEL_DELAY_MS}
              skipDelayDuration={0}
            >
              <SideStripTopBlock
                edge={edge}
                variant={variant}
                ownsTitleBar={ownsTitleBar}
                dragClass={dragClass}
                homeTabDrawn={controller.homeTabDrawn}
                homeIsActive={controller.homeIsActive}
                onHomeTab={controller.onHomeTab}
                tracy={controller.tracy}
                onNewTab={controller.onNewTab}
                tabs={controller.tabs}
                onCloseTab={controller.onClose}
                onToggleCollapsed={hideSidebar ?? onToggleCollapsed}
                taskHistory={mobileForm !== null}
              />
            </TooltipProvider>
            <TabStripIndicatorScope indicators={controller.indicators}>
              <FixedSystemItemsContext value={fixedSystemItems}>
                <StripSectionsScope controller={controller}>
                  {mobileForm !== null && hydrated ? (
                    <StripTaskHistory form={mobileForm} />
                  ) : (
                    <TaskListBody
                      controller={controller}
                      edge={edge}
                      hydrated={hydrated}
                      skeletonCount={persistedStripCount}
                      variant={variant}
                    />
                  )}
                </StripSectionsScope>
              </FixedSystemItemsContext>
            </TabStripIndicatorScope>
          </StripNeedsYouScope>
          {/* A direct child of the nav: Electron honours a drag region reliably
            only on the title bar's top-level elements. */}
          <div
            aria-hidden
            data-testid="side-strip-drag-spacer"
            className={cn(
              "min-h-0 flex-1 group-has-[[data-task-list-stacked]]/strip:flex-none",
              dragClass,
            )}
          />
          <SideStripFoot variant={variant} />
          {/* The joined tab's run onto its task's sheet, anchored to the joined
            row and activated by the shared SheetJoinScope. */}
          <div data-strip-drag-overlay-host className="contents" />
          <SheetJoinBridge edge={edge} />
          {mobileForm === null ? (
            <SideStripResizeHandle
              edge={edge}
              stripRef={stripRef}
              easeWidth={widthEasing.ease}
              stopWidthEasing={widthEasing.stop}
            />
          ) : null}
          <DockedPhoneStripHandle edge={edge} stripRef={stripRef} />
          {controller.dialogs}
        </nav>
      </HoverCardGroup>
    </ColumnEdgeContext.Provider>
  );
}

/** The phone shell's width handle, only on the sidebar beside the content. */
function DockedPhoneStripHandle(props: {
  readonly edge: EdgeSide;
  readonly stripRef: RefObject<HTMLElement | null>;
}): ReactNode {
  const form = useMobileStripForm();
  const room = useContext(MobileSidebarRoomContext);
  if (form !== "expanded" || room === null) return null;
  return (
    <PhoneStripResizeHandle
      edge={props.edge}
      stripRef={props.stripRef}
      room={room}
    />
  );
}

/** The phone shell's strip over nothing; hidden, the drawer that holds it clears it. */
function useStripClearsHomeIndicator(): boolean {
  const mobileForm = useMobileStripForm();
  const statusBarShown = useStatusBarVisible();
  return mobileForm !== null && mobileForm !== "hidden" && !statusBarShown;
}

/**
 * Puts the phone shell's sidebar away: from beside the content, or, slid over
 * it, off screen. `null` outside the phone shell.
 */
function useHideMobileSidebar(): (() => void) | null {
  const form = useMobileStripForm();
  const setDocked = useSetMobileSidebarDocked();
  const setOver = useMobileNavStore((state) => state.setOpen);
  if (form === null) return null;
  return form === "expanded" ? () => setDocked(false) : () => setOver(false);
}

/**
 * The phone shell's rows: the task history in place of the open tabs. Its
 * query waits for the first task to paint, unless the sidebar is on screen
 * before that, and once mounted the list stays.
 */
function StripTaskHistory(props: {
  readonly form: MobileStripForm;
}): ReactNode {
  const over = useMobileNavStore((state) => state.open);
  const setOver = useMobileNavStore((state) => state.setOpen);
  const painted = useMobileDrawerTaskPainted();
  const shown = props.form === "expanded" || over;
  const [mounted, setMounted] = useState(shown || painted);
  if ((shown || painted) && !mounted) setMounted(true);
  if (!mounted) return null;
  return (
    <SidebarTaskHistory
      onNavigate={() => {
        setOver(false);
      }}
      shown={shown}
      surface="strip"
    />
  );
}

/**
 * The open tabs, once the windows bridge has hydrated: the task list, or on
 * the rail, which has no room for its titles, the tabs' tiles.
 */
function TaskListBody(props: {
  readonly controller: TabStripController;
  readonly edge: EdgeSide;
  readonly hydrated: boolean;
  readonly skeletonCount: number;
  readonly variant: SideTabRowVariant;
}): ReactNode {
  if (!props.hydrated) {
    return (
      <SideStripSkeleton count={props.skeletonCount} variant={props.variant} />
    );
  }
  if (props.variant === "collapsed") {
    return (
      <StripChatIndicatorScope tabs={props.controller.tabs}>
        <SideStripRowList
          controller={props.controller}
          edge={props.edge}
          variant="collapsed"
        />
      </StripChatIndicatorScope>
    );
  }
  return <TaskList controller={props.controller} edge={props.edge} />;
}

/**
 * The ids of the strip items the desktop list draws as fixed rows
 * (`FixedSystemItemsContext`), Tracy's among them; none when `desktop` is
 * false.
 */
function useFixedSystemItemIds(
  desktop: boolean,
  tracyItemIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const fixedSettings = useTabsStore((state) =>
    fixedSystemTabItemId(state, "settings"),
  );
  const fixedHistory = useTabsStore((state) =>
    fixedSystemTabItemId(state, "history"),
  );
  return useMemo(() => {
    if (!desktop) return NO_FIXED_SYSTEM_ITEMS;
    if (fixedSettings === null && fixedHistory === null) return tracyItemIds;
    return new Set([
      ...tracyItemIds,
      ...[fixedSettings, fixedHistory].filter((id) => id !== null),
    ]);
  }, [desktop, fixedHistory, fixedSettings, tracyItemIds]);
}

/**
 * The strip's window drag region on a frameless desktop window, dropped to
 * no-drag while an overlay anchored in the strip needs the clicks.
 */
function useStripDragClass(): string | undefined {
  const dragSuppressed = useTitleBarDraggingSuppressed();
  if (!isFramelessDesktop()) return undefined;
  return dragSuppressed ? NO_DRAG_REGION_CLASS : DRAG_REGION_CLASS;
}

/**
 * Whether the width is easing between the rail and the expanded strip (L-165).
 * Two things start it, and only while motion is enabled: the collapse button,
 * and a handle drag's frame that crosses the snap point, a discrete jump
 * between 192 and 60 rather than pointer tracking. The end of that width
 * transition clears it, and so does `stop`, synchronously, so the keyboard's
 * collapse, a drag's start, its release and Escape all land instantly. The
 * width a drag writes while the ease runs retargets it. A nudge and a window
 * resize never turn it on.
 *
 * `stop` also cancels the running transition itself: Chromium keeps it running
 * when the class goes but the inline width stays the value it was easing to,
 * which is exactly a release on the snap target.
 */
function useCollapseWidthEasing(stripRef: RefObject<HTMLElement | null>): {
  readonly easing: boolean;
  readonly toggle: () => void;
  readonly ease: () => void;
  readonly stop: () => void;
  readonly settle: (event: TransitionEvent<HTMLElement>) => void;
} {
  const motionEnabled = useMotionEnabled();
  const [easing, setEasing] = useState(false);
  const ease = (): void => {
    setEasing(motionEnabled);
  };
  const toggle = (): void => {
    const { collapsed, setCollapsed } = useSideTabStripStore.getState();
    ease();
    setCollapsed(!collapsed);
  };
  const stop = useCallback((): void => {
    flushSync(() => {
      setEasing(false);
    });
    const strip = stripRef.current;
    // jsdom has no Web Animations.
    if (strip === null || !("getAnimations" in strip)) return;
    for (const animation of strip.getAnimations()) {
      if (
        animation instanceof CSSTransition &&
        animation.transitionProperty === "width"
      )
        animation.cancel();
    }
  }, [stripRef]);
  const settle = (event: TransitionEvent<HTMLElement>): void => {
    if (event.target !== event.currentTarget) return;
    if (event.propertyName !== "width") return;
    setEasing(false);
  };
  return { easing, toggle, ease, stop, settle };
}

/**
 * The strip's tasks' chat indicators, asked of each chat's own host, and
 * their needs-you counts, counted once for the whole list: the phone's rows
 * and the desktop rail's tiles read them as the desktop list's rows do.
 */
function StripChatIndicatorScope(props: {
  readonly tabs: ReadonlyArray<HeaderTab>;
  readonly children: ReactNode;
}): ReactNode {
  const epicIds = useMemo(
    () =>
      props.tabs.flatMap((tab) => (tab.kind === "epic" ? [tab.epicId] : [])),
    [props.tabs],
  );
  return (
    <TaskListChatIndicatorScope epicIds={epicIds}>
      <TaskNeedsYouCountsScope epicIds={epicIds}>
        {props.children}
      </TaskNeedsYouCountsScope>
    </TaskListChatIndicatorScope>
  );
}
