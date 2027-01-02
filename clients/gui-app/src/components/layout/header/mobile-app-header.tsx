import { TaskHomeChip } from "@/components/epics/team-task-chip";
import type { ReactNode } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { Link, useRouter } from "@tanstack/react-router";
import { useShallow } from "zustand/react/shallow";
import { returnToNotificationDraft } from "@/components/layout/shell/use-phone-environment-return";
import { usePhoneNotificationDraft } from "@/stores/home/phone-notification-draft";
import { Button } from "@/components/ui/button";
import { APP_HEADER_HEIGHT_CLASS } from "@/components/layout/header/app-header-height";
import { SETTINGS_SECTIONS } from "@/lib/settings-sections";
import { MobileMenuButton } from "@/components/layout/header/mobile-menu-button";
import { MobileSidebarButton } from "@/components/layout/header/mobile-sidebar-button";
import { MobileHeaderControls } from "@/components/layout/header/mobile-header-controls";
import { RailNotifications } from "@/components/layout/header/rail-notifications";
import { RateLimitIconButton } from "@/components/layout/header/rate-limit-icon";
import { ResourceMonitorPopover } from "@/components/resources/resource-monitor-popover";
import { MobileEpicHeaderTitle } from "@/components/epic-canvas/mobile/epic-mobile-header-actions";
import { MobileArtifactSyncControl } from "@/components/layout/header/mobile-artifact-sync-control";
import { useMobileStripForm } from "@/components/layout/tabs/mobile-strip-form-context";
import { useKeyboardFocusOwner } from "@/hooks/ui/use-keyboard-focus-layout";
import { useMobileQuestionEditingActive } from "@/hooks/ui/use-mobile-question-editing";
import {
  HeaderCallControl,
  HeaderlessCallRow,
} from "@/components/layout/voice/header-call-control";
import { useStatusColumn } from "@/lib/layout/status-column";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import { useRegionShown, useStatusBarVisible } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useMobileHeaderRightActions } from "@/stores/layout/mobile-header-right-actions";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useFocusedDraftTask } from "@/stores/tabs/use-focused-draft-task";
import { useTaskCreatePending } from "@/stores/home/pending-task";

/**
 * The phone app header. Replaces the desktop tab strip + control cluster with a
 * button that brings the sidebar or the menu, the current surface title, and a right slot the focused surface
 * fills with its own actions. Rendered only below md (see `AppHeader`), so
 * desktop is untouched. The sidebar's and the menu's own top rows start with
 * their button in the same place, so while the sidebar is open beside the content
 * the header draws none. The bell is theirs too, never the header's: a tap at the
 * top of the screen is the system's, to scroll to the top. On a task showing one tile, the title is the tab
 * in front and the task's panel button is at the end, both drawn by that task's
 * view. While the focus layout serves a composer or a terminal, the row gives
 * its height up; it stays mounted, so its chords stay registered.
 */
export function MobileAppHeader(): ReactNode {
  return (
    <>
      <MobileHeaderRow />
      <MobileCallRow />
      <RailNotifications />
    </>
  );
}

function useMobileHeaderCollapsed(): boolean {
  const keyboardFocusHidden = useKeyboardFocusOwner() !== null;
  const questionEditing = useMobileQuestionEditingActive();
  return keyboardFocusHidden || questionEditing;
}

/**
 * A call whose message box is off screen, in a row of its own: under an upright
 * phone's header, whose row keeps its title, and in the header's place while
 * the keyboard has it give its height up.
 */
function MobileCallRow(): ReactNode {
  const upright = useMobileStripForm() === null;
  const headerHidden = useMobileHeaderCollapsed();
  if (headerHidden) return <HeaderlessCallRow />;
  return upright ? <HeaderCallControl place="row" /> : null;
}

/** That call in the header's own row, on a screen wider than an upright phone's. */
function HeaderRowCall(): ReactNode {
  const upright = useMobileStripForm() === null;
  const headerHidden = useMobileHeaderCollapsed();
  return upright || headerHidden ? null : <HeaderCallControl place="phone" />;
}

function MobileHomeChip({ epicId }: { readonly epicId: string }): ReactNode {
  return (
    <span className="max-w-[45%] empty:hidden [&>*]:max-w-full [&>*]:truncate">
      <TaskHomeChip taskId={epicId} teamId={null} />
    </span>
  );
}

function NotificationBack(): ReactNode {
  const router = useRouter();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={() => returnToNotificationDraft(router)}
    >
      <ArrowLeft />
      Back
    </Button>
  );
}

function HeaderNavigation({
  epicId,
  showMenu,
}: {
  readonly epicId: string | null;
  readonly showMenu: boolean;
}): ReactNode {
  const setNavOpen = useMobileNavStore((state) => state.setOpen);
  const returning = usePhoneNotificationDraft(
    (state) => state.target?.taskId === epicId,
  );
  if (returning) return <NotificationBack />;
  return showMenu ? (
    <MobileMenuButton
      label="Open menu"
      testId="mobile-nav-trigger"
      onClick={() => setNavOpen(true)}
    />
  ) : null;
}

function MobileHeaderRow(): ReactNode {
  const statusColumn = useStatusColumn() !== null;
  const stripForm = useMobileStripForm();
  // Resolved, not read from a cell: the presented surface's registered actions,
  // derived from the same tab layout the title comes from. See
  // `useMobileHeaderRightActions` for why display is a resolution rather than
  // something surfaces write here.
  const rightActions = useMobileHeaderRightActions();
  // Either the header or the footer draws the two readings, never both: with
  // the footer switched on it carries them (usage and resources at its fixed
  // ends), so the header gives up its glyphs. Keyed on the SETTING the footer
  // mounts from, not on whether it is on screen this instant - the footer
  // steps aside while the keyboard or the nav drawer is open, and glyphs that
  // followed that would flicker into the header every time a field focused.
  const footerShown = useStatusBarVisible();
  const resourceMonitorShown = useRegionShown("resourceMonitor");
  // The same switch the desktop header and the strip follow; the phone header
  // drew the glyph whatever it said.
  const usageLimitsShown = useRegionShown("usageLimits");
  const surface = useMobileHeaderSurface();
  const epicTabId = surface.kind === "epic" ? surface.tabId : null;
  const epicId = useMobileHeaderEpicId(epicTabId);
  // Until the presented task's create is answered, its own controls here take
  // no input, as on its surface; the app's controls stay live.
  const taskInert = useTaskCreatePending(epicId);
  const title = useMobileHeaderTitle(surface, epicId, epicTabId);
  // An epic tab whose one-tile view names its front tab here: the view draws
  // that name, and the panel button at the end, into the two slots.
  const frontTab = useMobileHeaderStore(
    (state) => epicTabId !== null && state.frontTabTabIds.has(epicTabId),
  );
  // A task's row is the leading button, its tab's name and the task's own
  // controls, and nothing else: the two readings stay on the footer when it is on.
  const showGlobalResourceMonitor =
    !frontTab && !footerShown && resourceMonitorShown;
  const showUsageLimits = !frontTab && !footerShown && usageLimitsShown;
  const setTaskActionsSlot = useMobileHeaderStore(
    (state) => state.setTaskActionsSlot,
  );
  const settingsSection = settingsSectionLabel(surface);
  const collapsed = useMobileHeaderCollapsed();
  const controls = (
    <MobileHeaderControls tabId={taskInert ? null : epicTabId}>
      {showUsageLimits ? <RateLimitIconButton form="glyph" /> : null}
      {showGlobalResourceMonitor ? (
        // The owner of `app.resources.open` on this viewport while the
        // footer is off; with the footer on, this glyph is not drawn and the
        // footer's own readout takes the chord.
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction
        />
      ) : null}
    </MobileHeaderControls>
  );
  return (
    <>
      <header
        hidden={collapsed}
        data-testid="app-header"
        data-variant="app"
        data-mobile-shell-touch-scope=""
        // `bg-background`, not the desktop header's `bg-canvas`: canvas exists to
        // mark window chrome (title bar + tab strip) apart from content, and at
        // this width there is no tab strip - the row is just a title sitting on
        // the page, so the 1.5% lightness step between the two tokens read as a
        // seam rather than as intent.
        // The row is a plain header height: the status-bar strip above it is
        // reserved by `#root`, and `bg-background` is the same token the strip
        // shows, so the two read as one surface without the header having to
        // reach under the bar.
        // The height is the shared token the toaster clears on the phone, so
        // the two cannot drift apart.
        className={cn(
          APP_HEADER_HEIGHT_CLASS,
          "relative z-20 flex shrink-0 items-center gap-2 bg-background px-2 text-foreground after:absolute after:inset-x-0 after:bottom-0 after:z-1 after:h-px after:bg-border/90 after:content-[''] pointer-coarse:touch-chrome",
        )}
      >
        {stripForm === "hidden" ? <MobileSidebarButton /> : null}
        {/* The closed Duo's top left corner is hard to press, so there the edge
          swipe alone opens the menu. */}
        <HeaderNavigation
          epicId={epicId}
          showMenu={stripForm === null && !statusColumn}
        />
        <MobileHeaderTitleSlot
          title={title}
          settingsSection={settingsSection}
          epicId={epicId}
          frontTab={frontTab}
          inert={taskInert}
        />
        <HeaderRowCall />
        {/* Right cluster: global status controls sit parallel to the leading button,
          mirroring the desktop header's rate-limit + resource-monitor gating
          (navDisabled never applies here - MobileAppHeader only renders for the
          "app" variant), and giving both up to the footer when it is on. They come before the surface-provided actions so a
          surface's own controls (e.g. the epic overflow) land outermost. */}
        <div className="flex shrink-0 items-center gap-1">
          {statusColumn ? null : controls}
          <span className="contents" inert={taskInert}>
            {epicId === null ? null : (
              <MobileArtifactSyncControl key={epicId} epicId={epicId} />
            )}
            {frontTab ? (
              <span ref={setTaskActionsSlot} className="contents" />
            ) : (
              rightActions
            )}
          </span>
        </div>
      </header>
      {statusColumn ? controls : null}
    </>
  );
}

interface MobileHeaderTitleSlotProps {
  readonly title: string | null;
  readonly settingsSection: string | null;
  /** The open epic on the presented epic tab; null on every other surface. */
  readonly epicId: string | null;
  /** Whether the presented epic tab's view names its front tab here. */
  readonly frontTab: boolean;
  /** The presented task takes no input yet. */
  readonly inert: boolean;
}

/**
 * The header's centre slot. Always claims the row's spare width so the right
 * cluster stays pinned right, even on the landing route where there is no title
 * to show.
 *
 * An epic's name is the one title the user owns, so it renders as an inline
 * editable field rather than static text; every other surface's title names a
 * place in the app and is not the user's to change.
 */
function MobileHeaderTitleSlot(props: MobileHeaderTitleSlotProps): ReactNode {
  const { title, settingsSection, epicId } = props;
  const setFrontTabSlot = useMobileHeaderStore(
    (state) => state.setFrontTabSlot,
  );
  if (settingsSection !== null) {
    return (
      // Drill-down breadcrumb for settings section routes: the parent crumb
      // navigates back to the full-screen section list, replacing the
      // dedicated back-link row the settings layout used to render.
      // Unpadded crumbs so "Settings" sits exactly where the plain title
      // does on the index route - no shift when the section crumb appears.
      // The link's tap target comes from the full header-row height.
      <span
        className="flex h-full min-w-0 flex-1 items-center gap-1"
        data-testid="mobile-header-title"
      >
        <Link
          to="/settings"
          data-testid="mobile-header-settings-crumb"
          className="flex h-full shrink-0 items-center font-medium text-muted-foreground transition-colors active:text-foreground"
        >
          Settings
        </Link>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium text-foreground">
          {settingsSection}
        </span>
      </span>
    );
  }
  if (props.frontTab) {
    return (
      <span
        className="flex h-full min-w-0 flex-1 items-center gap-1"
        data-testid="mobile-header-title"
        inert={props.inert}
      >
        <span
          ref={setFrontTabSlot}
          className="flex h-full min-w-0 flex-1 items-center"
        />
        {epicId ? <MobileHomeChip epicId={epicId} /> : null}
      </span>
    );
  }
  if (title === null) {
    return <span className="min-w-0 flex-1" />;
  }
  if (epicId !== null) {
    return (
      // Full-height slot so the title's tap target is the whole header row,
      // the same way the settings crumb takes its target from the row.
      <span
        className="flex h-full min-w-0 flex-1 items-center"
        data-testid="mobile-header-title"
        inert={props.inert}
      >
        <MobileEpicHeaderTitle
          // Per task: a draft must never commit to the task presented next.
          key={epicId}
          epicId={epicId}
          title={title}
        />
        <MobileHomeChip epicId={epicId} />
      </span>
    );
  }
  return (
    <span
      className="min-w-0 flex-1 truncate font-medium text-foreground"
      data-testid="mobile-header-title"
    >
      {title}
    </span>
  );
}

/**
 * The surface this phone is presenting. `composer` covers the landing and draft
 * surfaces plus an empty layout - everything the header does not title.
 *
 * The settings arm carries the settings tab's own remembered path, which is
 * where its drill-down crumb comes from.
 */
type MobileHeaderSurface =
  | { readonly kind: "epic"; readonly tabId: string }
  | { readonly kind: "history" }
  | { readonly kind: "settings"; readonly path: string | null }
  | { readonly kind: "composer" };

const COMPOSER_SURFACE: MobileHeaderSurface = { kind: "composer" };
const HISTORY_SURFACE: MobileHeaderSurface = { kind: "history" };

/**
 * Resolves the presented surface from the tab layout that renders it, NOT from
 * a route match.
 *
 * The two are one activation seen twice, and only the layout survives a cold
 * start: the phone shell has no URL bar and no route persistence (that is the
 * Electron-only `createPersistentMemoryHistory`), so its WebView always boots
 * at `/`, and `TabNavigationController` deliberately leaves a landing location
 * alone rather than clobber the restored focus. A relaunch therefore paints the
 * restored tab under a router still matching the landing route, and a header
 * keyed on that match names nothing while the surface it belongs to fills the
 * screen - for an epic, for History and for Settings alike.
 */
function useMobileHeaderSurface(): MobileHeaderSurface {
  // A draft whose Send is pending presents the task it opens.
  const sendingTabId = useFocusedDraftTask()?.tabId ?? null;
  return useTabsStore(
    useShallow((state): MobileHeaderSurface => {
      const focused = selectHostFocusedRef(state);
      if (focused === null) {
        return COMPOSER_SURFACE;
      }
      switch (focused.kind) {
        case "epic":
          return { kind: "epic", tabId: focused.id };
        case "history":
          return HISTORY_SURFACE;
        case "settings":
          return {
            kind: "settings",
            path: state.systemTabs.settings?.lastPath ?? null,
          };
        case "draft":
          return sendingTabId === null
            ? COMPOSER_SURFACE
            : { kind: "epic", tabId: sendingTabId };
        case "sample-workspace":
          return COMPOSER_SURFACE;
      }
    }),
  );
}

/**
 * The presented epic's id, resolved through its tab record.
 */
function useMobileHeaderEpicId(epicTabId: string | null): string | null {
  return useEpicCanvasStore((state) =>
    epicTabId === null ? null : (state.tabsById[epicTabId]?.epicId ?? null),
  );
}

/**
 * The presented settings section's label when the settings tab is drilled into
 * a section (depth 1), null on its index and on every other surface.
 *
 * The path is the settings tab's remembered `lastPath`, rewritten at every
 * committed settings navigation - so it names the section on a cold restore
 * too, where the router has not been to `/settings` at all.
 */
function settingsSectionLabel(surface: MobileHeaderSurface): string | null {
  if (surface.kind !== "settings" || surface.path === null) return null;
  const path = surface.path;
  const section = SETTINGS_SECTIONS.find((s) =>
    path.startsWith(`/settings/${s.id}`),
  );
  return section === undefined ? null : section.label;
}

/**
 * Derives the header title from the presented surface: the open epic's name on
 * an epic tab, otherwise a per-surface label.
 *
 * An epic's name has two sources and the LIVE session wins. The tab record's
 * name is a persisted cache of that same title, so it is the faster of the two
 * and carries the header until the session projects - but it is only written
 * back by the epic route's active-session effects, which a phone sitting on a
 * cold restore never mounts. Reading the cache first would therefore show a
 * name that no longer updates, and the header's own rename field commits into
 * the live session: the committed title would land, and the row would keep
 * displaying the stale one. The registered session is the authority whenever it
 * is up, which is the same registry the title control reads its permission role
 * from.
 */
function useMobileHeaderTitle(
  surface: MobileHeaderSurface,
  epicId: string | null,
  epicTabId: string | null,
): string | null {
  const tabName = useEpicCanvasStore((state) =>
    epicTabId === null ? null : (state.tabsById[epicTabId]?.name ?? null),
  );
  const liveTitle = useRegisteredEpicTitle(epicId);
  // An epic whose name has not resolved yet falls through to no title rather
  // than to a placeholder, so the header never flashes a stand-in and then
  // swaps it for the real name.
  if (surface.kind === "epic") return firstResolvedTitle(liveTitle, tabName);
  if (surface.kind === "settings") return "Settings";
  if (surface.kind === "history") return "History";
  // Titles name a place you navigated TO. The composer surfaces - landing and
  // drafts - are where you already are, and each one opens with a hero greeting
  // that carries the page, so "Traycer" and "New task" were both labelling the
  // obvious. History, Settings and an epic's name are the ones that earn a row.
  return null;
}

/**
 * The first candidate that carries an actual name. Blank is "not resolved
 * yet", not a title: a tab record can hold an empty name, and rendering it
 * would present an empty rename field as though the epic were untitled.
 */
function firstResolvedTitle(
  preferred: string | null,
  fallback: string | null,
): string | null {
  const fromPreferred = preferred === null ? "" : preferred.trim();
  if (fromPreferred.length > 0) return fromPreferred;
  const fromFallback = fallback === null ? "" : fallback.trim();
  return fromFallback.length > 0 ? fromFallback : null;
}
