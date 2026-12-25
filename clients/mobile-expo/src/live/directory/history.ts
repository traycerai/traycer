import {
  EMPTY_LOCAL_HOMED_TASK_IDS,
  buildHistoryItemsFromTasks,
  withHistoryContextLocalHome,
  withHistoryItemWorktreeMetadata,
  type HistoryItem,
  type HistorySortOption,
  type HistoryWorkspaceRef,
} from "@/components/home/data/home-page.data";
import type { HistoryFacets } from "@/hooks/home/use-history-query";
import { taskOrganization } from "@/hooks/organization/organization-context";
import {
  historySortForHost,
  negotiatedListTasksSortsByCreated,
  negotiatedOrganizationHistorySortsByCreated,
} from "@/lib/cloud-epic-tasks-query/created-sort-admission";
import type { UnsupportedHistoryFilterReason } from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import {
  hasOrganizationFilters,
  historyPageMethod,
  listCloudTasksRequestForHistorySearch,
} from "@/lib/cloud-epic-tasks-query/query";
import type {
  HistoryListedPage,
  HistoryListedTask,
} from "@/lib/history-composition/history-row-peer";
import type { HistorySearchState } from "@/lib/history-search";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { ListTasksCompleteness } from "@traycer/protocol/host/epic/unary-schemas";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { ComputerClient } from "../../client";
import { remember, sameFields } from "../remember";
import { taskEnvironments } from "./environments";
import { liftedItem, ownActivity } from "./history/activity";
import {
  completenessOf,
  facetsOf,
  filterItems,
  isCloudItem,
  previewItems,
  repoOptions,
  settledItems,
  tasksOf,
  workspaceOptions,
} from "./history/items";
import { localMatches } from "./history/matches";
import { movedTasks } from "./history/moved";
import {
  historyPages,
  isCloudPending,
  nextCursor,
  type HistoryPageReader,
} from "./history/pages";
import { taskWorktrees } from "./history/worktrees";
import { keepItems } from "./keep-items";
import { keptFew } from "./kept-few";
import { organizationView } from "./organization/view";
import { createPlane, perHome, type Readable } from "./plane";
import { accountPeer, linkOf } from "./rpc";
import { taskEditsSince, watchTaskEdits, type TaskEdit } from "./task-edits";

export interface HistoryFeed {
  /** While loading, any items are an earlier search's narrowed to this one. */
  readonly status: "loading" | "ready" | "failed";
  /** Why the last read failed. The items already held stay. */
  readonly error: string | null;
  readonly items: readonly HistoryItem[];
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly moreError: string | null;
  /** The order the rows are in, which an older computer may choose for itself. */
  readonly sort: HistorySortOption;
  readonly createdSortAvailable: boolean;
  readonly facets: HistoryFacets | null;
  readonly availableRepos: readonly string[];
  readonly availableWorkspaces: readonly HistoryWorkspaceRef[];
  readonly completeness: ListTasksCompleteness | null;
  /** The rows are only this computer's until the account's arrive. */
  readonly cloudPagePending: boolean;
  /** Rows are withheld because the filter could not be applied. */
  readonly chatHostFilterUnsupported: boolean;
  readonly filterUnsupported: UnsupportedHistoryFilterReason | null;
}

export interface HistorySource extends Readable<HistoryFeed> {
  /** Reads the list again from the top. */
  refresh(): Promise<void>;
  loadMore(): Promise<void>;
}

interface KeptSource extends HistorySource {
  idle(): boolean;
}

/** A row's "2 hours ago" is written into it, so it is made again after this. */
const LABELS_FRESH_MS = 60_000;

interface ListedItem {
  readonly item: HistoryItem | null;
  readonly at: number;
}

const listedItems = new WeakMap<HistoryListedTask, ListedItem>();

/** The row as its answer describes it, the same object while it reads the same. */
function listedItem(
  task: HistoryListedTask,
  userId: string,
  localIds: ReadonlySet<string>,
): HistoryItem | null {
  const now = Date.now();
  const held = listedItems.get(task);
  if (held !== undefined && now - held.at < LABELS_FRESH_MS) return held.item;
  const [made] = buildHistoryItemsFromTasks([task], now, userId, localIds);
  const item = made === undefined ? null : replaceEqualDeep(held?.item, made);
  listedItems.set(task, { item, at: now });
  return item;
}

function onlyHere(answers: ReadonlyMap<string, boolean>): ReadonlySet<string> {
  return new Set(
    [...answers].flatMap(([taskId, isLocal]) => (isLocal ? [taskId] : [])),
  );
}

/** What is known of a row beside the page it came on. */
interface RowFacts {
  readonly keptHere: boolean;
  readonly pinnedHere: boolean | undefined;
  readonly title: string | undefined;
  readonly pinned: boolean | undefined;
  readonly kind: TaskEdit["kind"];
  readonly labels: OrganizationView["taskLabels"][string] | undefined;
  readonly worktrees: readonly WorktreeHostEntryV12[] | undefined;
  readonly changedAt: number | undefined;
}

function withFacts(listed: HistoryItem, facts: RowFacts): HistoryItem {
  let item = facts.keptHere
    ? withHistoryContextLocalHome(listed, facts.pinnedHere)
    : listed;
  const { title, pinned, kind, labels, worktrees } = facts;
  if (title !== undefined || pinned !== undefined || kind !== undefined)
    item = {
      ...item,
      title: title ?? item.title,
      isPinned: pinned ?? item.isPinned,
      kind: kind ?? item.kind,
    };
  if (labels !== undefined)
    item = {
      ...item,
      organization: taskOrganization(
        { taskLabels: { [item.epicId]: labels } },
        item.epicId,
        item.organization,
      ),
    };
  if (worktrees !== undefined)
    [item] = withHistoryItemWorktreeMetadata(
      [item],
      new Map([[item.epicId, worktrees]]),
    );
  return liftedItem(item, facts.changedAt, Date.now());
}

interface DrawnItem {
  readonly facts: RowFacts;
  readonly item: HistoryItem;
}

const NOTHING_YET: Omit<HistoryFeed, "sort" | "createdSortAvailable"> = {
  status: "loading",
  error: null,
  items: [],
  hasMore: false,
  loadingMore: false,
  moreError: null,
  facets: null,
  availableRepos: [],
  availableWorkspaces: [],
  completeness: null,
  cloudPagePending: false,
  chatHostFilterUnsupported: false,
  filterUnsupported: null,
};

/** The rows this computer's History showed last, for whichever search is next. */
interface LastShown {
  items: readonly HistoryItem[];
}

function createFeed(
  computer: ComputerClient,
  search: HistorySearchState,
  last: LastShown,
): KeptSource {
  const remote = linkOf(computer);
  const { userId } = remote;
  const worktrees = taskWorktrees(computer);
  const environments = taskEnvironments(computer);
  const activity = ownActivity(remote);
  const organization = organizationView(computer);
  const matches = localMatches(computer, search.query.trim());
  const moved = movedTasks(computer);
  const placed = (search.environmentIds?.length ?? 0) > 0;
  const drawn = new WeakMap<HistoryItem, DrawnItem>();
  const tasksIn = remember(tasksOf);
  const statedBy = remember(completenessOf);
  const facetsIn = remember(facetsOf);
  let ordered = order();
  const whole = search.sort === "recent" && ordered.request.filters === null;
  let reader = pagesNow();
  let stopReader: (() => void) | null = null;
  let stopLabels: (() => void) | null = null;

  /** The search in the order this computer can give. */
  function order() {
    const method = historyPageMethod(
      listCloudTasksRequestForHistorySearch(search),
    );
    const version = accountPeer(computer, method).unaryVersion(method);
    const createdSortAvailable =
      method === "organization.history"
        ? negotiatedOrganizationHistorySortsByCreated(version)
        : negotiatedListTasksSortsByCreated(version);
    const sort = historySortForHost(search.sort, createdSortAvailable);
    const effective = { ...search, sort };
    const request = listCloudTasksRequestForHistorySearch(effective);
    return {
      search: effective,
      createdSortAvailable,
      request,
      cloudOnly: hasOrganizationFilters(request.filters),
    };
  }

  function pagesNow(): HistoryPageReader {
    return historyPages(computer, ordered.request);
  }

  function follow(): void {
    ordered = order();
    const next = pagesNow();
    if (next === reader && stopReader !== null) return;
    stopReader?.();
    reader = next;
    stopReader = next.subscribe(update);
  }

  function draw(listed: HistoryItem, edit: TaskEdit | undefined): HistoryItem {
    const { tasks } = matches.get();
    const { epicId } = listed;
    const facts: RowFacts = {
      keptHere: tasks.local.get(epicId) === true,
      pinnedHere: tasks.rows.get(epicId)?.pinned,
      title: edit?.title,
      pinned: edit?.pinned,
      kind: edit?.kind,
      labels: organization.get()?.taskLabels[epicId],
      worktrees: worktrees.get().byTask.get(epicId),
      changedAt: whole ? activity.get().changes.get(epicId)?.at : undefined,
    };
    const held = drawn.get(listed);
    if (held !== undefined && sameFields(held.facts, facts)) return held.item;
    const item = replaceEqualDeep(held?.item, withFacts(listed, facts));
    drawn.set(listed, { facts, item });
    return item;
  }

  function drawAll(
    tasks: Iterable<HistoryListedTask>,
    localIds: ReadonlySet<string>,
  ): HistoryItem[] {
    const edits = taskEditsSince(remote, reader.get().readAt);
    const items: HistoryItem[] = [];
    for (const task of tasks) {
      const listed = listedItem(task, userId, localIds);
      if (listed === null) continue;
      const edit = edits.get(listed.epicId);
      if (edit?.deleted === true) continue;
      const item = draw(listed, edit);
      if (!ordered.cloudOnly || isCloudItem(item)) items.push(item);
    }
    return items;
  }

  /** The pages' rows, and on the whole list those that moved up past them. */
  function pageItems(
    pages: readonly HistoryListedPage[],
  ): readonly HistoryItem[] {
    const listed = drawAll(tasksIn(pages), EMPTY_LOCAL_HOMED_TASK_IDS);
    const { rows, local } = moved.get();
    if (!whole || rows.size === 0) return listed;
    const seen = new Set(listed.map(({ id }) => id));
    return [
      ...listed,
      ...drawAll(rows.values(), onlyHere(local)).filter(
        ({ id }) => !seen.has(id),
      ),
    ];
  }

  /** Matches found on this computer that the pages do not have. */
  function matched(listed: readonly HistoryItem[]): HistoryItem[] {
    const { rows, local, ownerAnswered } = matches.get().tasks;
    if (rows.size === 0) return [];
    const found = [...rows].flatMap(([taskId, task]) =>
      placed && !ownerAnswered.has(taskId) ? [] : [task],
    );
    const seen = new Set(listed.map(({ id }) => id));
    return filterItems(
      drawAll(found, onlyHere(local)),
      ordered.search,
      environments.get(),
    ).filter(({ id }) => !seen.has(id));
  }

  /** Rows already on screen that the account's own answer may still bring. */
  function stillShown(listed: readonly HistoryItem[]): readonly HistoryItem[] {
    const seen = new Set(listed.map(({ id }) => id));
    const edits = taskEditsSince(remote, 0);
    return previewItems(last.items, ordered.search, environments.get()).filter(
      ({ id, epicId }) => !seen.has(id) && edits.get(epicId)?.deleted !== true,
    );
  }

  function read(): HistoryFeed {
    const { pages, status, error, unsupported, loadingMore, moreError } =
      reader.get();
    const base = {
      ...NOTHING_YET,
      sort: ordered.search.sort,
      createdSortAvailable: ordered.createdSortAvailable,
    };
    if (unsupported !== null)
      return { ...base, status: "ready", filterUnsupported: unsupported };
    const [first] = pages;
    if (first === undefined) {
      const items =
        status === "loading"
          ? previewItems(last.items, ordered.search, environments.get())
          : [];
      return { ...base, status, error, items };
    }
    const pending = isCloudPending(first);
    const facets = facetsIn(first.facets);
    if (search.chatHosts.length > 0 && !pending && facets.chatHosts === null)
      return { ...base, status: "ready", chatHostFilterUnsupported: true };
    const listed = pageItems(pages);
    const more = matched(listed);
    if (pending) more.push(...stillShown([...listed, ...more]));
    const all = [...listed, ...more];
    const completeness = statedBy(pages);
    const partial = completeness?.facets === "partial" || more.length > 0;
    return {
      ...base,
      status: "ready",
      error: error ?? matches.get().error,
      items: settledItems(all, more.length, ordered.search),
      hasMore: nextCursor(pages) !== null,
      loadingMore,
      moreError,
      facets,
      availableRepos: repoOptions(facets, all, partial),
      availableWorkspaces: workspaceOptions(facets, all, partial),
      completeness,
      cloudPagePending: pending,
    };
  }

  /** Asks for what the rows do not carry: labels as they are now, worktrees. */
  function watch(items: readonly HistoryItem[]): void {
    const stopLast = stopLabels;
    stopLabels = organization.watchTasks(
      items.flatMap((item) =>
        item.taskType === "epic" && isCloudItem(item) ? [item.epicId] : [],
      ),
    );
    stopLast?.();
    worktrees.lookUp(new Set(items.map(({ epicId }) => epicId)));
  }

  function update(): void {
    const held = plane.get();
    const next = read();
    const items = keepItems(held.items, next.items);
    if (next.status === "ready") last.items = items;
    if (items !== held.items) watch(items);
    const feed = {
      ...next,
      items,
      availableRepos: keepItems(held.availableRepos, next.availableRepos),
      availableWorkspaces: keepItems(
        held.availableWorkspaces,
        next.availableWorkspaces,
      ),
    };
    if (!sameFields(held, feed)) plane.set(feed);
  }

  const plane = createPlane<HistoryFeed>(
    {
      ...NOTHING_YET,
      sort: ordered.search.sort,
      createdSortAvailable: ordered.createdSortAvailable,
    },
    () => {
      const stops = [
        worktrees.subscribe(() => {
          update();
          worktrees.lookUp(
            new Set(plane.get().items.map(({ epicId }) => epicId)),
          );
        }),
        matches.subscribe(update),
        organization.subscribe(update),
        watchTaskEdits(remote, update, () => undefined),
        remote.connection.subscribe(() => {
          follow();
          update();
        }),
        search.sort === "recent" ? activity.subscribe(update) : () => undefined,
        whole ? moved.subscribe(update) : () => undefined,
        placed ? environments.subscribe(update) : () => undefined,
      ];
      follow();
      update();
      watch(plane.get().items);
      return () => {
        for (const stop of stops) stop();
        stopLabels?.();
        stopLabels = null;
        stopReader?.();
        stopReader = null;
      };
    },
  );

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    idle: () => stopReader === null,
    async refresh() {
      await Promise.all([
        reader.refresh(),
        matches.refresh(),
        placed ? environments.refresh() : undefined,
      ]);
    },
    loadMore: () => reader.loadMore(),
  };
}

const feedsOf = perHome(() => ({
  feeds: new Map<string, KeptSource>(),
  last: { items: [] } satisfies LastShown,
}));

/** The account's tasks that match one search, live. */
export function historyFeed(
  computer: ComputerClient,
  search: HistorySearchState,
): HistorySource {
  const { feeds, last } = feedsOf(computer);
  return keptFew(
    feeds,
    JSON.stringify(search),
    () => createFeed(computer, search, last),
    () => undefined,
  );
}
