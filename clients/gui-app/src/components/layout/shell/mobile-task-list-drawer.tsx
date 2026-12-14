import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { HistoryButton } from "@/components/layout/header/history-button";
import { HistoryNavButtons } from "@/components/layout/header/history-nav-buttons";
import { MobileNavDrawerSurface } from "@/components/layout/shell/mobile-nav-drawer-surface";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import {
  ColumnCoversScreenContext,
  ColumnEdgeContext,
} from "@/components/layout/column-edge-context";
import {
  SideStripAccount,
  SideStripHostStatus,
} from "@/components/layout/tabs/side-strip/side-strip-foot";
import { SideHomeRow } from "@/components/layout/tabs/side-strip/side-home-row";
import { SideStripSkeleton } from "@/components/layout/tabs/side-strip/side-strip-skeleton";
import { SIDE_STRIP_INSET_CLASS } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { StripNeedsYouScope } from "@/components/layout/tabs/side-strip/strip-needs-you-scope";
import { TaskList } from "@/components/layout/tabs/side-strip/task-list";
import { TaskListEnvironmentSwitcher } from "@/components/layout/tabs/side-strip/task-list-environment-switcher";
import { TaskListLoneSectionNew } from "@/components/layout/tabs/side-strip/task-list-section-new";
import { TaskListInDrawerContext } from "@/components/layout/tabs/side-strip/task-list-in-drawer";
import { useTabStripController } from "@/components/layout/tabs/tab-strip-controller";
import { TabStripIndicatorScope } from "@/components/layout/tabs/tab-strip-indicator-scope";
import { MobileNotificationsButton } from "@/components/notifications/mobile-notifications-button";
import {
  HOVER_CARD_OPEN_DELAY_MS,
  HoverCardGroup,
} from "@/components/ui/hover-card";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { TooltipsOnVisibleFocusContext } from "@/components/ui/tooltip-wrapper";
import { isMobileApp } from "@/lib/mobile-app";
import { cn } from "@/lib/utils";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import { useShallow } from "zustand/react/shallow";

/** Room for a row's name beside its state, with a strip of the task in sight. */
const TASK_LIST_DRAWER_WIDTH = "w-[82%]";

/**
 * The phone's task list, a drawer from the header's menu button: the desktop
 * list as it is, with its environment switcher, bell and History, then Home's
 * row while Home is on, over the Factories and Tasks it lists, and the account
 * row at its foot. Only the window's open tasks and factories are listed, as
 * on the desktop.
 *
 * It closes once the person is somewhere else (a task opened, History,
 * Settings), on a row's name, and on an action in a row's card; a row's mark
 * opens that card, inside the list.
 */
export function MobileTaskListDrawer(): ReactNode {
  const open = useMobileNavStore((state) => state.open);
  const setOpen = useMobileNavStore((state) => state.setOpen);
  // A rotation into the strip's form unmounts the drawer while it may be open.
  useEffect(() => {
    return () => {
      setOpen(false);
    };
  }, [setOpen]);
  useCloseOnSurfaceChange();
  const close = () => {
    setOpen(false);
  };
  // The installed app's drawer follows the finger; a narrow desktop window has
  // a pointer, which the Sheet's own dismissal serves.
  return isMobileApp() ? (
    <MobileNavDrawerSurface
      open={open}
      onOpenChange={setOpen}
      widthClassName={TASK_LIST_DRAWER_WIDTH}
    >
      <MobileTaskListPanel onClose={close} />
    </MobileNavDrawerSurface>
  ) : (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        side="left"
        showCloseButton={false}
        className="gap-0 pb-safe-bottom data-[side=left]:w-[82%]"
        data-testid="mobile-task-list-drawer"
        data-mobile-shell-touch-scope=""
      >
        <SheetTitle className="sr-only">Tasks</SheetTitle>
        <MobileTaskListPanel onClose={close} />
      </SheetContent>
    </Sheet>
  );
}

/** Closes the drawer whenever the surface the window presents changes. */
function useCloseOnSurfaceChange(): void {
  const focusKey = useTabsStore(
    useShallow((state) => {
      const focused = selectHostFocusedRef(state);
      return focused === null ? null : `${focused.kind}:${focused.id}`;
    }),
  );
  const previous = useRef(focusKey);
  useEffect(() => {
    if (previous.current === focusKey) return;
    previous.current = focusKey;
    useMobileNavStore.getState().setOpen(false);
  }, [focusKey]);
}

function MobileTaskListPanel(props: { readonly onClose: () => void }) {
  const { onClose } = props;
  const controller = useTabStripController();
  const hydrated = useWindowsBridgeHydrated();
  // Read in the capture phase, so a control that stops its own press is still
  // seen. A row's name opens its task, which may be the one already shown, so
  // the drawer closes on the press rather than waiting for a change of
  // surface; opening a task is also the answer the first-task guide's phone
  // branch asks for. A card's controls, and the selected row's panel button,
  // open what they name over the task. The row's own controls (the mark that
  // opens its card, a rename) keep it open.
  const closeOnOpen = (event: MouseEvent<HTMLElement>) => {
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest('input, button, [role="tab"]');
    if (!(control instanceof HTMLElement)) return;
    // The lift of a touch held on a row until its menu opened, which the row
    // swallows: the drawer stays for the menu.
    if (
      control.closest(
        '[data-slot="context-menu-trigger"][data-state="open"]',
      ) !== null
    )
      return;
    if (control.getAttribute("role") === "tab") {
      onClose();
      if (control.dataset.tabKind !== "epic") return;
      const guide = useFirstTaskGuideStore.getState();
      if (guide.status === "active") guide.dismiss();
      return;
    }
    if (
      control.closest(
        '[data-testid="task-row-hover-card"], [data-testid="task-row-panel-toggle"]',
      ) !== null
    )
      onClose();
  };
  return (
    <TaskListInDrawerContext value>
      <DrawerScope>
        <HoverCardGroup openDelayMs={HOVER_CARD_OPEN_DELAY_MS}>
          <div
            data-testid="mobile-task-list"
            className="flex h-full min-h-0 flex-col bg-shell-ground text-canvas-foreground"
            onClickCapture={closeOnOpen}
          >
            <MobileTaskListTop onClose={onClose} />
            {/* Home's fixed row while it is on, 4px under the controls as in
                the desktop list. A tap, Enter or Space opens Home and closes
                the drawer, also while Home is already in front, when opening
                it changes no surface. */}
            {controller.homeTabDrawn ? (
              <div className={cn("pt-1", SIDE_STRIP_INSET_CLASS)}>
                <SideHomeRow
                  variant="expanded"
                  align="section-headings"
                  isActive={controller.homeIsActive}
                  onActivate={() => {
                    onClose();
                    controller.onHomeTab();
                  }}
                />
              </div>
            ) : null}
            <StripNeedsYouScope controller={controller}>
              <TabStripIndicatorScope indicators={controller.indicators}>
                {hydrated ? (
                  <TaskList controller={controller} edge="left" />
                ) : (
                  <SideStripSkeleton
                    count={controller.tabs.length}
                    variant="expanded"
                  />
                )}
              </TabStripIndicatorScope>
            </StripNeedsYouScope>
            <div aria-hidden className="min-h-0 flex-1" />
            {/* The host line sits 4px under the account row it qualifies, and
                10px of bottom inset keeps the pair off the drawer's edge. */}
            <div className="flex flex-col gap-1 px-2 pt-2 pb-2.5">
              <SideStripAccount variant="expanded" />
              <SideStripHostStatus />
            </div>
            {controller.dialogs}
          </div>
        </HoverCardGroup>
      </DrawerScope>
    </TaskListInDrawerContext>
  );
}

/**
 * The drawer is a left column for how its rows join the task, but one that
 * covers the screen: its menus open over it rather than past its right edge.
 * A tap there that closes a menu or a dialog hands focus back to its control,
 * so a label opens on focus only when the focus shows, as a key's does.
 */
function DrawerScope(props: { readonly children: ReactNode }): ReactNode {
  return (
    <ColumnEdgeContext value="left">
      <ColumnCoversScreenContext value>
        <TooltipsOnVisibleFocusContext value>
          {props.children}
        </TooltipsOnVisibleFocusContext>
      </ColumnCoversScreenContext>
    </ColumnEdgeContext>
  );
}

/**
 * The list's one row of controls: the environment switcher, the "+" of the
 * list's only section while it draws no heading, the bell and History, then
 * back and forward where the shell has them. The bell and History open over
 * the task, so the drawer gives way to them.
 */
function MobileTaskListTop(props: { readonly onClose: () => void }) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  return (
    // A 34px line, a row's line, under the list's 8px inset, so the top
    // buttons and the rows below them keep one rhythm down the drawer.
    <div
      ref={rowRef}
      className={cn(
        "flex h-10.5 min-w-0 shrink-0 items-center gap-1 pt-2",
        SIDE_STRIP_INSET_CLASS,
      )}
      onClickCapture={(event) => {
        if (!(event.target instanceof Element)) return;
        const control = event.target.closest(
          '[data-testid="mobile-notifications-button"], [data-testid="history-button"]',
        );
        if (control !== null) props.onClose();
      }}
    >
      <TaskListEnvironmentSwitcher rowRef={rowRef} form="boxed" />
      <TaskListLoneSectionNew buttonClassName="size-8.5" />
      <MobileNotificationsButton />
      <HistoryButton />
      <div aria-hidden className="min-w-0 flex-1" />
      <HistoryNavButtons />
    </div>
  );
}
