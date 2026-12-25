import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { usePickerListRefresh } from "@/hooks/home/use-on-screen-list-refresh";
import { useOnScreen } from "@/hooks/ui/use-on-screen";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { listCloudTasksRequestForHistorySearch } from "@/lib/cloud-epic-tasks-query";
import { epicDisplayTitle } from "@/lib/display-title";
import { isEditableRole } from "@/lib/epic-permissions";
import type { HistoryListedTask } from "@/lib/history-composition/history-row-peer";
import {
  DEFAULT_HISTORY_SEARCH,
  HISTORY_SEARCH_DEBOUNCE_MS,
} from "@/lib/history-search";
import { relativeTimeInSentence, useSampledNow } from "@/lib/relative-time";

export interface PickedTask {
  readonly epicId: string;
  readonly title: string;
}

interface ListedTask extends PickedTask {
  readonly lastActiveAt: number;
}

/** Names one task the person can change, other than this one. */
export function DashboardTaskPicker(props: {
  readonly epicId: string;
  readonly picked: PickedTask | null;
  readonly disabled: boolean;
  readonly onPick: (task: PickedTask) => void;
}): ReactNode {
  const { picked } = props;
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.disabled}
          aria-label={
            picked === null ? "Choose a task" : `Task: ${picked.title}`
          }
          className="max-w-full min-w-0"
          data-testid="dashboard-copy-choose-task"
        >
          <span className="truncate">{picked?.title ?? "Choose"}</span>
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        layout="bare"
        align="end"
        aria-label="Choose a task"
        className="w-[min(90vw,20rem)]"
      >
        <TaskList
          epicId={props.epicId}
          pickedId={picked?.epicId ?? null}
          onPick={(task) => {
            setOpen(false);
            props.onPick(task);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function TaskList(props: {
  readonly epicId: string;
  readonly pickedId: string | null;
  readonly onPick: (task: PickedTask) => void;
}): ReactNode {
  const { epicId } = props;
  const [search, setSearch] = useState("");
  const wanted = useDebouncedValue(search.trim(), HISTORY_SEARCH_DEBOUNCE_MS);
  const request = useMemo(
    () =>
      listCloudTasksRequestForHistorySearch({
        ...DEFAULT_HISTORY_SEARCH,
        query: wanted,
      }),
    [wanted],
  );
  const list = useCloudEpicTasksQuery(request, { enabled: true });
  // This list is mounted only while the popover is open.
  const [opening] = useState(() => ({}));
  const showsTasks = useOnScreen();
  usePickerListRefresh({ opening, showsTasks, list });
  const rows = useMemo(
    () => list.tasks.flatMap((task) => copyTargetOf(task, epicId)),
    [epicId, list.tasks],
  );
  const loading =
    list.firstPagePending ||
    list.isCloudPagePending ||
    list.isFetchingNextPage ||
    search.trim() !== wanted;
  const failed = list.firstPageError !== null || list.initialLegRefused;
  const canShowMore = list.hasNextPage && !loading;
  return (
    <Command
      label="Search tasks"
      variant="embedded"
      selection="flat"
      shouldFilter={false}
    >
      <CommandInput
        value={search}
        onValueChange={setSearch}
        placeholder="Search tasks"
      />
      <CommandList label="Tasks">
        {rows.length === 0 && !canShowMore ? null : (
          <CommandGroup>
            {rows.map((task) => (
              <CommandItem
                key={task.epicId}
                value={task.epicId}
                data-checked={task.epicId === props.pickedId}
                onSelect={() => props.onPick(task)}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{task.title}</span>
                  <TaskLastActive at={task.lastActiveAt} />
                </span>
              </CommandItem>
            ))}
            {canShowMore ? (
              <CommandItem value="show-more" onSelect={list.fetchNextPage}>
                Show more
              </CommandItem>
            ) : null}
          </CommandGroup>
        )}
        <ListStatus
          loading={loading}
          retry={failed ? () => void list.refetch() : null}
          empty={rows.length === 0 && !list.hasNextPage}
        />
      </CommandList>
    </Command>
  );
}

/** Tells tasks of one title apart. Its own leaf, so the minute clock does not repaint the row. */
function TaskLastActive(props: { readonly at: number }): ReactNode {
  const now = useSampledNow();
  return (
    <span className="truncate text-ui-xs text-muted-foreground">
      Last active {relativeTimeInSentence(props.at, now)}
    </span>
  );
}

/** What stands under the rows: more on the way, a failed read, or none at all. */
function ListStatus(props: {
  readonly loading: boolean;
  readonly retry: (() => void) | null;
  readonly empty: boolean;
}): ReactNode {
  if (props.loading)
    return (
      <p role="status" aria-label="Loading" className="px-3 py-2">
        <AgentSpinningDots
          variant="dots"
          className={undefined}
          testId={undefined}
          tone="muted"
        />
      </p>
    );
  if (props.retry !== null)
    return (
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-ui-sm text-muted-foreground">
        <p role="alert">Couldn't load tasks.</p>
        <Button type="button" variant="outline" size="sm" onClick={props.retry}>
          Retry
        </Button>
      </div>
    );
  if (!props.empty) return null;
  return (
    <p role="status" className="px-3 py-2 text-ui-sm text-muted-foreground">
      No other tasks you can change
    </p>
  );
}

/** A task whose dashboard the person may replace; one kept on a computer has none. */
function copyTargetOf(
  task: HistoryListedTask,
  sourceEpicId: string,
): readonly ListedTask[] {
  const light = task.epic?.light ?? null;
  if (light === null || light.id === sourceEpicId) return [];
  if (task.home === "local") return [];
  const role = grantedRole(task.epic?.permission?.role ?? null);
  if (!isEditableRole(role)) return [];
  return [
    {
      epicId: light.id,
      title: epicDisplayTitle(light),
      lastActiveAt: Math.max(light.updatedAt, task.recentAt ?? light.updatedAt),
    },
  ];
}
