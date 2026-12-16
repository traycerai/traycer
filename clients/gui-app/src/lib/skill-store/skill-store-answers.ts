import { z } from "zod";

/**
 * The skill store's answers to a person, as the Skills settings page reads
 * them, parsed at the app's boundary. Each holds only the fields the screen
 * reads; the store's own wire shapes live with the server. Times are epoch
 * milliseconds.
 */

/**
 * The agent whose tool call made something: the task and chat it works in,
 * the block in that chat where the call sits, and its name, null when this
 * person cannot open that chat.
 */
const savedByAgentSchema = z.object({
  taskId: z.string(),
  chatId: z.string(),
  blockId: z.string(),
  name: z.string().nullable().default(null),
});
export type SavedByAgent = z.infer<typeof savedByAgentSchema>;

/** Who asked for or made something. `bot.name` is null for a bot this person cannot open. */
const authorSchema = z.object({
  person: z.string().nullable(),
  bot: z.object({ name: z.string().nullable() }).nullable(),
  /** Traycer's own text; `person` and `bot` are then null. A server that predates built-ins leaves it out. */
  traycer: z.boolean().default(false),
  /**
   * Set when an agent's tool call made it; null for a person's own change,
   * Traycer's text, and anything saved before agents were recorded. A server
   * that predates it leaves it out.
   */
  agent: savedByAgentSchema.nullable().default(null),
});
export type Author = z.infer<typeof authorSchema>;

/** One place a skill applies. `name` is null for a task or bot this person cannot open. */
const placeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all_users") }),
  z.object({ kind: z.literal("all_environments") }),
  z.object({ kind: z.literal("environment") }),
  z.object({
    kind: z.literal("factory"),
    taskId: z.string(),
    name: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("bot"),
    chatId: z.string(),
    name: z.string().nullable(),
  }),
]);
export type SkillPlace = z.infer<typeof placeSchema>;

/**
 * A wider place the person may widen a skill to from here: the task its bots
 * are in, the whole environment, or all users. A task is offered only when
 * the person can open it, so it always has a name.
 */
const wideningSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("factory"),
    taskId: z.string(),
    name: z.string(),
  }),
  z.object({ kind: z.literal("environment") }),
  z.object({ kind: z.literal("all_users") }),
]);
export type SkillWidening = z.infer<typeof wideningSchema>;

const ownerSchema = z.object({
  kind: z.enum(["team", "user"]),
  name: z.string().nullable(),
});
export type SkillOwner = z.infer<typeof ownerSchema>;

const waitingChangeSchema = z.object({
  version: z.string(),
  /** Where the change was made: a team's environment or a person's own. */
  environment: ownerSchema,
  /** The change removes the skill. */
  gone: z.boolean(),
  /** The name the change gives the skill. */
  name: z.string(),
  by: authorSchema,
  reason: z.string(),
  at: z.number(),
});
export type WaitingChange = z.infer<typeof waitingChangeSchema>;

const inUseSchema = z.object({
  version: z.string(),
  name: z.string(),
  /** Null for a version saved before descriptions were kept; may hold line breaks. */
  description: z.string().nullable(),
  /** The places it is delivered by in this environment. */
  places: z.tuple([placeSchema], placeSchema),
  /** When the content in use last changed; a decline does not move it. */
  changedAt: z.number(),
  /** Set when this skill wins for no agent it reaches: the listed skill used instead. */
  usedInstead: z.string().nullable(),
});
export type SkillInUse = z.infer<typeof inUseSchema>;

/**
 * Set on this environment's copy of a skill Traycer ships. A server that
 * predates built-ins leaves it out, which reads as null.
 */
const builtInSchema = z.object({
  /** The built-in's fixed id (the name it first shipped under). A server from before ids leaves it out, which reads as `name`. */
  id: z.string().optional(),
  /** The shipped name the copy stands for. */
  name: z.string(),
  /** Traycer's version this copy last settled against: what Reset restores. */
  settled: z.string(),
});

/** The built-in's fixed id, falling back to its name from a server before ids. */
export function builtInIdOf(builtIn: {
  readonly id?: string;
  readonly name: string;
}): string {
  return builtIn.id ?? builtIn.name;
}

const listedSkillFields = {
  skillId: z.string(),
  owner: ownerSchema,
  frozen: z.boolean(),
  /** This person may freeze it and settle what waits on it. Remove and Restore are anyone's; the store decides whether they wait. */
  reviewer: z.boolean(),
  /** The shared version, the base of every write; null while nothing of the skill is shared. */
  shared: z.string().nullable(),
  /**
   * On a copy derived from a skill Traycer ships, under any name, that
   * built-in's id (the name it first shipped under). A server from before
   * copies were followed leaves it out, which reads as null.
   */
  followsBuiltIn: z.string().nullable().default(null),
};

/**
 * A skill has a copy in use here or nothing in use. With nothing in use, an
 * ordinary skill is a new one that only waits, listed for the change waiting
 * on it, so it always has one; a built-in's copy that follows the app is
 * listed for its Frozen switch, even with nothing waiting.
 * Waiting changes are oldest first.
 */
const listedSkillSchema = z.union([
  z.object({
    ...listedSkillFields,
    builtIn: builtInSchema.nullable().default(null),
    inUse: inUseSchema,
    waiting: z.array(waitingChangeSchema),
  }),
  z.object({
    ...listedSkillFields,
    builtIn: z.null().default(null),
    inUse: z.null(),
    waiting: z.tuple([waitingChangeSchema], waitingChangeSchema),
  }),
  z.object({
    ...listedSkillFields,
    builtIn: builtInSchema,
    inUse: z.null(),
    waiting: z.array(waitingChangeSchema),
  }),
]);
export type ListedSkill = z.infer<typeof listedSkillSchema>;

/** A listed skill with a copy in use here: the only kind that opens. */
export type SkillWithCopy = Extract<
  ListedSkill,
  { readonly inUse: SkillInUse }
>;

/** `list`: the page's one read. The order is not the store's to give; the page sorts. */
export const skillListSchema = z.object({
  /**
   * This person reviews what this environment's owner owns: what decides the
   * controls on a built-in with no copy yet. A server that predates built-ins
   * leaves it out.
   */
  reviewer: z.boolean().default(false),
  skills: z.array(listedSkillSchema),
});
export type SkillList = z.infer<typeof skillListSchema>;

const deletedSkillSchema = z.object({
  skillId: z.string(),
  name: z.string(),
  /** The removed version: the base of Restore. */
  deleted: z.object({ version: z.string(), by: authorSchema, at: z.number() }),
  /** The version Restore brings back; null when this person cannot. The one thing that decides whether Restore is drawn. */
  restore: z.string().nullable(),
  /** This environment's copy of a skill Traycer ships. A server that predates built-ins leaves it out. */
  builtIn: z.boolean().default(false),
  /** Fixed id of a removed built-in copy; null for other skills or servers before ids. */
  builtInId: z.string().nullable().default(null),
});
export type DeletedSkill = z.infer<typeof deletedSkillSchema>;

/** `deleted`: the Deleted tab, newest deletion first. */
export const deletedSkillsSchema = z.object({
  skills: z.array(deletedSkillSchema),
});

const settlingSchema = z.discriminatedUnion("took", [
  /** It accepted a waiting change as it was: who asked, and why. */
  z.object({
    took: z.literal("request"),
    by: authorSchema,
    reason: z.string(),
  }),
  /** It left the shared copy as it was: a decline. */
  z.object({ took: z.literal("nothing") }),
]);

const historyVersionSchema = z.object({
  version: z.string(),
  by: authorSchema,
  reason: z.string(),
  at: z.number(),
  /** It was, or became, the shared version. */
  shared: z.boolean(),
  /** What a reviewer's settling did; null on every other version, and on a settling that did neither. */
  settled: settlingSchema.nullable(),
  /**
   * For a change that waited: whether the settling that ended its wait took it
   * as it was or settled on something else; null otherwise, and from a server
   * that predates the field.
   */
  decided: z.enum(["accepted", "declined"]).nullable().default(null),
});
export type SkillHistoryVersion = z.infer<typeof historyVersionSchema>;

/**
 * What a skill was drafted as a copy of, History's first entry: a skill's
 * version, by the name that version has (null once that skill is gone), or a
 * built-in, by the name and app release it shipped under.
 */
const skillDerivationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("skill"),
    skillId: z.string(),
    version: z.string(),
    name: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("built_in"),
    name: z.string(),
    release: z.string(),
  }),
]);

/** `history`: one skill's versions, oldest first. Whether it is frozen, and its shared version, come from the list. */
export const skillHistorySchema = z.object({
  /** Null for a skill written from scratch, and from a server that does not say. */
  derivedFrom: skillDerivationSchema.nullable().default(null),
  versions: z.array(historyVersionSchema),
});
export type SkillHistory = z.infer<typeof skillHistorySchema>;

const versionFileSchema = z.object({
  path: z.string(),
  sha256: z.string(),
});
export type SkillVersionFile = z.infer<typeof versionFileSchema>;

/** `version`: one version's whole state, its files by path and fingerprint. */
export const skillVersionSchema = z.object({
  version: z.string(),
  name: z.string(),
  gone: z.boolean(),
  /** Every place for the reviewer; those that apply here for anyone else. */
  places: z.array(placeSchema),
  files: z.array(versionFileSchema),
  /**
   * Where the person may widen this version to from here, narrowest first.
   * Absent from a server that offers no widening, which leaves the chip plain.
   */
  wider: z.array(wideningSchema).optional(),
});
export type SkillVersion = z.infer<typeof skillVersionSchema>;

/** `files`: the bytes of the files asked for, base64. */
export const skillFilesSchema = z.object({
  files: z.array(z.object({ sha256: z.string(), content: z.string() })),
});

/**
 * A write that was made (200). A freeze lists the environments whose change
 * went out of use, an unfreeze those whose change went into use; the screen
 * reads only how many.
 */
export const skillWrittenSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("live") }),
  z.object({ outcome: z.literal("live_here") }),
  z.object({ outcome: z.literal("waiting") }),
  z.object({ outcome: z.literal("frozen"), held: z.array(z.unknown()) }),
  z.object({ outcome: z.literal("unfrozen"), released: z.array(z.unknown()) }),
  // The first change to a built-in starts by adopting it: the answer names
  // the environment's copy and the version the change builds on.
  z.object({
    outcome: z.literal("adopted"),
    skillId: z.string(),
    version: z.string(),
  }),
]);
export type SkillWritten = z.infer<typeof skillWrittenSchema>;

/** The answer to a write that came too late (409): nothing was written. */
export const skillStaleSchema = z.object({ outcome: z.literal("stale") });

/**
 * The name a skill goes by: its copy in use, a built-in's copy the name it
 * stands for, or for a new skill the change that waits.
 */
export function skillName(skill: ListedSkill): string {
  if (skill.inUse !== null) return skill.inUse.name;
  if (skill.builtIn !== null) return skill.builtIn.name;
  return skill.waiting[0].name;
}
