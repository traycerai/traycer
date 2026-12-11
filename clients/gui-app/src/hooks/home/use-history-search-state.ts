import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "@tanstack/react-router";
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
import { useHistorySearchStore } from "@/stores/home/history-search-store";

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

function historySearchKey(state: HistorySearchState): string {
  return JSON.stringify(historySearchToParams(state));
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

  const pendingTimerRef = useRef<number | null>(null);
  const pendingQueryRef = useRef<string | null>(null);
  const latestDraftQueryRef = useRef<string | null>(null);
  const routeQueryRef = useRef(routeSearch.query);
  const routeKeyRef = useRef(routeKey);
  const nextWriteIdRef = useRef(0);
  const inFlightWritesRef = useRef<ReadonlyArray<InFlightSearchWrite>>([]);
  const pendingOwnNavigationsRef = useRef<ReadonlyArray<InFlightSearchWrite>>(
    [],
  );

  let activeDraft = draft;
  if (draft !== null && routeKey !== draft.baseRouteKey) {
    const matchIndex = draft.inFlightWrites.findIndex(
      (write) => write.key === routeKey,
    );
    if (matchIndex === -1) {
      // External navigation (Back/Forward or deep link) changed the route's
      // history search params, even if `query` stayed the same.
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

  const hasActiveDraft = activeDraft !== null;
  useLayoutEffect(() => {
    routeQueryRef.current = routeSearch.query;
    routeKeyRef.current = routeKey;
    if (!hasActiveDraft) {
      cancelPendingTimer();
      latestDraftQueryRef.current = null;
    }
  }, [cancelPendingTimer, hasActiveDraft, routeKey, routeSearch.query]);

  // `HistorySurface` stays mounted inside `TopLevelTabHost` keep-alive when the
  // user navigates away from `/epics`; drop any pending debounce immediately on
  // departure or on any external `/epics` navigation that changes history
  // search params (even when `query` is unchanged), so a queued timer can never
  // overwrite another route or an externally selected `/epics` filter URL.
  useEffect(() => {
    const unsubscribe = router.subscribe("onBeforeNavigate", (event) => {
      if (!isHistoryPath(event.toLocation.pathname)) {
        cancelPendingTimer();
        latestDraftQueryRef.current = null;
        inFlightWritesRef.current = [];
        pendingOwnNavigationsRef.current = [];
        setDraft(null);
        return;
      }

      const toKey = historySearchKey(
        parseHistorySearch(event.toLocation.search),
      );
      const ownIndex = pendingOwnNavigationsRef.current.findIndex(
        (write) => write.key === toKey,
      );
      if (ownIndex !== -1) {
        pendingOwnNavigationsRef.current = [
          ...pendingOwnNavigationsRef.current.slice(0, ownIndex),
          ...pendingOwnNavigationsRef.current.slice(ownIndex + 1),
        ];
        return;
      }

      if (
        toKey !== routeKeyRef.current &&
        !inFlightWritesRef.current.some((write) => write.key === toKey)
      ) {
        cancelPendingTimer();
        latestDraftQueryRef.current = null;
        setDraft(null);
      }
    });
    return () => {
      unsubscribe();
      cancelPendingTimer();
    };
  }, [cancelPendingTimer, router]);

  // The route owns the live truth; the ambient store owns the MEMORY. Mirror
  // every state the route reaches into the store, so the next bare entry to
  // any history surface (the phone's full-page route, the modal, the home
  // list) reopens where the user left off. Write-only `getState()` access:
  // subscribing would wake the route tree on ambient changes, which this hook
  // deliberately avoids. Spreading the full state makes the patch an
  // overwrite, so the store adopts the route's state verbatim rather than
  // merging into whatever it held before.
  useEffect(() => {
    useHistorySearchStore.getState().update({ ...routeSearch });
  }, [routeSearch]);

  const dispatchRouteSearch = useCallback(
    (trackedQuery: string | null, action: RouteSearchAction): void => {
      if (!isHistoryPath(router.latestLocation.pathname)) {
        return;
      }

      const currentSearch = parseHistorySearch(router.latestLocation.search);
      const expectedState =
        action.kind === "clear"
          ? DEFAULT_HISTORY_SEARCH
          : patchHistorySearch(currentSearch, action.patch);
      const expectedKey = historySearchKey(expectedState);
      const writeId = nextWriteIdRef.current + 1;
      nextWriteIdRef.current = writeId;
      const entry: InFlightSearchWrite = { id: writeId, key: expectedKey };
      const priorInFlight = inFlightWritesRef.current;

      inFlightWritesRef.current = [...priorInFlight, entry];
      pendingOwnNavigationsRef.current = [
        ...pendingOwnNavigationsRef.current,
        entry,
      ];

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

      void router
        .navigate({
          to: ".",
          replace: true,
          search: (prev) => {
            if (action.kind === "clear") {
              return clearHistorySearchParams(prev);
            }
            const next = patchHistorySearch(
              parseHistorySearch(prev),
              action.patch,
            );
            return {
              ...clearHistorySearchParams(prev),
              ...historySearchToParams(next),
            };
          },
        })
        .finally(() => {
          inFlightWritesRef.current = inFlightWritesRef.current.filter(
            (write) => write.id !== writeId,
          );
          pendingOwnNavigationsRef.current =
            pendingOwnNavigationsRef.current.filter(
              (write) => write.id !== writeId,
            );
          setDraft((prev) => {
            if (prev === null) return null;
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

  const flushPendingQuery = useCallback((): void => {
    pendingTimerRef.current = null;
    const nextQuery = pendingQueryRef.current;
    pendingQueryRef.current = null;
    if (nextQuery === null) return;
    dispatchRouteSearch(nextQuery, {
      kind: "patch",
      patch: { query: nextQuery },
    });
  }, [dispatchRouteSearch]);

  const update = useCallback(
    (patch: HistorySearchPatch): void => {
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
    [cancelPendingTimer, dispatchRouteSearch, flushPendingQuery],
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
