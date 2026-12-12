import type { TaskAgentsView } from "@/stores/task-bots/task-panel-store";
import type { CloudAgentRow } from "./cloud-task-agents";
import type { TaskAgentRow, TaskBotState } from "./task-bots-model";

/** One group of the Agents tab: its heading, the task's own agents, and cloud-listed ones. */
export interface AgentGroup {
  readonly key: string;
  readonly label: string;
  readonly agents: ReadonlyArray<TaskAgentRow>;
  readonly cloudAgents: ReadonlyArray<CloudAgentRow>;
}

/**
 * The deepest level a row is drawn at. An agent deeper than this sits at this
 * level's indent, under the same guide lines, so a long chain of agents never
 * squeezes a name to nothing in the panel's narrow column: four levels take
 * 48px.
 */
export const MAX_DRAWN_DEPTH = 4;

/**
 * Whether "Working" keeps an agent: one running a turn, and one waiting on the
 * person (`needs-you`), whose turn is not over either. An idle or failed agent
 * is not working.
 */
export function agentIsWorking(state: TaskBotState): boolean {
  return state.kind === "working" || state.kind === "needs-you";
}

/** A row as drawn: the row, and the level its guide lines draw it at. */
export interface DrawnRow<T> {
  readonly row: T;
  readonly depth: number;
}

/** One choice of the bot picker: a group, or every bot (`key` null). */
export interface AgentsPickerOption {
  readonly key: string | null;
  readonly label: string;
  /** Every agent the choice holds, whether or not "Working" hides some. */
  readonly count: number;
}

/** A group as the tab draws it. */
export interface ShownAgentGroup {
  readonly key: string;
  readonly label: string;
  readonly open: boolean;
  /** The rows the group shows when open: all of them, or only the working. */
  readonly count: number;
  readonly agents: ReadonlyArray<DrawnRow<TaskAgentRow>>;
  readonly cloudAgents: ReadonlyArray<DrawnRow<CloudAgentRow>>;
}

export interface AgentsTabLayout {
  readonly options: ReadonlyArray<AgentsPickerOption>;
  /** The picked group's key; null for every bot, or for a pick whose group is gone. */
  readonly bot: string | null;
  readonly groups: ReadonlyArray<ShownAgentGroup>;
}

/** The label of the picker's first choice. */
export const ALL_BOTS_LABEL = "All bots";

function groupSize(group: AgentGroup): number {
  return group.agents.length + group.cloudAgents.length;
}

/**
 * Each kept row with the level it is drawn at: the number of kept rows above
 * it in its chain, capped at {@link MAX_DRAWN_DEPTH}. `rows` is depth-first,
 * each at its depth under the bot, so a row's chain is the stack of rows
 * above it at lesser depths. With every row kept, a row is drawn at its own
 * depth; with some hidden, a kept agent hangs under its nearest kept one.
 */
export function drawnRows<T extends { readonly depth: number }>(
  rows: ReadonlyArray<T>,
  keep: (row: T) => boolean,
): ReadonlyArray<DrawnRow<T>> {
  const chain: Array<{ readonly depth: number; readonly kept: boolean }> = [];
  const drawn: Array<DrawnRow<T>> = [];
  let keptAbove = 0;
  for (const row of rows) {
    while (chain.length > 0 && chain[chain.length - 1].depth >= row.depth) {
      if (chain.pop()?.kept) keptAbove -= 1;
    }
    const kept = keep(row);
    if (kept) {
      drawn.push({ row, depth: Math.min(keptAbove, MAX_DRAWN_DEPTH) });
      keptAbove += 1;
    }
    chain.push({ depth: row.depth, kept });
  }
  return drawn;
}

function keepAll(): boolean {
  return true;
}

function keepWorking(row: TaskAgentRow): boolean {
  return agentIsWorking(row.state);
}

/**
 * What the Agents tab draws for `view`: the picker's choices, every group's
 * total; and the groups shown, the picked one alone or all of them. With
 * "Working" on, a group shows only its working agents, a cloud-listed agent
 * (whose state this app does not know) never, and a group left with none is
 * left out.
 */
export function layoutAgentsTab(
  groups: ReadonlyArray<AgentGroup>,
  view: TaskAgentsView,
): AgentsTabLayout {
  const bot =
    view.bot !== null && groups.some((group) => group.key === view.bot)
      ? view.bot
      : null;
  const options: AgentsPickerOption[] = [
    {
      key: null,
      label: ALL_BOTS_LABEL,
      count: groups.reduce((total, group) => total + groupSize(group), 0),
    },
    ...groups.map((group) => ({
      key: group.key,
      label: group.label,
      count: groupSize(group),
    })),
  ];
  const shown: ShownAgentGroup[] = [];
  for (const group of groups) {
    if (bot !== null && group.key !== bot) continue;
    const agents = drawnRows(
      group.agents,
      view.working ? keepWorking : keepAll,
    );
    const cloudAgents = view.working
      ? []
      : drawnRows(group.cloudAgents, keepAll);
    const count = agents.length + cloudAgents.length;
    if (view.working && count === 0) continue;
    shown.push({
      key: group.key,
      label: group.label,
      open: !view.folded.includes(group.key),
      count,
      agents,
      cloudAgents,
    });
  }
  return { options, bot, groups: shown };
}

/** `view` with `bot` picked: that group open, the others as they were. */
export function pickAgentsBot(
  view: TaskAgentsView,
  bot: string | null,
): TaskAgentsView {
  return {
    ...view,
    bot,
    folded:
      bot === null ? view.folded : view.folded.filter((key) => key !== bot),
  };
}

/** `view` with group `key` folded if it was open, open if it was folded. */
export function toggleAgentsGroup(
  view: TaskAgentsView,
  key: string,
): TaskAgentsView {
  return {
    ...view,
    folded: view.folded.includes(key)
      ? view.folded.filter((folded) => folded !== key)
      : [...view.folded, key],
  };
}

/**
 * The view that shows the agent `chatId`, for a reveal: every bot if the
 * picked one is not its group's, "Working" off if it is not working, and its
 * group open. Null when the view already shows it, or when no group lists it
 * as one of the task's own agents (a cloud-listed row has no node to reveal).
 */
export function agentsViewRevealing(
  groups: ReadonlyArray<AgentGroup>,
  view: TaskAgentsView,
  chatId: string,
): TaskAgentsView | null {
  for (const group of groups) {
    const agent = group.agents.find((row) => row.chat.id === chatId);
    if (agent === undefined) continue;
    const effectiveBot =
      view.bot !== null && groups.some((entry) => entry.key === view.bot)
        ? view.bot
        : null;
    const hiddenByBot = effectiveBot !== null && effectiveBot !== group.key;
    const hiddenByWorking = view.working && !agentIsWorking(agent.state);
    const hiddenByFold = view.folded.includes(group.key);
    if (!hiddenByBot && !hiddenByWorking && !hiddenByFold) return null;
    return {
      bot: hiddenByBot ? null : view.bot,
      working: hiddenByWorking ? false : view.working,
      folded: view.folded.filter((key) => key !== group.key),
    };
  }
  return null;
}
