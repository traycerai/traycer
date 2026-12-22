import { useCallback, useState } from "react";
import { useMatch, useNavigate, useRouterState } from "@tanstack/react-router";
import { EpicsListPanel } from "@/components/epics/epics-list-panel";
import { KEYBOARD_FOCUS_OWNER_PROPS } from "@/hooks/ui/use-keyboard-focus-layout";
import {
  historyScopeToParams,
  parseHistoryScope,
  type HistoryScope,
} from "@/lib/history-scope";
import { parseHistorySearch } from "@/lib/history-search";
import { historyStamp, isStaleHistory } from "@/lib/history-search-admission";

/** Route-independent History body retained by the top-level surface host. */
export function HistorySurface() {
  const navigate = useNavigate({ from: "/epics/" });
  const stale = useRouterState({
    select: ({ location }) => isStaleHistory(location, undefined),
  });
  const route = useMatch({
    from: "/epics/",
    shouldThrow: false,
    select: (match) => ({
      routeSearch: parseHistorySearch(match.search),
      scope: parseHistoryScope(match.search),
      historyNowMs: match.loaderData?.historyNowMs ?? null,
    }),
    structuralSharing: true,
  });
  const [last, setLast] = useState(() => ({
    route: stale ? undefined : route,
    state: historyStamp(),
  }));

  const onScopeChange = useCallback(
    (scope: HistoryScope) => {
      void navigate({
        to: "/epics",
        replace: true,
        state: historyStamp(),
        search: (prev) => ({ ...prev, ...historyScopeToParams(scope) }),
      });
    },
    [navigate],
  );

  // Back can reach the mounted surface while the router is redirecting.
  if (stale) return null;
  if (route !== undefined && route !== last.route) {
    setLast({ route, state: historyStamp() });
  }

  const history =
    route ?? (isStaleHistory(last, undefined) ? null : last.route);
  const routeSearch = history?.routeSearch ?? parseHistorySearch({});

  const scope = history?.scope ?? "all";

  return (
    <div
      className="@container [--history-surface:var(--canvas)] flex min-h-0 flex-1 flex-col"
      data-testid="history-surface"
      {...KEYBOARD_FOCUS_OWNER_PROPS}
    >
      <EpicsListPanel
        scope={scope}
        onScopeChange={onScopeChange}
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
