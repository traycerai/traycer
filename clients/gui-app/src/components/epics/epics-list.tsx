import { useState } from "react";
import type { HistoryScope } from "@/lib/history-scope";
/**
 * `/epics` route screen - canonical surface for browsing every epic, plus
 * legacy phases that still need to open through the Epic view.
 *
 * Thin wrapper around `<EpicsListPanel variant="page" />` for routed History.
 */
import { EpicsListPanel } from "@/components/epics/epics-list-panel";
import type { HistorySearchState } from "@/lib/history-search";

export interface EpicsListProps {
  readonly routeSearch: HistorySearchState | null;
  readonly historyNowMs: number | null;
}

export function EpicsList(props: EpicsListProps) {
  const [scope, onScopeChange] = useState<HistoryScope>("all");
  return (
    <div
      className="@container flex min-h-0 flex-1 flex-col"
      data-testid="epics-list-screen"
    >
      <EpicsListPanel
        scope={scope}
        onScopeChange={onScopeChange}
        variant="page"
        className={undefined}
        onSelectEpic={null}
        onOpenItem={null}
        routeSearch={props.routeSearch}
        historyNowMs={props.historyNowMs}
        autoFocusSearch={false}
      />
    </div>
  );
}
