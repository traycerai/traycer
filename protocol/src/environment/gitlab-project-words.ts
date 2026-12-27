/**
 * The words of a GitLab connection's projects, and how its ticks are counted.
 * The app and the dashboard draw the same row and the same list, so both take
 * them from here.
 */

const number = (value: number): string => value.toLocaleString("en-US");

const projects = (count: number): string =>
  count === 1 ? "1 project" : `${number(count)} projects`;

/** "acme", "acme and beta", "acme, beta and 3 more". */
function listed(names: readonly string[]): string {
  if (names.length > 3)
    return `${names.slice(0, 2).join(", ")} and ${number(names.length - 2)} more`;
  const last = names.at(-1) ?? "";
  return names.length < 2
    ? last
    : `${names.slice(0, -1).join(", ")} and ${last}`;
}

export const GITLAB_PROJECTS_COPY = {
  row: "Projects",
  change: "Change",
  show: "Show",
  title: "GitLab projects",
  every: "All projects you maintain, including new ones",
  picked: "Only these",
  searchLabel: "Search projects",
  /** `total` is null while GitLab has more projects than the list. */
  search: (total: number | null) =>
    total === null || total < 2
      ? "Search projects"
      : `Search ${projects(total)}`,
  group: (count: number) => `Group · ${projects(count)}`,
  recent: (shown: number) =>
    `Your ${number(shown)} most recent projects. Search finds the rest.`,
  noMatch: (account: string | null) =>
    account === null
      ? "No match"
      : `No match. Only projects ${account} maintains are here`,
  noneMaintained: (account: string | null) =>
    account === null
      ? "No projects yet"
      : `${account} isn’t a Maintainer of any project yet`,
  unread: "Couldn’t load your projects.",
  failed: "Couldn’t save. Try again.",
  changed: "The projects changed. Check them and save again.",
  changedMark: "Changed",
  connectAgain: "Connect GitLab again.",
} as const;

/** What a read of the connected projects tells their row. */
export interface GitlabProjectsShown {
  readonly all: boolean;
  readonly count: number;
  /**
   * The first of what is ticked. A group reads "acme/payments (group)". Empty
   * from a server that only counts.
   */
  readonly names: readonly string[];
  /** How many things are ticked, where a group is one. */
  readonly picked: number;
  readonly progress: { readonly done: number; readonly total: number } | null;
  readonly left: { readonly total: number; readonly connected: number } | null;
  /** Null from a server that doesn’t say whose projects they are. */
  readonly account: string | null;
}

export interface GitlabProjectsLine {
  readonly busy: boolean;
  readonly text: string;
}

/** What the Projects row says is connected. */
export function gitlabProjectsLine(
  shown: GitlabProjectsShown,
): GitlabProjectsLine {
  const { all, count, names, picked, progress, left, account } = shown;
  if (progress !== null)
    return {
      busy: true,
      text: `Connecting ${number(progress.done)} of ${number(progress.total)}`,
    };
  const line = (text: string): GitlabProjectsLine => ({ busy: false, text });
  if (left !== null)
    return line(
      `${number(left.connected)} of ${projects(left.total)} connected`,
    );
  if (all && count === 0)
    return line(
      account === null
        ? "No projects yet"
        : `No projects yet. ${account} isn’t a Maintainer of any`,
    );
  if (all)
    return line(
      account === null ? "All projects" : `All projects ${account} maintains`,
    );
  if (names.length === 0) return line(projects(count));
  const more = picked - names.length;
  return line(names.join(", ") + (more > 0 ? ` +${number(more)}` : ""));
}

/** Why GitLab connected no webhook to a project someone ticked. */
export type GitlabRefusedReason = "role" | "gone" | "failed";

export function gitlabRefusedLine(
  project: { readonly name: string; readonly reason: GitlabRefusedReason },
  account: string | null,
): string {
  const line = `Couldn’t connect ${project.name}`;
  return project.reason === "role" && account !== null
    ? `${line}. ${account} isn’t a Maintainer there`
    : line;
}

export function gitlabStoppedLine(name: string): string {
  return `${name} stopped sending`;
}

/** The projects one connection has no room for. */
export function gitlabLeftLine(left: {
  readonly total: number;
  readonly connected: number;
}): string {
  return `${projects(left.total - left.connected)} not connected`;
}

/** The projects another account's sign-in takes off. */
export function gitlabLosesLine(
  names: readonly string[],
  account: string,
): string {
  return `${listed(names)} ${names.length === 1 ? "stops" : "stop"}. ${account} isn’t a Maintainer there`;
}

interface NamedProject {
  readonly id: string;
  /** The full path, such as `acme/web`. */
  readonly name: string;
}
interface NamedGroup extends NamedProject {
  readonly count: number;
}

const isInside = (name: string, group: NamedProject): boolean =>
  name.startsWith(`${group.name}/`);

/** Whether a ticked group already holds what `name` is the path of. */
export function inGitlabGroup(
  name: string,
  tickedGroups: readonly NamedProject[],
): boolean {
  return tickedGroups.some((group) => isInside(name, group));
}

/** The ticks without the ones a ticked group already holds. */
export function gitlabPick<P extends NamedProject, G extends NamedGroup>(
  tickedProjects: readonly P[],
  tickedGroups: readonly G[],
): {
  readonly projects: readonly P[];
  readonly groups: readonly G[];
  /** How many projects they are together. */
  readonly count: number;
} {
  const groups = tickedGroups.filter(
    ({ name }) => !inGitlabGroup(name, tickedGroups),
  );
  const own = tickedProjects.filter(({ name }) => !inGitlabGroup(name, groups));
  return {
    projects: own,
    groups,
    count: groups.reduce((sum, { count }) => sum + count, own.length),
  };
}

const CHOOSE = "Choose a project";

/** The button that saves the list. `count` is null for all projects. */
export function gitlabSaveLabel(count: number | null): string {
  if (count === null) return "Save";
  return count === 0 ? CHOOSE : `Save ${projects(count)}`;
}

/**
 * The button that goes on after GitLab's approval. `total` is null while
 * GitLab has more projects than the list.
 */
export function gitlabContinueLabel(
  count: number | null,
  total: number | null,
): string {
  if (count === 0) return CHOOSE;
  if (count !== null) return `Continue with ${projects(count)}`;
  if (total === null) return "Continue with all projects";
  return `Continue with ${total === 1 ? "" : "all "}${projects(total)}`;
}

/** What is asked before a save takes projects from the bots that hear them. */
export function gitlabTakeOffQuestion(asked: {
  /** The projects that go off and that a bot uses. Null is one without a name. */
  readonly names: readonly (string | null)[];
  readonly bots: number;
  /** All projects, or a group, goes off, and with it the new ones. */
  readonly stopsNew: boolean;
}): {
  readonly title: string;
  readonly effect: string;
  readonly confirm: string;
} {
  const { names, bots, stopsNew } = asked;
  if (names.length === 0)
    return {
      title: "Connect only these projects?",
      effect: "New projects stop joining.",
      confirm: "Save",
    };
  const one = names.length === 1;
  return {
    title: `Disconnect ${(one ? names[0] : null) ?? projects(names.length)}?`,
    effect: `${bots === 1 ? "1 bot stops" : `${number(bots)} bots stop`} hearing ${one ? "this project" : "them"}${stopsNew ? ", and new projects stop joining" : ""}.`,
    confirm: "Disconnect",
  };
}
