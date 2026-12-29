import type { SkillInUse, SkillPlace } from "./skill-store-answers";
import {
  WHO_GETS_IT,
  reachWords,
  taskOrBotName,
  type BotPlace,
  type TaskOrBotPlace,
} from "./skill-store-words";
import type { BotPick, SkillsPick } from "./skills-pick";

/**
 * Where a person sets a skill to apply, in an opened skill's "Who gets it" and
 * in Add skill: all of its environment; everyone, a team's environment and
 * each member's Personal; or only some of its tasks and bots. A task or bot
 * keeps the name the list or the search gave it, null for one this person
 * cannot open.
 */
export type AppliesTo =
  | { readonly kind: "environment" }
  | { readonly kind: "all_users" }
  | { readonly kind: "only"; readonly places: TaskOrBotPlaces };

type TaskOrBotPlaces = [TaskOrBotPlace, ...TaskOrBotPlace[]];

function isTaskOrBot(place: SkillPlace): place is TaskOrBotPlace {
  return place.kind === "factory" || place.kind === "bot";
}

/** One string for each task, by its id, and each bot, by its chat within its task. */
export function taskOrBotKey(place: TaskOrBotWire): string {
  return place.kind === "factory"
    ? `task:${place.taskId}`
    : `bot:${place.taskId ?? ""}:${place.chatId}`;
}

function samePlace(a: TaskOrBotWire, b: TaskOrBotWire): boolean {
  return taskOrBotKey(a) === taskOrBotKey(b);
}

/** The skill reaches `place` through one of `places`: itself or, for a bot, its task. */
export function reaches(
  places: readonly TaskOrBotPlace[],
  place: TaskOrBotPlace,
): boolean {
  return places.some(
    (reached) => samePlace(reached, place) || isTaskOf(reached, place),
  );
}

/** `task` is the task of the bot `bot`, which has whatever its task gets. */
export function isTaskOf(task: TaskOrBotPlace, bot: TaskOrBotPlace): boolean {
  return (
    task.kind === "factory" && bot.kind === "bot" && task.taskId === bot.taskId
  );
}

/** A task or bot with no name is one this person cannot open, which keeps the skill whatever they send. A write names only those they can. */
export function isOpenable(place: TaskOrBotPlace | TaskOrBotWire): boolean {
  return !("name" in place) || place.name !== null;
}

function nonEmpty<T>(items: readonly T[]): [T, ...T[]] | null {
  const [first, ...rest] = items;
  return items.length === 0 ? null : [first, ...rest];
}

/** Null for no place at all, which cannot be sent. */
export function onlyOf(places: readonly TaskOrBotPlace[]): AppliesTo | null {
  const only = nonEmpty(places);
  return only === null ? null : { kind: "only", places: only };
}

/** Where a skill applies now, from the places the list gives it in this environment. */
export function appliesToOf(places: readonly SkillPlace[]): AppliesTo {
  if (places.some((place) => place.kind === "all_users"))
    return { kind: "all_users" };
  const only = nonEmpty(places.filter(isTaskOrBot));
  // Any other place is the environment, which reaches every task and bot in it.
  return only === null || only.length < places.length
    ? { kind: "environment" }
    : { kind: "only", places: only };
}

/** The tasks and bots of `appliesTo` that this person can open, as the panel ticks them at first. */
export function pickedAtFirst(appliesTo: AppliesTo): readonly TaskOrBotPlace[] {
  return appliesTo.kind === "only"
    ? withoutBotsOfTasks(appliesTo.places.filter(isOpenable))
    : [];
}

/** `picked` once `place` is ticked or, where it was, unticked. */
export function pickedAfterPress(
  picked: readonly TaskOrBotPlace[],
  place: TaskOrBotPlace,
): readonly TaskOrBotPlace[] {
  const others = picked.filter((other) => !samePlace(other, place));
  return others.length < picked.length
    ? others
    : withoutBotsOfTasks([...picked, place]);
}

/** A picked task has its bots in it, so none of them is picked beside it. */
function withoutBotsOfTasks(
  places: readonly TaskOrBotPlace[],
): readonly TaskOrBotPlace[] {
  return places.filter(
    (place) => !places.some((other) => isTaskOf(other, place)),
  );
}

/** The bots of one task among some places, and the task itself when it is one of them. */
export interface PlacesOfTask {
  /** What its bots stand under where the task is not among `places`: its name, or "A task" for one this person cannot open. */
  readonly under: string | null;
  readonly places: readonly TaskOrBotPlace[];
}

/** Each bot of `places` under its task, the tasks in the order they first come. */
export function placesByTask(
  places: readonly TaskOrBotPlace[],
): readonly PlacesOfTask[] {
  const byTask = Map.groupBy(places, (place) => place.taskId);
  return [...byTask.values()].map((ofTask) => {
    const task = ofTask.find((place) => place.kind === "factory");
    const bots = ofTask.filter((place) => place.kind === "bot");
    return task === undefined
      ? { under: bots[0].taskName ?? "A task", places: bots }
      : { under: null, places: [task, ...bots] };
  });
}

/** The two reach the same agents as far as this person can tell: the same kind, and the same tasks and bots they can open. */
export function sameAppliesTo(a: AppliesToWire, b: AppliesToWire): boolean {
  if (a.kind !== "only" || b.kind !== "only") return a.kind === b.kind;
  const ours = a.places.filter(isOpenable);
  const theirs = b.places.filter(isOpenable);
  return (
    ours.length === theirs.length &&
    ours.every((place) => theirs.some((other) => samePlace(place, other)))
  );
}

/**
 * History counts the unnamed places shown when the panel opened. The server
 * checks which of those places still exist when it writes.
 */
export function appliesAfter(
  to: AppliesTo,
  places: readonly SkillPlace[],
): AppliesTo {
  if (to.kind !== "only") return to;
  const kept = places.filter(isTaskOrBot).filter((place) => !isOpenable(place));
  return { kind: "only", places: [...to.places, ...kept] };
}

/** Where a skill at `places` applies once `to` is written, as the list gives it. */
export function placesAfter(
  to: AppliesTo,
  places: SkillInUse["places"],
): SkillInUse["places"] {
  return placesOf(appliesAfter(to, places));
}

/** The choice as the list's places, so `reachWords` words it as it words a listed skill. */
export function placesOf(appliesTo: AppliesTo): SkillInUse["places"] {
  switch (appliesTo.kind) {
    case "environment":
      return [{ kind: "environment" }];
    case "all_users":
      return [{ kind: "all_users" }];
    case "only":
      return appliesTo.places;
  }
}

/**
 * A row of the places search as a task or bot; null for an environment's row.
 * The search does not say which tasks are factories, so each is drawn as a task.
 */
export function taskOrBotOf(pick: SkillsPick): TaskOrBotPlace | null {
  switch (pick.kind) {
    case "environment":
      return null;
    case "task":
      return {
        kind: "factory",
        taskId: pick.taskId,
        name: pick.name,
        taskKind: "task",
        appearance: null,
      };
    case "bot":
      return botPlaceOf(pick);
  }
}

export function botPlaceOf(pick: BotPick): BotPlace {
  return {
    kind: "bot",
    chatId: pick.chatId,
    taskId: pick.taskId,
    taskName: pick.taskName,
    taskKind: "task",
    taskAppearance: null,
    name: pick.name,
    appearance: pick.appearance,
  };
}

/** Where a skill not added yet starts: on the bot whose table Add skill was opened from, else in the whole environment. */
export function newSkillAppliesTo(bot: BotPlace | null): AppliesTo {
  return bot === null
    ? { kind: "environment" }
    : { kind: "only", places: [bot] };
}

/** A skill that applies so reaches the bot: through its environment, its task or by itself. */
export function reachesBot(appliesTo: AppliesTo, bot: BotPlace): boolean {
  return appliesTo.kind !== "only" || reaches(appliesTo.places, bot);
}

/**
 * Who loses the skill when it moves from `from` to `to`, as the panel and the
 * narrowing question say it; null when nobody does. A change is a narrowing
 * exactly when it has this line. A task or bot this person cannot open keeps
 * the skill whatever they send, so it is never one that loses it.
 */
export function consequenceLine(
  from: AppliesTo,
  to: AppliesTo,
  environment: string,
): string | null {
  if (to.kind !== "only")
    return from.kind === "all_users" && to.kind === "environment"
      ? "Members' own agents lose it."
      : null;
  if (from.kind === "all_users") return "Every other agent loses it.";
  if (from.kind === "environment")
    return `Every other agent in ${environment} loses it.`;
  const lost = from.places.filter(
    (place) => isOpenable(place) && !reaches(to.places, place),
  );
  return lost.length === 0
    ? null
    : `Removed from ${lost
        .map((place) =>
          to.places.some((kept) => isTaskOf(place, kept))
            ? `the rest of ${taskOrBotName(place)}`
            : taskOrBotName(place),
        )
        .join(", ")}.`;
}

/** The reason a change of place is saved with, which History shows. */
export function appliesToReason(
  appliesTo: AppliesTo,
  openedPlaces: SkillInUse["places"],
  environment: string,
): string {
  const after = appliesAfter(appliesTo, openedPlaces);
  return `${WHO_GETS_IT}: ${reachWords(placesOf(after), environment).text}`;
}

/** A task by its id and a bot by its task and chat, as a write names them: the server finds where each one is. */
type TaskOrBotWire =
  | { readonly kind: "factory"; readonly taskId: string }
  | {
      readonly kind: "bot";
      readonly taskId: string | null;
      readonly chatId: string;
    };

function wirePlace(place: TaskOrBotPlace): TaskOrBotWire {
  return place.kind === "factory"
    ? { kind: "factory", taskId: place.taskId }
    : { kind: "bot", taskId: place.taskId, chatId: place.chatId };
}

/** `appliesTo` of a person's place write, which acts in the skill's own environment and so names none. */
export type AppliesToWire =
  | { readonly kind: "environment" }
  | { readonly kind: "all_users" }
  | { readonly kind: "only"; readonly places: readonly TaskOrBotWire[] };

export function appliesToWire(appliesTo: AppliesTo): AppliesToWire {
  return appliesTo.kind === "only"
    ? { kind: "only", places: appliesTo.places.map(wirePlace) }
    : appliesTo;
}

/** A place of a person's create, where the environment is named by its id. */
export type CreatedPlace =
  | { readonly kind: "environment"; readonly environmentId: string }
  | { readonly kind: "all_users" }
  | TaskOrBotWire;

export function createPlaces(
  appliesTo: AppliesTo,
  environmentId: string,
): readonly CreatedPlace[] {
  switch (appliesTo.kind) {
    case "environment":
      return [{ kind: "environment", environmentId }];
    case "all_users":
      return [{ kind: "all_users" }];
    case "only":
      return appliesTo.places.map(wirePlace);
  }
}
