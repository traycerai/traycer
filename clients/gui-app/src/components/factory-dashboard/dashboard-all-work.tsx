import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ArrowLeft, ChevronDown, X } from "lucide-react";
import {
  FACTORY_WORK_LABEL_FILTER_MAX,
  WORK_ITEM_SEARCH_MAX,
  type FactoryWorkItemState,
  type HostWorkItemsListResponseV20,
} from "@traycer/protocol/host/factory-dashboard";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { DashboardAgentLabel } from "@/components/factory-dashboard/dashboard-agent-name";
import { DashboardAllWorkRows } from "@/components/factory-dashboard/dashboard-all-work-rows";
import { DashboardListLoading } from "@/components/factory-dashboard/dashboard-list-loading";
import {
  useDashboardTabScope,
  type DashboardWorkRequest,
} from "@/components/factory-dashboard/dashboard-tab-scope";
import { useWorkAgentsQuery } from "@/hooks/factory-dashboard/use-work-agents-query";
import { useWorkItemsCounted } from "@/hooks/factory-dashboard/use-work-items-list-query";
import {
  useWorkListQuery,
  type WorkListFilter,
  type WorkListQuery,
} from "@/hooks/factory-dashboard/use-work-list-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { retryDashboardRead } from "@/lib/factory-dashboard/dashboard-retry";
import {
  groupLabel,
  mergeWorkLabels,
  workLabelDisplay,
  workLabelKey,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import { formatCount } from "@/lib/factory-dashboard/factory-metric-value";
import { workStateCount } from "@/lib/factory-dashboard/factory-work-items";

const SEARCH_PAUSE_MS = 250;
const MUTED_TEXT = "text-ui-sm text-muted-foreground";

/**
 * All of the task's work in place of the tab's charts, with the way back to
 * them. A computer that cannot count by state is asked for the plain list, and
 * offers no filter it could not answer.
 */
export function DashboardAllWork(props: {
  readonly request: DashboardWorkRequest;
  readonly scroller: RefObject<HTMLDivElement | null>;
  /** The tab it goes back to, by its title. */
  readonly backTo: string;
  readonly onBack: () => void;
}): ReactNode {
  const { request, scroller } = props;
  const { client, epicId, hostId, open, range, labelFilter } =
    useDashboardTabScope();
  const counted = useWorkItemsCounted(hostId);
  const [share, setShare] = useState({
    kinds: request.kinds,
    labels: request.labels,
  });
  const [state, setState] = useState(request.state);
  const [producerAgentId, setProducerAgentId] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const words = useDebouncedValue(typed.trim(), SEARCH_PAUSE_MS);
  const filter: WorkListFilter = {
    state,
    producerAgentId,
    search: words.length === 0 ? null : words,
  };
  const labels = mergeWorkLabels(share.labels, labelFilter);
  const tooManyLabels =
    labels !== null && labels.length > FACTORY_WORK_LABEL_FILTER_MAX;
  const query = useWorkListQuery({
    client,
    hostId,
    epicId,
    windowDays: range.windowDays,
    kinds: share.kinds,
    labels,
    filter,
    enabled: open && !tooManyLabels,
  });
  const back = useRef<HTMLButtonElement>(null);
  // What was pressed went with the charts.
  useEffect(() => {
    back.current?.focus();
  }, []);
  return (
    <section
      aria-label="All work"
      className="flex flex-col gap-4"
      data-testid="dashboard-all-work"
    >
      <div className="flex min-h-7 items-center gap-2">
        <Button
          ref={back}
          type="button"
          variant="ghost"
          size="icon-sm"
          className="-ml-1.5"
          aria-label={`Back to ${props.backTo}`}
          data-testid="dashboard-all-work-back"
          data-usage-export-exclude=""
          onClick={props.onBack}
        >
          <ArrowLeft aria-hidden />
        </Button>
        <h3 className="text-ui-sm font-medium">
          {counted ? "All work" : (request.title ?? "All work")}
        </h3>
      </div>
      {counted ? (
        <div className="flex flex-wrap items-center gap-2">
          <StateFilter
            state={state}
            onChange={setState}
            counts={query.data?.counts ?? null}
            failed={query.isError}
          />
          <SharePills share={share} onChange={setShare} />
          <div
            className="flex min-w-0 grow items-center justify-end gap-2"
            data-usage-export-exclude=""
          >
            <AgentFilter
              agentId={producerAgentId}
              onChange={setProducerAgentId}
            />
            <Input
              type="search"
              className="w-40"
              value={typed}
              maxLength={WORK_ITEM_SEARCH_MAX}
              placeholder="Search work"
              aria-label="Search work"
              data-testid="dashboard-all-work-search"
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
        </div>
      ) : null}
      {tooManyLabels ? (
        <p className={MUTED_TEXT}>
          Too many label filters for this list. Remove one to see it.
        </p>
      ) : (
        <AllWorkState
          query={query}
          empty={emptyCopy(filter, labels !== null || share.kinds !== null)}
          anyDate={state === "open_defect"}
          scroller={scroller}
        />
      )}
    </section>
  );
}

function emptyCopy(filter: WorkListFilter, narrowed: boolean): string {
  if (filter.search !== null || filter.producerAgentId !== null || narrowed) {
    return "No work matches these filters.";
  }
  switch (filter.state) {
    case null:
      return "No work in this period.";
    case "revised":
      return "Nothing delivered in this period was revised.";
    case "open_defect":
      return "No open defects.";
    case "fixed_defect":
      return "No fixed defects in this period.";
  }
}

function AllWorkState(props: {
  readonly query: WorkListQuery;
  readonly empty: string;
  readonly anyDate: boolean;
  readonly scroller: RefObject<HTMLDivElement | null>;
}): ReactNode {
  const { query } = props;
  const { hostId } = useDashboardTabScope();
  const { data } = query;
  if (data === undefined) {
    return query.error === null ? (
      <DashboardListLoading lines="two" />
    ) : (
      <ListFailed
        text="The list did not load"
        onRetry={() => retryDashboardRead(hostId, query.refetch)}
      />
    );
  }
  if (data.items.length === 0)
    return <p className={MUTED_TEXT}>{props.empty}</p>;
  const canReadOn =
    query.hasNextPage && !query.isFetching && !query.isFetchNextPageError;
  return (
    <div className="flex flex-col gap-2">
      {props.anyDate ? (
        <p className="text-ui-xs text-muted-foreground">
          Every open defect, whatever its date.
        </p>
      ) : null}
      <DashboardAllWorkRows
        items={data.items}
        scroller={props.scroller}
        onNearEnd={canReadOn ? () => void query.fetchNextPage() : null}
      />
      {query.isFetchingNextPage ? <DashboardListLoading lines="two" /> : null}
      {query.isFetchNextPageError ? (
        <ListFailed
          text="The rest of the list did not load"
          onRetry={() => retryDashboardRead(hostId, query.fetchNextPage)}
        />
      ) : null}
    </div>
  );
}

function ListFailed(props: {
  readonly text: string;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 py-2"
      data-testid="dashboard-all-work-failed"
    >
      <p className="text-ui-sm">{props.text}</p>
      <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
        Try again
      </Button>
    </div>
  );
}

const STATE_FILTERS: ReadonlyArray<{
  readonly state: FactoryWorkItemState | null;
  readonly label: string;
}> = [
  { state: null, label: "All" },
  { state: "revised", label: "Revised" },
  { state: "open_defect", label: "Open defects" },
  { state: "fixed_defect", label: "Fixed defects" },
];

/**
 * The states with their counts. A new filter's counts are on their way with
 * its rows; until then the last ones stand, so the chips hold their places.
 */
function StateFilter(props: {
  readonly state: FactoryWorkItemState | null;
  readonly onChange: (state: FactoryWorkItemState | null) => void;
  readonly counts: HostWorkItemsListResponseV20["counts"];
  readonly failed: boolean;
}): ReactNode {
  const { counts, failed } = props;
  const [last, setLast] = useState(counts);
  if (counts !== null && counts !== last) setLast(counts);
  const known = failed ? counts : (counts ?? last);
  return (
    <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
      {STATE_FILTERS.map(({ state, label }) => {
        const count = workStateCount(known, state);
        return (
          <Button
            key={label}
            type="button"
            variant="outline"
            size="pill"
            aria-pressed={state === props.state}
            data-testid={`dashboard-all-work-${state ?? "all"}`}
            onClick={() => props.onChange(state)}
          >
            {count === null ? label : `${label} ${formatCount(count)}`}
          </Button>
        );
      })}
    </div>
  );
}

type WorkShare = Pick<DashboardWorkRequest, "kinds" | "labels">;

/** The share of the work a chart showed, each part of it removable. */
function SharePills(props: {
  readonly share: WorkShare;
  readonly onChange: (share: WorkShare) => void;
}): ReactNode {
  const { share, onChange } = props;
  const labels = share.labels ?? [];
  return (
    <>
      {share.kinds === null ? null : (
        <SharePill
          text={share.kinds.map((kind) => groupLabel("kind", kind)).join(", ")}
          onRemove={() => onChange({ ...share, kinds: null })}
        />
      )}
      {labels.map((label) => (
        <SharePill
          key={workLabelKey(label)}
          text={workLabelDisplay(label)}
          onRemove={() => {
            const rest = labels.filter((entry) => entry !== label);
            onChange({ ...share, labels: rest.length === 0 ? null : rest });
          }}
        />
      ))}
    </>
  );
}

function SharePill(props: {
  readonly text: string;
  readonly onRemove: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="secondary"
      size="pill"
      aria-label={`Remove filter ${props.text}`}
      data-testid="dashboard-all-work-share"
      onClick={props.onRemove}
    >
      {props.text}
      <X data-icon="inline-end" data-usage-export-exclude="" aria-hidden />
    </Button>
  );
}

const ALL_AGENTS = "";

const AGENT_FALLBACK = { bot: "Bot", thread: "Thread" } as const;

/**
 * One bot or thread, its workers' items counted in; none to pick, no menu. A
 * picked agent stays named, so it can be cleared, while the period has none
 * of its work or the read is on its way or failed.
 */
function AgentFilter(props: {
  readonly agentId: string | null;
  readonly onChange: (agentId: string | null) => void;
}): ReactNode {
  const { agentId } = props;
  const { client, epicId, hostId, open, range } = useDashboardTabScope();
  const supported = useHostSupportsMethod(hostId, "host.work.agents");
  const { data } = useWorkAgentsQuery({
    client,
    epicId,
    range,
    enabled: open && supported,
  });
  const agents = (data?.rows ?? []).filter(
    (row) =>
      row.delivered > 0 || row.openDefects > 0 || row.agentId === agentId,
  );
  if (agents.length === 0 && agentId === null) return null;
  const picked = agents.find((row) => row.agentId === agentId);
  const pickedFallback =
    picked === undefined ? "Agent" : AGENT_FALLBACK[picked.kind];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-w-0 shrink"
          data-testid="dashboard-all-work-agent"
        >
          <span className="truncate">
            {agentId === null ? (
              "All agents"
            ) : (
              <DashboardAgentLabel
                epicId={epicId}
                agentId={agentId}
                fallback={pickedFallback}
              />
            )}
          </span>
          <ChevronDown data-icon="inline-end" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-48">
        <DropdownMenuRadioGroup
          value={agentId ?? ALL_AGENTS}
          onValueChange={(value) =>
            props.onChange(value === ALL_AGENTS ? null : value)
          }
        >
          <DropdownMenuRadioItem value={ALL_AGENTS}>
            All agents
          </DropdownMenuRadioItem>
          {agents.map((row) => (
            <DropdownMenuRadioItem key={row.agentId} value={row.agentId}>
              <DashboardAgentLabel
                epicId={epicId}
                agentId={row.agentId}
                fallback={AGENT_FALLBACK[row.kind]}
              />
            </DropdownMenuRadioItem>
          ))}
          {agentId !== null && picked === undefined ? (
            <DropdownMenuRadioItem value={agentId}>
              <DashboardAgentLabel
                epicId={epicId}
                agentId={agentId}
                fallback={pickedFallback}
              />
            </DropdownMenuRadioItem>
          ) : null}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
