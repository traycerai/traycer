import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRouter } from "@tanstack/react-router";
import {
  routersWithRetiredIdentity,
  routersWithoutAuthAdmission,
  runWhenRouterSettled,
} from "@/lib/router-settled";
import { hostedSignIn } from "@/lib/auth/hosted-flag";
import { isWebApp } from "@/lib/mobile-app";
import { readDraftIdFromPath } from "@/lib/routes";
import { tabNavigationController } from "@/lib/tab-navigation";
import { isStartupNavigationIntent } from "@/lib/host/startup-navigation-intent";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  isOpenLandingDraft,
  subscribeDraftEndedElsewhere,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  consumeDesktopRestoredRoute,
  desktopLandingRoutePending,
  desktopRestoredRouteRevision,
  desktopRestoredRouteWaiting,
  desktopStartupNavigationObserved,
  noteDesktopStartupNavigation,
  subscribeDesktopRestoredRoute,
  updateDesktopTabsActiveRoute,
} from "@/stores/tabs/desktop-tabs-persistence";

import { readHistoryEntryKey } from "@/lib/history-navigation/history-entry-key";
import { usePendingLandingDraftRoute } from "@/lib/drafts/use-pending-landing-draft-route";
import {
  parseSystemTabOverlayView,
  type SystemTabOverlayView,
} from "@/lib/system-tab-overlay-search";

export interface TabNavigationHistoryEvent {
  readonly location: {
    readonly pathname: string;
    readonly state: unknown;
    // Persist the raw query like the hydration writer. Rebuilding it from
    // string values alone loses numeric parameters such as `focusedAt`.
    readonly search: string;
    /** With its leading `#`, or empty. */
    readonly hash: string;
  };
  readonly action: {
    readonly type: "PUSH" | "REPLACE" | "BACK" | "FORWARD" | "GO";
  };
}

/**
 * Observes committed history entries for the whole app lifetime. The
 * controller, rather than route render effects, distinguishes an internal
 * activation envelope from an external route (including Back and Forward).
 *
 * IT DOES NOT SEE THE WHOLE LAUNCH, and must not be "fixed" by mounting it
 * earlier. It mounts in `RootComponent`, inside `RouterProvider`, so it does
 * not exist during the first boot surface (`HostRuntimeBootFallback` renders
 * as `HostRuntimeProvider`'s fallback, above the router). A navigation made
 * there - the desktop's "Settings…" command is the only one a user can make -
 * is therefore never observed, and the restored-route replay below
 * used to overwrite it: measured, an explicit `/settings/host` replaced by
 * `/task/<id>/<tab>` on every warm launch, so the command appeared to do
 * nothing.
 *
 * The fix is NOT earlier mounting. That navigation DECLARES itself in history
 * state (`startup-navigation-intent.ts`) and the hydration effect reads the
 * marker off the CURRENT location, so it survives whether or not this bridge
 * was subscribed when the commit landed. Mounting above `HostRuntimeProvider`
 * was tried and reverted: from up there this observer also sees the transient
 * `/` a cold launch redirects ITSELF to - `requireSignedIn` fires while stored
 * tokens are still validating - and treating that as user intent vetoes the
 * restore, stranding the window on the landing page.
 */
export function TabNavigationRouteBridge(): null {
  const router = useRouter();
  const hydrationReady = useWindowsBridgeHydrated();
  const pendingDraftRoute = usePendingLandingDraftRoute();
  const previousPendingDraft = useRef(pendingDraftRoute);
  const hydrationReadyRef = useRef(hydrationReady);
  const startupIntentBeforeHydrationRef = useRef(false);
  const skipRestoredRouteObservationRef = useRef(false);
  const awaitingStartupSyncRef = useRef(true);
  const restoredRouteRevision = useSyncExternalStore(
    subscribeDesktopRestoredRoute,
    desktopRestoredRouteRevision,
    desktopRestoredRouteRevision,
  );

  useEffect(() => {
    const previous = previousPendingDraft.current;
    previousPendingDraft.current = pendingDraftRoute;
    if (
      previous !== null &&
      pendingDraftRoute === null &&
      router.state.location.pathname === previous
    )
      tabNavigationController.synchronizeInitialLocation();
  }, [pendingDraftRoute, router]);

  // Another browser tab ended the draft this address names. The strip has moved
  // to its next tab by then, and nothing here navigated.
  useEffect(() => {
    if (!isWebApp()) return;
    return subscribeDraftEndedElsewhere(() => {
      const draftId = readDraftIdFromPath(router.state.location.pathname);
      const isOpen = useLandingDraftStore
        .getState()
        .drafts.some(
          (draft) => draft.id === draftId && isOpenLandingDraft(draft),
        );
      if (draftId !== null && !isOpen)
        tabNavigationController.synchronizeInitialLocation();
    });
  }, [router]);

  useEffect(() => {
    hydrationReadyRef.current = hydrationReady;
  }, [hydrationReady]);

  useEffect(() => {
    tabNavigationController.setNavigator(router.navigate);
    tabNavigationController.setLocationReader(() => ({
      pathname: router.state.location.pathname,
      state: router.state.location.state,
      search: router.state.location.search,
      hash: router.state.location.hash,
    }));
    let currentEntryKey = readHistoryEntryKey(router.history.location);
    const observe = (input: TabNavigationHistoryEvent): void => {
      // The persisted history rewrites the current entry in place, same key,
      // when the account binds: the window's own entry, not a navigation.
      const entryKey = readHistoryEntryKey(input.location);
      const rewroteInPlace =
        input.action.type === "REPLACE" &&
        entryKey !== null &&
        entryKey === currentEntryKey;
      currentEntryKey = entryKey;
      if (skipRestoredRouteObservationRef.current) return;
      if (
        ignoresPreSyncHistoryEvent(
          input,
          rewroteInPlace,
          awaitingStartupSyncRef.current,
        )
      )
        return;
      if (countsAsStartupNavigation(input, rewroteInPlace)) {
        noteDesktopStartupNavigation();
      }
      // Only latch explicit startup intent. Treating requireSignedIn's
      // redirect to `/` during token validation as a user command would
      // veto tab restoration.
      if (
        !hydrationReadyRef.current &&
        isStartupNavigationIntent(input.location.state)
      ) {
        startupIntentBeforeHydrationRef.current = true;
      }
      // Same serialization as the hydration writer below: the raw query string
      // straight through, including its leading `?`.
      updateDesktopTabsActiveRoute(
        `${input.location.pathname}${input.location.search}`,
      );
      tabNavigationController.observeLocation(
        {
          pathname: input.location.pathname,
          state: input.location.state,
          // History exposes the raw query string, but navigation restoration
          // needs the same parsed values the router uses. In particular, the
          // default parser JSON-decodes multi-select arrays; URLSearchParams
          // would leave them as JSON-looking strings and double-encode them on
          // reactivation.
          search: router.options.parseSearch(input.location.search),
          // The router's own form, without the `#`.
          hash: input.location.hash.slice(1),
        },
        input.action.type,
        router.navigate,
      );
    };
    const unsubscribe = router.history.subscribe(observe);
    const stopFollowing = tabNavigationController.followKeptDraftRoutes();
    return () => {
      stopFollowing();
      unsubscribe();
      tabNavigationController.setLocationReader(null);
      tabNavigationController.setNavigator(null);
      if (hostedSignIn() && useAuthStore.getState().status !== "signed-in")
        tabNavigationController.returnAskedAccount(router.navigate);
    };
  }, [router]);

  useEffect(() => {
    if (!hydrationReady) return;
    // Wait to spend the route until this admitted bridge can replay it. A
    // transient sign-out can unmount the bridge while the router is pending.
    // A permanent departure vetoes it through the router's identity latch
    // even if the next account mounts the bridge before hydration finishes.
    const cancelReplay = runWhenRouterSettled(router, () => {
      if (routersWithoutAuthAdmission.has(router)) return;
      const pendingRestoredRoute = consumeDesktopRestoredRoute();
      // Read the marker off the CURRENT location as well as the observed
      // commit, so this does not depend on the subscription having been live
      // when the commit landed. The marker rides in history state, so a press
      // taken in the gap between first paint and this replay is honoured.
      const startupIntent =
        startupIntentBeforeHydrationRef.current ||
        isStartupNavigationIntent(router.state.location.state);
      const restoredRoute =
        startupIntent || routersWithRetiredIdentity.has(router)
          ? null
          : pendingRestoredRoute;
      if (restoredRoute === null) return;
      // Replace the current persisted entry before the first startup
      // synchronization. The subscription deliberately ignores this one
      // bookkeeping replacement, so the restored entry is queued as startup
      // work with `preserveStartupFocus = true` instead of an external commit.
      skipRestoredRouteObservationRef.current = true;
      try {
        // `ignoreBlocker` is what keeps the skip window honest, not a
        // convenience: `tryNavigation` is `async`, and on the blocker path it
        // awaits before running the task that notifies subscribers. `replace`
        // would then return - resetting the flag below - and the REPLACE
        // notification would land a microtask later with the flag already
        // down, so this bookkeeping entry would be observed as an external
        // commit and lose `preserveStartupFocus`. Skipping blockers takes the
        // synchronous path, and is right on its own terms too: re-establishing
        // the route this window already showed at shutdown is not a user
        // navigation away from anything, so no guard should prompt on it.
        router.history.replace(
          // A modal opened over the startup placeholder stays open over the
          // page the window restores.
          hrefWithSystemModal(
            restoredRoute,
            parseSystemTabOverlayView(router.state.location.search),
          ),
          undefined,
          { ignoreBlocker: true },
        );
        tabNavigationController.noteRestoredRouteReplay();
      } finally {
        // The synchronous path runs the persistent-history write and the
        // subscriber notification inside this call, both of which can throw
        // (a quota-exceeded persist, an observer fault). Resetting anywhere
        // but a `finally` would latch the flag, and `observe` returns early on
        // it - route observation and persistence would stay silently dead for
        // the rest of the session, long after the throw was handled upstream.
        skipRestoredRouteObservationRef.current = false;
      }
    });
    return cancelReplay;
  }, [hydrationReady, restoredRouteRevision, router]);

  useEffect(() => {
    if (!hydrationReady) return;
    const cancelSynchronization = runWhenRouterSettled(router, () => {
      if (routersWithoutAuthAdmission.has(router)) return;
      const deferredLandingBootstrap =
        desktopLandingRoutePending() &&
        router.state.location.pathname === "/draft/new" &&
        !desktopStartupNavigationObserved() &&
        !isStartupNavigationIntent(router.state.location.state);
      // Subscribe before synchronizing so no committed entry can fall into the
      // setup window. This bridge remains mounted outside HostReadyGate.
      if (!deferredLandingBootstrap) {
        awaitingStartupSyncRef.current = false;
        tabNavigationController.synchronizeInitialLocation();
        updateDesktopTabsActiveRoute(
          `${router.state.location.pathname}${router.state.location.searchStr}`,
        );
      }
      tabNavigationController.setHydrationReady(
        true,
        router.navigate,
        deferredLandingBootstrap,
      );
    });
    return cancelSynchronization;
  }, [hydrationReady, restoredRouteRevision, router]);

  return null;
}

/**
 * Pre-synchronization history events the bridge deliberately keeps out of the
 * controller: the persisted history's same-key bind rewrite (`resolveAccount`),
 * and automatic `/draft/new` replaces while the landing route waits.
 */
function ignoresPreSyncHistoryEvent(
  input: TabNavigationHistoryEvent,
  rewroteInPlace: boolean,
  awaitingStartupSync: boolean,
): boolean {
  if (isStartupNavigationIntent(input.location.state)) return false;
  if (awaitingStartupSync && rewroteInPlace) return true;
  return (
    desktopLandingRoutePending() &&
    input.action.type === "REPLACE" &&
    input.location.pathname === "/draft/new"
  );
}

function countsAsStartupNavigation(
  input: TabNavigationHistoryEvent,
  rewroteInPlace: boolean,
): boolean {
  if (!desktopRestoredRouteWaiting()) return false;
  if (isStartupNavigationIntent(input.location.state)) return true;
  if (rewroteInPlace) return false;
  return (
    input.action.type !== "REPLACE" ||
    !["/", "/draft/new"].includes(input.location.pathname)
  );
}

/** `href` with the modal `overlay` has open, if any, open over it. */
function hrefWithSystemModal(
  href: string,
  overlay: SystemTabOverlayView,
): string {
  if (!overlay.settingsOverlay && !overlay.historyOverlay) return href;
  const url = new URL(href, "http://restored.invalid");
  // Only the modal open now: one the restored route carried is not reopened.
  url.searchParams.delete("settingsOverlay");
  url.searchParams.delete("historyOverlay");
  url.searchParams.set(
    overlay.settingsOverlay ? "settingsOverlay" : "historyOverlay",
    "true",
  );
  return `${url.pathname}${url.search}${url.hash}`;
}
