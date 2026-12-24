import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";

/**
 * What deleting tasks loses, in words, for the desktop dialog and the phone's
 * sheet. Every sentence either surface shows about a delete is written here.
 */

export type DeleteTaskKind = "shared" | "factory" | "working" | "pinned";

export interface DeleteTasksSummaryLine {
  readonly key: string;
  readonly kinds: readonly DeleteTaskKind[];
  readonly tasks: readonly { readonly id: string; readonly title: string }[];
  /** The emphasised start: the task's name, or the total. */
  readonly lead: string;
  /** What follows it; empty when the lead says everything. */
  readonly rest: string;
  /** A total: it opens to the names in `tasks`. */
  readonly isTotal: boolean;
}

export interface DeleteTasksSummary {
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly lines: readonly DeleteTasksSummaryLine[];
}

/**
 * What the delete does to a task's agents. Only the computer that carries out
 * the delete ends them.
 *
 * - `stop`: every agent is on that computer.
 * - `partly`: one may be on another computer. `computer` completes "on …".
 * - `unknown`: no computer that can be named carries out the delete.
 */
export type DeleteAgentOutcome =
  | { readonly kind: "stop" }
  | { readonly kind: "partly"; readonly computer: string }
  | { readonly kind: "unknown" };

export interface DeleteTaskFacts {
  readonly id: string;
  readonly title: string;
  readonly kinds: ReadonlySet<DeleteTaskKind>;
  readonly agents: DeleteAgentOutcome;
}

/** Up to this many tasks are named one by one; more are totals. */
const MAX_NAMED_TASKS = 3;

export const DELETE_TASKS_DESCRIPTION = "This can't be undone.";

/**
 * The sentence above the worktrees. `computer` is the one they are read from,
 * as "this computer" or a name; null when there is no other to confuse it with.
 */
export function worktreeListDescription(computer: string | null): string {
  return computer === null
    ? "Only worktrees nothing else is using are listed."
    : `Only worktrees on ${computer} that nothing else is using are listed.`;
}

function agentSentence(
  outcome: DeleteAgentOutcome,
  subject: "It" | "The agent" | "They",
): string {
  const many = subject === "They";
  const pronoun = many ? "they" : "it";
  const finish = many ? "they finish" : "it finishes";
  switch (outcome.kind) {
    case "stop":
      return many ? "They stop." : `${subject} stops.`;
    case "partly": {
      const agent = subject === "The agent" ? "the agent" : pronoun;
      const runs = many ? "run" : "runs";
      return `If ${agent} ${runs} on another computer, ${pronoun} may keep going until ${finish}.`;
    }
    case "unknown":
      return `${subject} may keep going until ${finish}.`;
  }
}

function botsSentence(outcome: DeleteAgentOutcome, many: boolean): string {
  const bots = many ? "Their bots" : "Its bots";
  switch (outcome.kind) {
    case "stop":
      return `${bots} stop.`;
    case "partly":
      return `${bots} stop on ${outcome.computer}.`;
    case "unknown":
      return `${bots} may keep going until they finish.`;
  }
}

/** Reads one row's facts. `computerName` answers "this computer" or a name. */
export function deleteTaskFacts(
  item: HistoryItem,
  context: {
    readonly working: boolean;
    /** Pinned tasks are named only for a selection made with Select all. */
    readonly tellPinned: boolean;
    /** The computer the delete of this task is sent to. */
    readonly deletingHostId: string | null;
    readonly computerName: (hostId: string) => string | null;
  },
): DeleteTaskFacts {
  const kinds = new Set<DeleteTaskKind>();
  // An organization grant is a task the person's team can open, whoever
  // created it.
  const shared =
    item.ownership === "shared" || item.permissionAccessType === "organization";
  if (shared) kinds.add("shared");
  if (item.kind === "factory") kinds.add("factory");
  if (context.working) kinds.add("working");
  if (context.tellPinned && item.isPinned) kinds.add("pinned");
  return {
    id: item.epicId,
    title: historyItemDisplayTitle(item),
    kinds,
    agents: deleteAgentOutcome(item, shared, context),
  };
}

function deleteAgentOutcome(
  item: HistoryItem,
  shared: boolean,
  context: {
    readonly deletingHostId: string | null;
    readonly computerName: (hostId: string) => string | null;
  },
): DeleteAgentOutcome {
  const { deletingHostId } = context;
  if (deletingHostId === null || deletingHostId === POOL_HOST_ID)
    return { kind: "unknown" };
  // `chatHostIds` covers the person's own agents only, so it cannot say where
  // another member's agent on a shared task runs. Null and empty both mean the
  // row does not know.
  const agentHostIds = item.chatHostIds ?? [];
  const everyAgentIsThere =
    !shared &&
    agentHostIds.length > 0 &&
    agentHostIds.every((hostId) => hostId === deletingHostId);
  if (everyAgentIsThere) return { kind: "stop" };
  const computer = context.computerName(deletingHostId);
  return computer === null ? { kind: "unknown" } : { kind: "partly", computer };
}

/**
 * `ids` is every task being deleted. `facts` holds the ones whose row is
 * loaded; a task without one is counted in the title and not described.
 */
export function summarizeTaskDelete(input: {
  readonly ids: readonly string[];
  readonly facts: readonly DeleteTaskFacts[];
}): DeleteTasksSummary {
  const { ids, facts } = input;
  const affected = facts.filter((task) => task.kinds.size > 0);
  return {
    title: deleteTitle(ids, facts),
    description: DELETE_TASKS_DESCRIPTION,
    confirmLabel:
      ids.length === 1 ? "Delete task" : `Delete ${ids.length} tasks`,
    lines:
      affected.length <= MAX_NAMED_TASKS
        ? affected.map(namedLine)
        : totalLines(affected),
  };
}

function deleteTitle(
  ids: readonly string[],
  facts: readonly DeleteTaskFacts[],
): string {
  if (ids.length !== 1) return `Delete ${ids.length} tasks?`;
  const only = facts.find((task) => task.id === ids[0]);
  return only === undefined ? "Delete 1 task?" : `Delete "${only.title}"?`;
}

/** One task, and everything that applies to it, in one line. */
function namedLine(task: DeleteTaskFacts): DeleteTasksSummaryLine {
  const { kinds, agents } = task;
  const working = kinds.has("working");
  const factory = kinds.has("factory");
  const states = (["shared", "pinned"] as const).filter((kind) =>
    kinds.has(kind),
  );
  let what = "has an agent working";
  if (factory) {
    what = `is a ${[...states, "factory"].join(" ")}${working ? " with an agent working" : ""}`;
  } else if (states.length > 0) {
    what = `is ${states.join(" and ")}${working ? " and has an agent working" : ""}`;
  }
  const consequences: string[] = [];
  if (kinds.has("shared")) consequences.push("It is deleted for everyone.");
  if (factory) consequences.push(botsSentence(agents, false));
  else if (working) {
    consequences.push(
      agentSentence(agents, states.length === 0 ? "It" : "The agent"),
    );
  }
  return {
    key: task.id,
    kinds: [...kinds],
    tasks: [{ id: task.id, title: task.title }],
    lead: task.title,
    rest: [`${what}.`, ...consequences].join(" "),
    isTotal: false,
  };
}

/** One line per kind; a task is counted in each kind it has. */
function totalLines(
  affected: readonly DeleteTaskFacts[],
): readonly DeleteTasksSummaryLine[] {
  const of = (kind: DeleteTaskKind) =>
    affected.filter((task) => task.kinds.has(kind));
  return [
    ...totalLine("shared", of("shared"), (many) => ({
      lead: many ? "are shared" : "is shared",
      rest: `with other people. ${many ? "They are" : "It is"} deleted for everyone.`,
    })),
    ...splitByOutcome(of("factory")).flatMap(({ outcome, tasks }) =>
      totalLine("factory", tasks, (many) => ({
        lead: many ? "are factories." : "is a factory.",
        rest: botsSentence(outcome, many),
      })),
    ),
    ...splitByOutcome(of("working")).flatMap(({ outcome, tasks }) =>
      totalLine("working", tasks, (many) => ({
        lead: many ? "have an agent working." : "has an agent working.",
        rest: agentSentence(outcome, many ? "They" : "It"),
      })),
    ),
    ...totalLine("pinned", of("pinned"), (many) => ({
      lead: many ? "are pinned." : "is pinned.",
      rest: "",
    })),
  ];
}

/** Tasks whose agents stop and tasks whose agents may not are told apart. */
function splitByOutcome(tasks: readonly DeleteTaskFacts[]): ReadonlyArray<{
  readonly outcome: DeleteAgentOutcome;
  readonly tasks: readonly DeleteTaskFacts[];
}> {
  const groups = new Map<
    string,
    { outcome: DeleteAgentOutcome; tasks: DeleteTaskFacts[] }
  >();
  for (const task of tasks) {
    const key = JSON.stringify(task.agents);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { outcome: task.agents, tasks: [task] });
    } else group.tasks.push(task);
  }
  return [...groups.values()];
}

function totalLine(
  kind: DeleteTaskKind,
  tasks: readonly DeleteTaskFacts[],
  words: (many: boolean) => { readonly lead: string; readonly rest: string },
): readonly DeleteTasksSummaryLine[] {
  if (tasks.length === 0) return [];
  const { lead, rest } = words(tasks.length > 1);
  return [
    {
      key: `${kind}:${tasks[0].id}`,
      kinds: [kind],
      tasks: tasks.map(({ id, title }) => ({ id, title })),
      lead: `${tasks.length} ${lead}`,
      rest,
      isTotal: true,
    },
  ];
}
