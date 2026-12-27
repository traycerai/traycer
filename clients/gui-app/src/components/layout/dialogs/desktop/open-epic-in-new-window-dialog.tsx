import { useCallback, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { TaskPickerTime } from "@/components/epics/task-picker-time";
import { taskActivityAt } from "@/lib/history-composition/task-activity";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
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
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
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
  const {
    hostId,
    tasks,
    query,
    firstPageError,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    initialLegRefused,
  } = useCloudEpicTasksQuery(undefined, { enabled: true });
  // A re-read of a list already answered shows nothing here, failed or not.
  const isFirstLoad =
    query.isLoading || (query.isFetching && query.data === undefined);
  const rows = buildOpenEpicRows(tasks);
  const refreshEpics = useCallback(async () => {
    await refetch();
  }, [refetch]);
  const refresh = useRefreshSpinner({
    onRefresh: refreshEpics,
    externalRefreshing: isFirstLoad,
    timeoutMs: OPEN_EPIC_REFRESH_TIMEOUT_MS,
  });

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ExternalLink className="size-4" />
            Open task in New Window
          </DialogTitle>
          <DialogDescription className="sr-only">
            Select a task to move or focus in a Traycer window.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <div className="flex justify-end">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Refresh tasks"
              disabled={refresh.refreshing || hostId === null}
              onClick={refresh.trigger}
            >
              <RefreshIcon refreshing={refresh.refreshing} />
            </Button>
          </div>
          <OpenEpicPickerBody
            state={openEpicPickerBodyState({
              rows,
              isLoading: isFirstLoad,
              isError: firstPageError !== null,
              isAvailable: props.flow.isAvailable,
              initialLegRefused,
              hasNextPage,
              isFetchingNextPage,
            })}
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
        </div>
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
  readonly lastActiveAt: number;
}

interface OpenEpicPickerBodyProps {
  readonly state: OpenEpicPickerBodyState;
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

function OpenEpicPickerBody(props: OpenEpicPickerBodyProps): ReactNode {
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
    return <p className="text-ui-sm text-muted-foreground">No tasks yet.</p>;
  }
  return (
    <div className="max-h-80 overflow-y-auto">
      <ul
        className="grid grid-cols-1 gap-1"
        data-testid="open-epic-new-window-rows"
      >
        {props.state.rows.map((row) => (
          <li key={row.epicId}>
            <button
              type="button"
              data-testid={`open-epic-new-window-row-${row.epicId}`}
              onClick={() => props.onSelect(row)}
              className="flex w-full min-w-0 items-center gap-3 rounded-md border border-border/70 bg-card p-3 text-left text-ui-sm transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="min-w-0 truncate font-medium text-foreground">
                {epicDisplayTitle({
                  title: row.title,
                  initialUserPrompt: row.initialUserPrompt,
                })}
              </span>
              <TaskPickerTime at={row.lastActiveAt} />
            </button>
          </li>
        ))}
      </ul>
      {props.state.pagination.hasNextPage ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.state.pagination.isFetchingNextPage}
          onClick={props.onLoadMore}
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
    </div>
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

function buildOpenEpicRows(
  tasks: ReadonlyArray<ListTaskLight>,
): readonly OpenEpicPickerRow[] {
  return tasks.flatMap((task) => {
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
        lastActiveAt: taskActivityAt(light.updatedAt, task.recentAt),
      },
    ];
  });
}
