import { z } from "zod";
import {
  listedTaskKindSchema,
  type ListedTaskKind,
} from "@/lib/epics/listed-task-kind";
import type {
  HistoryMatchMode,
  HistoryOwnershipScope,
  HistorySortOption,
  HistoryWorkspaceRef,
} from "@/components/home/data/home-page.data";
import {
  dedupSortWorkspaces,
  DEFAULT_SORT,
} from "@/components/home/data/home-page.data";
import { appLogger, describeLogError } from "@/lib/logger";

const historyMatchModeSchema = z.enum(["any", "all"]);
const historyOwnershipSchema = z.enum(["mine", "shared"]);
// `oldest` left the menu for `created-desc`, and stays here so a saved search
// or URL that carries it still parses.
const historySortSchema = z.enum([
  "recent",
  "last-viewed",
  "created-desc",
  "oldest",
  "title-asc",
  "title-desc",
  "relevance",
]);

function tolerantStringOrArraySchema() {
  return z
    .union([
      z.string(),
      z
        .array(z.unknown())
        .transform((items) =>
          items.filter((item): item is string => typeof item === "string"),
        ),
    ])
    .optional()
    .catch(undefined);
}

function tolerantEnumOrArraySchema<T extends string>(itemSchema: z.ZodType<T>) {
  return z
    .union([
      itemSchema,
      z.array(z.unknown()).transform((items) =>
        items.flatMap((item) => {
          const parsed = itemSchema.safeParse(item);
          return parsed.success ? [parsed.data] : [];
        }),
      ),
    ])
    .optional()
    .catch(undefined);
}

function tolerantEnumArraySchema<T extends string>(itemSchema: z.ZodType<T>) {
  return z
    .array(z.unknown())
    .transform((items) =>
      items.flatMap((item) => {
        const parsed = itemSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      }),
    )
    .optional()
    .catch(undefined);
}

function tolerantStringArraySchema() {
  return z
    .array(z.unknown())
    .transform((items) =>
      items.filter((item): item is string => typeof item === "string"),
    )
    .optional()
    .catch(undefined);
}

const persistedWorkspaceSchema = z.object({
  hostId: z.string(),
  workspacePath: z.string(),
});

function tolerantWorkspaceArraySchema() {
  return z
    .array(z.unknown())
    .transform((items) =>
      items.flatMap((item) => {
        const parsed = persistedWorkspaceSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      }),
    )
    .optional()
    .catch(undefined);
}

/**
 * Per-field tolerant URL search parameter schema shared by route
 * `validateSearch` and `parseHistorySearch`. A malformed parameter (such as an
 * unrecognized `historyKinds` value) drops only that field instead of rejecting
 * the route or wiping valid `historyQuery`, `historyLabels`, or other filters.
 */
export const historySearchParamsSchema = z.object({
  historyQuery: z.string().optional().catch(undefined),
  historyRepos: tolerantStringOrArraySchema(),
  historyRepoMode: historyMatchModeSchema.optional().catch(undefined),
  historyWorkspaces: tolerantStringOrArraySchema(),
  historyWorkspaceMode: historyMatchModeSchema.optional().catch(undefined),
  historyChatHosts: tolerantStringOrArraySchema(),
  historyChatHostMode: historyMatchModeSchema.optional().catch(undefined),
  historyOwnership: tolerantEnumOrArraySchema(historyOwnershipSchema),
  historyKinds: tolerantEnumOrArraySchema(listedTaskKindSchema),
  historyLabels: tolerantStringOrArraySchema(),
  historyLabelMode: historyMatchModeSchema.optional().catch(undefined),
  historyEnvironments: tolerantStringOrArraySchema(),
  historySort: historySortSchema.optional().catch(undefined),
});

export interface HistorySearchState {
  readonly taskKinds?: ReadonlyArray<ListedTaskKind>;
  readonly labelNames?: ReadonlyArray<string>;
  readonly labelMode?: HistoryMatchMode;
  readonly environmentIds?: ReadonlyArray<string>;
  readonly query: string;
  readonly repos: ReadonlyArray<string>;
  readonly repoMode: HistoryMatchMode;
  readonly workspaces: ReadonlyArray<HistoryWorkspaceRef>;
  readonly workspaceMode: HistoryMatchMode;
  /**
   * Hosts that own chats in the task (`chats.owner_host_id`), NOT the hosts
   * named by `workspaces` - a workspace is bound at create, a chat host is
   * where the work actually happens. Raw host ids; display names are resolved
   * against the host directory at render time.
   */
  readonly chatHosts: ReadonlyArray<string>;
  readonly chatHostMode: HistoryMatchMode;
  readonly ownershipScopes: ReadonlyArray<HistoryOwnershipScope>;
  readonly sort: HistorySortOption;
  readonly sortExplicit: boolean;
}

export type HistorySearchPatch = Partial<
  Pick<
    HistorySearchState,
    | "taskKinds"
    | "labelNames"
    | "labelMode"
    | "environmentIds"
    | "query"
    | "repos"
    | "repoMode"
    | "workspaces"
    | "workspaceMode"
    | "chatHosts"
    | "chatHostMode"
    | "ownershipScopes"
    | "sort"
  >
> & {
  readonly sortExplicit?: boolean;
};

export function isHistoryPath(pathname: string): boolean {
  return pathname === "/epics" || pathname === "/epics/";
}

/** Delay before flushing typed `/epics` search queries into the URL and server request. */
export const HISTORY_SEARCH_DEBOUNCE_MS = 250;

export const DEFAULT_HISTORY_SEARCH: HistorySearchState = {
  taskKinds: [],
  labelNames: [],
  labelMode: "any",
  environmentIds: [],
  query: "",
  repos: [],
  repoMode: "any",
  workspaces: [],
  workspaceMode: "any",
  chatHosts: [],
  chatHostMode: "any",
  ownershipScopes: [],
  sort: "recent",
  sortExplicit: false,
};

/**
 * Is History showing anything other than the account's whole task feed, in its
 * default order?
 */
/** How many filter choices narrow the list; the search text and the sort are not filters. */
export function historyFilterActiveCount(search: HistorySearchState): number {
  return (
    (search.taskKinds?.length ?? 0) +
    (search.labelNames?.length ?? 0) +
    (search.environmentIds?.length ?? 0) +
    search.ownershipScopes.length +
    search.repos.length +
    search.workspaces.length +
    search.chatHosts.length
  );
}

export function hasActiveHistoryFilters(search: HistorySearchState): boolean {
  return (
    (search.taskKinds?.length ?? 0) > 0 ||
    (search.labelNames?.length ?? 0) > 0 ||
    (search.environmentIds?.length ?? 0) > 0 ||
    search.repos.length > 0 ||
    search.workspaces.length > 0 ||
    search.chatHosts.length > 0 ||
    search.ownershipScopes.length > 0 ||
    (search.sortExplicit && search.sort !== DEFAULT_SORT) ||
    search.query.trim().length > 0
  );
}

/**
 * How many filters "Clear filters" would turn off. All / Tasks / Factories is a
 * view of History, not a filter, so `taskKinds` is not counted; neither is the
 * search text nor the sort.
 */
export function clearableHistoryFilterCount(
  search: HistorySearchState,
): number {
  return (
    (search.labelNames?.length ?? 0) +
    (search.environmentIds?.length ?? 0) +
    search.ownershipScopes.length +
    search.chatHosts.length +
    search.repos.length +
    search.workspaces.length
  );
}

/** Turns every filter off and every Any / All back to Any; keeps the view, the search text and the sort. */
export const CLEARED_HISTORY_FILTERS: HistorySearchPatch = {
  labelNames: [],
  labelMode: "any",
  environmentIds: [],
  ownershipScopes: [],
  chatHosts: [],
  chatHostMode: "any",
  repos: [],
  repoMode: "any",
  workspaces: [],
  workspaceMode: "any",
};

/**
 * What typing `query` changes: emptying the box also drops a picked Relevance,
 * which orders nothing without a search.
 */
export function historyQueryPatch(
  search: HistorySearchState,
  query: string,
): HistorySearchPatch {
  return query.trim().length === 0 &&
    search.sortExplicit &&
    search.sort === "relevance"
    ? { query, sort: DEFAULT_SORT, sortExplicit: false }
    : { query };
}

const persistedHistorySearchSchema = z.object({
  taskKinds: tolerantEnumArraySchema(listedTaskKindSchema),
  labelNames: tolerantStringArraySchema(),
  labelMode: historyMatchModeSchema.optional().catch(undefined),
  environmentIds: tolerantStringArraySchema(),
  query: z.string().optional().catch(undefined),
  repos: tolerantStringArraySchema(),
  repoMode: historyMatchModeSchema.optional().catch(undefined),
  workspaces: tolerantWorkspaceArraySchema(),
  workspaceMode: historyMatchModeSchema.optional().catch(undefined),
  chatHosts: tolerantStringArraySchema(),
  chatHostMode: historyMatchModeSchema.optional().catch(undefined),
  ownershipScopes: tolerantEnumArraySchema(historyOwnershipSchema),
  sort: historySortSchema.optional().catch(undefined),
  sortExplicit: z.boolean().optional().catch(undefined),
});

/**
 * Total over unknown persisted shapes. Each field is parsed independently so a
 * malformed field (such as an unknown kind from a newer build) falls back to
 * its default without discarding unrelated saved search filters.
 */
export function normalizePersistedHistorySearch(
  value: unknown,
): HistorySearchState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return DEFAULT_HISTORY_SEARCH;
  }
  const parsed = persistedHistorySearchSchema.safeParse(value);
  if (!parsed.success) return DEFAULT_HISTORY_SEARCH;
  return {
    taskKinds: normalizeTaskKinds(parsed.data.taskKinds),
    labelNames: normalizeTrimmedSortedStrings(parsed.data.labelNames),
    labelMode: parsed.data.labelMode ?? "any",
    environmentIds: normalizeTrimmedSortedStrings(parsed.data.environmentIds),
    query: parsed.data.query ?? DEFAULT_HISTORY_SEARCH.query,
    repos: parsed.data.repos ?? DEFAULT_HISTORY_SEARCH.repos,
    repoMode: parsed.data.repoMode ?? DEFAULT_HISTORY_SEARCH.repoMode,
    workspaces: parsed.data.workspaces ?? DEFAULT_HISTORY_SEARCH.workspaces,
    workspaceMode:
      parsed.data.workspaceMode ?? DEFAULT_HISTORY_SEARCH.workspaceMode,
    chatHosts: parsed.data.chatHosts ?? DEFAULT_HISTORY_SEARCH.chatHosts,
    chatHostMode:
      parsed.data.chatHostMode ?? DEFAULT_HISTORY_SEARCH.chatHostMode,
    ownershipScopes:
      parsed.data.ownershipScopes ?? DEFAULT_HISTORY_SEARCH.ownershipScopes,
    sort: parsed.data.sort ?? DEFAULT_HISTORY_SEARCH.sort,
    sortExplicit:
      parsed.data.sortExplicit ?? DEFAULT_HISTORY_SEARCH.sortExplicit,
  };
}

export function parseHistorySearch(
  raw: Record<string, unknown>,
): HistorySearchState {
  const parsed = historySearchParamsSchema.safeParse(raw);
  if (!parsed.success) return DEFAULT_HISTORY_SEARCH;
  const query = normalizeQuery(parsed.data.historyQuery);
  const sortExplicit = parsed.data.historySort !== undefined;
  return {
    taskKinds: normalizeTaskKinds(parsed.data.historyKinds),
    labelNames: normalizeTrimmedSortedStrings(parsed.data.historyLabels),
    labelMode: parsed.data.historyLabelMode ?? "any",
    environmentIds: normalizeTrimmedSortedStrings(
      parsed.data.historyEnvironments,
    ),
    query,
    repos: normalizeTrimmedSortedStrings(parsed.data.historyRepos),
    repoMode: parsed.data.historyRepoMode ?? DEFAULT_HISTORY_SEARCH.repoMode,
    workspaces: normalizeWorkspaces(parsed.data.historyWorkspaces),
    workspaceMode:
      parsed.data.historyWorkspaceMode ?? DEFAULT_HISTORY_SEARCH.workspaceMode,
    chatHosts: normalizeTrimmedSortedStrings(parsed.data.historyChatHosts),
    chatHostMode:
      parsed.data.historyChatHostMode ?? DEFAULT_HISTORY_SEARCH.chatHostMode,
    ownershipScopes: normalizeArray(parsed.data.historyOwnership),
    sort:
      parsed.data.historySort ??
      (query.trim().length > 0 ? "relevance" : DEFAULT_HISTORY_SEARCH.sort),
    sortExplicit,
  };
}

export function patchHistorySearch(
  current: HistorySearchState,
  patch: HistorySearchPatch,
): HistorySearchState {
  const query = patch.query ?? current.query;
  const sortExplicit = patch.sortExplicit ?? current.sortExplicit;
  const sort =
    patch.sort ?? implicitHistorySort(current.sort, query, sortExplicit);
  return {
    ...patchOrganizationSearch(current, patch),
    query,
    repos: patch.repos ?? current.repos,
    repoMode: patch.repoMode ?? current.repoMode,
    workspaces: patch.workspaces ?? current.workspaces,
    workspaceMode: patch.workspaceMode ?? current.workspaceMode,
    chatHosts: patch.chatHosts ?? current.chatHosts,
    chatHostMode: patch.chatHostMode ?? current.chatHostMode,
    ownershipScopes: patch.ownershipScopes ?? current.ownershipScopes,
    sort,
    sortExplicit,
  };
}

function patchOrganizationSearch(
  current: HistorySearchState,
  patch: HistorySearchPatch,
) {
  return {
    taskKinds: patch.taskKinds ?? current.taskKinds ?? [],
    labelNames: patch.labelNames ?? current.labelNames ?? [],
    labelMode: patch.labelMode ?? current.labelMode ?? "any",
    environmentIds: patch.environmentIds ?? current.environmentIds ?? [],
  };
}

function organizationSearchParams(state: HistorySearchState) {
  const environmentIds = normalizeTrimmedSortedStrings(state.environmentIds);
  return {
    historyKinds: state.taskKinds?.length ? state.taskKinds : undefined,
    historyLabels: state.labelNames?.length ? state.labelNames : undefined,
    // `Any / All` applies strictly to multiple Labels, never to Type alone.
    historyLabelMode:
      (state.labelNames?.length ?? 0) > 1 ? state.labelMode : undefined,
    historyEnvironments: environmentIds.length > 0 ? environmentIds : undefined,
  };
}

export function historySearchToParams(
  state: HistorySearchState,
): Record<string, string | boolean | ReadonlyArray<string> | undefined> {
  return {
    ...organizationSearchParams(state),
    historyQuery: state.query.length > 0 ? state.query : undefined,
    historyRepos: state.repos.length > 0 ? state.repos : undefined,
    historyRepoMode:
      state.repos.length > 1 &&
      state.repoMode !== DEFAULT_HISTORY_SEARCH.repoMode
        ? state.repoMode
        : undefined,
    historyWorkspaces:
      state.workspaces.length > 0
        ? state.workspaces.map(serializeWorkspaceParam)
        : undefined,
    historyWorkspaceMode:
      state.workspaces.length > 1 &&
      state.workspaceMode !== DEFAULT_HISTORY_SEARCH.workspaceMode
        ? state.workspaceMode
        : undefined,
    historyChatHosts: state.chatHosts.length > 0 ? state.chatHosts : undefined,
    historyChatHostMode:
      state.chatHosts.length > 1 &&
      state.chatHostMode !== DEFAULT_HISTORY_SEARCH.chatHostMode
        ? state.chatHostMode
        : undefined,
    historyOwnership:
      state.ownershipScopes.length > 0 ? state.ownershipScopes : undefined,
    historySort:
      state.sortExplicit &&
      (state.sort !== DEFAULT_HISTORY_SEARCH.sort || state.query.length > 0)
        ? state.sort
        : undefined,
  };
}

export type HistorySearchParamKey =
  | "historyKinds"
  | "historyLabels"
  | "historyLabelMode"
  | "historyEnvironments"
  // Retired, still cleared so an old link's value leaves the URL.
  | "historyGroups"
  | "historyUngrouped"
  | "historyScope"
  | "historyQuery"
  | "historyRepos"
  | "historyRepoMode"
  | "historyWorkspaces"
  | "historyWorkspaceMode"
  | "historyChatHosts"
  | "historyChatHostMode"
  | "historyOwnership"
  | "historyDrafts"
  | "historySort";

export type HistorySearchParamsCleared<TPrev> = Omit<
  TPrev,
  HistorySearchParamKey
>;

type HistorySearchParamRecord = Partial<Record<HistorySearchParamKey, unknown>>;

export function clearHistorySearchParams<
  TPrev extends HistorySearchParamRecord,
>(prev: TPrev): HistorySearchParamsCleared<TPrev> {
  const {
    historyKinds: _historyKinds,
    historyLabels: _historyLabels,
    historyLabelMode: _historyLabelMode,
    historyEnvironments: _historyEnvironments,
    historyGroups: _historyGroups,
    historyUngrouped: _historyUngrouped,
    historyScope: _historyScope,
    historyQuery: _historyQuery,
    historyRepos: _historyRepos,
    historyRepoMode: _historyRepoMode,
    historyWorkspaces: _historyWorkspaces,
    historyWorkspaceMode: _historyWorkspaceMode,
    historyChatHosts: _historyChatHosts,
    historyChatHostMode: _historyChatHostMode,
    historyOwnership: _historyOwnership,
    historyDrafts: _historyDrafts,
    historySort: _historySort,
    ...rest
  } = prev;
  return rest;
}

function normalizeQuery(value: string | undefined): string {
  return value ?? "";
}

function normalizeArray<T extends string>(
  value: T | readonly T[] | undefined,
): ReadonlyArray<T> {
  if (value === undefined) return [];
  const values: readonly T[] = typeof value === "string" ? [value] : value;
  return Array.from(new Set<T>(values));
}

function normalizeTaskKinds(
  value: ListedTaskKind | readonly ListedTaskKind[] | undefined,
): ReadonlyArray<ListedTaskKind> {
  return [...normalizeArray(value)].sort((left, right) =>
    left.localeCompare(right),
  );
}

/**
 * Dedupe AFTER trimming so `"a"` and `" a "` collapse into one canonical entry,
 * never truncating over-limit lists (enforced cleanly at query admission so
 * every selected id remains visible and clearable).
 */
export function normalizeTrimmedSortedStrings(
  value: string | readonly string[] | undefined,
): ReadonlyArray<string> {
  const trimmedValues = normalizeArray(value).flatMap((entry) => {
    const trimmed = entry.trim();
    return trimmed.length > 0 ? [trimmed] : [];
  });
  return Array.from(new Set(trimmedValues)).sort((left, right) =>
    left.localeCompare(right),
  );
}

function normalizeWorkspaces(
  value: string | readonly string[] | undefined,
): ReadonlyArray<HistoryWorkspaceRef> {
  return dedupSortWorkspaces(
    normalizeArray(value).flatMap(parseWorkspaceParam),
  );
}

function serializeWorkspaceParam(workspace: HistoryWorkspaceRef): string {
  return `${encodeURIComponent(workspace.hostId)}:${encodeURIComponent(
    workspace.workspacePath,
  )}`;
}

function parseWorkspaceParam(value: string): HistoryWorkspaceRef[] {
  const separatorIndex = value.indexOf(":");
  if (separatorIndex <= 0 || separatorIndex === value.length - 1) return [];
  try {
    const hostId = decodeURIComponent(value.slice(0, separatorIndex));
    const workspacePath = decodeURIComponent(value.slice(separatorIndex + 1));
    return hostId.length > 0 && workspacePath.length > 0
      ? [{ hostId, workspacePath }]
      : [];
  } catch (error) {
    appLogger.warn("[history-search] workspace parameter parse failed", {
      valueLength: value.length,
      error: describeLogError(error),
    });
    return [];
  }
}

function implicitHistorySort(
  currentSort: HistorySortOption,
  query: string,
  sortExplicit: boolean,
): HistorySortOption {
  if (sortExplicit) return currentSort;
  if (query.trim().length > 0) return "relevance";
  return DEFAULT_HISTORY_SEARCH.sort;
}
