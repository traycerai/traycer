import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { GithubMentionRepository } from "@traycer/protocol/host/mention-schemas";
import {
  asIssueMentionFilter,
  asPullRequestMentionFilter,
  EMPTY_GITHUB_SECTION_CONTEXT,
  filterGithubMentionRows,
  type GithubMentionFilter,
  type GithubMentionSectionContext,
  githubMentionRowsForSection,
  githubMentionRowsWithinScope,
  githubMentionSectionForStep,
  githubRepositoryQualification,
  isDefaultGithubMentionFilter,
  mergeGithubMentionRows,
  type MentionFlowStep,
  rankGithubMentionRows,
  withGithubMentionRepository,
} from "@/lib/composer/mentions";
import { queryClient } from "@/lib/query-client";
import {
  reconcileRepositorySelection,
  restoreUnrepresentedRepositorySelection,
  selectGithubMentionFilter,
  useGithubMentionFilterStore,
} from "@/stores/composer/github-mention-filter-store";
import type { Answer } from "../../../live/directory/rpc";
import type { MenuItem } from "../../shell/bar";
import { ask } from "./ask";
import type { MentionSource } from "./mentions";

const CATALOG_STALE_MS = 60_000;
const SEARCH_STALE_MS = 30_000;
const NO_REPOSITORIES: readonly GithubMentionRepository[] = [];

type Section = "pull-requests" | "issues";

/** The filter of the open GitHub section, as a menu. */
export interface MentionFilter {
  readonly active: boolean;
  readonly items: readonly MenuItem[];
}

function useCatalog(
  source: MentionSource,
  section: Section,
  wanted: boolean,
  open: boolean,
) {
  const question = {
    epicId: source.taskId,
    workspacePaths: source.roots.toSorted(),
    section,
  };
  const enabled = wanted && source.roots.length > 0;
  const held = useQuery(
    {
      ...ask(
        source.remote,
        "mention.githubCatalog",
        { ...question, refresh: "none" },
        CATALOG_STALE_MS,
      ),
      enabled,
    },
    queryClient,
  );
  // The computer answers from what it last read. An open section asks it to
  // read GitHub again when that is old.
  const fresh = useQuery(
    {
      ...ask(
        source.remote,
        "mention.githubCatalog",
        { ...question, refresh: "auto" },
        CATALOG_STALE_MS,
      ),
      enabled: enabled && open && held.data?.stale === true,
    },
    queryClient,
  );
  return { read: held, data: fresh.data ?? held.data ?? null, fresh };
}

function rowsOf(
  catalog: Answer<"mention.githubCatalog"> | null,
  searched: Answer<"mention.githubSearch"> | undefined,
  section: Section,
  query: string,
  limit: number,
  filter: GithubMentionFilter | null,
): GithubMentionSectionContext {
  if (catalog === null) return EMPTY_GITHUB_SECTION_CONTEXT;
  const merged = githubMentionRowsWithinScope(
    mergeGithubMentionRows(
      githubMentionRowsForSection(catalog.rows, section),
      githubMentionRowsForSection(searched?.rows ?? [], section),
    ),
    catalog.repositories,
  );
  return {
    rows: rankGithubMentionRows({
      rows:
        filter === null
          ? merged
          : filterGithubMentionRows(merged, section, filter),
      section,
      query,
      limit,
    }),
    rowsHeld: false,
    repositories: catalog.repositories,
  };
}

const PULL_STATES = [
  ["open", "Open"],
  ["merged", "Merged"],
  ["closed", "Closed"],
  ["all", "All"],
] as const;
const PULL_PEOPLE = [
  ["everyone", "Everyone"],
  ["review-requested", "Review requested"],
  ["assigned", "Assigned to me"],
  ["authored", "Authored by me"],
] as const;
const ISSUE_STATES = [
  ["open", "Open"],
  ["closed", "Closed"],
  ["all", "All"],
] as const;
const ISSUE_PEOPLE = [
  ["everyone", "Everyone"],
  ["assigned", "Assigned to me"],
  ["authored", "Authored by me"],
  ["mentions", "Mentions me"],
] as const;

function choices<Value extends string>(
  options: readonly (readonly [Value, string])[],
  chosen: Value,
  pick: (value: Value) => void,
): MenuItem {
  return {
    title: "",
    inline: true,
    children: options.map(([value, title]) => ({
      title,
      selected: value === chosen,
      onPress: () => pick(value),
    })),
  };
}

function repositoryName(
  repository: GithubMentionRepository,
  all: readonly GithubMentionRepository[],
): string {
  const path = `${repository.owner}/${repository.repo}`;
  switch (githubRepositoryQualification(repository, all)) {
    case "none":
    case "repo":
      return repository.repo;
    case "owner-repo":
      return path;
    case "host-owner-repo":
      return `${path} (${repository.githubHost})`;
  }
}

function filterMenu(
  taskId: string | null,
  section: Section,
  selected: GithubMentionFilter,
  repositories: readonly GithubMentionRepository[],
): MentionFilter {
  const save = (filter: GithubMentionFilter) =>
    useGithubMentionFilterStore
      .getState()
      .setFilter({ epicId: taskId, section, filter });
  // A repository chosen earlier whose folder is away now stays chosen.
  const keep = (next: GithubMentionFilter) =>
    save(
      restoreUnrepresentedRepositorySelection(
        section,
        next,
        selectGithubMentionFilter(
          useGithubMentionFilterStore.getState(),
          taskId,
          section,
        ).repository,
        repositories,
      ),
    );
  const items: MenuItem[] = [];
  if (section === "pull-requests") {
    const filter = asPullRequestMentionFilter(selected);
    items.push(
      choices(PULL_STATES, filter.state, (state) => keep({ ...filter, state })),
      choices(PULL_PEOPLE, filter.involvement, (involvement) =>
        keep({ ...filter, involvement }),
      ),
    );
  } else {
    const filter = asIssueMentionFilter(selected);
    items.push(
      choices(ISSUE_STATES, filter.state, (state) =>
        keep({ ...filter, state }),
      ),
      choices(ISSUE_PEOPLE, filter.involvement, (involvement) =>
        keep({ ...filter, involvement }),
      ),
    );
  }
  if (repositories.length > 1)
    items.push({
      title: "Repository",
      children: [
        {
          title: "All repositories",
          selected: selected.repository === null,
          onPress: () =>
            save(withGithubMentionRepository(section, selected, null)),
        },
        ...repositories.map((repository) => ({
          title: repositoryName(repository, repositories),
          selected: selected.repository === repository,
          onPress: () =>
            save(withGithubMentionRepository(section, selected, repository)),
        })),
      ],
    });
  return { active: !isDefaultGithubMentionFilter(section, selected), items };
}

/** The pull requests and issues of the `@` menu. */
export function useGithubMentions(
  source: MentionSource,
  step: MentionFlowStep,
  query: string,
  settled: string,
  limit: number,
) {
  const { remote, taskId } = source;
  const open = githubMentionSectionForStep(step);
  const root = step.kind === "root";
  // Null before the handshake, which has always happened by the time a menu
  // can open, so null here means the computer has no such method.
  const supported =
    remote.unaryVersion("mention.githubCatalog") !== null &&
    remote.unaryVersion("mention.githubSearch") !== null;
  const pulls = useCatalog(
    source,
    "pull-requests",
    supported && (root || open === "pull-requests"),
    open === "pull-requests",
  );
  const issues = useCatalog(
    source,
    "issues",
    supported && (root || open === "issues"),
    open === "issues",
  );
  const section = open ?? "pull-requests";
  const catalog = (open === "issues" ? issues : pulls).data;
  const repositories = catalog?.repositories ?? NO_REPOSITORIES;
  const stored = useGithubMentionFilterStore((state) =>
    selectGithubMentionFilter(state, taskId, section),
  );
  const filter = useMemo(
    () =>
      catalog === null
        ? stored
        : reconcileRepositorySelection(section, stored, repositories),
    [catalog, section, stored, repositories],
  );
  const words = settled.trim();
  const base = {
    epicId: taskId,
    workspacePaths: source.roots.toSorted(),
    query: words,
  };
  const search = useQuery(
    {
      ...ask(
        remote,
        "mention.githubSearch",
        section === "issues"
          ? { ...base, section, filter: asIssueMentionFilter(filter) }
          : { ...base, section, filter: asPullRequestMentionFilter(filter) },
        SEARCH_STALE_MS,
      ),
      // The catalog answers only the plain list.
      enabled:
        supported &&
        open !== null &&
        source.roots.length > 0 &&
        (words !== "" || !isDefaultGithubMentionFilter(section, filter)) &&
        (catalog !== null || filter.repository === null),
    },
    queryClient,
  );
  const [now] = useState(Date.now);
  const show = (each: Section, { data }: typeof pulls) => {
    if (open === each)
      return rowsOf(data, search.data, each, query, limit, filter);
    return root && query.trim() !== ""
      ? rowsOf(data, undefined, each, query, limit, null)
      : EMPTY_GITHUB_SECTION_CONTEXT;
  };
  const reads = [pulls.read, pulls.fresh, issues.read, issues.fresh, search];
  return {
    context: {
      pullRequests: show("pull-requests", pulls),
      issues: show("issues", issues),
      supported,
      now,
    },
    filter:
      open === null || !supported || catalog === null
        ? null
        : filterMenu(taskId, open, filter, repositories),
    waiting:
      (open !== null || query.trim() !== "") &&
      reads.some((read) => read.isFetching),
    failed: reads.some((read) => read.isError),
  };
}
