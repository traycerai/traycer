import { isSubsequence } from "@traycer/protocol/utils/text/fuzzy";
import type {
  GithubIssueMentionFilter,
  GithubMentionBucket,
  GithubMentionRepository,
  GithubMentionRow,
  GithubMentionSection,
  GithubPullRequestMentionFilter,
} from "@traycer/protocol/host/mention-schemas";
import { foldGithubIdentitySegment } from "@traycer/protocol/common/github-mention-identity";

/**
 * Keep ranking, merging, filtering and reference parsing independent of React
 * and the host client for direct tests.
 */

export type GithubMentionFilter =
  | GithubPullRequestMentionFilter
  | GithubIssueMentionFilter;

const EMPTY_ROWS: ReadonlyArray<GithubMentionRow> = [];

export const DEFAULT_PULL_REQUEST_MENTION_FILTER: GithubPullRequestMentionFilter =
  {
    state: "open",
    involvement: "everyone",
    repository: null,
  };

export const DEFAULT_ISSUE_MENTION_FILTER: GithubIssueMentionFilter = {
  state: "open",
  involvement: "everyone",
  repository: null,
};

export function defaultGithubMentionFilter(
  section: GithubMentionSection,
): GithubMentionFilter {
  return section === "pull-requests"
    ? DEFAULT_PULL_REQUEST_MENTION_FILTER
    : DEFAULT_ISSUE_MENTION_FILTER;
}

export function isDefaultGithubMentionFilter(
  section: GithubMentionSection,
  filter: GithubMentionFilter,
): boolean {
  const defaults = defaultGithubMentionFilter(section);
  return (
    filter.state === defaults.state &&
    filter.involvement === defaults.involvement &&
    filter.repository === null
  );
}

const PULL_REQUEST_STATES: ReadonlyArray<
  GithubPullRequestMentionFilter["state"]
> = ["open", "merged", "closed", "all"];
const PULL_REQUEST_INVOLVEMENTS: ReadonlyArray<
  GithubPullRequestMentionFilter["involvement"]
> = ["everyone", "review-requested", "assigned", "authored"];
const ISSUE_STATES: ReadonlyArray<GithubIssueMentionFilter["state"]> = [
  "open",
  "closed",
  "all",
];
const ISSUE_INVOLVEMENTS: ReadonlyArray<
  GithubIssueMentionFilter["involvement"]
> = ["everyone", "assigned", "authored", "mentions"];

/**
 * Older or cross-section persisted filters can be invalid on the wire. Only PRs
 * allow review-requested and only issues allow mentions. Rebuild state and
 * involvement with section defaults for unknown values to avoid type
 * assertions.
 */
export function asPullRequestMentionFilter(
  filter: GithubMentionFilter,
): GithubPullRequestMentionFilter {
  const state = PULL_REQUEST_STATES.find((value) => value === filter.state);
  const involvement = PULL_REQUEST_INVOLVEMENTS.find(
    (value) => value === filter.involvement,
  );
  return {
    state: state ?? DEFAULT_PULL_REQUEST_MENTION_FILTER.state,
    involvement: involvement ?? DEFAULT_PULL_REQUEST_MENTION_FILTER.involvement,
    repository: filter.repository,
  };
}

export function asIssueMentionFilter(
  filter: GithubMentionFilter,
): GithubIssueMentionFilter {
  const state = ISSUE_STATES.find((value) => value === filter.state);
  const involvement = ISSUE_INVOLVEMENTS.find(
    (value) => value === filter.involvement,
  );
  return {
    state: state ?? DEFAULT_ISSUE_MENTION_FILTER.state,
    involvement: involvement ?? DEFAULT_ISSUE_MENTION_FILTER.involvement,
    repository: filter.repository,
  };
}

/**
 * Coerce filters to the destination section before use.
 */
export function withGithubMentionSectionShape(
  section: GithubMentionSection,
  filter: GithubMentionFilter,
): GithubMentionFilter {
  const coerced =
    section === "pull-requests"
      ? asPullRequestMentionFilter(filter)
      : asIssueMentionFilter(filter);
  // Identity-preserving when there was nothing to coerce, which is every
  // ordinary read. A store selector's result is compared by identity to decide
  // whether to re-render, so handing back a fresh-but-equal object on each call
  // is not a wasted allocation - it is an unbroken render loop.
  return coerced.state === filter.state &&
    coerced.involvement === filter.involvement
    ? filter
    : coerced;
}

/**
 * Rebuild per section because spreading a union member does not narrow it.
 */
export function withGithubMentionRepository(
  section: GithubMentionSection,
  filter: GithubMentionFilter,
  repository: GithubMentionRepository | null,
): GithubMentionFilter {
  if (section === "pull-requests") {
    return { ...asPullRequestMentionFilter(filter), repository };
  }
  return { ...asIssueMentionFilter(filter), repository };
}

/**
 * Use the same host, owner, repo and number key for merging, previews and
 * picker rows. Ignore case so a casing change cannot produce two insertable
 * copies.
 */
export function githubMentionRowKey(
  row: Pick<GithubMentionRow, "githubHost" | "owner" | "repo" | "number">,
): string {
  return [
    foldGithubIdentitySegment(row.githubHost),
    foldGithubIdentitySegment(row.owner),
    foldGithubIdentitySegment(row.repo),
    row.number,
  ].join("\x1f");
}

/** Stable picker-entry id. Section-scoped so a PR and an issue never collide. */
export function githubMentionEntryId(
  section: GithubMentionSection,
  row: GithubMentionRow,
): string {
  return `github:${section}:${githubMentionRowKey(row)}`;
}

/**
 * Filter both inputs even though search placeholders are section-scoped.
 * A stray PR can pass issue filters, rank first by number and insert the
 * wrong chip. Preserve array identity when possible for the merge fast path.
 */
export function githubMentionRowsForSection(
  rows: ReadonlyArray<GithubMentionRow>,
  section: GithubMentionSection,
): ReadonlyArray<GithubMentionRow> {
  const wanted = section === "pull-requests" ? "pull-request" : "issue";
  if (rows.every((row) => row.kind === wanted)) return rows;
  return rows.filter((row) => row.kind === wanted);
}

/**
 * Check the latest resolved scope. The other section’s cached catalog and the
 * session store can still offer rows from detached repositories that no longer
 * resolve. Reuse the array when possible to keep memoized picker keys stable.
 */
export function githubMentionRowsWithinScope(
  rows: ReadonlyArray<GithubMentionRow>,
  repositories: ReadonlyArray<GithubMentionRepository>,
): ReadonlyArray<GithubMentionRow> {
  const inScope = new Set(repositories.map(githubRepositoryIdentityKey));
  const kept = rows.filter((row) =>
    inScope.has(githubRepositoryIdentityKey(row)),
  );
  return kept.length === rows.length ? rows : kept;
}

/**
 * Fold host, owner and repository as for pasted URLs. The API’s canonical
 * casing can differ from the user’s configured remote and wrongly exclude every
 * row.
 */
export function githubRepositoryIdentityKey(entry: {
  readonly githubHost: string;
  readonly owner: string;
  readonly repo: string;
}): string {
  return [
    foldGithubIdentitySegment(entry.githubHost),
    foldGithubIdentitySegment(entry.owner),
    foldGithubIdentitySegment(entry.repo),
  ].join("\x1f");
}

/**
 * Keep the cached position and identity key to prevent highlight jumps while
 * typing. Refresh the payload so a stale Open state cannot hide a Merged search
 * hit during filtering. Append new rows in host order.
 */
export function mergeGithubMentionRows(
  cached: ReadonlyArray<GithubMentionRow>,
  remote: ReadonlyArray<GithubMentionRow>,
): ReadonlyArray<GithubMentionRow> {
  if (remote.length === 0) return cached;
  const freshByKey = new Map(
    remote.map((row) => [githubMentionRowKey(row), row]),
  );
  const seen = new Set(cached.map((row) => githubMentionRowKey(row)));
  const refreshed = cached.map(
    (row) => freshByKey.get(githubMentionRowKey(row)) ?? row,
  );
  const replaced = refreshed.some((row, index) => row !== cached[index]);
  const additions = remote.filter((row) => {
    const key = githubMentionRowKey(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // Reuse unchanged results to avoid re-keying the picker.
  if (additions.length === 0) return replaced ? refreshed : cached;
  return [...refreshed, ...additions];
}

const PULL_REQUEST_BUCKET_ORDER: ReadonlyArray<GithubMentionBucket> = [
  "epic",
  "review-requested",
  "assigned",
  "authored",
  "mentions",
  "recent",
  "search",
];

const ISSUE_BUCKET_ORDER: ReadonlyArray<GithubMentionBucket> = [
  "epic",
  "assigned",
  "authored",
  "mentions",
  "review-requested",
  "recent",
  "search",
];

/**
 * A row's rank among the involvement buckets: its BEST bucket wins, because a
 * PR that is both this task's own and merely recent is a task PR.
 */
export function githubMentionBucketRank(
  section: GithubMentionSection,
  row: GithubMentionRow,
): number {
  const order =
    section === "pull-requests"
      ? PULL_REQUEST_BUCKET_ORDER
      : ISSUE_BUCKET_ORDER;
  const ranks = row.buckets.map((bucket) => order.indexOf(bucket));
  const known = ranks.filter((rank) => rank >= 0);
  return known.length === 0 ? order.length : Math.min(...known);
}

/**
 * Client-side match strength for a typed query, or null when the row does not
 * match at all. Lower is better, matching the fuzzy-ranking convention used
 * elsewhere in the picker.
 *
 * Number matches are deliberately first and by a wide margin: `#4917` and
 * `4917` are exact-reference intents, and a title that merely contains "4917"
 * must never outrank the PR that IS 4917.
 */
export function githubMentionMatchScore(
  row: GithubMentionRow,
  rawQuery: string,
): number | null {
  const query = rawQuery.trim().toLowerCase();
  if (query.length === 0) return 0;

  const numberScore = numberMatchScore(row, rawQuery, query);
  if (numberScore !== null) return numberScore;

  const title = row.title.toLowerCase();
  if (title === query) return 100;
  if (title.startsWith(query)) return 200;
  if (title.includes(query)) return 300;

  // Search the displayed host/owner/repo so typing a disambiguated label still
  // finds it. Both shorter forms are substrings.
  const qualified = `${row.githubHost}/${row.owner}/${row.repo}`.toLowerCase();
  if (qualified.includes(query)) return 400;

  const author = row.author?.login.toLowerCase() ?? "";
  if (author.length > 0 && author.includes(query)) return 500;

  if (isSubsequence(query, title)) return 600 + title.length;
  return null;
}

/**
 * Exact and prefix number matches must both outrank text.
 */
function numberMatchScore(
  row: GithubMentionRow,
  rawQuery: string,
  query: string,
): number | null {
  const reference = parseGithubReferenceQuery(rawQuery);
  if (reference !== null && referenceMatchesRow(reference, row)) return 0;
  const numberText = String(row.number);
  if (query === numberText || query === `#${numberText}`) return 0;
  if (!/^#?\d+$/.test(query)) return null;
  return numberText.startsWith(query.replace(/^#/, "")) ? 10 : null;
}

export interface RankGithubMentionRowsInput {
  readonly rows: ReadonlyArray<GithubMentionRow>;
  readonly section: GithubMentionSection;
  readonly query: string;
  readonly limit: number;
}

/**
 * The section's row order.
 *
 * With no query this is purely the product's default ordering: involvement
 * bucket, then recency. Once the user types, match strength leads and the
 * bucket becomes the tiebreak - the same philosophy as `resortByNameTier` in
 * root search, where what you typed outranks where a row came from.
 */
export function rankGithubMentionRows(
  input: RankGithubMentionRowsInput,
): ReadonlyArray<GithubMentionRow> {
  const { rows, section, query, limit } = input;
  if (rows.length === 0) return EMPTY_ROWS;
  const trimmed = query.trim();
  const scored = rows.flatMap((row) => {
    const score = githubMentionMatchScore(row, trimmed);
    if (score === null) return [];
    return [{ row, score, bucket: githubMentionBucketRank(section, row) }];
  });
  const ordered = scored.toSorted((left, right) => {
    if (trimmed.length > 0 && left.score !== right.score) {
      return left.score - right.score;
    }
    if (left.bucket !== right.bucket) return left.bucket - right.bucket;
    return right.row.updatedAt - left.row.updatedAt;
  });
  return ordered.slice(0, limit).map((item) => item.row);
}

/**
 * Applies the funnel's selection to already-cached rows, so a filter change
 * re-renders instantly instead of waiting on the network. Anything the cache
 * cannot answer (a `merged`/`closed`/`all` state the sweep never fetched) is
 * served by the search unary; this only narrows what is already here.
 */
export function filterGithubMentionRows(
  rows: ReadonlyArray<GithubMentionRow>,
  section: GithubMentionSection,
  filter: GithubMentionFilter,
): ReadonlyArray<GithubMentionRow> {
  return rows.filter(
    (row) =>
      rowMatchesRepository(row, filter.repository) &&
      rowMatchesState(row, filter.state) &&
      rowMatchesInvolvement(row, section, filter.involvement),
  );
}

function rowMatchesRepository(
  row: GithubMentionRow,
  repository: GithubMentionRepository | null,
): boolean {
  if (repository === null) return true;
  // The API and the configured remote can disagree on casing.
  return (
    githubRepositoryIdentityKey(row) === githubRepositoryIdentityKey(repository)
  );
}

function rowMatchesState(row: GithubMentionRow, state: string): boolean {
  if (state === "all") return true;
  return row.state === state;
}

/**
 * Involvement is answered from the row's own buckets. `everyone` never
 * narrows; a bucket the host did not emit for this row means the row is not in
 * it, which is exactly what a filter should conclude.
 */
function rowMatchesInvolvement(
  row: GithubMentionRow,
  section: GithubMentionSection,
  involvement: string,
): boolean {
  if (involvement === "everyone") return true;
  const bucket = involvementBucket(section, involvement);
  if (bucket === null) return true;
  return row.buckets.includes(bucket);
}

function involvementBucket(
  section: GithubMentionSection,
  involvement: string,
): GithubMentionBucket | null {
  if (involvement === "review-requested" && section === "pull-requests") {
    return "review-requested";
  }
  if (involvement === "assigned") return "assigned";
  if (involvement === "authored") return "authored";
  if (involvement === "mentions" && section === "issues") return "mentions";
  return null;
}

/**
 * Rank exact references first. Recognize bare digits with or without #
 * consistently with numberMatchScore. Keep root open on cache misses so a
 * section can still resolve the reference.
 */
export type GithubReferenceQuery =
  | { readonly kind: "number"; readonly number: number }
  | {
      readonly kind: "repository";
      /**
       * Null for owner/repo#123. The host comes first in host/owner/repo#123
       * for cross-host collisions. Repo names cannot contain slashes.
       */
      readonly githubHost: string | null;
      readonly owner: string;
      readonly repo: string;
      readonly number: number;
    }
  | {
      readonly kind: "url";
      readonly githubHost: string;
      readonly owner: string;
      readonly repo: string;
      readonly number: number;
      readonly section: GithubMentionSection;
    };

const BARE_NUMBER_REFERENCE = /^#?(\d{1,7})$/;
const REPOSITORY_REFERENCE = /^([A-Za-z0-9][\w.-]*)\/([\w.-]+)#(\d{1,7})$/;
const HOST_REPOSITORY_REFERENCE =
  /^([\w.-]+)\/([A-Za-z0-9][\w.-]*)\/([\w.-]+)#(\d{1,7})$/;
const URL_REFERENCE =
  /^(?:https?:\/\/)([\w.-]+)\/([A-Za-z0-9][\w.-]*)\/([\w.-]+)\/(pull|issues)\/(\d{1,7})(?:[/?#].*)?$/;

export function parseGithubReferenceQuery(
  rawQuery: string,
): GithubReferenceQuery | null {
  const query = rawQuery.trim();
  if (query.length === 0) return null;

  const bare = BARE_NUMBER_REFERENCE.exec(query);
  if (bare !== null) {
    const number = referenceNumber(bare[1]);
    return number === null ? null : { kind: "number", number };
  }

  const repository = REPOSITORY_REFERENCE.exec(query);
  if (repository !== null) {
    const number = referenceNumber(repository[3]);
    return number === null
      ? null
      : {
          kind: "repository",
          githubHost: null,
          owner: repository[1],
          repo: repository[2],
          number,
        };
  }

  const hostRepository = HOST_REPOSITORY_REFERENCE.exec(query);
  if (hostRepository !== null) {
    const number = referenceNumber(hostRepository[4]);
    return number === null
      ? null
      : {
          kind: "repository",
          githubHost: hostRepository[1],
          owner: hostRepository[2],
          repo: hostRepository[3],
          number,
        };
  }

  const url = URL_REFERENCE.exec(query);
  if (url !== null) {
    const number = referenceNumber(url[5]);
    return number === null
      ? null
      : {
          kind: "url",
          githubHost: url[1],
          owner: url[2],
          repo: url[3],
          number,
          section: url[4] === "pull" ? "pull-requests" : "issues",
        };
  }
  return null;
}

/**
 * The 1–7 digit patterns accept zero but the wire requires positive numbers.
 * Treat zero as prose to avoid keeping root open for an impossible Resolve row.
 */
function referenceNumber(raw: string): number | null {
  const parsed = Number(raw);
  return parsed > 0 ? parsed : null;
}

/** The row kind a URL reference's section names. */
function referenceSectionMatchesKind(
  section: GithubMentionSection,
  kind: GithubMentionRow["kind"],
): boolean {
  return section === "pull-requests"
    ? kind === "pull-request"
    : kind === "issue";
}

function referenceMatchesRow(
  reference: GithubReferenceQuery,
  row: GithubMentionRow,
): boolean {
  if (reference.number !== row.number) return false;
  if (reference.kind === "number") return true;
  if (reference.owner.toLowerCase() !== row.owner.toLowerCase()) return false;
  if (reference.repo.toLowerCase() !== row.repo.toLowerCase()) return false;
  // A host-qualified repository reference names ONE host's row, exactly like
  // a URL's host does below; the two-segment form stays host-agnostic.
  if (
    reference.kind === "repository" &&
    reference.githubHost !== null &&
    reference.githubHost.toLowerCase() !== row.githubHost.toLowerCase()
  ) {
    return false;
  }
  // Hostnames ignore case. Preserve exact rank for mixed-case URLs.
  if (reference.kind === "url") {
    if (reference.githubHost.toLowerCase() !== row.githubHost.toLowerCase()) {
      return false;
    }
    // GitHub shares a numbering sequence across issues and PRs. Only URLs
    // specify kind. Enforce it so Enter cannot insert an issue for a pull link.
    return referenceSectionMatchesKind(reference.section, row.kind);
  }
  return true;
}

/**
 * The host maps folders to repositories, so the client sorts paths to ignore
 * attachment order. Include host and epic because identical paths can lead to
 * different repositories and epic rankings. Otherwise a second tab could insert
 * another tab’s rows from the shared store before its catalog arrives.
 */
export function githubMentionScopeKey(
  input: GithubMentionScopeIdentity,
): string {
  return [
    input.hostId ?? "",
    input.epicId ?? "",
    ...[...input.workspacePaths].toSorted(),
  ].join("\x1f");
}

export interface GithubMentionScopeIdentity {
  /** Null before a host is bound; its rows are keyed apart from any host's. */
  readonly hostId: string | null;
  /** Null in the landing composer, which is its own bucket. */
  readonly epicId: string | null;
  readonly workspacePaths: ReadonlyArray<string>;
}
