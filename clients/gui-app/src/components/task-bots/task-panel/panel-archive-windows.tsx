import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  ARCHIVED_CHAT_MAX_GROUPS,
  archivedChatGroupKey,
  archivedChatPagesMatchRequest,
  type ArchivedChatGroup,
  type ArchivedChatPageRow,
  type ArchivedChatPagesRequest,
  type ArchivedChatPagesResponse,
} from "@traycer/protocol/host/epic/archived-chat-pages";
import { createStore, useStore, type StoreApi } from "zustand";
import { useQueryClient } from "@tanstack/react-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { ChevronRight } from "lucide-react";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHoldChats } from "@/hooks/chats/use-chat-lookups";
import { useEpicStore, useMaybeEpicStoreWhen } from "@/hooks/use-epic-store";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { chatRow } from "@/components/task-bots/chat-rows";
import type { HostRpcRegistry } from "@/lib/host";
import { cn } from "@/lib/utils";
import {
  SidebarArchiveActive,
  TaskPanelScrollerContext,
} from "./task-rail-context";
import { taskChatRowOf, type TaskChatRow } from "./task-bots-model";

const METHOD = "epic.listArchivedChatRecords";
const ARCHIVED_BOTS: ArchivedChatGroup = { kind: "bots" };
const WINDOW_STEP = 24;
const WINDOW_ROWS = 3 * WINDOW_STEP;

interface CountState {
  readonly requested: ReadonlyMap<
    string,
    { group: ArchivedChatGroup; readers: number }
  >;
  readonly counts: ReadonlyMap<string, number>;
}

function createArchiveCounts() {
  return createStore<CountState>(() => ({
    requested: new Map(),
    counts: new Map(),
  }));
}

const ArchiveScope = createContext<{
  readonly epicId: string;
  readonly counts: StoreApi<CountState>;
  readonly open: ReadonlySet<string>;
  readonly toggle: (key: string) => void;
} | null>(null);

export function SidebarArchiveSource(props: {
  readonly epicId: string;
  readonly showArchived: boolean;
  readonly children: ReactNode;
}) {
  const client = useEpicSessionHostClient();
  const version = useHostNegotiatedMethodVersion(client, METHOD);
  const enabled = Boolean(version && version.major === 1);
  const identity = useMaybeEpicStoreWhen(
    (state) => state.ingestFenceIdentity,
    null,
    enabled && props.showArchived,
  );
  if (identity === null) return props.children;
  return (
    <ArchiveDisclosureState
      key={JSON.stringify([identity, client?.getActiveHostId() ?? null])}
      epicId={props.epicId}
    >
      {props.children}
    </ArchiveDisclosureState>
  );
}

function ArchiveDisclosureState(props: {
  readonly epicId: string;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [counts] = useState(createArchiveCounts);
  const requested = useStore(counts, (state) => state.requested);
  const cache = useQueryClient();
  const identity = useEpicStore((state) => state.ingestFenceIdentity);
  useEffect(() => {
    const timer = window.setInterval(() => {
      void cache.refetchQueries(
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
  }, [cache, identity]);
  const scope = useMemo(
    () => ({
      epicId: props.epicId,
      counts,
      open,
      toggle: (key: string) => {
        setOpen((current) => {
          const next = new Set(current);
          if (!next.delete(key)) next.add(key);
          return next;
        });
      },
    }),
    [counts, open, props.epicId],
  );
  const batches = useMemo(() => {
    const groups = [...requested.values()].map((entry) => entry.group);
    const batches: ArchivedChatGroup[][] = [];
    for (
      let index = 0;
      index < groups.length;
      index += ARCHIVED_CHAT_MAX_GROUPS
    )
      batches.push(groups.slice(index, index + ARCHIVED_CHAT_MAX_GROUPS));
    return batches;
  }, [requested]);
  return (
    <SidebarArchiveActive value>
      <ArchiveScope value={scope}>
        {batches.map((batch) => (
          <ArchiveCountRead
            key={JSON.stringify(batch.map(archivedChatGroupKey))}
            groups={batch}
            store={counts}
            epicId={props.epicId}
          />
        ))}
        {props.children}
      </ArchiveScope>
    </SidebarArchiveActive>
  );
}

function useArchiveQuery(request: ArchivedChatPagesRequest, enabled: boolean) {
  const client = useEpicSessionHostClient();
  const scope = useEpicStore((state) => state.ingestFenceIdentity);
  return useHostQuery<
    HostRpcRegistry,
    typeof METHOD,
    ArchivedChatPagesResponse
  >({
    client,
    method: METHOD,
    params: request,
    cacheKeyIdentity: [scope],
    options: {
      enabled,
      staleTime: 5_000,
      gcTime: 5_000,
      retry: false,
    },
  });
}

export function SidebarArchiveGroup(props: {
  readonly group: ArchivedChatGroup | null;
  readonly exclude: ReadonlySet<string> | undefined;
  readonly children: (chat: TaskChatRow) => ReactNode;
}) {
  const scope = use(ArchiveScope);
  if (scope === null || props.group === null) return null;
  const id = archivedChatGroupKey(props.group);
  return (
    <ArchiveGroup
      key={id}
      {...props}
      group={props.group}
      epicId={scope.epicId}
      counts={scope.counts}
      open={scope.open.has(id)}
      toggle={() => scope.toggle(id)}
    />
  );
}

export function SidebarArchivedBots(props: {
  readonly exclude: ReadonlySet<string>;
  readonly children: (chat: TaskChatRow) => ReactNode;
}) {
  return <SidebarArchiveGroup {...props} group={ARCHIVED_BOTS} />;
}

function ArchiveCountRead(props: {
  readonly epicId: string;
  readonly groups: ArchivedChatGroup[];
  readonly store: StoreApi<CountState>;
}) {
  const { epicId, groups, store } = props;
  const request: ArchivedChatPagesRequest = {
    kind: "counts",
    epicId,
    hasDocReplica: false,
    groups,
  };
  const query = useArchiveQuery(request, true);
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
      for (const group of groups) counts.delete(archivedChatGroupKey(group));
      for (const result of answer ?? []) {
        const key = archivedChatGroupKey(result.group);
        if (result.kind === "count" && state.requested.has(key))
          counts.set(key, result.count);
      }
      return counts.size === state.counts.size &&
        [...counts].every(([key, count]) => state.counts.get(key) === count)
        ? state
        : { counts };
    });
  }, [answer, data, groups, query.isError, store]);
  return null;
}

function ArchiveGroup(props: {
  readonly group: ArchivedChatGroup;
  readonly epicId: string;
  readonly counts: StoreApi<CountState>;
  readonly open: boolean;
  readonly toggle: () => void;
  readonly exclude: ReadonlySet<string> | undefined;
  readonly children: (chat: TaskChatRow) => ReactNode;
}) {
  const { counts, epicId, group, open, exclude } = props;
  const key = archivedChatGroupKey(group);
  const count = useStore(counts, (state) => state.counts.get(key));
  useEffect(() => {
    counts.setState((state) => {
      const requested = new Map(state.requested);
      requested.set(key, {
        group,
        readers: (requested.get(key)?.readers ?? 0) + 1,
      });
      return { requested };
    });
    return () => {
      counts.setState((state) => {
        const requested = new Map(state.requested);
        const entry = requested.get(key);
        if (entry && entry.readers > 1) {
          requested.set(key, { group, readers: entry.readers - 1 });
          return { requested };
        }
        requested.delete(key);
        const known = new Map(state.counts);
        known.delete(key);
        return { requested, counts: known };
      });
    };
  }, [counts, group, key]);
  if (count === undefined) return null;
  const visibleCount = Math.max(0, count - (exclude?.size ?? 0));
  if (visibleCount === 0) return null;
  const noun = group.kind === "threads" ? "thread" : "worker";
  const plural = visibleCount === 1 ? "" : "s";
  const label =
    group.kind === "bots"
      ? "Archived"
      : `${visibleCount} archived ${noun}${plural}`;
  return (
    <>
      <button
        type="button"
        className={cn(
          "flex min-h-7 w-full items-center gap-1 rounded-md px-2 text-start text-ui-xs text-muted-foreground hover:bg-foreground/6",
          group.kind !== "bots" && "ms-5.5 w-[calc(100%-1.375rem)]",
        )}
        aria-expanded={open}
        onClick={props.toggle}
      >
        <ChevronRight
          aria-hidden
          size={12}
          className={cn("shrink-0", open && "rotate-90")}
        />
        <span>{label}</span>
        {group.kind === "bots" ? <span>{visibleCount}</span> : null}
      </button>
      {open && count > 0 ? (
        <ArchiveWindow
          epicId={epicId}
          group={group}
          count={count}
          exclude={exclude}
        >
          {props.children}
        </ArchiveWindow>
      ) : null}
    </>
  );
}

function ArchiveWindow(props: {
  readonly group: ArchivedChatGroup;
  readonly epicId: string;
  readonly count: number;
  readonly exclude: ReadonlySet<string> | undefined;
  readonly children: (chat: TaskChatRow) => ReactNode;
}) {
  const { group, count, epicId } = props;
  const coarse = useCoarsePointer();
  const chatHeight = coarse ? 44 : 29;
  const height = group.kind === "bots" ? 48 : chatHeight;
  const [region, setRegion] = useState<HTMLDivElement | null>(null);
  const scroller = use(TaskPanelScrollerContext);
  const [first, setFirst] = useState(0);
  const anchor = useRef<{ id: string; relativeTop: number } | null>(null);
  const lastWindow = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (region === null || scroller === null) return;
    const sync = () => {
      const top =
        scroller.getBoundingClientRect().top -
        region.getBoundingClientRect().top;
      const viewport = scroller.getBoundingClientRect();
      const visible = [
        ...region.querySelectorAll<HTMLElement>(":scope > [data-archive-chat]"),
      ].find((entry) => entry.getBoundingClientRect().bottom > viewport.top);
      if (visible?.dataset.archiveChat)
        anchor.current = {
          id: visible.dataset.archiveChat,
          relativeTop: visible.getBoundingClientRect().top - viewport.top,
        };
      const row = Math.max(0, Math.floor(top / height));
      setFirst(Math.floor(row / WINDOW_STEP) * WINDOW_STEP);
    };
    sync();
    scroller.addEventListener("scroll", sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(scroller);
    observer.observe(region);
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", sync);
    };
  }, [height, region, scroller]);
  const offset = Math.max(
    0,
    Math.min(first, Math.floor((count - 1) / WINDOW_STEP) * WINDOW_STEP) -
      WINDOW_STEP,
  );
  const request: ArchivedChatPagesRequest = {
    kind: "window",
    epicId,
    hasDocReplica: false,
    group,
    position: { kind: "offset", offset },
    limit: WINDOW_ROWS,
  };
  const query = useArchiveQuery(request, true);
  const answer = query.isError ? undefined : query.data;
  const rows =
    answer?.kind === "window" && archivedChatPagesMatchRequest(request, answer)
      ? answer.rows
      : [];
  const loading = query.isPending ? Math.min(count - offset, WINDOW_ROWS) : 0;
  const used = Math.min(rows.length, count - offset);
  useLayoutEffect(() => {
    if (!region || !scroller || query.isPending) return;
    const previous = lastWindow.current;
    lastWindow.current = offset;
    if (previous !== offset || anchor.current === null) return;
    const { id, relativeTop } = anchor.current;
    const row = [
      ...region.querySelectorAll<HTMLElement>(":scope > [data-archive-chat]"),
    ].find((entry) => entry.dataset.archiveChat === id);
    if (row)
      scroller.scrollBy(
        0,
        row.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          relativeTop,
      );
  }, [offset, query.data, query.isPending, region, count, scroller]);
  return (
    <div ref={setRegion}>
      <div aria-hidden style={{ height: offset * height }} />
      {loading > 0 ? (
        <div data-testid="task-panel-archive-window-loading" aria-hidden>
          {Array.from({ length: loading }, (_, index) => (
            <div
              key={offset + index}
              className={cn(
                "flex items-center",
                group.kind === "bots" ? "ps-12" : "ps-18",
              )}
              style={{ height }}
            >
              <div className="h-2 w-2/5 animate-pulse rounded-sm bg-foreground/10" />
            </div>
          ))}
        </div>
      ) : null}
      {rows.slice(0, used).map((row) =>
        props.exclude?.has(row.chatId) ? null : (
          <div
            key={row.chatId}
            data-archive-chat={row.chatId}
            className="min-h-(--archive-row-height)"
            style={{ "--archive-row-height": `${height}px` } as CSSProperties}
          >
            <ArchiveWindowRow row={row} group={group}>
              {props.children}
            </ArchiveWindowRow>
          </div>
        ),
      )}
      <div
        aria-hidden
        style={{ height: (count - offset - used - loading) * height }}
      />
    </div>
  );
}

function ArchiveWindowRow(props: {
  readonly row: ArchivedChatPageRow;
  readonly group: ArchivedChatGroup;
  readonly children: (chat: TaskChatRow) => ReactNode;
}) {
  const { row } = props;
  const id = row.chatId;
  const chat = useEpicStore((state) => chatRow(state.chats.byId, id));
  const starters = useEpicStore((state) => state.chatRecordStarters);
  const exact =
    chat?.userId === row.ownerUserId && chat.hostId === row.originHostId;
  const wanted = useMemo(() => new Set(exact ? [] : [id]), [exact, id]);
  useHoldChats(wanted);
  const held = useMemo(
    () => (exact && !chat.pendingMove ? taskChatRowOf(chat, starters) : null),
    [chat, exact, starters],
  );
  const { group } = props;
  if (
    held === null ||
    (group.kind !== "workers" && held.archivedAt === null) ||
    (group.kind === "threads" && held.threadOf !== group.parent.chatId) ||
    (group.kind === "workers" &&
      (held.threadOf ?? held.parentId) !== group.parent.chatId)
  ) {
    return null;
  }
  return props.children(held);
}
