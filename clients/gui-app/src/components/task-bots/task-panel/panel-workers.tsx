import "./worker-touch-targets.css";
import { useWorkerIndex } from "./use-worker-index";
import { WorkerRowBody } from "../bots-depth/bots-depth-worker-row";
import { displayTitle } from "@/lib/display-title";
import {
  readChatPowers,
  useChatRowPowers,
} from "@/lib/bots-in-tasks/use-chat-powers";
import {
  memo,
  createContext,
  use,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import { PanelNeedsYouDot } from "./task-panel-parts";
import { ChevronRight } from "lucide-react";
import {
  FailedIcon,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { PIP_FILL } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useChatsDrawnAhead } from "@/providers/open-chat-rows-context";
import { cn } from "@/lib/utils";
import {
  useOpenWorkerTile,
  type OpenWorkerTile,
} from "../bots-depth/use-open-worker-tile";
import { workerStateOf } from "../bots-depth/bots-depth-model";
import {
  sameChatIdentity,
  taskChatIdentity,
  tileChatIdentity,
} from "../chat-authority";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import {
  useOpenTaskChatRows,
  useOpenTaskCensus,
  useTaskChatFailures,
  useTaskNeedsYou,
  useActivePanelTile,
} from "./use-task-bots";
import {
  orderWorkers,
  workerSummary,
  type PanelWorker,
  type WorkerSummary,
  type WorkerIndex,
  type WorkerOrder,
  type WorkerCounts,
} from "./worker-index";
import {
  heldWorkers,
  type WorkerFold,
  type WorkerProjection,
} from "./worker-outline";
import {
  WORKER_STEP,
  type WorkerPage,
  releaseWorkerExtras,
  setWorkerPage,
  useWorkerPages,
} from "@/stores/task-bots/worker-pages";
import {
  PanelScrollContext,
  PanelWorkersContext,
  type WorkerBlock,
} from "./panel-worker-context";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { PanelTileSource } from "@/stores/task-bots/panel-front-tile";
import type { TaskChatRow } from "./task-bots-model";
import type { EpicAgentActivity } from "@/lib/agent-activity";

interface Status {
  readonly needs: ReadonlyMap<string, NeedsYouReason>;
  readonly activity: EpicAgentActivity;
  readonly failures: ReadonlyMap<string, boolean>;
  readonly counts: ReadonlyMap<string, WorkerCounts>;
}
interface WorkerActions {
  readonly status: StoreApi<Status>;
  readonly ready: boolean;
  readonly tabId: string;
  readonly source: PanelTileSource;
  readonly open: OpenWorkerTile;
}
const Actions = createContext<WorkerActions | null>(null);
function useOrder(
  index: WorkerIndex,
  failures: ReadonlyMap<string, boolean>,
  needs: ReadonlyMap<string, unknown>,
) {
  const [last, setLast] = useState<{
    index: WorkerIndex;
    failures: ReadonlyMap<string, boolean>;
    needs: ReadonlyMap<string, unknown>;
    order: WorkerOrder;
  } | null>(null);
  if (
    last?.index === index &&
    last.failures === failures &&
    last.needs === needs
  )
    return last.order;
  const order = orderWorkers(index, failures, needs, last?.order ?? null);
  setLast({ index, failures, needs, order });
  return order;
}

type BlockInput = Omit<WorkerProjection, "pages">;

function changedBots(input: BlockInput, before: BlockInput | undefined) {
  const dirty = new Set<string>();
  if (!before) return dirty;
  if (before.order !== input.order) {
    for (const id of new Set([
      ...input.order.priority.keys(),
      ...before.order.priority.keys(),
    ])) {
      if (input.order.priority.get(id) === before.order.priority.get(id))
        continue;
      const worker =
        input.index.workers.get(id) ?? before.index.workers.get(id);
      if (worker) dirty.add(worker.bot.id);
    }
  }
  // A new index recreates the path even when only another bot changed.
  if (before.held !== input.held) {
    for (const [id, held] of input.held)
      if (before.held.get(id)?.chat.id !== held.chat.id) dirty.add(held.bot.id);
    for (const [id, held] of before.held)
      if (input.held.get(id)?.chat.id !== held.chat.id) dirty.add(held.bot.id);
  }
  return dirty;
}

function sameBlock(
  before: readonly TaskChatRow[] | undefined,
  rows: readonly TaskChatRow[],
) {
  return (
    before === rows ||
    (before?.length === rows.length &&
      rows.every((row, i) => row === before[i]))
  );
}

function useBlocks(input: BlockInput, tabId: string) {
  const { byBot } = useWorkerPages(tabId);
  const [cache, setCache] = useState<{
    input: BlockInput;
    pages: typeof byBot;
    blocks: Map<string, WorkerBlock>;
  } | null>(null);
  if (cache?.input === input && cache.pages === byBot) return cache.blocks;
  const blocks = new Map<string, WorkerBlock>();
  const dirty = changedBots(input, cache?.input);
  for (const [botId, rows] of input.index.blocks) {
    const previous = cache?.blocks.get(botId);
    const before = previous?.index.blocks.get(botId);
    const same = sameBlock(before, rows);
    const reusable =
      previous &&
      same &&
      !dirty.has(botId) &&
      previous.showArchived === input.showArchived &&
      byBot.get(botId) === cache?.pages.get(botId);
    blocks.set(botId, {
      ...input,
      pages: byBot.get(botId) ?? new Map(),
      key: reusable ? previous.key : {},
    });
  }
  setCache({ input, pages: byBot, blocks });
  return blocks;
}

export function PanelWorkerProvider(props: {
  epicId: string;
  tabId: string;
  sessionHostId: string;
  showArchived: boolean;
  children: ReactNode;
}) {
  const { epicId, tabId, sessionHostId, showArchived } = props;
  const chats = useOpenTaskChatRows();
  const census = useOpenTaskCensus();
  const index = useWorkerIndex(chats, census, true);
  const failures = useTaskChatFailures(epicId, chats);
  const needs = useTaskNeedsYou(epicId, chats);
  const order = useOrder(index, failures, needs);
  const { active, source } = useActivePanelTile(tabId);
  const heldPath = useMemo(() => {
    const identity = active && tileChatIdentity(active);
    if (!identity) return new Map<string, PanelWorker>();
    const candidate = index.workers.get(identity.id);
    const front =
      candidate &&
      sameChatIdentity(
        identity,
        taskChatIdentity(candidate.chat, sessionHostId),
      )
        ? candidate
        : undefined;
    return heldWorkers(index, front, showArchived);
  }, [index, active, sessionHostId, showArchived]);
  useLayoutEffect(() => {
    releaseWorkerExtras(tabId, heldPath, source);
  }, [tabId, heldPath, source]);
  const input = useMemo(
    () => ({ index, order, held: heldPath, showArchived }),
    [index, order, heldPath, showArchived],
  );
  const blocks = useBlocks(input, tabId);
  const activity = useEpicAgentActivity(epicId);
  const [summary, setSummary] = useState<{
    index: WorkerIndex;
    order: WorkerOrder;
    turn: ReadonlySet<string>;
    value: WorkerSummary;
  } | null>(null);
  const { turn } = activity;
  let held = summary;
  if (
    !held ||
    held.index !== index ||
    held.order !== order ||
    held.turn !== turn
  ) {
    held = {
      index,
      order,
      turn,
      value: workerSummary(
        index,
        order,
        turn,
        held?.index === index ? held.value : null,
      ),
    };
    setSummary(held);
  }
  const counts = held.value.counts;
  const current = useMemo(
    () => ({ activity, failures, needs, counts }),
    [activity, failures, needs, counts],
  );
  const [status] = useState(() => createStore<Status>(() => current));
  useLayoutEffect(() => status.setState(current, true), [current, status]);
  const openTile = useOpenWorkerTile(epicId, tabId);
  const close = useTaskPanelDrawerClose();
  const handle = useMaybeOpenEpicHandle();
  const ahead = useChatsDrawnAhead();
  const ready = handle !== null && !ahead;
  const actions = useMemo<WorkerActions>(
    () => ({
      tabId,
      source,
      status,
      ready,
      open: (worker, event) => {
        if (!handle || !ready) return;
        const rows = handle.store.getState().chats.byId;
        if (!Object.hasOwn(rows, worker.id)) return;
        const row = rows[worker.id];
        if (
          row.pendingMove ||
          readChatPowers(handle, worker.id, worker.hostId) === "set-aside" ||
          !sameChatIdentity(
            taskChatIdentity(worker, sessionHostId),
            taskChatIdentity(row, handle.hostId),
          )
        )
          return;
        openTile(worker, event);
        close?.();
      },
    }),
    [tabId, source, status, ready, handle, openTile, close, sessionHostId],
  );
  const value = useMemo(
    () => ({ index, blocks, ready }),
    [index, blocks, ready],
  );
  return (
    <Actions value={actions}>
      <PanelWorkersContext value={value}>{props.children}</PanelWorkersContext>
    </Actions>
  );
}

function useActions() {
  const actions = use(Actions);
  if (!actions) throw new Error("Missing panel worker provider");
  return actions;
}
function useWorkerRow(chat: TaskChatRow, archived: boolean) {
  const { status, open, ready } = useActions();
  const { state, asking } = useStore(
    status,
    useShallow((s) => ({
      state: workerStateOf(chat, s.activity, s.failures),
      asking: archived ? undefined : s.needs.get(chat.id),
    })),
  );
  return { state, asking, open, ready };
}

function description(counts: WorkerCounts | undefined) {
  if (!counts) return undefined;
  return [
    counts.failed && `${counts.failed} failed`,
    counts.asking &&
      `${counts.asking} ${counts.asking === 1 ? "needs" : "need"} you`,
    counts.working && `${counts.working} working`,
  ]
    .filter(Boolean)
    .join(", ");
}

export function WorkerArrow({
  fold,
  title,
}: {
  fold: WorkerFold;
  title: string;
}) {
  const { status, tabId, source } = useActions();
  const request = use(PanelScrollContext);
  const counts = useStore(status, (s) =>
    fold.open ? undefined : description(s.counts.get(fold.id)),
  );
  const descriptionId = useId();
  const [open, setOpen] = useState(false);
  if (!counts && open) setOpen(false);
  // Radix supplies its own description while the tooltip is open.
  const fallbackId = counts && !open ? descriptionId : undefined;
  return (
    <>
      <TooltipWrapper
        label={<>{counts}</>}
        side="top"
        sideOffset={undefined}
        align={undefined}
        open={counts !== undefined && open}
        onOpenChange={setOpen}
      >
        <button
          type="button"
          data-worker-arrow=""
          data-own-hit-area=""
          aria-label={`${fold.open ? "Hide" : "Show"} workers of ${title}`}
          aria-expanded={fold.open}
          aria-disabled={fold.held}
          aria-describedby={fallbackId}
          className="relative z-1 inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
          onAuxClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (fold.held) return;
            if (!fold.open)
              request({
                keys: [`worker:${fold.first}`],
                focus: false,
                arrow: null,
              });
            setWorkerPage({ tabId, source }, fold.botId, fold.id, {
              open: !fold.open,
              limit: WORKER_STEP,
              extra: null,
            });
          }}
        >
          <ChevronRight
            size={12}
            className={cn("shrink-0", fold.open && "rotate-90")}
          />
        </button>
      </TooltipWrapper>
      {fallbackId ? (
        <span className="sr-only" id={fallbackId}>
          {counts}
        </span>
      ) : null}
    </>
  );
}

export function HiddenWorkerMark(props: {
  fold: WorkerFold;
  failed: boolean;
  asking: boolean;
  working: boolean;
}) {
  const { status } = useActions();
  const kind = useStore(status, (s) => {
    if (props.fold.open) return null;
    const counts = s.counts.get(props.fold.id);
    if (counts?.failed) return "failed";
    if (counts?.asking) return "asking";
    if (counts?.working) return "working";
    return null;
  });
  if (kind === null || props[kind]) return null;
  if (kind === "failed")
    return (
      <span role="img" aria-label="Failed">
        <FailedIcon />
      </span>
    );
  if (kind === "asking")
    return (
      <span
        role="img"
        aria-label="Needs you"
        className={cn("size-2 shrink-0 rounded-full", PIP_FILL.waiting)}
      />
    );
  return (
    <span role="img" aria-label="Working">
      <WorkingDots />
    </span>
  );
}

export function MoreWorkers(props: {
  botId: string;
  parentId: string;
  page: WorkerPage;
  count: number;
  added: () => readonly string[];
  parentKey: string;
}) {
  const { tabId, source } = useActions();
  const request = use(PanelScrollContext);
  return (
    <button
      type="button"
      data-slot="panel-workers-more"
      className="flex min-h-7 w-full items-center rounded-md px-2 text-ui-xs text-muted-foreground hover:bg-foreground/6"
      onClick={() => {
        const keys = props.added().map((id) => `worker:${id}`);
        request({
          keys: [...keys, `worker-more:${props.parentId}`],
          focus: true,
          arrow: props.parentKey,
        });
        setWorkerPage(
          { tabId, source },
          props.botId,
          props.parentId,
          props.page,
        );
      }}
    >
      Show {props.count} more
    </button>
  );
}

export const PanelWorkerRow = memo(
  function PanelWorkerRow(props: {
    chat: TaskChatRow;
    epicId: string;
    archived: boolean;
    fold: WorkerFold | undefined;
  }) {
    const { chat, fold } = props;
    const { state, asking, open, ready } = useWorkerRow(chat, props.archived);
    const powers = useChatRowPowers(chat.id, chat.hostId);

    const title = displayTitle(chat.title, "agent");
    return (
      <WorkerRowBody
        epicId={props.epicId}
        worker={{ chat, title, archived: props.archived }}
        state={state}
        parent={null}
        onOpen={
          ready && powers !== "set-aside" && !chat.pendingMove
            ? (event) => open(chat, event)
            : null
        }
        panel={{
          key: `worker:${chat.id}`,
          needsYou: asking ? <PanelNeedsYouDot reason={asking} /> : null,
          arrow: fold ? <WorkerArrow fold={fold} title={title} /> : null,
          renderSummary: (own) =>
            fold ? (
              <HiddenWorkerMark
                fold={fold}
                failed={own === "failed"}
                asking={asking !== undefined}
                working={own === "working"}
              />
            ) : null,
        }}
      />
    );
  },
  (before, after) =>
    before.chat === after.chat &&
    before.archived === after.archived &&
    before.epicId === after.epicId &&
    before.fold?.botId === after.fold?.botId &&
    before.fold?.held === after.fold?.held &&
    before.fold?.open === after.fold?.open &&
    before.fold?.first === after.fold?.first,
);
