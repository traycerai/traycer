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
import { resolveHistoryTabIntent } from "@/lib/commands/actions/open-system-tab";
import {
  isMobileViewport,
  useIsMobileViewport,
} from "@/hooks/ui/use-mobile-viewport";
import {
  isSettingsPath,
  settingsRouteOptions,
  settingsSectionFromPath,
} from "@/stores/tabs/kinds/settings";
import {
  activateTabIntent,
  dropSettingsTab,
  settingsModalReplacesPath,
  settingsShowsAsModal,
  tabNavigationController,
  type TabNavigationIntent,
} from "@/lib/tab-navigation";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useSettingsModalAvailable } from "@/stores/tabs/system-tab-modal-bridge";
import { beginRulesEditHandoff } from "@/components/settings/panels/permissions/rules-edit-store";
import {
  parseSystemTabOverlayView,
  withOverlayCleared,
  SYSTEM_OVERLAY_PARAM_KEYS,
  type SystemTabOverlayView,
} from "@/lib/system-tab-overlay-search";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { historyScopeToParams } from "@/lib/history-scope";
import { consumeHistoryScopeForPromotion } from "@/lib/history-scope-handoff";
import { historySearchToParams } from "@/lib/history-search";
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
  /**
   * Promotes the open History modal into its strip tab (Settings has none).
   * `onRejected` runs when the tab navigation is refused, leaving the modal
   * open (`SystemOverlayPromotion.abandon`).
   */
  readonly promoteToTab: (onRejected: () => void) => void;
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

type TabActivationSource = "focus-existing" | "promote-modal";

/**
 * Command-only API for surfaces that open or close system overlays.
 *
 * This intentionally does not subscribe to overlay state or settings-section
 * state. Header buttons, model pickers, and keybinding handlers should not
 * re-render when the Settings modal changes sections.
 */
export function useSystemTabModalActions(): SystemTabModalActions {
  const router = useRouter();
  const navigateToTabClearingOverlay = useNavigateToTabClearingOverlay();

  const openSettings = useCallback(
    (opts: OpenSettingsModalOpts) => {
      // The tab and draft ride a one-shot store rather than either navigation
      // below, because only the phone's is a route: armed first, so the page
      // reads the same intent whichever surface mounts it. A call with
      // neither clears what an earlier one left unconsumed.
      armSettingsOpenIntent(opts);
      // The modal opens only on a window wider than a phone once the app is up
      // past the host-readiness gate (`settingsShowsAsModal`). Otherwise
      // Settings is its routed page: the phone's drill-down, or the page a
      // gated startup lets through. Every modal entry point (user menu,
      // deep-links, the bridge for palette/keybindings) funnels through here,
      // so this one gate routes them all to `/settings` (the section list) or
      // straight to the requested section. History keeps its modal on every
      // viewport.
      if (!settingsShowsAsModal()) {
        // No `search` reducer: leaving the current route drops the overlay
        // params on its own, and the settings routes carry no search schema.
        if (opts.section !== null) {
          void router.navigate(settingsRouteOptions(opts.section));
          return;
        }
        void router.navigate({ to: "/settings" });
        return;
      }
      // Wider than a phone, Settings is only ever the modal, over whatever
      // the window shows. The section lives in the store (not the URL), so
      // opening resets it: an explicit section / the reset flag wins,
      // otherwise fall back to General. Section navigation afterwards never
      // touches the router, and an open modal is not pushed a second time.
      useSettingsSectionStore
        .getState()
        .setSection(opts.resetToGeneral ? "general" : (opts.section ?? null));
      if (
        parseSystemTabOverlayView(router.state.location.search).settingsOverlay
      )
        return;
      // Opening Settings adds no history entry, so Back never reopens it.
      void router.navigate({
        to: ".",
        replace: true,
        search: (prev) => ({
          ...withOverlayCleared(prev),
          settingsOverlay: true,
        }),
      });
    },
    [router],
  );

  const openHistory = useCallback(() => {
    // On phones History is only the full-page `/epics` route, never the modal
    // or a strip tab. Every entry point (header/hamburger, palette, keybindings
    // via the bridge) funnels through here, so this one gate routes them all to
    // the routed surface. The navigation carries the ambient store's remembered
    // filters (the same memory the desktop modal reads), so a bare "view all"
    // reopens where the user left off; the URL stays the route's live
    // authority, and an explicit deep link still wins by carrying its own
    // params. Leaving the current route drops the overlay params on its own,
    // mirroring the mobile `openSettings` gate.
    if (isMobileViewport()) {
      void router.navigate({
        to: "/epics",
        search: historySearchToParams(useHistorySearchStore.getState().search),
      });
      return;
    }
    const historyTab = useTabsStore.getState().systemTabs.history;
    if (historyTab !== null) {
      navigateToTabClearingOverlay(
        resolveHistoryTabIntent(),
        "focus-existing",
        null,
      );
      return;
    }
    void router.navigate({
      to: ".",
      search: (prev) => ({
        ...withOverlayCleared(prev),
        historyOverlay: true,
      }),
    });
  }, [navigateToTabClearingOverlay, router]);

  const close = useCallback(() => {
    // History search/filter/sort lives in the ambient store and must persist for
    // the whole app session, so dismissing the modal only sweeps the URL overlay
    // flag - reopening restores exactly where the user left off.
    //
    // Opening pushed the overlay entry onto the underlying page, so closing pops
    // that push (`history.back()`) rather than pushing again. A push-to-close
    // would leave the overlay entry sitting in the back stack; pressing Back
    // would then reopen it, and closing would re-push - an inescapable
    // open/close loop. Popping is only safe when the entry behind us is that
    // underlying page; on a deep-link / refresh straight onto the overlay (or the
    // browser build, which carries no persistent controller) we strip the flag in
    // place with `replace`.
    // Settings opened in place (`openSettings` replaces), so it closes in
    // place too: popping would leave the page beneath for the one before it.
    if (
      !parseSystemTabOverlayView(router.state.location.search)
        .settingsOverlay &&
      canPopOverlayEntry(router.history)
    ) {
      router.history.back();
      return;
    }
    void router.navigate({
      to: ".",
      replace: true,
      search: (prev) => withOverlayCleared(prev),
    });
  }, [router]);

  const setSection = useCallback((section: SettingsSectionId) => {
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
 * Host-level controller: state + actions + promote behavior. Trigger surfaces
 * should use `useSystemTabModalActions` / `useSystemOverlayActive` instead.
 */
export function useSystemTabModalController(): SystemTabModalApi {
  const { active } = useSystemTabModalState();
  const actions = useSystemTabModalActions();
  const navigateToTabClearingOverlay = useNavigateToTabClearingOverlay();

  const promoteToTab = useCallback(
    (onRejected: () => void) => {
      if (active?.kind !== "history") return;
      navigateToTabClearingOverlay(
        resolveHistoryTabIntent(),
        "promote-modal",
        onRejected,
      );
    },
    [active, navigateToTabClearingOverlay],
  );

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
      promoteToTab,
      isOverlayActive,
    }),
    [
      active,
      actions.openSettings,
      actions.openHistory,
      actions.close,
      actions.setSection,
      promoteToTab,
      isOverlayActive,
    ],
  );
}

function useNavigateToTabClearingOverlay(): (
  target: TabNavigationIntent,
  source: TabActivationSource,
  onRejected: (() => void) | null,
) => void {
  const router = useRouter();
  return useCallback(
    (
      target: TabNavigationIntent,
      source: TabActivationSource,
      onRejected: (() => void) | null,
    ): void => {
      // Promotion carries the modal's visible state regardless of whether a
      // History tab already exists. Ordinary header activation intentionally
      // omits it so the navigation controller can restore the tab-owned route
      // snapshot instead.
      const historySearch =
        target.kind === "history" && source === "promote-modal"
          ? {
              ...historySearchToParams(useHistorySearchStore.getState().search),
              ...historyScopeToParams(consumeHistoryScopeForPromotion()),
            }
          : null;
      activateTabIntent(router.navigate, target, {
        search: (prev) => ({
          ...withOverlayCleared(prev),
          ...(historySearch ?? {}),
        }),
        ...(onRejected === null ? {} : { onRejected }),
      });
    },
    [router],
  );
}

/**
 * The overlay entry was pushed onto the underlying page (`openSettings` /
 * `openHistory` navigate with `to: "."`), so the entry directly behind it shares
 * the same pathname. When that holds, dismissing by popping that push
 * (`history.back()`) leaves no overlay entry lingering ahead - the open/close
 * round-trip restores the stack exactly. Returns `false` when the pop target
 * can't be proven safe: no persistent controller (browser history), nothing
 * behind the current entry, or a deep-link / refresh that landed straight on the
 * overlay over a different page. The caller then strips the flag in place with
 * `replace` instead.
 */
export function canPopOverlayEntry(history: RouterHistory): boolean {
  const controller = getHistoryController(history);
  if (controller === null) return false;
  const index = controller.getIndex();
  if (index <= 0) return false;
  const entries = controller.getEntries();
  // `index > 0` and the controller keeps `index` in range, so both reads are
  // present. Pop ONLY when the entry behind us is the overlay-free underlying
  // page: same pathname AND no overlay flag. Without the overlay-free check,
  // opening one overlay while another overlay entry sits behind (same path,
  // different flag) would `back()` into that other overlay instead of
  // dismissing to the page.
  return (
    hrefPathname(entries[index]) === hrefPathname(entries[index - 1]) &&
    !hrefHasActiveOverlay(entries[index - 1])
  );
}

/** True when a stored href's search carries an active overlay flag. */
function hrefHasActiveOverlay(href: string): boolean {
  const queryStart = href.indexOf("?");
  if (queryStart === -1) return false;
  const hashStart = href.indexOf("#");
  const search =
    hashStart === -1
      ? href.slice(queryStart + 1)
      : href.slice(queryStart + 1, hashStart);
  const params = new URLSearchParams(search);
  return SYSTEM_OVERLAY_PARAM_KEYS.some((key) => params.has(key));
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

// Module-scoped: "once per renderer boot," not once per component instance.
// A component-instance ref would reset every time an ancestor remounts the
// tree this hook lives in (e.g. a structurally unstable gate flipping across
// a route boundary), re-arming the focus-tab-first redirect below on every
// such remount instead of just on genuine app boot / refresh / deep-link.
// See `resetSystemTabModalColdLoadForTests` for the test-only reset seam.
let systemTabModalColdLoadReconciled = false;

/** Test-only: resets the module-scoped cold-load latch between test cases. */
export function resetSystemTabModalColdLoadForTests(): void {
  systemTabModalColdLoadReconciled = false;
}

/**
 * Refresh / deep-link guard + path-change auto-close. Mounted once
 * inside `<SystemTabModalHost />`. Two responsibilities:
 *  1. Focus-tab-first, **cold load only**: when the *restored* URL carries the
 *     History overlay flag but a History strip tab is already open, navigate to
 *     the tab's route and drop the overlay search params. (Settings has no tab
 *     on a wide window, so its flag always stays the modal.) This runs once per
 *     renderer boot (app boot / refresh / deep-link), and never again. It
 *     must NOT fire on later in-app navigations - an overlay entry left in
 *     history (e.g. after promoting the modal to a tab) would otherwise
 *     become a redirect trap that bounces every Back press onto it straight
 *     back to the tab, making the back button look enabled-but-dead. The
 *     redirect also navigates with `replace`, so even if it were ever to
 *     fire again it sheds the stale overlay entry in place (the persistent
 *     history's replace-collapse cleans up an identical neighbor) instead of
 *     pushing over the same stack - defense in depth alongside the
 *     once-per-boot latch above.
 *  2. When the underlying path changes while the modal is open, clear
 *     the overlay flags so the modal dismisses.
 */
export function useSystemTabModalRefreshGuard(): void {
  const overlay = useOverlaySearch();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const router = useRouter();
  const lastPathnameRef = useRef<string>(pathname);

  useEffect(() => {
    const isColdLoad = !systemTabModalColdLoadReconciled;
    systemTabModalColdLoadReconciled = true;

    if (!overlay.settingsOverlay && !overlay.historyOverlay) {
      lastPathnameRef.current = pathname;
      return;
    }
    if (
      isColdLoad &&
      overlay.historyOverlay &&
      useTabsStore.getState().systemTabs.history !== null
    ) {
      const target = resolveHistoryTabIntent();
      activateTabIntent(router.navigate, target, {
        replace: true,
        search: (prev) => withOverlayCleared(prev),
      });
      return;
    }
    // Settings reached from the phone's Settings page, the landing or the
    // signed-out quit surface opens over the page beneath them
    // (`showSettingsModal` in the tab navigation controller), and Settings
    // opened over a held `/draft/new` stays open over the draft it resolves
    // to, so the path changes on the way in: that is the modal opening, not
    // the page moving under it.
    const settingsOpenedOverPageBeneath =
      overlay.settingsOverlay &&
      (settingsModalReplacesPath(lastPathnameRef.current) ||
        lastPathnameRef.current === "/draft/new");
    if (
      pathname !== lastPathnameRef.current &&
      !settingsOpenedOverPageBeneath
    ) {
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
 * The phone's Settings page on a window that is not a phone's, once the app is
 * up past the host-readiness gate (`useSettingsModalAvailable`; the bypass that
 * shows the routed Settings page does not count) and this window's tabs have
 * hydrated: a window widened past the phone width while showing it, a launch
 * that restored its route, or a gated startup's Settings page when the gate
 * opens. Mounted in `<SystemTabModalHost />`. A wide window shows
 * Settings only as the modal, so the page becomes the modal on the same
 * section, and a Settings page held out of sight (a background tab, a split's
 * pane) is dropped without opening anything.
 *
 * Narrowing does not turn the modal back into the page: below the phone width
 * the open modal already draws as a full-screen sheet.
 *
 * Widening hands the page over without adding a stop in history: with a
 * persistent history whose entries say where Settings was opened from, it
 * steps back past the run of Settings pages to that page and opens the modal
 * over it; otherwise the Settings entry itself is replaced.
 */
export function useSettingsPageBecomesModal(): void {
  const isMobile = useIsMobileViewport();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const hydrated = useSyncExternalStore(
    subscribeTabNavigationHydration,
    readTabNavigationHydrated,
    readTabNavigationHydrated,
  );
  const settingsPageHeld = useTabsStore(
    (state) => state.systemTabs.settings !== null,
  );
  const appUp = useSettingsModalAvailable();
  const router = useRouter();
  const wasMobileRef = useRef(isMobile);
  useEffect(() => {
    const widened = wasMobileRef.current && !isMobile;
    wasMobileRef.current = isMobile;
    if (isMobile || !hydrated || !appUp) return;
    if (!isSettingsPath(pathname)) {
      if (settingsPageHeld) dropSettingsTab();
      return;
    }
    const section = settingsSectionFromPath(pathname);
    // The page's search reveal and unsaved Rules edit belong to the modal it
    // becomes: the page unmounting on the way is not a close.
    if (useSettingsSearchStore.getState().pendingReveal !== null)
      useSettingsSearchStore.getState().beginRevealHandoff();
    beginRulesEditHandoff();
    const showModal = (): void => {
      tabNavigationController.showSettingsPageAsModal(router.navigate, section);
    };
    const steps = widened ? stepsBackBehindSettingsPages(router.history) : null;
    if (steps === null) {
      showModal();
      return;
    }
    const unsubscribe = router.subscribe("onResolved", () => {
      unsubscribe();
      showModal();
    });
    router.history.go(-steps);
  }, [appUp, hydrated, isMobile, pathname, router, settingsPageHeld]);
}

/**
 * How many steps back the page is that the run of Settings pages ending at the
 * current entry was opened from. `null` when the history cannot say (no
 * persistent controller) or the run starts the stack.
 */
function stepsBackBehindSettingsPages(history: RouterHistory): number | null {
  const controller = getHistoryController(history);
  if (controller === null) return null;
  const entries = controller.getEntries();
  const index = controller.getIndex();
  let first = index;
  while (first > 0) {
    const before = entries.at(first - 1);
    if (before === undefined || !isSettingsPath(hrefPathname(before))) break;
    first -= 1;
  }
  if (first === 0) return null;
  return index - first + 1;
}

function subscribeTabNavigationHydration(listener: () => void): () => void {
  return tabNavigationController.subscribeHydration(listener);
}

function readTabNavigationHydrated(): boolean {
  return tabNavigationController.hasHydrated();
}
