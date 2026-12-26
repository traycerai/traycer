import type { ReactNode } from "react";
import { ListChecks, MoreHorizontal, Tag } from "lucide-react";
import type { HistorySortOption } from "@/components/home/data/home-page.data";
import { EpicsSortMenu } from "@/components/epics/epics-sort-menu";
import { RefreshIcon } from "@/components/refresh-icon";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useOrganization } from "@/hooks/organization/organization-context";
import { useRefreshSpinner } from "@/hooks/use-refresh-spinner";

const HISTORY_REFRESH_TIMEOUT_MS = 10_000;

/** The search box with Sort and the ⋯ menu at its right. */
export function HistoryToolbar(props: {
  readonly searchInput: ReactNode;
  readonly searching: boolean;
  readonly sort: HistorySortOption;
  readonly onSortChange: (next: HistorySortOption) => void;
  readonly createdSortAvailable: boolean;
  readonly more: HistoryMoreMenuProps;
}): ReactNode {
  const { searching, sort } = props;
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {props.searchInput}
      <EpicsSortMenu
        // Relevance means nothing without a search, and orders as Most recent.
        value={sort === "relevance" && !searching ? "recent" : sort}
        onChange={props.onSortChange}
        createdSortAvailable={props.createdSortAvailable}
        relevanceAvailable={searching}
        compact={false}
        viewItems={null}
      />
      <HistoryMoreMenu {...props.more} />
    </div>
  );
}

export interface HistoryMoreMenuProps {
  /** null while tasks are being selected. */
  readonly onSelectTasks: (() => void) | null;
  readonly canSelect: boolean;
  readonly onRefresh: () => Promise<void>;
  readonly canRefresh: boolean;
  readonly isFetching: boolean;
}

function HistoryMoreMenu(props: HistoryMoreMenuProps): ReactNode {
  const organization = useOrganization();
  const refresh = useRefreshSpinner({
    onRefresh: props.onRefresh,
    externalRefreshing: props.isFetching,
    timeoutMs: HISTORY_REFRESH_TIMEOUT_MS,
  });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label="More">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        {props.onSelectTasks === null ? null : (
          <DropdownMenuItem
            disabled={!props.canSelect}
            onSelect={props.onSelectTasks}
          >
            <ListChecks />
            Select tasks
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          disabled={!props.canRefresh}
          aria-busy={refresh.refreshing}
          data-testid="epics-list-refresh"
          onSelect={(event) => {
            // The menu stays open, so the spinner is seen where it was asked for.
            event.preventDefault();
            refresh.trigger();
          }}
        >
          <RefreshIcon refreshing={refresh.refreshing} />
          Refresh
        </DropdownMenuItem>
        {organization?.supported === true ? (
          <DropdownMenuItem
            onSelect={() => organization.openDialog({ kind: "manage-labels" })}
          >
            <Tag />
            Manage labels
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
