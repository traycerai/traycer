import { useState, useSyncExternalStore } from "react";
import { useMatch, useRouterState } from "@tanstack/react-router";
import { EpicsListPanel } from "@/components/epics/epics-list-panel";
import { KEYBOARD_FOCUS_OWNER_PROPS } from "@/hooks/ui/use-keyboard-focus-layout";
import { parseHistorySearch } from "@/lib/history-search";
import { historyStamp, isStaleHistory } from "@/lib/history-search-admission";
import {
  boundAccountPreferences,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";

/** Route-independent History body retained by the top-level surface host. */
export function HistorySurface() {
  // A retained list can outlive its account without a route change.
  const owner = useSyncExternalStore(
    subscribeAccountPreferences,
    () => boundAccountPreferences()?.accountId ?? null,
  );
  const stale = useRouterState({
    select: ({ location }) => isStaleHistory(location, owner),
  });
  const route = useMatch({
    from: "/epics/",
    shouldThrow: false,
    select: (match) => ({
      routeSearch: parseHistorySearch(match.search),
      historyNowMs: match.loaderData?.historyNowMs ?? null,
    }),
    structuralSharing: true,
  });
  const [last, setLast] = useState(() => ({
    route: stale ? undefined : route,
    state: historyStamp(),
  }));

  // Back can reach the mounted surface while the router is redirecting.
  if (stale) return null;
  if (route !== undefined && route !== last.route) {
    setLast({ route, state: historyStamp() });
  }

  const history = route ?? (isStaleHistory(last, owner) ? null : last.route);
  const routeSearch = history?.routeSearch ?? parseHistorySearch({});

  return (
    <div
      className="[--history-surface:var(--canvas)] flex min-h-0 flex-1 flex-col"
      data-testid="history-surface"
      {...KEYBOARD_FOCUS_OWNER_PROPS}
    >
      <EpicsListPanel
        variant="page"
        className={undefined}
        onSelectEpic={null}
        onOpenItem={null}
        routeSearch={routeSearch}
        historyNowMs={history?.historyNowMs ?? null}
        autoFocusSearch={false}
      />
    </div>
  );
}
