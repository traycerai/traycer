import { SidebarArchiveActive } from "./task-rail-context";
import type { WorkerCounts } from "./worker-branches";
import "./worker-touch-targets.css";
import { useWorkerIndex, useWorkerOrder } from "./use-worker-index";
import { WorkerRowBody } from "../bots-depth/bots-depth-worker-row";
import { displayTitle } from "@/lib/display-title";

import {
  memo,
  createContext,
  use,
  useId,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { ChevronRight } from "lucide-react";
import {
  FailedIcon,
  WorkingDots,
} from "@/components/layout/tabs/side-strip/task-list-row";
import { PIP_FILL } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useStoreWhen } from "@/hooks/use-store-when";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useTaskBotsOrdering } from "@/hooks/organization/organization-bot-orders";
import { EMPTY_CHATS_SLICE } from "@/stores/epics/open-epic/types";
import {
  TaskSearchCloudChatsContext,
  TeammateTaskBotsContext,
  TeammateThreadsOfOwnBotsContext,
} from "./use-teammate-task-bots";
import { AttentionContext } from "./task-attention";
import { usePanelCanOpen, usePanelRowPowers } from "./use-panel-set-aside";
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
import { useRowPressOpensMenu } from "./row-press-menu-context";
import { ManagedWorkerRow } from "./thread-row-manage";
import { rowMenuRoom, YIELDS_TO_ROW_MENU_READ_CLASS } from "./row-menu-room";
import {
  useOpenTaskChatRows,
  useArchivedTaskBots,
  useOpenTaskCensus,
  useTaskChatFailures,
  useTaskNeedsYou,
  useActivePanelTile,
} from "./use-task-bots";
import { workerCounts, workerListed, type PanelWorker } from "./worker-index";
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
  WorkerStatusContext,
  WorkerInventoryContext,
  PanelMigrationContext,
  type WorkerInventory,
  ShowWorkersContext,
  KeptBotsContext,
  type WorkerStatus,
  PanelScrollContext,
  PanelWorkersContext,
  type WorkerBlock,
} from "./panel-worker-context";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { PanelTileSource } from "@/stores/task-bots/panel-front-tile";
import type { TaskBotSummary, TaskChatRow } from "./task-bots-model";

interface WorkerActions {
  readonly status: StoreApi<WorkerStatus>;
  readonly ready: boolean;
  readonly tabId: string;
  readonly source: PanelTileSource;
  readonly open: OpenWorkerTile;
}
const Actions = createContext<WorkerActions | null>(null);

interface WorkerSource {
  readonly epicId: string;
  readonly searching: boolean;
  readonly bots: readonly TaskBotSummary[];
}

const viewerStore = {
  subscribe: useAuthStore.subscribe,
  getState: useAuthStore.getState,
  getInitialState: useAuthStore.getInitialState,
};

export function WorkerStatusProvider(
  props: WorkerSource & {
    enabled: boolean;
    sessionHostId: string;
    children: ReactNode;
  },
) {
  const { enabled, searching, epicId, sessionHostId, bots } = props;
  const viewer = useStoreWhen(enabled, viewerStore, signedInUserId);
  const scope = enabled
    ? JSON.stringify([epicId, sessionHostId, viewer, searching])
    : null;
  const [snapshot, publish] = useState<WorkerStatus | null>(null);
  const current = snapshot?.scope === scope ? snapshot : null;
  if (current !== snapshot) publish(null);
  const inventory = current?.inventory;
  return (
    <ShowWorkersContext value={enabled}>
      {scope !== null ? (
        <WorkerStatusReader
          key={scope}
          epicId={epicId}
          bots={bots}
          searching={searching}
          scope={scope}
          publish={publish}
        />
      ) : null}
      <WorkerStatusContext value={current}>
        <WorkerInventoryContext
          value={inventory ?? (enabled ? "pending" : "off")}
        >
          <KeptBotsContext value={current?.order.keptBots ?? null}>
            <PanelMigrationContext value={inventory?.migration}>
              <DisplayedInventory inventory={inventory}>
                {props.children}
              </DisplayedInventory>
            </PanelMigrationContext>
          </KeptBotsContext>
        </WorkerInventoryContext>
      </WorkerStatusContext>
    </ShowWorkersContext>
  );
}

function DisplayedInventory({
  inventory,
  children,
}: {
  inventory: WorkerInventory | undefined;
  children: ReactNode;
}) {
  const attention = use(AttentionContext);
  const canOpen = usePanelCanOpen("record");
  const displayed = useMemo(() => {
    if (!inventory) return attention;
    return {
      ...inventory.attention,
      filter: attention.filter,
      setFilter: attention.setFilter,
      open(item: Parameters<typeof attention.open>[0]) {
        if (
          item.kind === "chat" &&
          (!Object.hasOwn(inventory.records, item.id) ||
            !canOpen(inventory.records[item.id], undefined))
        )
          return;
        attention.open(item);
      },
    };
  }, [inventory, attention, canOpen]);
  return (
    <AttentionContext value={displayed}>
      <TeammateTaskBotsContext
        value={inventory?.teammates ?? use(TeammateTaskBotsContext)}
      >
        <TeammateThreadsOfOwnBotsContext
          value={inventory?.threads ?? use(TeammateThreadsOfOwnBotsContext)}
        >
          <TaskSearchCloudChatsContext
            value={inventory?.cloud ?? use(TaskSearchCloudChatsContext)}
          >
            {children}
          </TaskSearchCloudChatsContext>
        </TeammateThreadsOfOwnBotsContext>
      </TeammateTaskBotsContext>
    </AttentionContext>
  );
}

// The subscriber is the only part mounted by the switch. Publish all inputs
// together so the old view remains usable through a same-scope refresh.
function WorkerStatusReader(
  props: WorkerSource & {
    scope: string;
    publish: (status: WorkerStatus) => void;
  },
) {
  const { epicId, publish, scope, bots, searching } = props;
  const chats = useOpenTaskChatRows();
  const census = useOpenTaskCensus();
  const index = useWorkerIndex(chats, census);
  const failures = useTaskChatFailures(epicId, chats);
  const needs = useTaskNeedsYou(epicId, chats);
  const activity = useEpicAgentActivity(epicId);
  const attention = use(AttentionContext);
  const records = useMaybeEpicStore(
    (state) => state.chats.byId,
    EMPTY_CHATS_SLICE.byId,
  );
  const migration = useMaybeEpicStore(
    (state) => state.chatMigration.result,
    null,
  );
  const teammates = use(TeammateTaskBotsContext);
  const threads = use(TeammateThreadsOfOwnBotsContext);
  const cloud = use(TaskSearchCloudChatsContext);
  const removed = useArchivedTaskBots(!searching);
  const inventory = useMemo(
    () => ({
      bots,
      removed,
      attention,
      records,
      migration,
      teammates,
      threads,
      cloud,
    }),
    [bots, removed, attention, records, migration, teammates, threads, cloud],
  );
  const order = useWorkerOrder({ index, failures, needs, activity });
  // Layout can publish a replacement before the previous commit's passive
  // effects run. They may act only if their own view is still published.
  const published = useRef<WorkerStatus | null>(null);
  const status = useMemo(() => {
    const view: WorkerStatus = {
      scope,
      inventory,
      chats,
      census,
      failures,
      needs,
      activity,
      order,
      isCurrent: () => published.current === view,
    };
    return view;
  }, [scope, inventory, chats, census, failures, needs, activity, order]);
  useLayoutEffect(() => {
    published.current = status;
    publish(status);
    return () => {
      published.current = null;
    };
  }, [publish, status]);
  return null;
}

type BlockInput = Omit<WorkerProjection, "pages">;

function changedBots(input: BlockInput, before: BlockInput | undefined) {
  const dirty = new Set<string>();
  if (!before) return dirty;
  if (before.order !== input.order)
    for (const bot of input.order.dirtyBots) dirty.add(bot);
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

// Count-only updates go directly to the mounted marks. A change in the
// structural index or in eligibility still requires projecting the affected bots.
function sameOutline(
  before: BlockInput,
  next: BlockInput,
  dirty: ReadonlySet<string>,
) {
  return (
    before.index === next.index &&
    before.showArchived === next.showArchived &&
    before.ordering === next.ordering &&
    dirty.size === 0
  );
}

function useBlocks(input: BlockInput, tabId: string) {
  const { byBot } = useWorkerPages(tabId);
  const [cache, setCache] = useState<{
    input: BlockInput;
    pages: typeof byBot;
    blocks: Map<string, WorkerBlock>;
  } | null>(null);
  const dirty = changedBots(input, cache?.input);
  if (cache && cache.pages === byBot && sameOutline(cache.input, input, dirty))
    return cache;
  const blocks = new Map<string, WorkerBlock>();
  for (const [botId, rows] of input.index.blocks) {
    const previous = cache?.blocks.get(botId);
    const before = previous?.index.blocks.get(botId);
    const same = sameBlock(before, rows);
    const reusable =
      previous &&
      same &&
      !dirty.has(botId) &&
      previous.showArchived === input.showArchived &&
      previous.ordering === input.ordering &&
      byBot.get(botId) === cache?.pages.get(botId);
    blocks.set(botId, {
      ...input,
      pages: byBot.get(botId) ?? new Map(),
      key: reusable ? previous.key : {},
    });
  }
  const next = { input, pages: byBot, blocks };
  setCache(next);
  return next;
}

const EMPTY_PATH = new Map<string, PanelWorker>();

export function PanelWorkerProvider(props: {
  epicId: string;
  tabId: string;
  sessionHostId: string;
  showArchived: boolean;
  children: ReactNode;
}) {
  const { epicId, tabId, sessionHostId } = props;
  const pagedArchive = use(SidebarArchiveActive);
  const showArchived = props.showArchived && !pagedArchive;
  const current = use(WorkerStatusContext);
  if (!current) throw new Error("Missing worker status");
  const { order } = current;
  const { index } = order;
  const { active, source } = useActivePanelTile(tabId);
  const front = useMemo(() => {
    const identity = active && tileChatIdentity(active);
    if (!identity) return undefined;
    const candidate = index.workers.get(identity.id);
    return candidate &&
      sameChatIdentity(
        identity,
        taskChatIdentity(candidate.chat, sessionHostId),
      )
      ? candidate
      : undefined;
  }, [index, active, sessionHostId]);
  // Keep the page bonus for the whole tile identity, even when its last
  // signal clears. Only a listed worker can hold disclosures open.
  const path = useMemo(() => heldWorkers(index, front), [index, front]);
  const heldPath =
    front && (showArchived || workerListed(order, front)) ? path : EMPTY_PATH;
  useLayoutEffect(() => {
    releaseWorkerExtras(tabId, path, source);
  }, [tabId, path, source]);
  const ordering = useTaskBotsOrdering(epicId);
  const input = useMemo(
    () => ({ index, order, held: heldPath, showArchived, ordering }),
    [index, order, heldPath, showArchived, ordering],
  );
  const outline = useBlocks(input, tabId);
  const [status] = useState(() => createStore<WorkerStatus>(() => current));
  useLayoutEffect(() => status.setState(current, true), [current, status]);
  const openTile = useOpenWorkerTile(epicId, tabId);
  const close = useTaskPanelDrawerClose();
  const handle = useMaybeOpenEpicHandle();
  const canOpen = usePanelCanOpen("record");
  const ahead = useChatsDrawnAhead();
  const ready = handle !== null && !ahead;
  const actions = useMemo<WorkerActions>(
    () => ({
      tabId,
      source,
      status,
      ready,
      open: (worker, event) => {
        if (!ready || !canOpen(worker, undefined)) return;
        openTile(worker, event);
        close?.();
      },
    }),
    [tabId, source, status, ready, canOpen, openTile, close],
  );
  const value = useMemo(
    () => ({
      index,
      order: outline.input.order,
      blocks: outline.blocks,
      ready,
    }),
    [index, outline, ready],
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
    fold.open ? undefined : description(workerCounts(s.order, fold.id)),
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
        <WorkerFoldButton
          title={title}
          open={fold.open}
          held={fold.held}
          aria-describedby={fallbackId}
          toggle={(origin) => {
            if (!fold.open)
              request({
                origin,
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
        />
      </TooltipWrapper>
      {fallbackId ? (
        <span className="sr-only" id={fallbackId}>
          {counts}
        </span>
      ) : null}
    </>
  );
}

export function WorkerFoldButton({
  title,
  open,
  held = false,
  toggle,
  ...button
}: ComponentProps<"button"> & {
  readonly title: string;
  readonly open: boolean;
  readonly held?: boolean;
  readonly toggle: (origin: HTMLButtonElement) => void;
}): ReactNode {
  return (
    <button
      {...button}
      type="button"
      data-worker-arrow=""
      data-own-hit-area=""
      aria-label={`${open ? "Hide" : "Show"} workers of ${title}`}
      aria-expanded={open}
      aria-disabled={held}
      className="relative z-1 inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      onPointerDown={(e) => {
        e.stopPropagation();
        button.onPointerDown?.(e);
      }}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onAuxClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (!held) toggle(e.currentTarget);
        button.onClick?.(e);
      }}
    >
      <ChevronRight size={12} className={cn("shrink-0", open && "rotate-90")} />
    </button>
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
    const counts = workerCounts(s.order, props.fold.id);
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
      onClick={(e) => {
        const keys = props.added().map((id) => `worker:${id}`);
        request({
          origin: e.currentTarget,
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
    const powers = usePanelRowPowers(chat);

    const title = displayTitle(chat.title, "agent");
    const { tabId } = useActions();
    const pressOpensMenu = useRowPressOpensMenu();
    const inDrawer = useTaskPanelDrawerClose() !== null;
    // Set aside: it offers no menu, as a set-aside thread's row.
    const managed = powers !== "set-aside";
    const body = (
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
          needsYou: asking,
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
          menuRoom: managed ? rowMenuRoom(pressOpensMenu, inDrawer) : null,
          timeYields:
            managed && !pressOpensMenu && !inDrawer
              ? YIELDS_TO_ROW_MENU_READ_CLASS
              : undefined,
        }}
      />
    );
    if (!managed) return body;
    return (
      <ManagedWorkerRow
        epicId={props.epicId}
        tabId={tabId}
        chatId={chat.id}
        chatTitle={chat.title}
        displayTitle={title}
        className=""
      >
        {body}
      </ManagedWorkerRow>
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
