import {
  gitlabPick,
  inGitlabGroup,
} from "@traycer/protocol/environment/gitlab-project-words";
import type {
  GitlabFoundProject,
  GitlabGroupChoice,
  GitlabProjectChoicesResponse,
  GitlabProjectsInUse,
  GitlabProjectsSaveBody,
} from "@traycer/protocol/environment/gitlab-projects";

/**
 * The ticks of a GitLab project list, as the app, the dashboard and the page
 * after GitLab's approval keep them until they are saved.
 */

/** The list that is ticked. The page after the approval has no `handle`. */
export type GitlabProjectList = Pick<
  GitlabProjectChoicesResponse,
  "all" | "projects" | "groups"
>;

/** What a person has chosen and not saved yet. */
export interface GitlabProjectDraft {
  readonly all: boolean;
  /** The rows ticked by hand, by `gitlabProjectKey` and `gitlabGroupKey`. */
  readonly ticked: ReadonlySet<string>;
  /** The projects a search found that were ticked, which stay in the list. */
  readonly found: readonly GitlabFoundProject[];
}

/** GitLab numbers its projects and its groups apart, so an id can be both. */
export const gitlabProjectKey = (id: string): string => `project:${id}`;
export const gitlabGroupKey = (id: string): string => `group:${id}`;

/**
 * The draft of a list as it was read. What a group holds is on by the group
 * alone, so that taking the group off takes it off too.
 */
export function gitlabDraftOf(list: GitlabProjectList): GitlabProjectDraft {
  const { projects, groups } = gitlabPick(
    list.projects.filter(({ selected }) => selected),
    (list.groups ?? []).filter(({ selected }) => selected),
  );
  return {
    all: list.all,
    ticked: new Set([
      ...projects.map(({ id }) => gitlabProjectKey(id)),
      ...groups.map(({ id }) => gitlabGroupKey(id)),
    ]),
    found: [],
  };
}

/** `draft`'s own changes to `from`, made to the list that replaced it. */
export function carryGitlabDraft(
  draft: GitlabProjectDraft,
  from: GitlabProjectList,
  to: GitlabProjectList,
): GitlabProjectDraft {
  const before = gitlabDraftOf(from);
  const takenOff = (from.groups ?? []).filter(({ id }) => {
    const key = gitlabGroupKey(id);
    return before.ticked.has(key) && !draft.ticked.has(key);
  });
  // The new list may name one by one what a group held that was taken off.
  const stays = ({ name }: { readonly name: string }): boolean =>
    !inGitlabGroup(name, takenOff);
  const now = gitlabDraftOf({
    all: to.all,
    projects: to.projects.filter(stays),
    groups: to.groups?.filter(stays),
  });
  const listed = new Set(to.projects.map(({ id }) => id));
  return {
    all: draft.all === before.all ? now.all : draft.all,
    ticked: new Set([
      ...[...now.ticked].filter(
        (key) => draft.ticked.has(key) || !before.ticked.has(key),
      ),
      ...[...draft.ticked].filter((key) => !before.ticked.has(key)),
    ]),
    found: draft.found.filter(({ id }) => !listed.has(id)),
  };
}

/** What the ticks come to, without the ones a ticked group already holds. */
export function gitlabDraftPick(
  draft: GitlabProjectDraft,
  list: GitlabProjectList,
): {
  readonly projects: readonly GitlabFoundProject[];
  readonly groups: readonly GitlabGroupChoice[];
  readonly count: number;
} {
  return gitlabPick<GitlabFoundProject, GitlabGroupChoice>(
    [...list.projects, ...draft.found].filter(({ id }) =>
      draft.ticked.has(gitlabProjectKey(id)),
    ),
    (list.groups ?? []).filter(({ id }) =>
      draft.ticked.has(gitlabGroupKey(id)),
    ),
  );
}

/** What a save names. An older server offers no groups and takes none. */
export function gitlabDraftSelection(
  draft: GitlabProjectDraft,
  list: GitlabProjectList,
): GitlabProjectsSaveBody["projects"] {
  if (draft.all) return { mode: "all" };
  const { projects, groups } = gitlabDraftPick(draft, list);
  return {
    mode: "picked",
    ids: projects.map(({ id }) => id),
    ...(list.groups !== undefined && {
      groupIds: groups.map(({ id }) => id),
    }),
  };
}

/** The body of a save, after the person agreed to `agreed`. */
export function gitlabProjectsSaveBody(
  list: GitlabProjectChoicesResponse,
  draft: GitlabProjectDraft,
  { projectIds, bots, stopsNew }: GitlabProjectsInUse,
): GitlabProjectsSaveBody {
  const knowsGroups = list.groups !== undefined;
  return {
    handle: list.handle,
    projects: gitlabDraftSelection(draft, list),
    agreed: {
      projectIds,
      bots,
      ...(knowsGroups && stopsNew !== undefined && { stopsNew }),
    },
    ...(knowsGroups && { knowsStopsNew: true }),
  };
}
