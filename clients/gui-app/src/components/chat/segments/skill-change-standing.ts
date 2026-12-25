import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  skillName,
  type ListedSkill,
  type SkillHistory,
  type SkillHistoryVersion,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import type { SkillChangeWorker } from "@/stores/composer/chat-store";
import type { SkillOpened } from "@/stores/tabs/settings-open-intent-store";

/** One of the chat's workers behind a change, and when it made it. */
export interface SkillWorker {
  readonly worker: SkillChangeWorker;
  readonly changedAt: number;
}

/** A change an agent's skill tool made: its stamp, and what that leaves out. */
export interface AgentSkillChange extends ToolCallSkillChange {
  /**
   * It settled what waited on the skill: accepted it, declined it or merged
   * it. The stamp does not tell which, and reads as an update or a removal
   * even for a decline.
   */
  readonly settles: boolean;
  /** The worker that made it, where the line says who did; else `null`. */
  readonly by: SkillWorker | null;
}

/**
 * One of the viewer's environments skill changes are read in, and the Skills
 * page that opens them.
 */
export interface SkillHome {
  /**
   * The environment the changes were made in, rather than another of the
   * viewer's that lists a skill of theirs (another person's change, in a task
   * they shared).
   */
  readonly madeIn: boolean;
  readonly environment: SkillsPickEnvironment;
}

/**
 * What became of a change, as far as the person viewing may know.
 * - `applied`: it did what its stamp says.
 * - `waiting`: an admin has it to decide.
 * - `declined`: an admin settled its wait on something else.
 * - `proposed`: it waited, and nothing more can be claimed: the reads that say
 *   where it stands have not answered, never tell this person, or say that
 *   another change took its place undecided.
 * - `declining`: it settled what waited by declining it, and changed nothing.
 * - `reviewed`: it settled what waited, and which way is not known.
 */
export type SkillChangeOutcome =
  | "applied"
  | "waiting"
  | "declined"
  | "proposed"
  | "declining"
  | "reviewed";

/** Where a change stands for the person viewing it. */
export interface SkillChangeStanding {
  readonly change: AgentSkillChange;
  /** The skill's name now. */
  readonly name: string;
  readonly outcome: SkillChangeOutcome;
  /** What it opens on the Skills page, `null` for nothing. */
  readonly opens: SkillOpened | null;
  /** It waits, and the person may decide it. */
  readonly reviewable: boolean;
  /**
   * As far as known, it only decided another change, by accepting it as it was
   * or declining it: that change says what became of it, where both are shown.
   */
  readonly onlyDecides: boolean;
  /** It waited for a decision, though it can have been live here at once. */
  readonly waited: boolean;
}

/** Where a change stands before anything is read: what its stamp says. */
export function stampedStanding(change: AgentSkillChange): SkillChangeStanding {
  return standingOf(change, null, null, null);
}

/** `waits`: it still waits. `over`: its wait is over. `null`: the list does not tell. */
type WaitTold = "waits" | "over" | null;

/**
 * What a list tells of a change's wait: that it still waits, that the wait is
 * over, or nothing. The change's own environment lists a skill while a change
 * made there waits on it, so one it no longer lists has nothing of it waiting.
 * Another of the viewer's tells only the skill's reviewer, whose list holds
 * every change waiting on it.
 */
export function listTells(
  change: ToolCallSkillChange,
  home: SkillHome | null,
  skills: readonly ListedSkill[] | null,
): WaitTold {
  if (!change.waiting || skills === null) return null;
  const listed = listedSkill(change, skills);
  if (home?.madeIn !== true && listed?.reviewer !== true) return null;
  return listed?.waiting.some(({ version }) => version === change.version) ===
    true
    ? "waits"
    : "over";
}

function listedSkill(
  change: ToolCallSkillChange,
  skills: readonly ListedSkill[] | null,
): ListedSkill | undefined {
  return skills?.find((skill) => skill.skillId === change.skillId);
}

/**
 * A change's standing from its environment's skills and, once its wait is over
 * or when it settled another's, the skill's History, each null until read.
 *
 * A click opens a waiting change's review, for an admin and a member alike; a
 * declined change's skill, while there is one (a declined new skill never
 * existed); and any other change, a removal included, in the skill's History,
 * chosen there even after later changes. Whether that skill is listed or under
 * Deleted is the Skills page's to find. While where it stands is unknown it
 * opens nothing: it may still wait, or have been declined. One that this
 * person's list can never place opens the skill, as its row would. In another
 * environment than its own, a change of a skill that is not listed there has
 * nothing to open.
 */
export function standingOf(
  change: AgentSkillChange,
  home: SkillHome | null,
  skills: readonly ListedSkill[] | null,
  history: SkillHistory | null,
): SkillChangeStanding {
  const listed = listedSkill(change, skills);
  const applied: SkillChangeStanding = {
    change,
    name: listed === undefined ? change.name : skillName(listed),
    outcome: "applied",
    opens:
      home?.madeIn === true || listed !== undefined
        ? { kind: "history", version: change.version }
        : null,
    reviewable: false,
    onlyDecides: false,
    waited: change.waiting,
  };
  const entry = history?.versions.find(
    ({ version }) => version === change.version,
  );
  if (change.waiting)
    return proposalStanding(
      applied,
      listTells(change, home, skills),
      listed,
      entry,
    );
  const settled = entry?.settled;
  const waited = entry !== undefined && entry.decided !== null;
  // A merge changed the skill itself, as any other update.
  if (!change.settles || settled === null) return { ...applied, waited };
  return {
    ...applied,
    outcome: decidedAs(settled),
    onlyDecides: true,
  };
}

/** Where a change that waited stands, `applied` being where it does once it took effect. */
function proposalStanding(
  applied: SkillChangeStanding,
  told: WaitTold,
  listed: ListedSkill | undefined,
  entry: SkillHistoryVersion | undefined,
): SkillChangeStanding {
  if (told === "waits")
    return {
      ...applied,
      outcome: "waiting",
      opens: { kind: "review", version: applied.change.version },
      reviewable: listed?.reviewer === true,
    };
  // A new skill that only waits, or was declined, has no copy to open.
  const opensSkill: SkillOpened | null =
    listed === undefined || listed.inUse === null ? null : { kind: "skill" };
  if (told === null)
    return { ...applied, outcome: "proposed", opens: opensSkill };
  if (entry === undefined)
    return { ...applied, outcome: "proposed", opens: null };
  if (entry.decided === "declined")
    return { ...applied, outcome: "declined", opens: opensSkill };
  // Taken as it was, or made live by a move to Self-evolving.
  return entry.decided === "accepted" || entry.shared
    ? applied
    : { ...applied, outcome: "proposed" };
}

/** What a settling that merged nothing did, as History says once it holds it. */
function decidedAs(
  settled: NonNullable<SkillHistoryVersion["settled"]> | undefined,
): SkillChangeOutcome {
  if (settled === undefined) return "reviewed";
  return settled.took === "nothing" ? "declining" : "applied";
}
