import {
  LIST_CLOUD_TASKS_REQUEST,
  hasOrganizationFilters,
  historyPageMethod,
  type ListCloudTasksRequest,
} from "@/lib/cloud-epic-tasks-query/query";
import {
  UnsupportedHistoryFilterError,
  type UnsupportedHistoryFilterReason,
} from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import {
  cloudEpicTasksRequestKeepsPages,
  hasLabelFilters,
} from "@/lib/cloud-epic-tasks-query/cache";
import {
  composeHistoryPage,
  composeHistoryPageWithoutPool,
  type ComposeHistoryPageInput,
  type HistoryHostContribution,
} from "@/lib/history-composition/compose-history-page";
import {
  historyPageFromAddress,
  type HistoryListedPage,
} from "@/lib/history-composition/history-row-peer";
import {
  cloudEpicTasksPageGeneration,
  cloudEpicTasksPageIdentity,
  keepCloudEpicTasksRowsLeavingFirstPage,
  registerCloudEpicTasksPageIdentity,
  resetCloudEpicTasksPageIdentity,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { ComputerClient } from "../../../client";
import { onAccountLeft } from "../../../ui/auth/account-scope";
import { afterCurrent } from "../after-current";
import { onForeground } from "../foreground";
import { keepItems } from "../keep-items";
import { keptFew } from "../kept-few";
import { onHistoryChange } from "../organization/view";
import { createPlane, perHome, type Readable } from "../plane";
import { accountPeer, linkOf, mayRetry, messageOf, type Remote } from "../rpc";
import { beginTaskEdit, taskEditsSince, watchTaskEdits } from "../task-edits";
import { followActivity, ownActivity } from "./activity";
import { readHistoryPage, readLocalHistory } from "./read";

/** Screens that open one after another share a read this recent. */
const SHOWN_FRESH_MS = 5_000;
const RETRY_MS = 1_000;

export interface HistoryPages {
  readonly status: "loading" | "ready" | "failed";
  /** Why the last first page could not be read. Older rows may still show. */
  readonly error: string | null;
  readonly unsupported: UnsupportedHistoryFilterReason | null;
  /** The first page, then each page read after it. */
  readonly pages: readonly HistoryListedPage[];
  /** Whether the account's rows are on them, and not this computer's alone. */
  readonly cloudRows: boolean;
  /** When the first page was asked for. */
  readonly readAt: number;
  readonly loadingMore: boolean;
  readonly moreError: string | null;
}

export interface HistoryPageReader extends Readable<HistoryPages> {
  /** Reads the list again from the top. */
  refresh(): Promise<void>;
  loadMore(): Promise<void>;
  /** Whether nothing shows this list. */
  idle(): boolean;
  /** Drops the rows of a list nothing shows. */
  forget(): void;
}

const LOADING: HistoryPages = {
  status: "loading",
  error: null,
  unsupported: null,
  pages: [],
  cloudRows: false,
  readAt: 0,
  loadingMore: false,
  moreError: null,
};

interface FirstPage {
  readonly page: HistoryListedPage;
  readonly cloudRows: boolean;
  readonly peer: Remote;
  readonly identity: string;
  readonly readAt: number;
}

const listedPages = new WeakMap<ListTasksResponse, HistoryListedPage>();

/** A stored page as the list reads it, the same object each time. */
function listed(page: ListTasksResponse, peerId: string): HistoryListedPage {
  const held = listedPages.get(page);
  if (held !== undefined) return held;
  const made = historyPageFromAddress(page, peerId);
  listedPages.set(page, made);
  return made;
}

export function nextCursor(pages: readonly HistoryListedPage[]): string | null {
  const last = pages.at(-1);
  if (last?.hasMore !== true) return null;
  const cursor = last.nextCursor;
  return typeof cursor === "string" && cursor.length > 0 ? cursor : null;
}

export function isCloudPending(page: HistoryListedPage): boolean {
  return page.completeness?.cloudPage === "pending";
}

function hasCloudRows(page: HistoryListedPage): boolean {
  return (page.completeness?.cloudPage ?? "settled") === "settled";
}

function withoutCloud(page: HistoryListedPage): HistoryListedPage {
  if (page.completeness === undefined) return page;
  return {
    ...page,
    completeness: {
      ...page.completeness,
      cloudPage: "unavailable",
      facets: "partial",
    },
  };
}

function localHomeIds(page: HistoryListedPage): ReadonlySet<string> {
  return new Set(
    page.tasks.flatMap((row) => {
      const id = row.epic?.light?.id;
      return row.home === "local" && id ? [id] : [];
    }),
  );
}

/** The person's own changes a page carries, to compare with what it owes them. */
function activityOn(page: HistoryListedPage) {
  return page.tasks.flatMap(({ epic, recentAt }) => {
    const light = epic?.light;
    if (light === null || light === undefined) return [];
    return [
      {
        epicId: light.id,
        recentAtMs:
          recentAt === undefined
            ? undefined
            : Math.max(light.updatedAt, recentAt),
      },
    ];
  });
}

/**
 * The account's tasks for one search, a page at a time. The computer's own
 * rows join the first page, and the pages after it live in the reference's
 * store, which keeps a row that newer activity pushed off the first page.
 */
function createHistoryPages(
  computer: ComputerClient,
  request: ListCloudTasksRequest,
): HistoryPageReader {
  const remote = linkOf(computer);
  const store = useCloudEpicTasksPagesStore;
  const keepsPages = cloudEpicTasksRequestKeepsPages(request);
  const unprovable = hasOrganizationFilters(request.filters);
  const recent = request.sort === "recent";
  const labelled = hasLabelFilters(request.filters);
  const catchUp = afterCurrent(() => read(true, 0));
  let first: FirstPage | null = null;
  let reading: AbortController | null = null;
  let readingMore: AbortController | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let active = false;
  let stale = false;

  const plane = createPlane<HistoryPages>(LOADING, () => {
    active = true;
    let connected = remote.connection.get().state === "connected";
    const stops = [
      store.subscribe((next, last) => {
        if (
          first !== null &&
          next.pagesByIdentity[first.identity] !==
            last.pagesByIdentity[first.identity]
        )
          publish({});
      }),
      remote.connection.subscribe(() => {
        const now = remote.connection.get().state === "connected";
        const returned = now && !connected;
        connected = now;
        if (returned) void read(true, 0);
      }),
      onForeground(() => void read(true, 0)),
      watchTaskEdits(
        remote,
        () => undefined,
        () => void read(true, 0),
      ),
      onHistoryChange(computer, (change) => {
        if (change === "every-list" || labelled) catchUp();
      }),
      recent ? followActivity(remote, () => read(true, 0)) : () => undefined,
    ];
    if (stale || Date.now() - plane.get().readAt >= SHOWN_FRESH_MS)
      void read(true, 0);
    return () => {
      active = false;
      for (const stop of stops) stop();
      cancel();
    };
  });

  function cancel(): void {
    if (retry !== null) clearTimeout(retry);
    retry = null;
    reading?.abort();
    reading = null;
    readingMore?.abort();
    readingMore = null;
    if (plane.get().loadingMore) publish({ loadingMore: false });
  }

  function tailOf({ identity, peer }: FirstPage): readonly HistoryListedPage[] {
    const stored = store.getState().pagesByIdentity[identity] ?? [];
    return stored.map((page) => listed(page, peer.hostId));
  }

  function publish(
    change: Partial<Omit<HistoryPages, "pages" | "cloudRows">>,
  ): void {
    const last = plane.get();
    const pages = first === null ? [] : [first.page, ...tailOf(first)];
    plane.set({
      ...last,
      ...change,
      pages: keepItems(last.pages, pages),
      cloudRows: first?.cloudRows ?? false,
    });
  }

  function commit(next: FirstPage, generation: number): void {
    const last = first;
    const page =
      last === null ? next.page : replaceEqualDeep(last.page, next.page);
    first = { ...next, page };
    if (last?.identity === next.identity)
      keepCloudEpicTasksRowsLeavingFirstPage(
        next.identity,
        generation,
        last.page,
        page,
      );
    publish({
      status: "ready",
      error: null,
      unsupported: null,
      readAt: next.readAt,
    });
    // Only the whole list says whether it has caught up with the person.
    if (recent && request.filters === null)
      ownActivity(remote).settle(activityOn(page));
  }

  /**
   * A task deleted on this computer after `known` was read can still be on the
   * cloud's page. A second read names it, and every list drops it.
   */
  function dropDeletedSince(
    known: HistoryHostContribution,
    signal: AbortSignal,
  ): void {
    readLocalHistory(remote, request.filters, signal).then(
      (now) => {
        if (now.kind !== "contributed") return;
        const applied = new Set(
          known.kind === "contributed" ? known.read.tombstonedEpicIds : [],
        );
        const edits = taskEditsSince(remote, Date.now());
        for (const id of now.read.tombstonedEpicIds)
          if (!applied.has(id) && edits.get(id)?.deleted !== true)
            beginTaskEdit(remote, id, { deleted: true }).accept();
      },
      () => undefined,
    );
  }

  async function readFirst(
    peer: Remote,
    phase: "initial" | "revalidate",
    signal: AbortSignal,
  ): Promise<HistoryListedPage> {
    const [answer, contribution] = await Promise.allSettled([
      readHistoryPage(peer, request, { cursor: null, phase }, signal),
      readLocalHistory(remote, request.filters, signal),
    ]);
    if (contribution.status === "rejected") throw contribution.reason;
    const composition: Omit<ComposeHistoryPageInput, "page"> = {
      contribution: contribution.value,
      contributingPeerId: remote.hostId,
      sort: request.sort,
      query: request.filters?.query,
      placement: unprovable ? "unprovable-filter" : "admit",
    };
    if (answer.status === "fulfilled") {
      dropDeletedSince(contribution.value, signal);
      return composeHistoryPage({ ...composition, page: answer.value });
    }
    const local = composeHistoryPageWithoutPool(composition);
    if (local === null || local.tasks.length === 0) throw answer.reason;
    return local;
  }

  async function read(kept: boolean, failures: number): Promise<void> {
    stale = !active;
    if (!active || remote.signal.aborted) return;
    if (retry !== null) clearTimeout(retry);
    retry = null;
    reading?.abort();
    const mine = new AbortController();
    reading = mine;
    const readAt = Date.now();
    const peer = accountPeer(computer, historyPageMethod(request));
    const identity = cloudEpicTasksPageIdentity(
      peer.hostId,
      remote.userId,
      request,
    );
    registerCloudEpicTasksPageIdentity(identity);
    if (!kept || !keepsPages || first?.identity !== identity) {
      readingMore?.abort();
      readingMore = null;
      resetCloudEpicTasksPageIdentity(identity);
      publish({ loadingMore: false, moreError: null });
    }
    const generation = cloudEpicTasksPageGeneration(identity);
    const arrived = (page: HistoryListedPage) => {
      const cloudRows = hasCloudRows(page);
      // The computer's rows alone never replace a list the cloud has filled.
      const holds =
        !cloudRows && first?.identity === identity && first.cloudRows;
      if (!holds) {
        commit({ page, cloudRows, peer, identity, readAt }, generation);
      } else if (!isCloudPending(page)) cloudMissing();
    };
    try {
      const page = await readFirst(peer, "initial", mine.signal);
      if (reading !== mine) return;
      arrived(page);
      if (!isCloudPending(page)) return;
      try {
        const settled = await readFirst(peer, "revalidate", mine.signal);
        if (reading === mine) arrived(settled);
      } catch (error) {
        if (reading !== mine) return;
        cloudMissing();
        again(error, kept, failures);
      }
    } catch (error) {
      if (reading !== mine) return;
      failed(error, kept, failures);
    } finally {
      if (reading === mine) reading = null;
    }
  }

  function cloudMissing(): void {
    if (first === null) return;
    first = { ...first, page: withoutCloud(first.page) };
    publish({});
  }

  /** Whether a read that failed for a passing reason is to be made again. */
  function again(error: unknown, kept: boolean, failures: number): boolean {
    if (failures > 0 || !mayRetry(error, historyPageMethod(request)))
      return false;
    retry = setTimeout(() => void read(kept, failures + 1), RETRY_MS);
    return true;
  }

  function failed(error: unknown, kept: boolean, failures: number): void {
    if (error instanceof UnsupportedHistoryFilterError) {
      first = null;
      publish({ status: "ready", error: null, unsupported: error.reason });
      return;
    }
    if (again(error, kept, failures)) return;
    publish({
      status: first === null ? "failed" : "ready",
      error: messageOf(error),
    });
  }

  async function loadMore(): Promise<void> {
    const cursor = nextCursor(plane.get().pages);
    if (first === null || cursor === null || readingMore !== null) return;
    const { peer, identity, page: firstPage } = first;
    const generation = cloudEpicTasksPageGeneration(identity);
    const mine = new AbortController();
    readingMore = mine;
    publish({ loadingMore: true, moreError: null });
    try {
      const [page, contribution] = await Promise.all([
        readHistoryPage(peer, request, { cursor, phase: null }, mine.signal),
        readLocalHistory(remote, request.filters, mine.signal),
      ]);
      if (readingMore !== mine) return;
      readingMore = null;
      dropDeletedSince(contribution, mine.signal);
      store.getState().appendPage(
        identity,
        generation,
        composeHistoryPage({
          page,
          contribution,
          contributingPeerId: remote.hostId,
          sort: request.sort,
          query: request.filters?.query,
          placement: unprovable ? "unprovable-filter" : "cursor-page",
          retainedFirstPageLocalHomeIds: unprovable
            ? undefined
            : localHomeIds(firstPage),
        }),
      );
      publish({ loadingMore: false });
    } catch (error) {
      if (readingMore !== mine) return;
      readingMore = null;
      publish({ loadingMore: false, moreError: messageOf(error) });
    }
  }

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    refresh: () => read(false, 0),
    loadMore,
    idle: () => !active,
    forget() {
      cancel();
      if (first !== null) resetCloudEpicTasksPageIdentity(first.identity);
      first = null;
      plane.set(LOADING);
    },
  };
}

const WHOLE_LIST = JSON.stringify(LIST_CLOUD_TASKS_REQUEST);

/** The unfiltered list, which its readers hold on to, is never dropped. */
const listsOf = perHome((_remote, home) => ({
  whole: createHistoryPages(home, LIST_CLOUD_TASKS_REQUEST),
  searches: new Map<string, HistoryPageReader>(),
}));

/** One reader for each search, shared by every list that shows it. */
export function historyPages(
  computer: ComputerClient,
  request: ListCloudTasksRequest,
): HistoryPageReader {
  const { whole, searches } = listsOf(computer);
  const key = JSON.stringify(request);
  if (key === WHOLE_LIST) return whole;
  return keptFew(
    searches,
    key,
    () => createHistoryPages(computer, request),
    (list) => list.forget(),
  );
}

onAccountLeft(() => {
  const store = useCloudEpicTasksPagesStore;
  store.setState(store.getInitialState(), true);
});
