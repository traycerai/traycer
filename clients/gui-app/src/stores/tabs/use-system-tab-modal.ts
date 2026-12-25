import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  useRouter,
  useRouterState,
  type RouterHistory,
} from "@tanstack/react-router";
import { getHistoryController } from "@/lib/persistent-history";
import { hrefPathname } from "@/lib/routes";
import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  isSettingsPath,
  settingsRouteOptions,
  settingsSectionPath,
} from "@/stores/tabs/kinds/settings";
import {
  preloadSettingsModal,
  preloadSettingsPage,
  preloadSettingsSurface,
} from "@/components/settings/settings-lazy";
import {
  activateTabIntent,
  dropSystemTab,
  promoteHistoryTabIntent,
  promoteSettingsTabIntent,
  prepareSystemPageModal,
  systemModalReplacesPath,
  systemModalsShowAsModals,
  systemTabHeldAsTab,
  tabNavigationController,
} from "@/lib/tab-navigation";
import {
  resolveHistoryTabIntent,
  resolveSettingsTabIntent,
} from "@/lib/commands/actions/open-system-tab";
import type { SystemTab } from "@/stores/tabs/types";
import {
  useSettingsSearchStore,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";
import {
  noteSystemModalRequest,
  systemModalRequestCount,
  useSystemModalsAvailable,
} from "@/stores/tabs/system-tab-modal-bridge";
import {
  abandonRulesEditHandoff,
  beginRulesEditHandoff,
} from "@/components/settings/panels/permissions/rules-edit-store";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import {
  parseSystemTabOverlayView,
  withOverlayCleared,
  type SystemTabOverlayView,
} from "@/lib/system-tab-overlay-search";
import {
  RETIRED_SECTION_HOST_TABS,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import { historySearchToParams, isHistoryPath } from "@/lib/history-search";
import { historyStamp } from "@/lib/history-search-admission";
import {
  accountWriteLifetimeCurrent,
  appliedClearCount,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import {
  type OpenSettingsModalOpts,
  type SystemModalActive,
  type SystemOverlayKind,
} from "@/stores/tabs/system-overlay-types";

export type {
  OpenSettingsModalOpts,
  SystemModalActive,
  SystemModalKind,
  SystemOverlayKind,
} from "@/stores/tabs/system-overlay-types";

export interface SystemTabModalApi {
  readonly active: SystemModalActive | null;
  readonly openSettings: (opts: OpenSettingsModalOpts) => void;
  readonly openHistory: () => void;
  readonly close: () => void;
  readonly setSection: (section: SettingsSectionId) => void;
  /** Returns `true` when the modal is currently open for `kind`. */
  readonly isOverlayActive: (kind: SystemOverlayKind) => boolean;
}

export interface SystemTabModalActions {
  readonly openSettings: (opts: OpenSettingsModalOpts) => void;
  readonly openHistory: () => void;
  readonly close: () => void;
  readonly setSection: (section: SettingsSectionId) => void;
}

export interface SystemTabModalState {
  readonly active: SystemModalActive | null;
}

/**
 * Command-only API for surfaces that open or close system overlays.
 *
 * This intentionally does not subscribe to overlay state or settings-section
 * state. Header buttons, model pickers, and keybinding handlers should not
 * re-render when the Settings modal changes sections.
 */
export function useSystemTabModalActions(): SystemTabModalActions {
  const router = useRouter();

  const openSettings = useCallback(
    (rawOpts: OpenSettingsModalOpts) => {
      noteSystemModalRequest();
      const retiredHostTab =
        rawOpts.section === null
          ? undefined
          : RETIRED_SECTION_HOST_TABS[rawOpts.section];
      const opts: OpenSettingsModalOpts =
        retiredHostTab === undefined
          ? rawOpts
          : {
              ...rawOpts,
              section: "host",
              tab: rawOpts.tab ?? retiredHostTab,
            };
      // The tab and draft ride a one-shot store rather than either navigation
      // below, because only the phone's is a route: armed first, so the page
      // reads the same intent whichever surface mounts it. A call with
      // neither clears what an earlier one left unconsumed.
      armSettingsOpenIntent(opts);
      // A link names the environment's settings unless it asks for a host's.
      if (
        (opts.section === "providers" || opts.section === "shell") &&
        opts.tab !== "host-overrides"
      )
        useSettingsScopeStore.getState().open(opts.section);
      // The modal opens only on a window wider than a phone once the app is up
      // past the host-readiness gate (`systemModalsShowAsModals`). Otherwise
      // Settings is its routed page: the phone's drill-down, or the page a
      // gated startup lets through. Every modal entry point (user menu,
      // deep-links, the bridge for palette/keybindings) funnels through here,
      // so this one gate routes them all to `/settings` (the section list) or
      // straight to the requested section. History keeps its modal on every
      // viewport.
      const pageShown = (): boolean => {
        const { pathname, search } = router.state.location;
        if (parseSystemTabOverlayView(search).settingsOverlay)
          return useSettingsSectionStore.getState().section === opts.section;
        return (
          opts.section !== null &&
          pathname === settingsSectionPath(opts.section)
        );
      };
      if (!systemModalsShowAsModals()) {
        preloadSettingsSurface(opts.section);
        // No `search` reducer: leaving the current route drops the overlay
        // params on its own, and the settings routes carry no search schema.
        const navigation =
          opts.section === null
            ? router.navigate({ to: "/settings" })
            : router.navigate(settingsRouteOptions(opts.section));
        reportOpening(navigation, opts, pageShown);
        return;
      }
      // Settings the person opened as a tab is one instance with the modal:
      // opening Settings selects that tab, on the asked-for section.
      if (systemTabHeldAsTab("settings")) {
        const intent = resolveSettingsTabIntent({
          subSection: opts.section,
          resetToGeneral: opts.resetToGeneral,
        });
        preloadSettingsSurface(intent.section);
        activateTabIntent(
          (to) => {
            // The controller answers only for a turn it refuses. One it takes
            // can still lose to a newer navigation.
            const navigation = router.navigate(to);
            reportOpening(navigation, opts, pageShown);
            return navigation;
          },
          intent,
          {
            search: (prev) => withOverlayCleared(prev),
            onRejected: opts.onRejected,
          },
        );
        return;
      }
      // Wider than a phone, Settings is otherwise the modal, over whatever
      // the window shows. The section lives in the store (not the URL), so
      // opening resets it: an explicit section / the reset flag wins,
      // otherwise fall back to General. Section navigation afterwards never
      // touches the router, and an open modal is not pushed a second time.
      const section = opts.resetToGeneral ? "general" : opts.section;
      preloadSettingsModal(section ?? "general");
      useSettingsSectionStore.getState().setSection(section);
      if (
        parseSystemTabOverlayView(router.state.location.search).settingsOverlay
      )
        return;
      // Opening Settings adds no history entry, so Back never reopens it.
      const navigation = router.navigate({
        to: ".",
        replace: true,
        search: (prev) => ({
          ...withOverlayCleared(prev),
          settingsOverlay: true,
        }),
      });
      reportOpening(navigation, opts, pageShown);
    },
    [router],
  );

  const openHistory = useCallback(() => {
    noteSystemModalRequest();
    // The modal opens only on a window wider than a phone once the app is up
    // past the host-readiness gate (`systemModalsShowAsModals`). Otherwise
    // History is the full-page `/epics` route. Every entry point
    // (header/hamburger, palette, keybindings via the bridge) funnels through
    // here. The route navigation carries the store's remembered filters (the
    // same memory the modal reads), so a bare "view all" reopens where the
    // user left off; an explicit deep link still wins by carrying its own
    // params.
    if (!systemModalsShowAsModals()) {
      void router.navigate({
        to: "/epics",
        state: historyStamp(),
        search: historySearchToParams(useHistorySearchStore.getState().search),
      });
      return;
    }
    // History the person opened as a tab is one instance with the modal:
    // opening History selects that tab, where it left off.
    if (systemTabHeldAsTab("history")) {
      activateTabIntent(router.navigate, resolveHistoryTabIntent(), {
        search: (prev) => withOverlayCleared(prev),
      });
      return;
    }
    // Opens adding no history entry, so Back never reopens it.
    if (parseSystemTabOverlayView(router.state.location.search).historyOverlay)
      return;
    void router.navigate({
      to: ".",
      replace: true,
      search: (prev) => ({
        ...withOverlayCleared(prev),
        historyOverlay: true,
      }),
    });
  }, [router]);

  const close = useCallback(() => {
    // Both modals open in place (`openSettings` and `openHistory` replace), so
    // they close in place too: popping would leave the page beneath for the
    // one before it. History's search/filter/sort lives in its store and
    // persists for the session, so closing only sweeps the URL flag.
    void router.navigate({
      to: ".",
      replace: true,
      search: (prev) => withOverlayCleared(prev),
    });
  }, [router]);

  const setSection = useCallback((section: SettingsSectionId) => {
    preloadSettingsPage(section);
    // Store-only: section nav must not navigate the root route (that re-rendered
    // the whole shell behind the modal).
    useSettingsSectionStore.getState().setSection(section);
  }, []);

  return useMemo(
    () => ({
      openSettings,
      openHistory,
      close,
      setSection,
    }),
    [openSettings, openHistory, close, setSection],
  );
}

/**
 * Tells the caller how `navigation` ended: with the page asked for shown, or
 * not, because it failed or a newer navigation took its place.
 */
function reportOpening(
  navigation: Promise<void>,
  opts: OpenSettingsModalOpts,
  shown: () => boolean,
): void {
  if (opts.onRejected === undefined && opts.onShown === undefined) return;
  const report = (): void => {
    if (shown()) opts.onShown?.();
    else opts.onRejected?.();
  };
  void navigation.then(report, report);
}

/**
 * Reactive modal state for the host/content boundary. This is the only public
 * hook that subscribes to `useSettingsSectionStore`.
 */
export function useSystemTabModalState(): SystemTabModalState {
  const overlay = useOverlaySearch();
  const settingsSection = useSettingsSectionStore((state) => state.section);
  const active = useMemo(
    () =>
      activeFromOverlayFlags(
        overlay.settingsOverlay,
        overlay.historyOverlay,
        settingsSection,
      ),
    [overlay.settingsOverlay, overlay.historyOverlay, settingsSection],
  );

  return useMemo(() => ({ active }), [active]);
}

/**
 * Host-level controller: state + actions. Trigger surfaces
 * should use `useSystemTabModalActions` / `useSystemOverlayActive` instead.
 */
export function useSystemTabModalController(): SystemTabModalApi {
  const { active } = useSystemTabModalState();
  const actions = useSystemTabModalActions();

  const isOverlayActive = useCallback(
    (kind: SystemOverlayKind): boolean => active?.kind === kind,
    [active?.kind],
  );

  return useMemo(
    () => ({
      active,
      openSettings: actions.openSettings,
      openHistory: actions.openHistory,
      close: actions.close,
      setSection: actions.setSection,
      isOverlayActive,
    }),
    [
      active,
      actions.openSettings,
      actions.openHistory,
      actions.close,
      actions.setSection,
      isOverlayActive,
    ],
  );
}

/**
 * "Open as a tab" for the open modal: Settings moves into its tab on the
 * section it shows, History into its tab with the search, filters and scope
 * it shows, and the modal closes. `null` while no modal is open. The modal's
 * flag comes off the entry it was opened over first, so Back returns to that
 * page rather than to the dialog; then the tab opens through the tab
 * navigation like any other, marked as the person's
 * (`promoteSettingsTabIntent`, `promoteHistoryTabIntent`). A refused
 * navigation runs `onRejected` and opens the modal again.
 */
export function useSystemModalPromotion(
  active: SystemModalActive | null,
): ((onRejected: () => void) => void) | null {
  const router = useRouter();
  const kind = active?.kind ?? null;
  const section = active?.kind === "settings" ? active.section : null;
  const promote = useCallback(
    (onRejected: () => void) => {
      if (kind === null) return;
      const originLifetime = captureAccountWriteLifetime();
      const originClearCount = appliedClearCount();
      const stillCurrent = (): boolean =>
        accountWriteLifetimeCurrent(originLifetime) &&
        appliedClearCount() === originClearCount;
      const landing = useSettingsSearchStore.getState().pendingReveal;
      const abortHandoff = (): void => {
        if (kind === "settings") abandonSettingsHandOver(landing);
      };
      const reopen = (): void => {
        if (!stillCurrent()) {
          abortHandoff();
          return;
        }
        onRejected();
        void router.navigate({
          to: ".",
          replace: true,
          search: (prev) => ({
            ...withOverlayCleared(prev),
            [kind === "settings" ? "settingsOverlay" : "historyOverlay"]: true,
          }),
        });
      };
      // Read before the modal closes: what the tab opens on.
      const settingsSection = resolveSettingsTabIntent({
        subSection: section,
        resetToGeneral: false,
      }).section;
      if (kind === "settings") preloadSettingsSurface(settingsSection);
      const historyParams = historySearchToParams(
        useHistorySearchStore.getState().search,
      );
      void router
        .navigate({
          to: ".",
          replace: true,
          search: (prev) => withOverlayCleared(prev),
        })
        .then(() => {
          if (!stillCurrent()) {
            abortHandoff();
            return;
          }
          if (kind === "history") {
            activateTabIntent(router.navigate, promoteHistoryTabIntent(), {
              search: historyParams,
              onRejected: reopen,
            });
            return;
          }
          activateTabIntent(
            router.navigate,
            promoteSettingsTabIntent(settingsSection),
            { onRejected: reopen },
          );
        });
    },
    [kind, router, section],
  );
  return kind === null ? null : promote;
}

function activeFromOverlayFlags(
  settingsOverlay: boolean,
  historyOverlay: boolean,
  settingsSection: SettingsSectionId | null,
): SystemModalActive | null {
  if (settingsOverlay) {
    return { kind: "settings", section: settingsSection };
  }
  if (historyOverlay) {
    return { kind: "history", section: null };
  }
  return null;
}

/**
 * Reads + parses the root overlay search params reactively. Returns a
 * `SystemTabOverlayView` (all booleans, no `undefined`) so consumers
 * don't repeat the default-application themselves.
 */
export function useOverlaySearch(): SystemTabOverlayView {
  return useRouterState({
    select: (state) => parseSystemTabOverlayView(state.location.search),
  });
}

export function useSystemOverlayActive(kind: SystemOverlayKind): boolean {
  return useRouterState({
    select: (state) => {
      const overlay = parseSystemTabOverlayView(state.location.search);
      return kind === "settings"
        ? overlay.settingsOverlay
        : overlay.historyOverlay;
    },
  });
}

export function useAnySystemOverlayActive(): boolean {
  return useRouterState({
    select: (state) => {
      const overlay = parseSystemTabOverlayView(state.location.search);
      return overlay.settingsOverlay || overlay.historyOverlay;
    },
  });
}

/**
 * Path-change auto-close. Mounted once inside `<SystemTabModalHost />`.
 * When the underlying path changes while a modal is open, clear the overlay
 * flags so the modal dismisses.
 */
export function useSystemTabModalRefreshGuard(): void {
  const overlay = useOverlaySearch();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const router = useRouter();
  const lastPathnameRef = useRef<string>(pathname);

  useEffect(() => {
    if (!overlay.settingsOverlay && !overlay.historyOverlay) {
      lastPathnameRef.current = pathname;
      return;
    }
    // A modal reached from the phone's Settings or History page, the landing
    // or the signed-out quit surface opens over the page beneath them
    // (`showSystemModal` in the tab navigation controller), and one opened
    // over a held `/draft/new` stays open over the draft it resolves to, so
    // the path changes on the way in: that is the modal opening, not the page
    // moving under it.
    const openedOverPageBeneath =
      systemModalReplacesPath(lastPathnameRef.current) ||
      lastPathnameRef.current === "/draft/new";
    if (pathname !== lastPathnameRef.current && !openedOverPageBeneath) {
      // Auto-close on path change drops only the overlay flag; the ambient
      // history search/filter/sort is preserved for the session. Replace (not
      // push) so the just-navigated entry simply sheds its stale overlay flag
      // rather than spawning an extra history entry behind it.
      void router.navigate({
        to: ".",
        replace: true,
        search: (prev) => withOverlayCleared(prev),
      });
      lastPathnameRef.current = pathname;
      return;
    }
    lastPathnameRef.current = pathname;
  }, [router, overlay, pathname]);
}

/**
 * The phone's Settings or History page on a window that is not a phone's,
 * once the app is up past the host-readiness gate (`useSystemModalsAvailable`;
 * the bypass that shows the routed Settings page does not count) and this
 * window's tabs have hydrated: a window widened past the phone width while
 * showing it, a launch that restored its route, or a gated startup's Settings
 * page when the gate opens. Mounted in `<SystemTabModalHost />`. A wide window
 * shows Settings and History only as modals, so the page becomes its modal
 * (Settings on the same section, History with the page's search and scope),
 * and a page of either held out of sight (a background tab, a split's pane)
 * is dropped without opening anything.
 *
 * Narrowing does not turn a modal back into the page: below the phone width
 * the open modal already draws as a full-screen sheet.
 *
 * Widening hands the page over without adding a stop in history: with a
 * persistent history whose entries say where the page was opened from, it
 * steps back past the run of Settings and History pages to that page and
 * opens the modal over it; otherwise the page's entry itself is replaced.
 */
export function useSystemPageBecomesModal(): void {
  const isMobile = useIsMobileViewport();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const hydrated = useSyncExternalStore(
    subscribeTabNavigationHydration,
    readTabNavigationHydrated,
    readTabNavigationHydrated,
  );
  // A tab the person opened from the modal is not the phone's page: it stays.
  const settingsPageHeld = useTabsStore((state) =>
    systemPageHeld(state.systemTabs.settings),
  );
  const historyPageHeld = useTabsStore((state) =>
    systemPageHeld(state.systemTabs.history),
  );
  const settingsHeldAsTab = useTabsStore(
    (state) => state.systemTabs.settings?.openedAsTab === true,
  );
  const historyHeldAsTab = useTabsStore(
    (state) => state.systemTabs.history?.openedAsTab === true,
  );
  const onSettingsPage = isSettingsPath(pathname) && !settingsHeldAsTab;
  const onHistoryPage = isHistoryPath(pathname) && !historyHeldAsTab;
  const appUp = useSystemModalsAvailable();
  const router = useRouter();
  const wasMobileRef = useRef(isMobile);
  // A hand-over waiting for its step back to land. Cancelled if this unmounts
  // or a newer one starts, which also ends what it handed over.
  const pendingHandOverRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      pendingHandOverRef.current?.();
      pendingHandOverRef.current = null;
    },
    [],
  );
  useEffect(() => {
    const widened = wasMobileRef.current && !isMobile;
    wasMobileRef.current = isMobile;
    if (isMobile || !hydrated || !appUp) return;
    const onSettings = onSettingsPage;
    const onHistory = onHistoryPage;
    if (!onSettings && settingsPageHeld) dropSystemTab("settings");
    if (!onHistory && historyPageHeld) dropSystemTab("history");
    if (!onSettings && !onHistory) return;
    pendingHandOverRef.current?.();
    pendingHandOverRef.current = null;
    const landing = useSettingsSearchStore.getState().pendingReveal;
    if (onSettings) beginSettingsHandOver(pathname, landing);
    const { location } = router.state;
    const page = {
      pathname: location.pathname,
      state: location.state,
      search: location.search,
    };
    const steps = widened ? stepsBackBehindSystemPages(router.history) : null;
    if (steps === null) {
      tabNavigationController.showSystemPageAsModal(router.navigate, page);
      return;
    }
    // What the modal shows is taken from the page now, before stepping back
    // leaves it.
    const kind = prepareSystemPageModal(page);
    // A modal that never opens ends the hand-over: the step back has left the
    // page, so its search reveal and Rules edit go with it.
    const abandon = (): void => {
      if (kind === "settings") abandonSettingsHandOver(landing);
    };
    // Settings or History asked for while the step is on its way is the
    // person's newer request: the hand-over then gives way to it.
    const requestsAtStart = systemModalRequestCount();
    const unsubscribe = router.subscribe("onResolved", () => {
      unsubscribe();
      pendingHandOverRef.current = null;
      // The window may have stopped showing modals while the step landed
      // (narrowed to a phone, the gate closed), or a newer open was asked
      // for meanwhile: then this hand-over opens nothing. A modal flag the
      // step lands on is no newer request and is replaced as usual.
      if (
        !systemModalsShowAsModals() ||
        systemModalRequestCount() !== requestsAtStart
      ) {
        abandon();
        return;
      }
      tabNavigationController.showPreparedSystemModal(router.navigate, kind);
    });
    pendingHandOverRef.current = () => {
      unsubscribe();
      abandon();
    };
    router.history.go(-steps);
  }, [
    appUp,
    historyPageHeld,
    hydrated,
    isMobile,
    onHistoryPage,
    onSettingsPage,
    pathname,
    router,
    settingsPageHeld,
  ]);
}

/** Whether `tab` is the phone's page (or a gated startup's), not a person's tab. */
function systemPageHeld(tab: SystemTab | null): boolean {
  return tab !== null && tab.openedAsTab !== true;
}

/**
 * How many steps back the page is that the run of Settings and History pages
 * ending at the current entry was opened from. `null` when the history cannot
 * say (no persistent controller) or the run starts the stack.
 */
function stepsBackBehindSystemPages(history: RouterHistory): number | null {
  const controller = getHistoryController(history);
  if (controller === null) return null;
  const entries = controller.getEntries();
  const index = controller.getIndex();
  let first = index;
  while (first > 0) {
    const before = entries.at(first - 1);
    if (before === undefined || !isSystemPagePath(hrefPathname(before))) break;
    first -= 1;
  }
  if (first === 0) return null;
  return index - first + 1;
}

/**
 * Settings' search reveal, unsaved Rules edit and open page belong to the modal
 * the page at `pathname` becomes: the page unmounting on the way is not a
 * close.
 */
function beginSettingsHandOver(
  pathname: string,
  landing: SettingsRevealRequest | null,
): void {
  if (landing !== null) useSettingsSearchStore.getState().beginRevealHandoff();
  beginRulesEditHandoff();
  useEnvironmentsPageStore.getState().beginHandoff();
  if (pathname === settingsSectionPath("appearance"))
    useAppearancePageStore.getState().beginHandoff();
  useSettingsScopeStore.getState().beginHandoff();
}

/**
 * Ends Settings' hand-over to a modal that will not open (see `abandon`), with
 * the `landing` it carried. A newer landing the slot holds by now stays: it is
 * on its way to a surface of its own.
 */
function abandonSettingsHandOver(landing: SettingsRevealRequest | null): void {
  const search = useSettingsSearchStore.getState();
  if (search.handoffPending) {
    search.endRevealHandoff();
    if (landing !== null) search.clearReveal(landing);
  }
  abandonRulesEditHandoff();
  const environmentsPage = useEnvironmentsPageStore.getState();
  if (environmentsPage.handoffPending) {
    environmentsPage.reset();
  }
  const appearancePage = useAppearancePageStore.getState();
  if (appearancePage.handoffPending) appearancePage.reset();
  const scope = useSettingsScopeStore.getState();
  if (scope.handoffPending) scope.reset();
}

function isSystemPagePath(pathname: string): boolean {
  return isSettingsPath(pathname) || isHistoryPath(pathname);
}

function subscribeTabNavigationHydration(listener: () => void): () => void {
  return tabNavigationController.subscribeHydration(listener);
}

function readTabNavigationHydrated(): boolean {
  return tabNavigationController.hasHydrated();
}
