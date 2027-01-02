import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  ARCHIVED_CHAT_MAX_GROUPS,
  archivedChatGroupKey,
  archivedChatIdentityKey,
  archivedChatPagesMatchRequest,
  type ArchivedChatGroup,
  type ArchivedChatPageRow,
  type ArchivedChatPagesRequest,
} from "@traycer/protocol/host/epic/archived-chat-pages";
import { createStore, useStore, type StoreApi } from "zustand";
import { replaceEqualDeep, useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useArchiveWindowRefresh } from "@/hooks/chats/use-archive-window-refresh";
import { useHoldChats } from "@/hooks/chats/use-chat-lookups";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useEpicStore, useMaybeEpicStoreWhen } from "@/hooks/use-epic-store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { chatRetractionReason } from "@/stores/epics/open-epic/chat-retraction";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { hostQueryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { WorkerFoldButton } from "./panel-workers";
import { PanelListFailure } from "./task-panel-parts";
import {
  ArchiveRowActionContext,
  SidebarArchiveActive,
} from "./task-rail-context";
import { taskChatRowOf, type TaskChatRow } from "./task-bots-model";
import type { PanelVirtualRow } from "./task-panel-virtual-list";

const METHOD = "epic.listArchivedChatRecords";
const PAGE_ROWS = 24;
const NO_CHILDREN: readonly SidebarArchivePlan[] = [];
const READ_FAILED = "failed";
const NO_PAGES: ReadonlyMap<number, number> = new Map();

export interface SidebarArchivePlan {
  readonly group: ArchivedChatGroup;
  readonly exclude?: ReadonlySet<string> | undefined;
  readonly depth?: number | undefined;
  readonly inherited?: boolean | undefined;
  readonly render: (chat: TaskChatRow) => ReactNode;
  readonly childGroups?: (
    row: ArchivedChatPageRow,
  ) => readonly SidebarArchivePlan[];
}

type Page = readonly ArchivedChatPageRow[] | typeof READ_FAILED;
type ArchiveCount = { readonly total: number | null; readonly failed: boolean };
type Counts = ReadonlyMap<string, ArchiveCount>;
type Pages = ReadonlyMap<number, Page>;
type ArchiveChatRecords = Pick<OpenEpicState, "chats" | "chatRetractions">;

interface ArchiveGroupView {
  readonly count: ArchiveCount | undefined;
  readonly pages: Pages | undefined;
  readonly exclude: ReadonlySet<string> | undefined;
}

interface ArchiveHold extends ArchiveGroupView {
  readonly actions: number;
}

interface ArchiveGroupInPath {
  readonly key: string;
  readonly view: ArchiveGroupView;
}

interface ArchiveState {
  readonly requested: ReadonlyMap<
    string,
    { group: ArchivedChatGroup; readers: number }
  >;
  readonly counts: Counts;
  readonly pages: ReadonlyMap<string, Pages>;
  readonly heldGroups: ReadonlyMap<string, ArchiveHold>;
  readonly open: ReadonlyMap<string, ArchivedChatGroup>;
  readonly pagesInView: ReadonlyMap<string, ReadonlyMap<number, number>>;
}

function createArchiveStore() {
  return createStore<ArchiveState>(() => ({
    requested: new Map(),
    counts: new Map(),
    pages: new Map(),
    heldGroups: new Map(),
    open: new Map(),
    pagesInView: new Map(),
  }));
}

const ArchiveScope = createContext<{
  readonly epicId: string;
  readonly store: StoreApi<ArchiveState>;
} | null>(null);

export function SidebarArchiveSource(props: {
  readonly epicId: string;
  readonly showArchived: boolean;
  readonly children: ReactNode;
}) {
  const client = useEpicSessionHostClient();
  const version = useHostNegotiatedMethodVersion(client, METHOD);
  const enabled = Boolean(version && version.major === 1 && props.showArchived);
  const identity = useMaybeEpicStoreWhen(
    (state) => state.ingestFenceIdentity,
    null,
    enabled,
  );
  if (identity === null) return props.children;
  return (
    <ArchiveSourceState
      key={JSON.stringify([identity, client?.getActiveHostId() ?? null])}
      epicId={props.epicId}
      identity={identity}
    >
      {props.children}
    </ArchiveSourceState>
  );
}

function ArchiveSourceState(props: {
  readonly epicId: string;
  readonly identity: number;
  readonly children: ReactNode;
}) {
  const { epicId, identity } = props;
  const [store] = useState(createArchiveStore);
  const requested = useStore(store, (state) => state.requested);
  const open = useStore(store, (state) => state.open);
  const queryClient = useQueryClient();
  useEffect(() => {
    const timer = window.setInterval(() => {
      void queryClient.refetchQueries(
        {
          type: "active",
          predicate: ({ queryKey }) =>
            hostQueryKeys.matchesMethodOnAnyHost(queryKey, METHOD) &&
            queryKey.at(-1) === identity,
        },
        { cancelRefetch: false },
      );
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [identity, queryClient]);
  const batches = useMemo(() => {
    const groups = [...requested]
      .filter(([key]) => !open.has(key))
      .map(([, entry]) => entry.group);
    const batches: ArchivedChatGroup[][] = [];
    for (
      let index = 0;
      index < groups.length;
      index += ARCHIVED_CHAT_MAX_GROUPS
    )
      batches.push(groups.slice(index, index + ARCHIVED_CHAT_MAX_GROUPS));
    return batches;
  }, [open, requested]);
  const scope = useMemo(() => ({ epicId, store }), [epicId, store]);
  return (
    <SidebarArchiveActive value>
      <ArchiveScope value={scope}>
        {batches.map((groups) => (
          <ArchiveCountRead
            key={JSON.stringify(groups.map(archivedChatGroupKey))}
            epicId={epicId}
            groups={groups}
            store={store}
          />
        ))}
        {props.children}
      </ArchiveScope>
    </SidebarArchiveActive>
  );
}

function useArchiveQuery(request: ArchivedChatPagesRequest) {
  const client = useEpicSessionHostClient();
  const scope = useEpicStore((state) => state.ingestFenceIdentity);
  return useArchiveWindowRefresh({
    client,
    params: request,
    cacheKeyIdentity: [scope],
    options: {
      staleTime: 5_000,
      gcTime: 5_000,
      refetchOnMount: request.kind === "window" ? "always" : true,
    },
  });
}

interface ArchiveCountReadProps {
  readonly epicId: string;
  readonly groups: ArchivedChatGroup[];
  readonly store: StoreApi<ArchiveState>;
}

function ArchiveCountRead(props: ArchiveCountReadProps) {
  useArchiveCountRead(props);
  return null;
}

function useArchiveCountRead(props: ArchiveCountReadProps) {
  const { epicId, groups, store } = props;
  const request: ArchivedChatPagesRequest = {
    kind: "counts",
    epicId,
    hasDocReplica: false,
    groups,
  };
  const query = useArchiveQuery(request);
  const data = query.data;
  const answer =
    !query.isError &&
    data?.kind === "counts" &&
    archivedChatPagesMatchRequest(request, data)
      ? data.counts
      : undefined;
  useEffect(() => {
    if (data === undefined && !query.isError) return;
    store.setState((state) => {
      const counts = new Map(state.counts);
      let changed = false;
      for (const [index, group] of groups.entries()) {
        const key = archivedChatGroupKey(group);
        if (!state.requested.has(key) && !state.open.has(key)) continue;
        const previous = counts.get(key);
        const result = answer?.[index];
        const next =
          result?.kind === "count"
            ? { total: result.count, failed: false }
            : { total: previous?.total ?? null, failed: true };
        if (previous?.total === next.total && previous.failed === next.failed)
          continue;
        counts.set(key, next);
        changed = true;
      }
      return changed ? { counts } : state;
    });
  }, [answer, data, groups, query.isError, store]);
  return query.refetch;
}

function OpenArchiveGroup(props: {
  readonly epicId: string;
  readonly group: ArchivedChatGroup;
  readonly store: StoreApi<ArchiveState>;
}) {
  const { epicId, group, store } = props;
  const key = archivedChatGroupKey(group);
  const groups = useMemo(() => [group], [group]);
  const refetchCount = useArchiveCountRead({ epicId, groups, store });
  const pages = useStore(
    store,
    (state) => state.pagesInView.get(key) ?? NO_PAGES,
  );
  return [...pages.keys()].map((offset) => (
    <ArchivePageReader
      key={offset}
      epicId={epicId}
      group={group}
      offset={offset}
      store={store}
      refetchCount={refetchCount}
    />
  ));
}

/** The sidebar keeps its measured rows. Archive positions occupy slots in that same list. */
export function SidebarArchiveRows(props: {
  readonly rows: readonly PanelVirtualRow[];
  readonly children: (rows: readonly PanelVirtualRow[]) => ReactNode;
}) {
  const scope = use(ArchiveScope);
  if (scope === null) return props.children(props.rows);
  return <ArchiveRowsWithScope {...props} scope={scope} />;
}

function ArchiveRowsWithScope(props: {
  readonly rows: readonly PanelVirtualRow[];
  readonly children: (rows: readonly PanelVirtualRow[]) => ReactNode;
  readonly scope: NonNullable<React.ContextType<typeof ArchiveScope>>;
}) {
  const { rows, scope } = props;
  const counts = useStore(scope.store, (state) => state.counts);
  const pages = useStore(scope.store, (state) => state.pages);
  const heldGroups = useStore(scope.store, (state) => state.heldGroups);
  const open = useStore(scope.store, (state) => state.open);
  const coarse = useCoarsePointer();
  const chats = useEpicStore((state) => state.chats);
  const retractions = useEpicStore((state) => state.chatRetractions);
  const flattened = useMemo(() => {
    const records = { chats, chatRetractions: retractions };
    const seen = new Set(
      rows.flatMap((row) => {
        const id = row.chatId;
        return id === undefined ? [] : [id];
      }),
    );
    const result: PanelVirtualRow[] = [];
    const openInList = new Map<string, ArchivedChatGroup>();

    function append(
      plan: SidebarArchivePlan,
      parents: readonly ArchiveGroupInPath[],
    ): void {
      const groupKey = archivedChatGroupKey(plan.group);
      const openGroup = open.get(groupKey);
      if (openGroup) openInList.set(groupKey, openGroup);
      const view = heldGroups.get(groupKey) ?? {
        count: counts.get(groupKey),
        pages: pages.get(groupKey),
        exclude: plan.exclude,
      };
      const { count: known } = view;
      const total = known?.total ?? null;
      const visible =
        total === null ? null : Math.max(0, total - (view.exclude?.size ?? 0));
      const expanded = openGroup !== undefined && total !== null;
      const empty = visible === 0 || known === undefined;
      const key =
        plan.group.kind === "bots"
          ? "heading:archived-window"
          : `archive-window:${plan.group.kind}:${plan.group.parent.chatId}`;
      result.push({
        // When a count arrives, the measured list anchors the first surviving
        // visible row across the disclosure's insertion.
        key: empty ? key : `${key}:disclosure`,
        nodeId: null,
        archiveGroup: plan,
        estimate: empty ? 0 : 28,
        content: (
          <ArchiveDisclosure
            plan={plan}
            count={visible}
            known={known !== undefined}
            open={expanded}
          />
        ),
      });
      if (!expanded || !visible) return;

      const chatEstimate = coarse ? 44 : 29;
      appendSlots({
        epicId: scope.epicId,
        plan,
        total,
        groupKey,
        view,
        result,
        seen,
        records,
        ancestors: [...parents, { key: groupKey, view }],
        chatEstimate,
        append,
      });
    }

    for (const row of rows) {
      if (row.archiveGroup) append(row.archiveGroup, []);
      else result.push(row);
    }
    return { rows: result, openInList };
  }, [
    coarse,
    chats,
    counts,
    heldGroups,
    open,
    pages,
    retractions,
    rows,
    scope.epicId,
  ]);
  return (
    <>
      {[...flattened.openInList].map(([key, group]) => (
        <OpenArchiveGroup
          key={key}
          epicId={scope.epicId}
          group={group}
          store={scope.store}
        />
      ))}
      {props.children(flattened.rows)}
    </>
  );
}

function appendSlots(input: {
  readonly epicId: string;
  readonly plan: SidebarArchivePlan;
  readonly total: number;
  readonly groupKey: string;
  readonly view: ArchiveGroupView;
  readonly result: PanelVirtualRow[];
  readonly seen: Set<string>;
  readonly records: ArchiveChatRecords;
  readonly ancestors: readonly ArchiveGroupInPath[];
  readonly chatEstimate: number;
  readonly append: (
    plan: SidebarArchivePlan,
    parents: readonly ArchiveGroupInPath[],
  ) => void;
}) {
  const {
    epicId,
    plan,
    total,
    groupKey,
    view,
    result,
    seen,
    records,
    ancestors,
    chatEstimate,
    append,
  } = input;
  const estimate = plan.group.kind === "bots" ? 48 : chatEstimate;
  for (let offset = 0; offset < total; offset += PAGE_ROWS) {
    const page = view.pages?.get(offset);
    const limit = Math.min(total - offset, PAGE_ROWS);
    const archivePage = { plan, offset };
    if (page === undefined) {
      for (let index = 0; index < limit; index += 1)
        result.push({
          key: `archive-slot:${groupKey}:${offset + index}`,
          nodeId: null,
          estimate,
          archivePage,
          content: null,
        });
      continue;
    }
    if (page === READ_FAILED) {
      result.push({
        key: `archive-error:${groupKey}:${offset}`,
        nodeId: null,
        estimate: 36,
        archivePage,
        content: <ArchivePageFailure epicId={epicId} />,
      });
      continue;
    }
    const first = result.length;
    for (const row of page.slice(0, limit)) {
      if (
        view.exclude?.has(row.chatId) ||
        !shouldDrawSlot(plan, row, seen, records)
      )
        continue;
      result.push({
        key: `archive-chat:${archivedChatIdentityKey(row)}`,
        nodeId: null,
        chatId: row.chatId,
        estimate,
        archivePage,
        content: <HeldArchiveRow row={row} plan={plan} groupPath={ancestors} />,
      });
      seen.add(row.chatId);
      for (const child of plan.childGroups?.(row) ?? NO_CHILDREN)
        append(child, ancestors);
    }
    if (first === result.length) {
      // Rows already drawn elsewhere take no space. The raw page still
      // belongs to the open group and can change on its next read.
      result.push({
        key: `archive-page:${groupKey}:${offset}`,
        nodeId: null,
        estimate: 0,
        archivePage,
        content: null,
      });
    }
  }
}

function shouldDrawSlot(
  plan: SidebarArchivePlan,
  row: ArchivedChatPageRow,
  seen: ReadonlySet<string>,
  records: ArchiveChatRecords,
): boolean {
  if (seen.has(row.chatId)) return false;
  if (archiveRowRetracted(records, row)) return false;
  const current = chatRow(records.chats.byId, row.chatId);
  return current === null || isCurrentArchiveRow(plan, row, current);
}

function archiveRowRetracted(
  records: ArchiveChatRecords,
  row: ArchivedChatPageRow,
) {
  return (
    chatRetractionReason(records, {
      chatId: row.chatId,
      hostId: row.originHostId,
      ownerUserId: row.ownerUserId,
    }) !== null
  );
}

function ArchiveDisclosure(props: {
  readonly plan: SidebarArchivePlan;
  readonly count: number | null;
  readonly known: boolean;
  readonly open: boolean;
}) {
  const scope = use(ArchiveScope);
  const queryClient = useQueryClient();
  const group = useStableValue(props.plan.group, sameGroup);
  const key = archivedChatGroupKey(group);
  useEffect(() => {
    if (scope === null) return;
    const { store } = scope;
    store.setState((state) => {
      const requested = new Map(state.requested);
      requested.set(key, {
        group,
        readers: (requested.get(key)?.readers ?? 0) + 1,
      });
      return { requested };
    });
    return () => {
      store.setState((state) => {
        const requested = new Map(state.requested);
        const readers = (requested.get(key)?.readers ?? 1) - 1;
        if (readers > 0) requested.set(key, { group, readers });
        else requested.delete(key);
        return { requested };
      });
    };
  }, [group, key, scope]);
  if (scope === null || !props.known || props.count === 0) return null;
  const noun = group.kind === "threads" ? "thread" : "worker";
  let label = "Archived";
  if (group.kind !== "bots")
    label =
      props.count === null
        ? label + " " + noun + "s"
        : `${props.count} archived ${noun}${props.count === 1 ? "" : "s"}`;
  return (
    <button
      type="button"
      className={cn(
        "flex min-h-7 w-full items-center gap-1 rounded-md px-2 text-start text-ui-xs text-muted-foreground hover:bg-foreground/6",
        group.kind !== "bots" && "ms-5.5 w-[calc(100%-1.375rem)]",
      )}
      aria-expanded={props.open}
      onClick={() => {
        if (props.count === null) {
          void queryClient.refetchQueries({
            type: "active",
            predicate: ({ queryKey }) =>
              hostQueryKeys.matchesTaskMethodOnAnyHost(
                queryKey,
                METHOD,
                scope.epicId,
              ),
          });
          return;
        }
        toggleGroup(scope.store, group);
      }}
    >
      <ChevronRight
        aria-hidden
        size={12}
        className={cn("shrink-0", props.open && "rotate-90")}
      />
      <span>{label}</span>
      {group.kind === "bots" && props.count !== null ? (
        <span>{props.count}</span>
      ) : null}
    </button>
  );
}

function toggleGroup(
  store: StoreApi<ArchiveState>,
  group: ArchivedChatGroup,
): void {
  const key = archivedChatGroupKey(group);
  store.setState((state) => {
    const open = new Map(state.open);
    if (!open.delete(key)) {
      open.set(key, group);
      return { open };
    }
    const pages = new Map(state.pages);
    pages.delete(key);
    return { open, pages };
  });
}

function holdArchiveGroups(
  store: StoreApi<ArchiveState>,
  groupPath: readonly ArchiveGroupInPath[],
) {
  // Keep the displayed pages together while an action belongs to one of
  // their rows. Readers can still refresh the latest pages and count.
  store.setState((state) => {
    const heldGroups = new Map(state.heldGroups);
    for (const { key, view } of groupPath) {
      const held = heldGroups.get(key);
      heldGroups.set(
        key,
        held ? { ...held, actions: held.actions + 1 } : { ...view, actions: 1 },
      );
    }
    return { heldGroups };
  });
  return () => {
    store.setState((state) => {
      const heldGroups = new Map(state.heldGroups);
      for (const { key } of groupPath) {
        const held = heldGroups.get(key);
        if (held && held.actions > 1)
          heldGroups.set(key, { ...held, actions: held.actions - 1 });
        else heldGroups.delete(key);
      }
      return { heldGroups };
    });
  };
}

function displayedArchiveCount(state: ArchiveState, key: string) {
  const held = state.heldGroups.get(key);
  return (held ? held.count : state.counts.get(key))?.total;
}

export function SidebarArchiveWorkerFold(props: {
  readonly parent: TaskChatRow;
  readonly title: string;
}): ReactNode {
  const scope = use(ArchiveScope);
  const { id, userId, hostId } = props.parent;
  if (scope === null || !userId || !hostId) return null;
  return (
    <ArchiveWorkerFold
      group={{
        kind: "workers",
        parent: { chatId: id, ownerUserId: userId, originHostId: hostId },
      }}
      store={scope.store}
      title={props.title}
    />
  );
}

function ArchiveWorkerFold(props: {
  readonly group: ArchivedChatGroup;
  readonly store: StoreApi<ArchiveState>;
  readonly title: string;
}): ReactNode {
  const { group, store, title } = props;
  const groupKey = archivedChatGroupKey(group);
  const count = useStore(store, (state) =>
    displayedArchiveCount(state, groupKey),
  );
  const open = useStore(store, (state) => state.open.has(groupKey));
  if (!count) return null;
  return (
    <WorkerFoldButton
      title={title}
      open={open}
      toggle={() => toggleGroup(store, group)}
    />
  );
}

function sameGroup(left: ArchivedChatGroup, right: ArchivedChatGroup): boolean {
  return archivedChatGroupKey(left) === archivedChatGroupKey(right);
}

export function SidebarArchiveThreadTotal({
  chat,
}: {
  readonly chat: TaskChatRow;
}) {
  const scope = use(ArchiveScope);
  if (scope === null || !chat.userId || !chat.hostId) return null;
  const key = archivedChatGroupKey({
    kind: "threads",
    parent: {
      chatId: chat.id,
      ownerUserId: chat.userId,
      originHostId: chat.hostId,
    },
  });
  return <ArchiveThreadTotal groupKey={key} store={scope.store} />;
}

function ArchiveThreadTotal(props: {
  readonly groupKey: string;
  readonly store: StoreApi<ArchiveState>;
}) {
  const total = useStore(props.store, (state) =>
    displayedArchiveCount(state, props.groupKey),
  );
  if (total === null || total === undefined) return null;
  return (
    <span className="truncate text-ui-xs text-muted-foreground">
      {total === 1 ? "1 thread" : `${total} threads`}
    </span>
  );
}

export function ArchivePageInterest(props: {
  readonly plan: SidebarArchivePlan;
  readonly offset: number;
}): null {
  const scope = use(ArchiveScope);
  const key = archivedChatGroupKey(props.plan.group);
  const { offset } = props;
  useEffect(() => {
    if (scope === null) return;
    const { store } = scope;
    changePageInterest(store, key, offset, 1);
    return () => changePageInterest(store, key, offset, -1);
  }, [key, offset, scope]);
  return null;
}

function changePageInterest(
  store: StoreApi<ArchiveState>,
  key: string,
  offset: number,
  delta: number,
) {
  store.setState((state) => {
    const pagesInView = new Map(state.pagesInView);
    const offsets = new Map(pagesInView.get(key));
    const count = (offsets.get(offset) ?? 0) + delta;
    if (count > 0) offsets.set(offset, count);
    else offsets.delete(offset);
    if (offsets.size) pagesInView.set(key, offsets);
    else pagesInView.delete(key);
    return { pagesInView };
  });
}

function ArchivePageReader(props: {
  readonly group: ArchivedChatGroup;
  readonly offset: number;
  readonly epicId: string;
  readonly store: StoreApi<ArchiveState>;
  readonly refetchCount: () => Promise<unknown>;
}) {
  const { epicId, offset, store, group, refetchCount } = props;
  const request: ArchivedChatPagesRequest = {
    epicId,
    kind: "window",
    hasDocReplica: false,
    group,
    position: { kind: "offset", offset },
    limit: PAGE_ROWS,
  };
  const query = useArchiveQuery(request);
  const data = query.data;
  const page =
    !query.isError &&
    data?.kind === "window" &&
    archivedChatPagesMatchRequest(request, data)
      ? data.rows
      : READ_FAILED;
  const key = archivedChatGroupKey(group);
  useEffect(() => {
    if (data === undefined && !query.isError) return;
    store.setState((state) => {
      if (!state.open.has(key)) return state;
      const sameGroup = state.pages.get(key);
      const heldGroups = firstPageDuringHold(state, key, offset, page);
      if (
        sameGroup &&
        replaceEqualDeep(sameGroup.get(offset), page) === sameGroup.get(offset)
      )
        return heldGroups === state.heldGroups ? state : { heldGroups };
      const groups = new Map(state.pages);
      groups.set(key, new Map(sameGroup).set(offset, page));
      return { pages: groups, heldGroups };
    });
    if (data?.kind !== "window" || page === READ_FAILED) return;
    const total = store.getState().counts.get(key)?.total;
    if (total === null || total === undefined) return;
    const end = offset + page.length;
    const mismatch =
      data.next !== null
        ? end >= total
        : end !== total && (page.length > 0 || offset < total);
    if (mismatch) void refetchCount();
  }, [data, key, offset, page, query.isError, refetchCount, store]);
  return null;
}

function firstPageDuringHold(
  state: ArchiveState,
  key: string,
  offset: number,
  page: Page,
) {
  const hold = state.heldGroups.get(key);
  const previous = hold?.pages?.get(offset);
  if (
    !hold ||
    (previous !== undefined &&
      (previous !== READ_FAILED || page === READ_FAILED))
  )
    return state.heldGroups;
  const pages = new Map(hold.pages);
  if (page === READ_FAILED) {
    pages.set(offset, READ_FAILED);
    return new Map(state.heldGroups).set(key, { ...hold, pages });
  }
  // A newly filled slot cannot displace a row already in the held picture,
  // even when the server now lists that row at an earlier offset.
  const shown = new Set<string>();
  for (const held of hold.pages?.values() ?? []) {
    if (held !== READ_FAILED) for (const row of held) shown.add(row.chatId);
  }
  const rows = page.filter((row) => !shown.has(row.chatId));
  pages.set(offset, rows);
  return new Map(state.heldGroups).set(key, { ...hold, pages });
}

function ArchivePageFailure({ epicId }: { readonly epicId: string }) {
  const queryClient = useQueryClient();
  return (
    <div className="flex items-center gap-2 px-2">
      <PanelListFailure list="bots" />
      <button
        className="text-ui-xs underline"
        type="button"
        onClick={() =>
          void queryClient.refetchQueries({
            type: "active",
            predicate: ({ queryKey }) =>
              hostQueryKeys.matchesTaskMethodOnAnyHost(
                queryKey,
                METHOD,
                epicId,
              ),
          })
        }
      >
        Try again
      </button>
    </div>
  );
}

export function ArchiveLoadingRow({
  plan,
}: {
  readonly plan: SidebarArchivePlan;
}) {
  const group = plan.group;
  return (
    <div
      aria-hidden
      data-testid="task-panel-archive-window-loading"
      className={cn(
        "flex min-h-7 items-center pointer-coarse:min-h-11",
        group.kind === "bots" ? "ps-12" : "ps-18",
      )}
    >
      <div className="h-2 w-2/5 animate-pulse rounded-sm bg-foreground/10" />
    </div>
  );
}

function HeldArchiveRow(props: {
  readonly row: ArchivedChatPageRow;
  readonly plan: SidebarArchivePlan;
  readonly groupPath: readonly ArchiveGroupInPath[];
}) {
  const { row, plan } = props;
  const id = row.chatId;
  const scope = use(ArchiveScope);
  const epicStore = useOpenEpicHandle().store;
  const hold = () => scope && holdArchiveGroups(scope.store, props.groupPath);
  const canSubmit = useCallback(() => {
    const state = epicStore.getState();
    const current = chatRow(state.chats.byId, id);
    return (
      current !== null &&
      !archiveRowRetracted(state, row) &&
      isCurrentArchiveRow(plan, row, current)
    );
  }, [epicStore, id, plan, row]);
  const chat = useEpicStore((state) => chatRow(state.chats.byId, id));
  const starters = useEpicStore((state) => state.chatRecordStarters);
  const wanted = useMemo(() => new Set([id]), [id]);
  useHoldChats(wanted);
  if (chat === null) return <ArchiveLoadingRow plan={plan} />;
  if (!isCurrentArchiveRow(plan, row, chat)) return null;
  return (
    <ArchiveRowActionContext value={{ hold, canSubmit }}>
      {plan.render(taskChatRowOf(chat, starters))}
    </ArchiveRowActionContext>
  );
}

function isCurrentArchiveRow(
  plan: SidebarArchivePlan,
  row: ArchivedChatPageRow,
  current: ChatProjection,
): boolean {
  if (
    current.userId !== row.ownerUserId ||
    current.hostId !== row.originHostId ||
    current.pendingMove
  )
    return false;
  const { group } = plan;
  if (group.kind === "bots") return current.archivedAt !== null;
  if (group.kind === "threads")
    return (
      current.archivedAt !== null && current.threadOf === group.parent.chatId
    );
  return (
    (plan.inherited || current.archivedAt !== null) &&
    (current.threadOf ?? current.parentId) === group.parent.chatId
  );
}
