import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { ExternalLink, Pin } from "lucide-react";
import { MatchedText } from "@/components/matched-text";
import { Button } from "@/components/ui/button";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { NoMatchState } from "@/components/ui/empty-state";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { listCloudTasksRequestForHistorySearch } from "@/lib/cloud-epic-tasks-query/query";
import {
  DEFAULT_HISTORY_SEARCH,
  HISTORY_SEARCH_DEBOUNCE_MS,
  patchHistorySearch,
} from "@/lib/history-search";
import type { HistoryListedTask } from "@/lib/history-composition/history-row-peer";
import { basenameOfPath } from "@/lib/path";
import {
  formatAbsoluteDateTime,
  formatRelativeTimestamp,
} from "@/lib/relative-time";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { epicDisplayTitle } from "@/lib/display-title";
import { useRefreshSpinner } from "@/hooks/use-refresh-spinner";
import { RefreshIcon } from "@/components/refresh-icon";
import type { OpenEpicInNewWindowDialogProps } from "./types";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

const OPEN_EPIC_REFRESH_TIMEOUT_MS = 10_000;

export function OpenEpicInNewWindowDialog(
  props: OpenEpicInNewWindowDialogProps,
): ReactNode {
  const [search, setSearch] = useState("");
  const query = useDebouncedValue(search.trim(), HISTORY_SEARCH_DEBOUNCE_MS);
  // History's own search, so a task further down than the first page is found.
  const request = useMemo(
    () =>
      query === ""
        ? undefined
        : listCloudTasksRequestForHistorySearch(
            patchHistorySearch(DEFAULT_HISTORY_SEARCH, { query }),
          ),
    [query],
  );
  const {
    hostId,
    tasks,
    query: tasksQuery,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    initialLegRefused,
  } = useCloudEpicTasksQuery(request, { enabled: true });
  const {
    data: queryData,
    isError,
    isFetching,
    isLoading,
    isPlaceholderData,
    refetch,
  } = tasksQuery;
  // A row can be picked only while it answers what is typed now: the text waits
  // out a debounce, and the last search's rows stand in while the next loads.
  const answersSearch = search.trim() === query && !isPlaceholderData;
  const openEpicIds = useEpicCanvasStore(
    useShallow((state) =>
      state.openTabOrder.flatMap((tabId) => {
        const tab = state.tabsById[tabId];
        return tab === undefined ? [] : [tab.epicId];
      }),
    ),
  );
  const rows = buildOpenEpicRows(tasks, openEpicIds);
  const refreshEpics = useCallback(async () => {
    await refetch();
  }, [refetch]);
  const refresh = useRefreshSpinner({
    onRefresh: refreshEpics,
    externalRefreshing: isFetching,
    timeoutMs: OPEN_EPIC_REFRESH_TIMEOUT_MS,
  });

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ExternalLink className="size-4" />
            Open task in new window
          </DialogTitle>
          <DialogDescription className="sr-only">
            Pick a task to move or focus in a Traycer window.
          </DialogDescription>
        </DialogHeader>
        <Command
          label="Search tasks"
          shouldFilter={false}
          variant="embedded"
          selection="flat"
        >
          <div className="mb-2 flex items-end gap-1">
            <div className="min-w-0 flex-1">
              <CommandInput
                value={search}
                onValueChange={setSearch}
                placeholder="Search tasks…"
                aria-label="Search tasks"
              />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Refresh tasks"
              disabled={refresh.refreshing || hostId === null}
              onClick={refresh.trigger}
              // The list would take the Enter for its highlighted task.
              onKeyDown={(event) => event.stopPropagation()}
            >
              <RefreshIcon refreshing={refresh.refreshing} />
            </Button>
          </div>
          <OpenEpicPickerBody
            state={openEpicPickerBodyState({
              rows,
              isLoading:
                !answersSearch ||
                isLoading ||
                (isFetching && queryData === undefined),
              isError: isError && answersSearch,
              isAvailable: props.flow.isAvailable,
              initialLegRefused,
              hasNextPage,
              isFetchingNextPage,
            })}
            query={query}
            onClearSearch={() => setSearch("")}
            onRetry={() => {
              if (hostId !== null) redialHostForRetry(hostId);
              refresh.trigger();
            }}
            onSelect={(row) => {
              const tabId = useEpicCanvasStore
                .getState()
                .resolveTargetTabForEpic(row.epicId, row.title);
              props.flow.requestOpenInNewWindow({
                epicId: row.epicId,
                tabId,
                title: row.title,
              });
              props.close();
            }}
            onLoadMore={fetchNextPage}
          />
        </Command>
        <DialogFooter showCloseButton />
      </DialogContent>
    </Dialog>
  );
}

interface OpenEpicPickerRow {
  readonly epicId: string;
  readonly title: string;
  // Raw user prompt; the render site derives the display-title fallback from it
  // via `epicDisplayTitle`.
  readonly initialUserPrompt: string;
  readonly updatedAt: number;
  readonly pinned: boolean;
  /** Its repositories, else its folders, by name; empty with neither. */
  readonly place: string;
  /** Open as a tab in this window already. */
  readonly open: boolean;
}

interface OpenEpicPickerBodyProps {
  readonly state: OpenEpicPickerBodyState;
  /** The search the rows answer; empty for every task. */
  readonly query: string;
  readonly onClearSearch: () => void;
  readonly onRetry: () => void;
  readonly onSelect: (row: OpenEpicPickerRow) => void;
  readonly onLoadMore: () => void;
}

type OpenEpicPickerBodyState =
  | { readonly kind: "unavailable" }
  | { readonly kind: "error" }
  | { readonly kind: "loading" }
  /**
   * The list's initial leg was REFUSED rather than answered: an `unverified`
   * session on a host whose negotiated `epic.listTasks` cannot serve the
   * local-first page. The query behind it is a permanently disabled empty
   * one - idle, not loading and not errored - so without this arm it read as
   * an authoritative "No Epics yet", and Retry only refetched the synthetic
   * empty page.
   */
  | { readonly kind: "refused" }
  | { readonly kind: "empty" }
  | {
      readonly kind: "ready";
      readonly rows: readonly OpenEpicPickerRow[];
      readonly pagination: OpenEpicPickerPagination;
    };

interface OpenEpicPickerPagination {
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
}

/** What a row says of its task under the title, which another may share. */
function rowDetail(
  row: OpenEpicPickerRow,
  rows: readonly OpenEpicPickerRow[],
): string {
  const shared = rows.some(
    (other) =>
      other.epicId !== row.epicId &&
      other.title === row.title &&
      other.place === row.place,
  );
  if (!shared) return row.place;
  const exact = formatAbsoluteDateTime(row.updatedAt);
  return row.place === "" ? exact : `${row.place} · ${exact}`;
}

function OpenEpicPickerBody(props: OpenEpicPickerBodyProps): ReactNode {
  const [now] = useState(Date.now);
  if (props.state.kind === "unavailable") {
    return (
      <p className="text-ui-sm text-muted-foreground">
        Desktop window controls are unavailable.
      </p>
    );
  }
  if (props.state.kind === "error") {
    return (
      <div className="grid gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-ui-sm">
        <p className="font-medium text-destructive">Couldn't load tasks.</p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.onRetry}
          >
            Retry
          </Button>
          <ReportIssueAction
            context={createReportIssueContext({
              title: "Couldn't load tasks",
              message: null,
              code: null,
              source: "Open task in new window",
            })}
            presentation="text"
            className={undefined}
          />
        </div>
      </div>
    );
  }
  if (props.state.kind === "loading") {
    return (
      <div
        className="flex items-center gap-2 text-ui-sm text-muted-foreground"
        aria-busy="true"
      >
        <AgentSpinningDots
          testId={undefined}
          variant="orbit"
          className={undefined}
          tone="muted"
        />
        Loading tasks…
      </div>
    );
  }
  if (props.state.kind === "refused") {
    return (
      <p
        className="text-ui-sm text-muted-foreground"
        data-testid="open-epic-new-window-refused"
      >
        Your sign-in couldn&apos;t be confirmed, so this host can&apos;t list
        your tasks until it reconnects.
      </p>
    );
  }
  if (props.state.kind === "empty") {
    return props.query === "" ? (
      <p className="text-ui-sm text-muted-foreground">No tasks yet</p>
    ) : (
      <NoMatchState
        things="tasks"
        query={props.query}
        note={null}
        onClear={props.onClearSearch}
        size="inline"
        testId={undefined}
      />
    );
  }
  const { rows } = props.state;
  return (
    <CommandList
      aria-label="Tasks"
      className="max-h-90 pt-1"
      data-testid="open-epic-new-window-rows"
    >
      {rows.map((row) => (
        <CommandItem
          key={row.epicId}
          value={row.epicId}
          data-testid={`open-epic-new-window-row-${row.epicId}`}
          onSelect={() => props.onSelect(row)}
        >
          {row.pinned ? <Pin aria-label="Pinned" className="size-3.5" /> : null}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">
              <MatchedText
                text={epicDisplayTitle({
                  title: row.title,
                  initialUserPrompt: row.initialUserPrompt,
                })}
                query={props.query}
                part={null}
              />
            </span>
            {rowDetail(row, rows) === "" ? null : (
              <span className="truncate text-ui-xs text-muted-foreground">
                {rowDetail(row, rows)}
              </span>
            )}
          </span>
          {row.open ? (
            <span className="shrink-0 text-ui-xs text-muted-foreground">
              Open in a tab ·
            </span>
          ) : null}
          <span className="shrink-0 text-ui-xs text-muted-foreground">
            {formatRelativeTimestamp(row.updatedAt, now)}
          </span>
        </CommandItem>
      ))}
      {props.state.pagination.hasNextPage ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.state.pagination.isFetchingNextPage}
          onClick={props.onLoadMore}
          onKeyDown={(event) => event.stopPropagation()}
          className="mt-2 w-full justify-center"
        >
          {props.state.pagination.isFetchingNextPage ? (
            <AgentSpinningDots
              variant="dots"
              className={undefined}
              testId={undefined}
              tone="muted"
            />
          ) : null}
          Show more
        </Button>
      ) : null}
    </CommandList>
  );
}

function openEpicPickerBodyState(input: {
  readonly rows: readonly OpenEpicPickerRow[];
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly isAvailable: boolean;
  readonly initialLegRefused: boolean;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
}): OpenEpicPickerBodyState {
  if (!input.isAvailable) return { kind: "unavailable" };
  if (input.isError) return { kind: "error" };
  if (input.isLoading) return { kind: "loading" };
  // Ahead of `empty`: the refusal PRODUCES the empty row set, and would
  // otherwise be indistinguishable from an account with no Epics.
  if (input.initialLegRefused) return { kind: "refused" };
  if (input.rows.length === 0) return { kind: "empty" };
  return {
    kind: "ready",
    rows: input.rows,
    pagination: {
      hasNextPage: input.hasNextPage,
      isFetchingNextPage: input.isFetchingNextPage,
    },
  };
}

/** Tells apart tasks that share a title. */
function taskPlace(task: HistoryListedTask): string {
  const repos =
    task.epic?.repos.flatMap((repo) => repo.repoIdentifier?.repo ?? []) ?? [];
  const folders =
    task.epic?.workspaces.map(({ workspacePath }) =>
      basenameOfPath(workspacePath),
    ) ?? [];
  return [...new Set(repos.length > 0 ? repos : folders)].join(", ");
}

function buildOpenEpicRows(
  tasks: ReadonlyArray<HistoryListedTask>,
  openEpicIds: readonly string[],
): readonly OpenEpicPickerRow[] {
  const rows = tasks.flatMap((task) => {
    const light = task.epic?.light;
    if (light === null || light === undefined) return [];
    return [
      {
        epicId: light.id,
        // Keep the RAW title. `row.title` feeds `resolveTargetTabForEpic` and
        // `requestOpenInNewWindow` (action/window data), so the "Untitled task"
        // fallback must be applied only at the render site below.
        title: light.title,
        initialUserPrompt: light.initialUserPrompt,
        updatedAt: light.updatedAt,
        pinned: task.pinned === true,
        place: taskPlace(task),
        open: openEpicIds.includes(light.id),
      },
    ];
  });
  // By the date each row shows, pins first: the server's own order can follow
  // a date the row does not.
  return rows.sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt,
  );
}
