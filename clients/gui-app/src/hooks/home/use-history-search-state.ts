import { useTabsStore } from "@/stores/tabs/store";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { historyStamp, isStaleHistory } from "@/lib/history-search-admission";
import {
  DEFAULT_HISTORY_SEARCH,
  HISTORY_SEARCH_DEBOUNCE_MS,
  clearHistorySearchParams,
  historySearchToParams,
  isHistoryPath,
  parseHistorySearch,
  patchHistorySearch,
  type HistorySearchPatch,
  type HistorySearchState,
} from "@/lib/history-search";
import {
  appliedClearCount,
  captureAccountWriteLifetime,
  subscribeAccountPreferences,
  subscribeAccountPreferencesReset,
  subscribeAppliedClear,
  accountWriteLifetimeCurrent,
} from "@/lib/persist/preference-storage";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { useDefaultHostGateOpen } from "@/components/layout/use-default-host-gate-open";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

export interface HistorySearchController {
  readonly search: HistorySearchState;
  readonly update: (patch: HistorySearchPatch) => void;
  readonly clear: () => void;
}

interface InFlightSearchWrite {
  readonly id: number;
  readonly key: string;
}

interface DraftQueryState {
  readonly baseRouteKey: string;
  readonly value: string;
  readonly inFlightWrites: ReadonlyArray<InFlightSearchWrite>;
}

type RouteSearchAction =
  | { readonly kind: "patch"; readonly patch: HistorySearchPatch }
  | { readonly kind: "clear" };

function withRefFlag<T>(flagRef: { current: boolean }, fn: () => T): T {
  flagRef.current = true;
  try {
    return fn();
  } finally {
    flagRef.current = false;
  }
}

function historySearchKey(state: HistorySearchState): string {
  return JSON.stringify([historySearchToParams(state), state.sortExplicit]);
}

function isQueryOnlyPatch(
  patch: HistorySearchPatch,
): patch is { readonly query: string } {
  if (patch.query === undefined) return false;
  return Object.keys(patch).every((key) => key === "query");
}

function hasHistorySearchParams(search: Record<string, unknown>): boolean {
  const cleared = clearHistorySearchParams(search);
  for (const [key, value] of Object.entries(search)) {
    if (!(key in cleared) && value !== undefined) {
      return true;
    }
  }
  return false;
}

/**
 * Route-owned history search/filter/sort controller.
 *
 * `/epics` is the canonical, deep-linkable surface, so its search state stays in
 * that route's validated search params and updates replace the current history
 * entry in place (so typing, filtering, sorting, and clearing never accumulate
 * per-keystroke entries in navigation history). Query-only edits stay in local
 * state and flush to the URL after `HISTORY_SEARCH_DEBOUNCE_MS` so typing stays
 * synchronous (smooth caret/IME and instant local Fuse projection) without
 * firing per-keystroke router navigations, route-loader prefetches, mobile
 * transition snapshots, or `replaceState` churn. This hook deliberately does
 * not subscribe to `useHistorySearchStore`; ambient modal/home state must not
 * wake the route tree.
 */
export function useRouteHistorySearchState(
  routeSearch: HistorySearchState,
): HistorySearchController {
  const router = useRouter();
  const [draft, setDraft] = useState<DraftQueryState | null>(null);
  const routeKey = historySearchKey(routeSearch);

  const [ownerAtMount] = useState(captureAccountWriteLifetime);
  const [clearsAtMount] = useState(appliedClearCount);
  const queryOwner = useRef(ownerAtMount);
  const clearCountRef = useRef(clearsAtMount);
  const clearingPreClearRouteRef = useRef(false);
  const postClearRouteKeysRef = useRef<Set<string> | null>(null);
  const pendingTimerRef = useRef<number | null>(null);
  const pendingQueryRef = useRef<string | null>(null);
  const latestDraftQueryRef = useRef<string | null>(null);
  const routeQueryRef = useRef(routeSearch.query);
  const routeKeyRef = useRef(routeKey);
  const nextWriteIdRef = useRef(0);
  const inFlightWritesRef = useRef<ReadonlyArray<InFlightSearchWrite>>([]);
  const dispatchingOwnNavigationRef = useRef(false);

  let activeDraft = draft;
  if (draft !== null && routeKey !== draft.baseRouteKey) {
    const matchIndex = draft.inFlightWrites.findIndex(
      (write) => write.key === routeKey,
    );
    if (matchIndex === -1) {
      // External navigation (Back/Forward or deep link) changed the route's
      // history search state, even if `query` stayed the same.
      activeDraft = null;
      setDraft(null);
    } else {
      const remainingInFlight = draft.inFlightWrites.slice(matchIndex + 1);
      if (remainingInFlight.length === 0 && routeSearch.query === draft.value) {
        activeDraft = null;
        setDraft(null);
      } else {
        activeDraft = {
          baseRouteKey: routeKey,
          value: draft.value,
          inFlightWrites: remainingInFlight,
        };
        setDraft(activeDraft);
      }
    }
  }

  const cancelPendingTimer = useCallback((): void => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    pendingQueryRef.current = null;
  }, []);

  const discardDraft = useCallback(() => {
    cancelPendingTimer();
    latestDraftQueryRef.current = null;
    inFlightWritesRef.current = [];
    setDraft(null);
  }, [cancelPendingTimer]);

  const hasActiveDraft = activeDraft !== null;
  useLayoutEffect(() => {
    routeQueryRef.current = routeSearch.query;
    routeKeyRef.current = routeKey;
    if (!hasActiveDraft) {
      cancelPendingTimer();
      latestDraftQueryRef.current = null;
    }
  }, [cancelPendingTimer, hasActiveDraft, routeKey, routeSearch.query]);

  // Any navigation not dispatched by this hook — leaving `/epics` (where
  // `HistorySurface` stays mounted inside `TopLevelTabHost` keep-alive),
  // Back/Forward history traversal, or an external `/epics?...` deep link —
  // must cancel any pending debounce and drop the local draft immediately so a
  // queued timer can never overwrite another route or an externally selected
  // history entry, even if the destination shares the same canonical key.
  useEffect(() => {
    const unsubscribe = router.subscribe("onBeforeNavigate", (event) => {
      if (dispatchingOwnNavigationRef.current) {
        return;
      }
      clearingPreClearRouteRef.current = false;
      postClearRouteKeysRef.current = null;
      // A query typed but not yet written to the URL is still what the person
      // sees: when the navigation leaves History, keep it as the History
      // search memory, so the modal this page may be turning into (a widened
      // window) and the next History open show it. A navigation to another
      // History entry (a link, Back, Forward) brings its own search, and the
      // draft it replaces is dropped.
      const liveQuery = pendingQueryRef.current ?? latestDraftQueryRef.current;
      if (
        liveQuery !== null &&
        !isHistoryPath(event.toLocation.pathname) &&
        accountWriteLifetimeCurrent(queryOwner.current)
      )
        useHistorySearchStore.getState().update({ query: liveQuery });
      discardDraft();
    });
    return () => {
      unsubscribe();
      cancelPendingTimer();
    };
  }, [cancelPendingTimer, discardDraft, router]);

  // The route owns the live truth; the ambient store owns the MEMORY. Mirror
  // every state the route reaches into the store, so the next bare entry to
  // any history surface (the phone's full-page route, the modal, the home
  // list) reopens where the user left off. Write-only `getState()` access:
  // subscribing would wake the route tree on ambient changes, which this hook
  // deliberately avoids. Spreading the full state makes the patch an
  // overwrite, so the store adopts the route's state verbatim rather than
  // merging into whatever it held before.
  //
  // Not while the window shows History as a modal: the route then only
  // flashes on the way to the modal that replaces it, and its search is the
  // link's, which the modal already took (`prepareSystemPageModal`); a plain
  // link's empty search would wipe the memory the modal opens with. Read from
  // the gate and the viewport here, not from the flag the modal host
  // publishes, which a sibling mounted before it would not see yet.
  //
  // A History tab the person opened from the modal is no such flash: it is
  // History on the wide window, so its search is the memory, as the phone's
  // page's is.
  //
  // Nor once the person has left History: the page stays mounted with the
  // search it last had, and the memory may since hold what they typed on the
  // way out, which that older search must not overwrite.
  const gateOpen = useDefaultHostGateOpen();
  const isMobile = useIsMobileViewport();
  const historyHeldAsTab = useTabsStore(
    (state) => state.systemTabs.history?.openedAsTab === true,
  );
  const historyShowsAsModal = gateOpen && !isMobile && !historyHeldAsTab;
  const onHistoryRoute = useRouterState({
    select: (state) => isHistoryPath(state.location.pathname),
  });
  useEffect(() => {
    if (historyShowsAsModal || !onHistoryRoute) return;
    if (clearingPreClearRouteRef.current) {
      if (!postClearRouteKeysRef.current?.has(routeKey)) return;
      clearingPreClearRouteRef.current = false;
      postClearRouteKeysRef.current = null;
    }
    if (isStaleHistory(router.state.location, undefined)) return;
    useHistorySearchStore.getState().update({ ...routeSearch });
  }, [historyShowsAsModal, onHistoryRoute, routeKey, routeSearch, router]);

  const dispatchRouteSearch = useCallback(
    (trackedQuery: string | null, action: RouteSearchAction): void => {
      if (!isHistoryPath(router.latestLocation.pathname)) {
        return;
      }

      const baseOnDefault =
        action.kind === "clear" || clearingPreClearRouteRef.current;
      const currentSearch = baseOnDefault
        ? DEFAULT_HISTORY_SEARCH
        : parseHistorySearch(router.latestLocation.search);
      const expectedState =
        action.kind === "clear"
          ? DEFAULT_HISTORY_SEARCH
          : parseHistorySearch(
              historySearchToParams(
                patchHistorySearch(currentSearch, action.patch),
              ),
            );
      const expectedKey = historySearchKey(expectedState);
      if (clearingPreClearRouteRef.current) {
        const postClearKeys =
          postClearRouteKeysRef.current ?? new Set<string>();
        postClearKeys.add(expectedKey);
        postClearRouteKeysRef.current = postClearKeys;
      }
      const writeId = nextWriteIdRef.current + 1;
      nextWriteIdRef.current = writeId;
      const entry: InFlightSearchWrite = { id: writeId, key: expectedKey };
      const priorInFlight = inFlightWritesRef.current;

      inFlightWritesRef.current = [...priorInFlight, entry];

      if (trackedQuery !== null) {
        latestDraftQueryRef.current = trackedQuery;
        setDraft((prev) => ({
          baseRouteKey: prev?.baseRouteKey ?? routeKeyRef.current,
          value: trackedQuery,
          inFlightWrites: [...(prev?.inFlightWrites ?? priorInFlight), entry],
        }));
      } else {
        setDraft((prev) =>
          prev === null
            ? null
            : {
                ...prev,
                inFlightWrites: [...prev.inFlightWrites, entry],
              },
        );
      }

      const navigatePromise = withRefFlag(dispatchingOwnNavigationRef, () =>
        router.navigate({
          to: ".",
          replace: true,
          state: historyStamp(),
          search: (prev) => {
            if (action.kind === "clear") {
              return clearHistorySearchParams(prev);
            }
            const base = baseOnDefault
              ? DEFAULT_HISTORY_SEARCH
              : parseHistorySearch(prev);
            const next = patchHistorySearch(base, action.patch);
            return {
              ...clearHistorySearchParams(prev),
              ...historySearchToParams(next),
            };
          },
        }),
      );

      void navigatePromise.finally(() => {
        inFlightWritesRef.current = inFlightWritesRef.current.filter(
          (write) => write.id !== writeId,
        );
        if (
          clearingPreClearRouteRef.current &&
          inFlightWritesRef.current.length === 0 &&
          !hasHistorySearchParams(router.state.location.search)
        ) {
          clearingPreClearRouteRef.current = false;
          postClearRouteKeysRef.current = null;
        }
        setDraft((prev) => {
          if (
            prev === null ||
            !prev.inFlightWrites.some((write) => write.id === writeId)
          ) {
            return prev;
          }
          const remaining = prev.inFlightWrites.filter(
            (write) => write.id > writeId,
          );
          if (
            remaining.length === 0 &&
            pendingQueryRef.current === null &&
            parseHistorySearch(router.state.location.search).query ===
              prev.value &&
            routeQueryRef.current === prev.value
          ) {
            return null;
          }
          return prev;
        });
      });
    },
    [router],
  );

  const discardStaleDraft = useCallback(() => {
    const nextClearCount = appliedClearCount();
    const cleared = nextClearCount !== clearCountRef.current;
    if (!cleared && accountWriteLifetimeCurrent(queryOwner.current)) return;
    const previous = queryOwner.current;
    const next = captureAccountWriteLifetime();
    queryOwner.current = next;
    clearCountRef.current = nextClearCount;
    discardDraft();
    const switched =
      previous.accountId !== null && previous.accountId !== next.accountId;
    // An in-flight navigation or pre-Clear route may still hold the departing
    // search in the router's URL, which the next filter would inherit.
    const hasRouteParams =
      isHistoryPath(router.latestLocation.pathname) &&
      (hasHistorySearchParams(router.latestLocation.search) ||
        hasHistorySearchParams(router.state.location.search));
    if ((cleared || switched) && hasRouteParams) {
      if (cleared) {
        clearingPreClearRouteRef.current = true;
        postClearRouteKeysRef.current = new Set([
          historySearchKey(DEFAULT_HISTORY_SEARCH),
        ]);
      }
      dispatchRouteSearch(null, { kind: "clear" });
    }
  }, [discardDraft, dispatchRouteSearch, router]);

  useLayoutEffect(() => {
    const stop = subscribeAccountPreferences(discardStaleDraft);
    const stopReset = subscribeAccountPreferencesReset(discardStaleDraft);
    const stopClear = subscribeAppliedClear(discardStaleDraft);
    return () => {
      stop();
      stopReset();
      stopClear();
    };
  }, [discardStaleDraft]);

  const flushPendingQuery = useCallback((): void => {
    discardStaleDraft();
    pendingTimerRef.current = null;
    const nextQuery = pendingQueryRef.current;
    pendingQueryRef.current = null;
    if (nextQuery === null) return;
    dispatchRouteSearch(nextQuery, {
      kind: "patch",
      patch: { query: nextQuery },
    });
  }, [discardStaleDraft, dispatchRouteSearch]);

  const update = useCallback(
    (patch: HistorySearchPatch): void => {
      discardStaleDraft();
      if (isQueryOnlyPatch(patch)) {
        cancelPendingTimer();
        const nextQuery = patch.query;

        // Clearing the search box (Escape, X button, or deleting all text)
        // commits immediately so the URL and server query do not lag behind.
        if (nextQuery === "") {
          if (
            routeQueryRef.current === "" &&
            inFlightWritesRef.current.length === 0
          ) {
            latestDraftQueryRef.current = null;
            setDraft(null);
            return;
          }
          dispatchRouteSearch("", { kind: "patch", patch: { query: "" } });
          return;
        }

        if (
          nextQuery === routeQueryRef.current &&
          inFlightWritesRef.current.length === 0
        ) {
          latestDraftQueryRef.current = null;
          setDraft(null);
          return;
        }

        queryOwner.current = captureAccountWriteLifetime();
        pendingQueryRef.current = nextQuery;
        latestDraftQueryRef.current = nextQuery;
        setDraft((prev) => ({
          baseRouteKey: prev?.baseRouteKey ?? routeKeyRef.current,
          value: nextQuery,
          inFlightWrites: prev?.inFlightWrites ?? inFlightWritesRef.current,
        }));
        pendingTimerRef.current = window.setTimeout(
          flushPendingQuery,
          HISTORY_SEARCH_DEBOUNCE_MS,
        );
        return;
      }

      const bufferedQuery =
        pendingQueryRef.current ?? latestDraftQueryRef.current;
      cancelPendingTimer();
      const effectivePatch: HistorySearchPatch =
        patch.query === undefined && bufferedQuery !== null
          ? { ...patch, query: bufferedQuery }
          : patch;

      dispatchRouteSearch(effectivePatch.query ?? null, {
        kind: "patch",
        patch: effectivePatch,
      });
    },
    [
      cancelPendingTimer,
      discardStaleDraft,
      dispatchRouteSearch,
      flushPendingQuery,
    ],
  );

  const clear = useCallback((): void => {
    cancelPendingTimer();
    if (
      !hasHistorySearchParams(router.latestLocation.search) &&
      inFlightWritesRef.current.length === 0
    ) {
      latestDraftQueryRef.current = null;
      setDraft(null);
      return;
    }
    dispatchRouteSearch("", { kind: "clear" });
  }, [cancelPendingTimer, dispatchRouteSearch, router]);

  const draftValue = activeDraft?.value ?? null;
  const search = useMemo<HistorySearchState>(
    () =>
      draftValue === null
        ? routeSearch
        : patchHistorySearch(routeSearch, { query: draftValue }),
    [draftValue, routeSearch],
  );

  return { search, update, clear };
}

/**
 * Ambient history search/filter/sort controller.
 *
 * History modal and home-embedded lists are root-level siblings of the page
 * content. Routing their high-frequency search through the URL would update the
 * root route and re-render the shell behind the modal on every keystroke, so
 * those surfaces use the persisted ambient store instead.
 */
export function useAmbientHistorySearchState(): HistorySearchController {
  const search = useHistorySearchStore((state) => state.search);
  const update = useHistorySearchStore((state) => state.update);
  const clear = useHistorySearchStore((state) => state.clear);

  return { search, update, clear };
}
