import { toast } from "sonner";
import type { SkillReview } from "@/lib/composer/skill-review";
import {
  isNewSkill,
  isRestore,
  skillName,
  type Author,
  type ListedSkill,
  type SkillInUse,
  type SkillNotRaised,
  type SkillOwner,
  type SkillPlace,
  type SkillSetting,
  type WaitingChange,
} from "./skill-store-answers";
import type { SkillsPickEnvironment } from "./skills-pick";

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

/** What the page calls each setting: the one place that names them. */
export function skillModeLabel(setting: SkillSetting): string {
  switch (setting) {
    case "auto_update":
      return "Auto-update";
    case "auto_update_proposing":
      return "Auto-update, agents open PRs";
    case "self_evolving":
      return "Self-evolving";
    case "supervised":
      return "Supervised";
    case "frozen":
      return "Frozen";
  }
}

/** Why a skill cannot be set to Self-evolving while a removal, or several changes, wait on it. */
export const DECIDE_FIRST = "Decide on what waits first.";

/** Of a skill that `count` changes wait on: the dot beside it in the list, and the line over it when it is open. */
export function needsApproval(count: number): string {
  return count === 1
    ? "A change needs approval."
    : `${String(count)} changes need approval.`;
}

/** Of a skill's name that another skill in the environment has. */
export const NAME_IN_USE = "This name is in use.";
/** What to do about a name, where it stands in a file that the person can change. */
export const RENAME_IT = "Rename it in the file.";
const NAME_ALREADY_HERE = `${NAME_IN_USE} ${RENAME_IT}`;

/** Why the pull request for the skill `name`, added by hand, was not opened. */
export function whyNotRaised(
  { repository, problem }: SkillNotRaised,
  name: string,
): string {
  switch (problem.kind) {
    case "github":
      return `GitHub didn't take the pull request: ${problem.cause}.`;
    case "no_write_access":
      return `Traycer can't write to ${repository}.`;
    case "changed_there":
      return `Someone else changed ${problem.file} in pull request #${String(problem.number)}. Change it there.`;
    case "file_refused":
      return `A pull request can't change ${problem.file}. Remove it from the skill.`;
    case "name_taken":
      return problem.in === "environment"
        ? NAME_ALREADY_HERE
        : `${repository} already has a skill named ${name}. Rename it in the file.`;
    case "already_proposed":
      return problem.mine
        ? `Your pull request #${String(problem.number)} in ${repository} already adds ${name}. Change it there.`
        : `Pull request #${String(problem.number)} in ${repository} already adds ${name}. Rename it in the file.`;
    case "already_merged":
      return `Your pull request #${String(problem.number)} was merged. ${name} will be here soon.`;
    case "busy":
      return `A pull request for ${name} is being opened. Try again in a moment.`;
  }
}

/**
 * Whom an agent's change is shown as. People know their bots and tasks, not
 * the threads and workers a bot starts, so it is the bot that made it or the
 * one above the agent that did, and the agent's task where no bot is known.
 * The name is null for one this person cannot open.
 */
export type AgentShown =
  | ({ readonly kind: "bot" } & NonNullable<Author["bot"]>)
  | {
      readonly kind: "task";
      readonly taskId: string;
      readonly name: string | null;
    };

/** Null for a person's own change and a repository's. */
export function agentShown({ bot, agent }: Author): AgentShown | null {
  if (bot !== null) return { kind: "bot", ...bot };
  return agent === null
    ? null
    : { kind: "task", taskId: agent.taskId, name: agent.taskName };
}

/**
 * Who asked for or made something: the repository whose text it is, else the
 * bot or task an agent's change is shown as, or the person. A person's name
 * does not arrive when they have no display name or an erased account.
 */
export function authorName(author: Author): string {
  return givenName(author) ?? nameless(author);
}

/** The same after other words, as in "Proposed by a bot". */
export function authorNameInLine(author: Author): string {
  return givenName(author) ?? nameless(author).toLowerCase();
}

function givenName(author: Author): string | null {
  if (author.source !== null) return author.source;
  const agent = agentShown(author);
  return agent === null ? author.person : agent.name;
}

const NAMELESS = { bot: "A bot", task: "A task", person: "Someone" } as const;

function nameless(author: Author): string {
  return NAMELESS[agentShown(author)?.kind ?? "person"];
}

/**
 * Whom {@link authorName} names, to know them again by. Null for a repository,
 * whose updates are each a version of its own, and for one whose name the
 * reader is not told: joining would tell them which of the unnamed ones are the
 * same.
 */
export function knownMaker(author: Author): string | null {
  if (author.source !== null) return null;
  const agent = agentShown(author);
  if (agent === null) return personKey(author);
  if (agent.name === null) return null;
  return agent.kind === "bot" ? agent.chatId : agent.taskId;
}

/** The answer has no id of a person, so two are told apart by name and picture. Null for one without a name. */
export function personKey({ person, avatarUrl }: Author): string | null {
  return person === null ? null : JSON.stringify([person, avatarUrl]);
}

/**
 * Several at the start of a line, in the order given and each once: agents of
 * one task can all be shown as the task. Those without a name come last and
 * together, since nothing tells the reader one from another.
 */
export function authorNames(authors: readonly Author[]): string {
  const makers = authors.map(knownMaker);
  const named = authors.filter(
    (_, index) =>
      makers[index] !== null && makers.indexOf(makers[index]) === index,
  );
  const unnamed = authors.filter((_, index) => makers[index] === null);
  const count = named.length + unnamed.length;
  if (count === 1) return authorName(authors[0]);
  const names = named.map(authorName);
  if (unnamed.length === 1) names.push(authorNameInLine(unnamed[0]));
  if (unnamed.length > 1) names.push(`${String(unnamed.length)} bots`);
  return names.length < 3
    ? names.join(" and ")
    : `${names[0]} and ${String(count - 1)} more`;
}

/**
 * Where the author works, as the line after their name says it: a bot's task,
 * a chat the person cannot open, or a deleted account. Null where the name
 * says it all: a person, a repository, a task, or a bot whose task the person
 * cannot open or that saved before agents were recorded.
 */
export function authorWhere(author: Author): string | null {
  const shown = agentShown(author);
  if (shown === null)
    return author.source === null && author.person === null
      ? "A deleted account."
      : null;
  const task = author.agent?.taskName ?? null;
  if (shown.kind === "bot" && task !== null) return `In ${task}.`;
  return shown.name === null ? "In a chat you can't open." : null;
}

/** The worker that did it, by its own name; null for anyone else, and for one this person cannot open. */
export function workerName({ agent }: Author): string | null {
  return agent?.kind === "worker" ? agent.name : null;
}

/** {@link authorWhere} of a worker: whose it is, too. */
export function workerWhere({ bot, agent }: Author): string | null {
  const task = agent?.taskName ?? null;
  const name = bot?.name ?? null;
  if (name === null) return task === null ? null : `In ${task}.`;
  return `A worker of ${name}${task === null ? "" : `, in ${task}`}.`;
}

/**
 * A waiting change as its line names it: what it does first, then who asked,
 * with the one task or bot it applies to when it applies to only one.
 */
interface RequestWords {
  /** New skill, Change, Who gets it, Deletion, Restore, or a repository's Update. */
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

/** What a waiting change is, in a word or two. */
export function requestAction(
  skill: ListedSkill,
  change: WaitingChange,
): string {
  if (sourceUpdateName(change) !== null) return "Update";
  if (isNewSkill(skill)) return "New skill";
  if (change.gone) return "Deletion";
  if (isRestore(skill, change)) return "Restore";
  // Who gets it only when that is all it changes: a change of both, or
  // of neither, reads as a Change.
  return change.changes.places && !change.changes.text ? WHO_GETS_IT : "Change";
}

/** What waits on a skill, as its row says it. */
export function waitingAction(
  skill: ListedSkill,
  changes: readonly [WaitingChange, ...WaitingChange[]],
): string {
  return changes.length > 1
    ? `${String(changes.length)} changes`
    : requestAction(skill, changes[0]);
}

/** The bell's line under a waiting change's skill. */
export function requestLine(skill: ListedSkill, change: WaitingChange): string {
  const { action, from } = requestWords(skill, change);
  return `${action} · ${from}`;
}

/** The repository (`owner/repo`) a waiting update comes from, or null for an agent's or person's change. */
export function sourceUpdateName(change: WaitingChange): string | null {
  return change.by.source;
}

/** Possessive form used on review tabs, Approve buttons, and bulk warnings. */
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
  if (change.gone) return "deletion";
  if (isRestore(skill, change)) return "restore";
  return change.changes.places && !change.changes.text
    ? "who gets it"
    : "change";
}

/** `<name> (<kind>)` summary for a single waiting skill row. */
export function waitingSkillSummary(
  skill: ListedSkill,
  changes: readonly [WaitingChange, ...WaitingChange[]],
): string {
  return `${skillName(skill)} (${waitingRowPromptKind(skill, changes)})`;
}

/** Phrase naming one side of a competing `2 changes` warning (e.g. `Release bot's change`, `acme/skills's update`). */
export function competingChangePhrase(
  skill: ListedSkill,
  change: WaitingChange,
): string {
  const source = sourceUpdateName(change);
  if (source !== null) return `${possessive(source)} update`;
  const who = possessive(authorNameInLine(change.by));
  if (isNewSkill(skill)) return `${who} new skill`;
  if (change.gone) return `${who} deletion`;
  if (isRestore(skill, change)) return `${who} restore`;
  return `${who} change`;
}

/** Tooltip when `Review with an agent` / `Merge with an agent` is disabled because none of the person's own hosts is online. */
export const NO_OWN_HOST_FOR_AGENT_REVIEW =
  "Connect one of your own hosts to review with an agent.";

const REVIEW_TOGETHER =
  "Tell me what each one would change and what you would do with it. Wait for my go-ahead before you approve or decline any of them.";

/** Prefill for `Review with an agent` on the skills attached to the message (`skillsToReview`), which say whose they are. */
export const REVIEW_ATTACHED_PROMPT = `Go through these skill changes with me. ${REVIEW_TOGETHER}`;

/** The waiting skills of `items`, as `Review with an agent` attaches them. */
export function skillsToReview(
  environment: Pick<SkillsPickEnvironment, "environmentId" | "name">,
  items: readonly {
    readonly skill: ListedSkill;
    readonly changes: readonly [WaitingChange, ...WaitingChange[]];
  }[],
): SkillReview {
  return {
    environmentId: environment.environmentId,
    environmentName: environment.name,
    skills: items.map(({ skill, changes }) => ({
      skillId: skill.skillId,
      name: skillName(skill),
      what: waitingRowPromptKind(skill, changes),
      kind: waitingAction(skill, changes),
      changes: changes.length,
      included: true,
    })),
  };
}

/** Prefill for `Merge with an agent` on a skill that several changes wait on. */
export function mergeChangesPrompt(name: string, changes: number): string {
  return `Merge these ${String(changes)} changes to ${name} into one and show me the result before you save it.`;
}

/** Approved prefill for `Review with an agent` on one waiting skill, named in it. */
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
  return `Go through these skill changes in ${environmentName} with me: ${listed}. ${REVIEW_TOGETHER}`;
}

/** What the page calls the places a skill applies: a column, a field, a filter. */
export const WHO_GETS_IT = "Who gets it";

export interface PlaceWords {
  readonly text: string;
  readonly tooltip: string;
}

/** The name of a person's own environment. */
const PERSONAL = "Personal";

/** The name of the environment a skill belongs to: Personal, or its team's. */
export function ownerEnvironmentName(owner: SkillOwner): string {
  return owner.kind === "user" ? PERSONAL : (owner.name ?? "a team");
}

/** Of a deletion that counts where it was made: the rest are the other places the skill reaches. */
export const DECIDES_FOR_THE_REST = "An admin decides for the rest.";

/** The source of the skills that the environment has of its own, from no repository. */
export const OWN_SOURCE_NAME = "Custom";

/** The environment whose skills the page shows, as in "Deleted in your Personal". */
export function whereShown(environment: SkillsPickEnvironment): string {
  return environment.personal ? `your ${PERSONAL}` : environment.name;
}

/**
 * Who gets a skill, as its chip and "Who gets it" say it: all of `environment`
 * (the one it belongs to), that team and each member's Personal, or only the
 * tasks and bots it is given to, the first by name and "+N" for the rest, which
 * the tooltip names.
 */
export function reachWords(
  places: SkillInUse["places"],
  environment: string,
): PlaceWords {
  if (places.some((place) => place.kind === "all_users"))
    return {
      text: `${environment} and everyone's Personal`,
      tooltip: `Every agent in ${environment}, and each member's own agents.`,
    };
  if (
    places.some(
      (place) =>
        place.kind === "environment" || place.kind === "all_environments",
    )
  )
    return environment === PERSONAL
      ? {
          text: "All your agents",
          tooltip: "Every agent in your Personal.",
        }
      : {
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
    tooltip: usedOnly(only),
  };
}

/** A place that gives a skill to one task or one bot, not to a whole environment. */
export type TaskOrBotPlace = Extract<SkillPlace, { kind: "factory" | "bot" }>;
export type BotPlace = Extract<SkillPlace, { kind: "bot" }>;

/** A task or bot by its name, or as "a task" or "a bot" when this person cannot open it. */
export function taskOrBotName(place: TaskOrBotPlace): string {
  return place.name ?? (place.kind === "bot" ? "a bot" : "a task");
}

/** Over the table of a bot that works in a team's task but runs in Personal. */
export function runsOnYourOwn(sandbox: boolean): string {
  return `Runs on your ${sandbox ? "sandbox" : "computer"}, with your Personal skills.`;
}

/** Of what a member adds for everyone's Personal too, where the team's agents need no approval. */
export function usedHereFirst(environment: string, count: number): string {
  const it = count === 1 ? "it" : "them";
  return `Agents in ${environment} use ${it} at once. Members' own agents get ${it} once an admin approves.`;
}

/** Why a skill cannot have the name in its `SKILL.md`, with one it can have. */
export function nameFormLine(name: string): string {
  const like = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `The name "${name}" can't be used. Use lowercase letters, numbers and hyphens, as in ${like === "" ? "plan-a-change" : like}.`;
}

/** After Add skill from a bot's table: what was added does not reach the bot, so no new row shows. */
export function addedOutsideTable(
  added: string,
  count: number,
  bot: BotPlace,
): string {
  const name = taskOrBotName(bot);
  return count === 1
    ? `Added ${added}. It doesn't reach ${name}, so it isn't in this table.`
    : `Added ${added}. They don't reach ${name}, so they aren't in this table.`;
}

/** "Used only in the task Release week and by Changelog and a bot." */
function usedOnly(places: readonly TaskOrBotPlace[]): string {
  const [tasks, bots] = (["factory", "bot"] as const).map((kind) => {
    const names = places
      .filter((place) => place.kind === kind)
      .map(({ name }) => name);
    const known = names.filter((name) => name !== null);
    return { known, unknown: names.length - known.length };
  });
  const the = tasks.known.length === 1 ? "the task " : "the tasks ";
  const inTasks = formatNaturalList([
    ...tasks.known,
    ...unnamed(tasks.unknown, "task"),
  ]);
  const byBots = formatNaturalList([
    ...bots.known,
    ...unnamed(bots.unknown, "bot"),
  ]);
  const where = [
    ...(inTasks === ""
      ? []
      : [`in ${tasks.known.length === 0 ? "" : the}${inTasks}`]),
    ...(byBots === "" ? [] : [`by ${byBots}`]),
  ];
  return `Used only ${where.join(" and ")}.`;
}

/** Those this person cannot open, counted. */
function unnamed(count: number, one: string): readonly string[] {
  if (count === 0) return [];
  return [count === 1 ? `a ${one}` : `${String(count)} ${one}s`];
}
