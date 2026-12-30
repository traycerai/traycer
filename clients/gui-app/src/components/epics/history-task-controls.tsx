import { OrganizationHistoryOverflow } from "@/components/organization/organization-history-controls";
import { useCallback, type ReactNode } from "react";
import { ListChecks } from "lucide-react";
import { RefreshIcon } from "@/components/refresh-icon";
import { Button } from "@/components/ui/button";
import { EpicsSortMenu } from "@/components/epics/epics-sort-menu";
import { EpicsFilterPopover } from "@/components/epics/epics-filter-popover";
import {
  HistorySelectionBar,
  type HistorySelectionBarProps,
} from "@/components/epics/history-selection-bar";
import type {
  HistorySortOption,
  HistoryWorkspaceRef,
} from "@/components/home/data/home-page.data";
import type { HistoryFacets } from "@/hooks/home/use-history-query";
import type {
  HistorySearchPatch,
  HistorySearchState,
} from "@/lib/history-search";
import { useRefreshSpinner } from "@/hooks/use-refresh-spinner";

const HISTORY_REFRESH_TIMEOUT_MS = 10_000;

interface PanelFilterControls {
  readonly visible?: boolean;
  readonly onVisibilityChange?: (visible: boolean) => void;
  readonly active: boolean;
  readonly onClear: () => void;
}

export type PanelSelectionControls =
  | {
      readonly kind: "idle";
      readonly canSelect: boolean;
      readonly onStart: () => void;
    }
  | ({ readonly kind: "active" } & HistorySelectionBarProps);

interface PanelRefreshControls {
  readonly isFetching: boolean;
  readonly hostId: string | null;
  readonly onRefetch: () => void | Promise<unknown>;
}

export interface HistoryTaskControlsProps {
  readonly filters: PanelFilterControls;
  /** False for the read-only `variant="picker"` embed: hides the entry point
   * into bulk select/sweep/delete rather than merely disabling it. */
  readonly showSelection: boolean;
  readonly selection: PanelSelectionControls;
  readonly sort: HistorySortOption;
  readonly onSortChange: (next: HistorySortOption) => void;
  readonly createdSortAvailable: boolean;
  readonly availableRepos: ReadonlyArray<string>;
  readonly availableWorkspaces: ReadonlyArray<HistoryWorkspaceRef>;
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
  readonly facets: HistoryFacets | undefined;
  readonly refresh: PanelRefreshControls;
}

export function HistoryTaskControls(
  props: HistoryTaskControlsProps,
): ReactNode {
  const { isFetching, hostId, onRefetch } = props.refresh;
  const refreshTasks = useCallback(async () => {
    await onRefetch();
  }, [onRefetch]);
  const refresh = useRefreshSpinner({
    onRefresh: refreshTasks,
    externalRefreshing: isFetching,
    timeoutMs: HISTORY_REFRESH_TIMEOUT_MS,
  });

  return (
    <div className="flex min-w-0 grow flex-wrap items-center justify-end gap-1">
      {props.selection.kind === "active" ? (
        <HistorySelectionBar {...props.selection} />
      ) : (
        // Paired sub-groups so a wrap breaks between pairs instead of
        // orphaning a lone icon on its own line. Intra- and inter-group
        // gaps are both gap-1, so the one-line rendering is unchanged.
        <>
          <div className="flex shrink-0 items-center gap-1">
            {props.showSelection ? <OrganizationHistoryOverflow /> : null}
            <EpicsSortMenu
              value={props.sort}
              onChange={props.onSortChange}
              createdSortAvailable={props.createdSortAvailable}
              relevanceAvailable
              compact={false}
              viewItems={null}
            />
            <EpicsFilterPopover
              onOpenChange={props.filters.onVisibilityChange}
              availableRepos={props.availableRepos}
              availableWorkspaces={props.availableWorkspaces}
              search={props.search}
              onSearchChange={props.onSearchChange}
              facets={props.facets}
            />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {props.showSelection ? (
              <Button
                type="button"
                variant="muted"
                size="sm"
                aria-label="Select history items"
                disabled={!props.selection.canSelect}
                className="overflow-visible"
                onClick={props.selection.onStart}
              >
                <ListChecks className="size-4" />
                Select
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Refresh tasks"
              data-testid="epics-list-refresh"
              disabled={refresh.refreshing || hostId === null}
              onClick={refresh.trigger}
            >
              <RefreshIcon refreshing={refresh.refreshing} />
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
