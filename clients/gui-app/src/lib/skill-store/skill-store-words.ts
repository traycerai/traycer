import { toast } from "sonner";
import {
  isNewSkill,
  skillName,
  type Author,
  type ListedSkill,
  type SkillInUse,
  type SkillMode,
  type SkillOwner,
  type SkillPlace,
  type SkillSource,
  type WaitingChange,
} from "./skill-store-answers";

/**
 * Said when what the person was looking at changed under them: a write that
 * came too late, or an open skill or change that went from the list. One id,
 * so a stale write and the page noticing the same change say it once.
 */
export function sayChangedWhileLooking(): void {
  toast.info("This changed while you were looking.", {
    id: "skill-store-changed-while-looking",
  });
}

/** The frozen lock's tooltip, on a row. */
const FROZEN_LOCK_TOOLTIP =
  "Frozen. Nothing changes until an admin accepts it.";

export function frozenLockTooltip(personal: boolean): string {
  return personal
    ? "Frozen. Nothing changes until you accept it."
    : FROZEN_LOCK_TOOLTIP;
}

/** Display name of a skill's update source: "Traycer" for built-ins, or the repo label. */
export function sourceDisplayName(source: SkillSource): string {
  return source.kind === "built_in" ? "Traycer" : source.label;
}

/** Short label for the `follows` mode option and toast. */
export function followsModeLabel(source: SkillSource): string {
  return `Follows ${sourceDisplayName(source)}`;
}

/** Short label for a skill's current mode. */
export function skillModeLabel(
  mode: SkillMode,
  source: SkillSource | null,
): string {
  switch (mode) {
    case "follows":
      return source === null ? "Follows Traycer" : followsModeLabel(source);
    case "self_evolving":
      return "Self-evolving";
    case "frozen":
      return "Frozen";
  }
}

/** Shown in a review dialog footer when the person is not the reviewer. */
export const WAITING_FOR_AN_ADMIN = "Waiting for an admin";

/**
 * Who asked for or made something: Traycer for its own text, else the agent
 * whose call made it (its bot's, for something saved before agents were
 * recorded), or the person. An agent's name does not arrive when the person
 * cannot open its chat, nor a person's when they have no display name or an
 * erased account.
 */
export function authorName(author: Author): string {
  if (author.traycer) return "Traycer";
  if (author.source !== null) return author.source;
  if (author.agent !== null) return author.agent.name ?? "A bot";
  if (author.bot !== null) return author.bot.name ?? "A bot";
  return author.person ?? "Someone";
}

/** An agent made it, so its name carries the bot mark. */
export function authorIsAgent(author: Author): boolean {
  return author.agent !== null || author.bot !== null;
}

/**
 * Where the author works, as the line after their name says it: a bot's task,
 * a worker's bot and task, a chat the person cannot open, or a deleted
 * account. Null where the name says it all: a person, Traycer, or a bot
 * saved before agents were recorded.
 */
export function authorWhere(author: Author): string | null {
  const { agent } = author;
  if (agent !== null) {
    if (agent.name === null) return "In a chat you can't open.";
    if (agent.kind === "worker") {
      const worker = `${agent.botName ?? "A bot"}'s worker`;
      return agent.taskName === null
        ? `${worker}.`
        : `${worker}, in ${agent.taskName}.`;
    }
    return agent.taskName === null ? null : `In ${agent.taskName}.`;
  }
  if (author.bot !== null)
    return author.bot.name === null ? "In a chat you can't open." : null;
  if (author.traycer || author.source !== null || author.person !== null)
    return null;
  return "A deleted account.";
}

/**
 * A waiting change as its line names it: what it does first, then who asked,
 * with the one task or bot it applies to when it applies to only one.
 */
interface RequestWords {
  /** New skill, Change, Where it applies, Removal, or Traycer's Update. */
  readonly action: string;
  /**
   * Who asked, then "in <task>" or "for <bot>": "Release bot · for Docs bot".
   * One string with the place last, so a line cut at its end gives up the
   * place before who asked: the name matters more than where.
   */
  readonly from: string;
}

function requestWords(skill: ListedSkill, change: WaitingChange): RequestWords {
  const [only] = change.places;
  const taskOrBot =
    change.places.length === 1 &&
    (only.kind === "factory" || only.kind === "bot")
      ? only
      : null;
  const who = authorName(change.by);
  return {
    action: requestAction(skill, change),
    from:
      taskOrBot === null
        ? who
        : `${who} · ${taskOrBot.kind === "bot" ? "for" : "in"} ${taskOrBotName(taskOrBot)}`,
  };
}

function requestAction(skill: ListedSkill, change: WaitingChange): string {
  if (change.by.traycer || change.by.source !== null) return "Update";
  if (isNewSkill(skill)) return "New skill";
  if (change.gone) return "Removal";
  // Where it applies only when that is all it changes: a change of both, or
  // of neither, reads as a Change.
  return change.changes.places && !change.changes.text
    ? "Where it applies"
    : "Change";
}

/** Whether a waiting change is an upstream update from Traycer or a repository source. */
export function isSourceUpdate(change: WaitingChange): boolean {
  return change.by.traycer || change.by.source !== null;
}

/** Publisher label of an upstream update ("Traycer" or "owner/repo"), or null for local changes. */
export function sourceUpdatePublisher(change: WaitingChange): string | null {
  if (change.by.traycer) return "Traycer";
  return change.by.source;
}

/** The bell's line under a waiting change's skill. */
export function requestLine(skill: ListedSkill, change: WaitingChange): string {
  const { action, from } = requestWords(skill, change);
  return `${action} · ${from}`;
}

/**
 * The source name of an upstream update (`Traycer` for a built-in update or
 * `owner/repo` for a repository source update), or null for an agent's or
 * person's change.
 */
export function sourceUpdateName(change: WaitingChange): string | null {
  return sourceUpdatePublisher(change);
}

/** Possessive form used on review tabs, Accept buttons, and bulk warnings. */
export function possessive(name: string): string {
  return `${name}'s`;
}

/** Joins items with `, ` and ` and ` before the final item. */
export function formatNaturalList(items: readonly string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * The kind column label on a Needs approval row: `2 changes` (or `<N> changes`)
 * when competing changes wait on the same skill, `Update · <source>` for an
 * upstream update, or the single change's kind.
 */
export function waitingRowKindLabel(
  skill: ListedSkill,
  changes: readonly [WaitingChange, ...WaitingChange[]],
): string {
  if (changes.length > 1) return `${String(changes.length)} changes`;
  const [change] = changes;
  const source = sourceUpdateName(change);
  if (source !== null) return `Update · ${source}`;
  return requestAction(skill, change);
}

/**
 * Lowercase kind wording used in `Review with an agent` prompts and bulk
 * confirmation summaries (`<name> (<kind>)`).
 */
function waitingRowPromptKind(
  skill: ListedSkill,
  changes: readonly [WaitingChange, ...WaitingChange[]],
): string {
  if (changes.length > 1) return `${String(changes.length)} changes`;
  const [change] = changes;
  const source = sourceUpdateName(change);
  if (source !== null) return `update from ${source}`;
  if (isNewSkill(skill)) return "new skill";
  if (change.gone) return "removal";
  return change.changes.places && !change.changes.text
    ? "where it applies"
    : "change";
}

/** `<name> (<kind>)` summary for a single waiting skill row. */
export function waitingSkillSummary(
  skill: ListedSkill,
  changes: readonly [WaitingChange, ...WaitingChange[]],
): string {
  return `${skillName(skill)} (${waitingRowPromptKind(skill, changes)})`;
}

/** Phrase naming one side of a competing `2 changes` warning (e.g. `Release bot's change`, `Traycer's update`). */
export function competingChangePhrase(
  skill: ListedSkill,
  change: WaitingChange,
): string {
  const source = sourceUpdateName(change);
  if (source !== null) return `${possessive(source)} update`;
  const who = possessive(authorName(change.by));
  if (isNewSkill(skill)) return `${who} new skill`;
  if (change.gone) return `${who} removal`;
  return `${who} change`;
}

/** Tooltip when `Review with an agent` / `Merge with an agent` is disabled because no personal computer is online. */
export const NO_PERSONAL_COMPUTER_FOR_AGENT_REVIEW =
  "Connect one of your own computers to review with an agent.";

/** Approved prefill for `Review with an agent` across the whole waiting list. */
export function reviewAllWaitingPrompt(environmentName: string): string {
  return `Go through the skill changes waiting in ${environmentName} with me. Tell me what each one would change and what you would do with it. Wait for my go-ahead before you settle any of them.`;
}

/** Approved prefill for `Review with an agent` on selected or single waiting skill(s). */
export function reviewSelectedWaitingPrompt(
  environmentName: string,
  items: readonly {
    readonly skill: ListedSkill;
    readonly changes: readonly [WaitingChange, ...WaitingChange[]];
  }[],
): string {
  const listed = formatNaturalList(
    items.map(({ skill, changes }) => waitingSkillSummary(skill, changes)),
  );
  return `Go through these skill changes waiting in ${environmentName} with me: ${listed}. Tell me what each one would change and what you would do with it. Wait for my go-ahead before you settle any of them.`;
}

export interface PlaceWords {
  readonly text: string;
  readonly tooltip: string;
}

/** The name of the environment a skill belongs to: Personal, or its team's. */
export function ownerEnvironmentName(owner: SkillOwner): string {
  return owner.kind === "user" ? "Personal" : (owner.name ?? "a team");
}

/**
 * Where a skill applies, as its chip and "Applies to" say it: the whole of
 * `environment` (the one it belongs to), Everywhere (that team's and each
 * member's Personal), or only the tasks and bots it is given to, the first by
 * name and "+N" for the rest, which the tooltip names.
 */
export function reachWords(
  places: SkillInUse["places"],
  environment: string,
): PlaceWords {
  if (places.some((place) => place.kind === "all_users"))
    return {
      text: "Everywhere",
      tooltip: `Every agent in ${environment}, and in each member's Personal.`,
    };
  if (reachesWholeEnvironment(places))
    return {
      text: `All of ${environment}`,
      tooltip: `Every agent in ${environment}.`,
    };
  const only = places.filter(
    (place): place is TaskOrBotPlace =>
      place.kind === "factory" || place.kind === "bot",
  );
  const first = `Only ${taskOrBotName(only[0])}`;
  return {
    text: only.length > 1 ? `${first} +${String(only.length - 1)}` : first,
    tooltip: only.map(usedOnlyIn).join(" "),
  };
}

/** The skill reaches every agent of its own environment and no further: its chip reads "All of …". */
export function reachesWholeEnvironment(places: SkillInUse["places"]): boolean {
  return (
    !places.some((place) => place.kind === "all_users") &&
    places.some(
      (place) =>
        place.kind === "environment" || place.kind === "all_environments",
    )
  );
}

/** A place that gives a skill to one task or one bot, not to a whole environment. */
export type TaskOrBotPlace = Extract<SkillPlace, { kind: "factory" | "bot" }>;

/** A task or bot by its name, or as "a task" or "a bot" when this person cannot open it. */
export function taskOrBotName(place: TaskOrBotPlace): string {
  return place.name ?? (place.kind === "bot" ? "a bot" : "a task");
}

function usedOnlyIn(place: TaskOrBotPlace): string {
  if (place.kind === "bot") return `Used only by ${place.name ?? "a bot"}.`;
  return place.name === null
    ? "Used only in a task."
    : `Used only in the task ${place.name}.`;
}
