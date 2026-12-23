import { z } from "zod";
import { savedBotAppearanceSchema } from "./skills-pick";

/**
 * The skill store's answers to a person, as the Skills settings page reads
 * them, parsed at the app's boundary. Each holds only the fields the screen
 * reads; the store's own wire shapes live with the server. Times are epoch
 * milliseconds.
 */

/**
 * Who may change a skill, and what its source may do to it. `auto_update` is
 * only on a skill with a source to take updates from.
 */
const skillModeSchema = z.enum([
  "self_evolving",
  "supervised",
  "frozen",
  "auto_update",
]);
export type SkillMode = z.infer<typeof skillModeSchema>;

/** The modes an environment can start its new skills on. */
const newSkillsModeSchema = skillModeSchema.extract([
  "self_evolving",
  "supervised",
]);
export type NewSkillsMode = z.infer<typeof newSkillsModeSchema>;

/**
 * Whether a built-in that still has Traycer's text is given as the store holds
 * it, rather than as each computer's own app has it.
 */
export function keepsStoredText(mode: SkillMode): boolean {
  return mode === "supervised" || mode === "frozen";
}

export const skillSourceRefKindSchema = z.enum(["branch", "pinned"]);
export type SkillSourceRefKind = z.infer<typeof skillSourceRefKindSchema>;

/** Where a sourced skill receives updates from: Traycer's app bundle or an imported repository. */
export type SkillSource =
  | { readonly kind: "built_in" }
  | { readonly kind: "repo"; readonly label: string };

/** Repository source metadata normalized from either the full server payload or a minimal stub. */
export interface ListedSkillSource {
  readonly kind: "repo";
  readonly label: string;
  readonly refKind: SkillSourceRefKind;
  readonly ref: string | null;
  readonly subpath: string;
  readonly commitSha: string | null;
  readonly settled: string | null;
  readonly customized: boolean;
}

const repoSourceWireSchema = z.union([
  z.object({
    kind: z.literal("repo").optional(),
    label: z.string(),
    customized: z.boolean().optional(),
    refKind: skillSourceRefKindSchema,
    ref: z.string(),
    subpath: z.string().default(""),
    commitSha: z.string(),
    settled: z.string(),
  }),
  z.object({
    kind: z.literal("repo"),
    label: z.string(),
    customized: z.boolean().default(false),
  }),
]);

function normalizeRepoSource(
  raw: z.infer<typeof repoSourceWireSchema> | null | undefined,
  customized: boolean | undefined,
): ListedSkillSource | null {
  if (raw === null || raw === undefined) return null;
  if ("refKind" in raw) {
    return {
      kind: "repo",
      label: raw.label,
      refKind: raw.refKind,
      ref: raw.ref,
      subpath: raw.subpath,
      commitSha: raw.commitSha,
      settled: raw.settled,
      customized: customized ?? raw.customized ?? false,
    };
  }
  return {
    kind: "repo",
    label: raw.label,
    refKind: "branch",
    ref: null,
    subpath: "",
    commitSha: null,
    settled: null,
    customized: customized ?? raw.customized,
  };
}

/**
 * The agent whose tool call made something: the task and chat it works in,
 * whether it is a bot (or a bot's thread) or a bot's worker, the bot above it
 * (a thread's or a worker's; null for a bot itself), the block in that chat
 * where the call sits, and the names of the agent, the bot above it and the
 * task, each null when this person cannot open it.
 */
const savedByAgentSchema = z.object({
  taskId: z.string(),
  chatId: z.string(),
  kind: z.enum(["bot", "worker", "agent"]),
  botChatId: z.string().nullable(),
  blockId: z.string(),
  name: z.string().nullable().default(null),
  botName: z.string().nullable().default(null),
  taskName: z.string().nullable().default(null),
});
export type SavedByAgent = z.infer<typeof savedByAgentSchema>;

/**
 * Who asked for or made something. `bot` is the bot that did, or the bot
 * above the agent that did: its chat, null from a server from before it was
 * sent, and its name and saved look, null for a bot this person cannot open.
 */
const authorSchema = z.object({
  person: z.string().nullable(),
  bot: z
    .object({
      chatId: z.string().nullable().default(null),
      name: z.string().nullable(),
      appearance: savedBotAppearanceSchema,
    })
    .nullable(),
  /** Traycer's own text; `person` and `bot` are then null. A server that predates built-ins leaves it out. */
  traycer: z.boolean().default(false),
  /** External repository publisher (`owner/repo`) for upstream updates; null for non-source versions. */
  source: z.string().nullable().default(null),
  /**
   * Set when an agent's tool call made it; null for a person's own change,
   * Traycer's text, and anything saved before agents were recorded. A server
   * that predates it leaves it out.
   */
  agent: savedByAgentSchema.nullable().default(null),
});
export type Author = z.infer<typeof authorSchema>;

/**
 * One place a skill applies. `name` is null for a task or bot this person
 * cannot open, as is a bot's saved look. A bot names the task it is in; a
 * server from before that leaves it out, which reads as null.
 */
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
    taskId: z.string().nullable().default(null),
    name: z.string().nullable(),
    appearance: savedBotAppearanceSchema,
  }),
]);
export type SkillPlace = z.infer<typeof placeSchema>;

const ownerSchema = z.object({
  kind: z.enum(["team", "user"]),
  name: z.string().nullable(),
  /** The owner's environment. A server from before it was sent leaves it out. */
  environmentId: z.string().nullable().default(null),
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
  /** The description the change gives the skill. Null from servers before it was sent or versions without one. */
  description: z.string().nullable().default(null),
  by: authorSchema,
  reason: z.string(),
  at: z.number(),
  /** Where the change would apply here. A server from before it was sent leaves it out. */
  places: z.array(placeSchema).default([]),
  /**
   * What taking it would change of the shared version: its name or files
   * (`text`), and where it applies, anywhere (`places`). A server from before
   * it was sent leaves it out, which reads as a change of its text.
   */
  changes: z
    .object({ text: z.boolean(), places: z.boolean() })
    .default({ text: true, places: false }),
  /** Source commit SHA for an upstream repository update; null otherwise. */
  sourceCommitSha: z.string().nullable().default(null),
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
  /** Who made that content. A server from before it was sent leaves it out. */
  by: authorSchema.nullable().default(null),
});
export type SkillInUse = z.infer<typeof inUseSchema>;

const inUseWireSchema = inUseSchema.extend({
  /** Older servers sent `usedInstead` inside `inUse` instead of on the listed skill. */
  usedInstead: z.string().nullable().optional(),
});

/**
 * Set on this environment's copy of a skill Traycer ships. A server that
 * predates built-ins leaves it out, which reads as null.
 */
const builtInSchema = z.object({
  /** The built-in's fixed id (the name it first shipped under). A server from before ids leaves it out, which reads as `name`. */
  id: z.string().optional(),
  /** The shipped name the copy stands for. */
  name: z.string(),
  /** Traycer's version this copy last settled against: what switching back to Auto-update restores. */
  settled: z.string(),
  /**
   * Where the copy applies here, also while it follows the app. Empty from a
   * server from before it was sent, where a copy applied to the whole
   * environment.
   */
  places: z.array(placeSchema).default([]),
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
  mode: skillModeSchema,
  /** Whether a sourced skill carries local edits distinct from its source marker. */
  customized: z.boolean().optional(),
  /** Optional external repo source metadata for imported skills. */
  source: repoSourceWireSchema.nullable().optional(),
  /** This person may change its setting and settle what waits on it. Remove and Restore are anyone's; the store decides whether they wait. */
  reviewer: z.boolean(),
  /** The shared version, the base of every write; null while nothing of the skill is shared. */
  shared: z.string().nullable(),
  /**
   * On a copy derived from a skill Traycer ships, under any name, that
   * built-in's id (the name it first shipped under). A server from before
   * copies were followed leaves it out, which reads as null.
   */
  followsBuiltIn: z.string().nullable().default(null),
  /**
   * Set when this skill wins for no agent it reaches, a built-in that follows
   * the app included: the listed skill used instead. A server from before it
   * was said here leaves it out.
   */
  usedInstead: z.string().nullable().default(null),
};

/**
 * A skill has a copy in use here or nothing in use. With nothing in use, an
 * ordinary skill is a new one that only waits, listed for the change waiting
 * on it, so it always has one; a built-in's copy without local text edits is
 * listed for its setting and places, even with nothing waiting.
 * Waiting changes are oldest first.
 */
const listedSkillSchema = z.union([
  z
    .object({
      ...listedSkillFields,
      usedInstead: z.string().nullable().optional(),
      builtIn: builtInSchema.nullable().default(null),
      inUse: inUseWireSchema,
      waiting: z.array(waitingChangeSchema),
    })
    .transform(
      ({
        inUse: { usedInstead: legacyUsedInstead, ...inUse },
        usedInstead,
        customized,
        source,
        ...rest
      }) => ({
        ...rest,
        source: normalizeRepoSource(source, customized),
        inUse,
        usedInstead:
          usedInstead !== undefined ? usedInstead : (legacyUsedInstead ?? null),
      }),
    ),
  z
    .object({
      ...listedSkillFields,
      builtIn: z.null().default(null),
      inUse: z.null(),
      waiting: z.tuple([waitingChangeSchema], waitingChangeSchema),
    })
    .transform(({ customized, source, ...rest }) => ({
      ...rest,
      source: normalizeRepoSource(source, customized),
    })),
  z
    .object({
      ...listedSkillFields,
      builtIn: builtInSchema,
      inUse: z.null(),
      waiting: z.array(waitingChangeSchema),
    })
    .transform(({ customized, source, ...rest }) => ({
      ...rest,
      source: normalizeRepoSource(source, customized),
    })),
]);
export type ListedSkill = z.infer<typeof listedSkillSchema>;

/** The update source a listed skill can follow, or null for an ordinary, derived, or pinned skill. */
export function skillSourceOf(skill: ListedSkill): SkillSource | null {
  if (skill.builtIn !== null) return { kind: "built_in" };
  return skill.source !== null && skill.source.refKind === "branch"
    ? { kind: "repo", label: skill.source.label }
    : null;
}

/**
 * The mode the review of a new skill starts on: how new skills start here, or
 * Frozen for one that was added so, as one taken at a commit or tag is.
 */
export function modeOnceAccepted(
  skill: ListedSkill,
  newSkillsMode: NewSkillsMode,
): SkillMode {
  return skill.mode === "frozen" ? "frozen" : newSkillsMode;
}

/** Source badge/tooltip metadata for display, including pinned repository imports. */
export function skillDisplaySourceOf(
  skill: ListedSkill,
): SkillSource | ListedSkillSource | null {
  if (skill.builtIn !== null) return { kind: "built_in" };
  return skill.source;
}

/** Whether a sourced skill carries local edits distinct from its update source. */
export function skillIsCustomized(skill: ListedSkill): boolean {
  if (skill.builtIn !== null) return skill.inUse !== null;
  if (skill.source !== null) return skill.source.customized;
  return false;
}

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
  /** The mode a skill created here starts on. */
  newSkillsMode: newSkillsModeSchema,
  skills: z.array(listedSkillSchema),
});
export type SkillList = z.infer<typeof skillListSchema>;

/** `new-skills`: how new skills start here once the change is made. */
export const newSkillsSettingSchema = z.object({ mode: newSkillsModeSchema });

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
  /**
   * It accepted a waiting change as it was: that change's version, which a
   * chat's card for it names (null from a server that predates the field),
   * who asked, and why.
   */
  z.object({
    took: z.literal("request"),
    request: z.string().nullable().default(null),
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
  /** It removes the skill. A server that predates the field leaves it out. */
  gone: z.boolean().default(false),
  /** What a reviewer's settling did; null on every other version, and on a settling that did neither. */
  settled: settlingSchema.nullable(),
  /**
   * For a change that waited: whether the settling that ended its wait took it
   * as it was or settled on something else; null otherwise, and from a server
   * that predates the field.
   */
  decided: z.enum(["accepted", "declined"]).nullable().default(null),
  /** Source commit SHA when recorded from a repository source; null otherwise. */
  sourceCommitSha: z.string().nullable().default(null),
  /** Whether this history version carried local text edits relative to its source marker. */
  customized: z.boolean().optional(),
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
export type SkillDerivation = z.infer<typeof skillDerivationSchema>;

/** `history`: one skill's versions, oldest first. Its current mode and shared version come from the list. */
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
});
export type SkillVersion = z.infer<typeof skillVersionSchema>;

/** `files`: the bytes of the files asked for, base64. */
export const skillFilesSchema = z.object({
  files: z.array(z.object({ sha256: z.string(), content: z.string() })),
});

/**
 * A write that was made (200). Setting a skill's mode lists the environments
 * whose change went out of use (`held`) or into use (`released`); the screen
 * reads only how many. A change names the skill it made, which for an add is
 * the new skill.
 */
export const skillWrittenSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("live"), skillId: z.string() }),
  z.object({ outcome: z.literal("live_here"), skillId: z.string() }),
  z.object({ outcome: z.literal("waiting"), skillId: z.string() }),
  z.object({
    outcome: z.literal("mode_set"),
    mode: skillModeSchema,
    held: z.array(z.unknown()),
    released: z.array(z.unknown()),
  }),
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

/** One change that took effect here: never a decline, nor one still waiting. */
const activityChangeSchema = z.object({
  /** The version used here just before it; null for a creation. */
  before: z.string().nullable(),
  at: z.number(),
  change: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("created") }),
    z.object({ kind: z.literal("removed") }),
    z.object({ kind: z.literal("restored") }),
    /** `text`: its name or files changed; `places`: where it applies changed. */
    z.object({
      kind: z.literal("changed"),
      text: z.boolean(),
      places: z.boolean(),
    }),
  ]),
  /** Who made it; for an accepted change, who asked for it. */
  by: authorSchema,
  /** The person made it by hand or accepted it, so it is never new to them. */
  mine: z.boolean(),
  /** It counts for the person's bell line. */
  told: z.boolean(),
});
export type ActivityChange = z.infer<typeof activityChangeSchema>;

const activitySkillSchema = z.object({
  skillId: z.string(),
  /** The name it has now, or had when it was removed. */
  name: z.string(),
  owner: ownerSchema,
  /** The version used here now; null when it is removed or no longer here. */
  now: z.string().nullable(),
  /** Where it applies here now; for a removed skill, where it applied before. */
  places: z.array(placeSchema),
  /** Newest first, only those after the read's start. */
  changes: z.tuple([activityChangeSchema], activityChangeSchema),
});
export type ActivitySkill = z.infer<typeof activitySkillSchema>;

/**
 * `activity`: each skill changed after the read's start, newest change first.
 * `readAt` is the store's clock when it read, what the person's seen moment
 * moves to once they have looked; `seenUpTo` is that moment, null when they
 * never looked.
 */
export const skillActivitySchema = z.object({
  readAt: z.number(),
  seenUpTo: z.number().nullable(),
  skills: z.array(activitySkillSchema),
});
export type SkillActivity = z.infer<typeof skillActivitySchema>;

/** `seen`: the person's seen moment after the move. */
export const skillSeenSchema = z.object({ seenUpTo: z.number() });

/**
 * The name a skill goes by: its copy in use, a built-in's copy the name it
 * stands for, or for a new skill the change that waits.
 */
export function skillName(skill: ListedSkill): string {
  if (skill.inUse !== null) return skill.inUse.name;
  if (skill.builtIn !== null) return skill.builtIn.name;
  return skill.waiting[0].name;
}

/**
 * A skill that waits to be added: nothing of it is shared or in use here. A
 * built-in's copy stands for a skill already there, and a waiting restore has
 * the removed version shared, so neither is new.
 */
export function isNewSkill(skill: ListedSkill): boolean {
  return (
    skill.shared === null && skill.inUse === null && skill.builtIn === null
  );
}

export const skillRepositorySourceSchema = z.object({
  label: z.string(),
  owner: z.string(),
  repo: z.string(),
  refKind: skillSourceRefKindSchema,
  ref: z.string(),
  commitSha: z.string(),
  subpath: z.string(),
});
export type SkillRepositorySource = z.infer<typeof skillRepositorySourceSchema>;

export const scannedRepositorySkillSchema = z.object({
  name: z.string(),
  description: z.string(),
  path: z.string(),
  alreadyHere: z.boolean(),
  reserved: z.boolean(),
});
export type ScannedRepositorySkill = z.infer<
  typeof scannedRepositorySkillSchema
>;

export const skillRepositoryScanAnswerSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("ok"),
    source: skillRepositorySourceSchema,
    skills: z.array(scannedRepositorySkillSchema),
    truncated: z.boolean(),
  }),
  z.object({
    outcome: z.literal("unreadable"),
    owner: z.string(),
    repo: z.string(),
    canConnect: z.boolean(),
  }),
  z.object({ outcome: z.literal("unsupported_host") }),
  z.object({ outcome: z.literal("invalid_input") }),
  z.object({
    outcome: z.literal("empty"),
    source: skillRepositorySourceSchema,
  }),
]);
export type SkillRepositoryScanAnswer = z.infer<
  typeof skillRepositoryScanAnswerSchema
>;

/** Why a repository could not be read, in the server's own words for the person. */
export const skillRepositoryRefusalSchema = z.object({
  code: z.string().startsWith("skill_repository_"),
  error: z.string().min(1),
});

export const skillRepositoryImportAnswerSchema = z.object({
  outcome: z.literal("imported"),
  skills: z.array(
    z.object({
      skillId: z.string(),
      name: z.string(),
      version: z.string(),
      status: z.enum(["live", "waiting"]),
    }),
  ),
  skipped: z.array(z.string()),
});
export type SkillRepositoryImportAnswer = z.infer<
  typeof skillRepositoryImportAnswerSchema
>;
