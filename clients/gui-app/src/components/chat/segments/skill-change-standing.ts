import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  skillName,
  type ListedSkill,
  type SkillHistory,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import type { SkillOpened } from "@/stores/tabs/settings-open-intent-store";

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
 */
export type SkillChangeOutcome =
  | "applied"
  | "waiting"
  | "declined"
  | "proposed";

/** Where a change stands for the person viewing it. */
export interface SkillChangeStanding {
  readonly change: ToolCallSkillChange;
  /** The skill's name now. */
  readonly name: string;
  readonly outcome: SkillChangeOutcome;
  /** What it opens on the Skills page, `null` for nothing. */
  readonly opens: SkillOpened | null;
  /** It waits, and the person may decide it. */
  readonly reviewable: boolean;
}

/** Where a change stands before anything is read: what its stamp says. */
export function stampedStanding(
  change: ToolCallSkillChange,
): SkillChangeStanding {
  return standingOf(change, null, null, null);
}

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
): "waits" | "over" | null {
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
 * A change's standing from its environment's skills and, once its wait is
 * over, the skill's History, each null until read.
 *
 * A click opens a waiting change's review, for an admin and a member alike; a
 * declined change's skill, while there is one (a declined new skill never
 * existed); and any other change, a removal included, in the skill's History,
 * chosen there even after later changes. Whether that skill is listed or under
 * Deleted is the Skills page's to find. While where it stands is unknown it
 * opens nothing: it may still wait, or have been declined. One that this
 * person's list can never place opens the skill, as its row would.
 */
export function standingOf(
  change: ToolCallSkillChange,
  home: SkillHome | null,
  skills: readonly ListedSkill[] | null,
  history: SkillHistory | null,
): SkillChangeStanding {
  const listed = listedSkill(change, skills);
  // A new skill that only waits, or was declined, has no copy to open.
  const opensSkill: SkillOpened | null =
    listed === undefined || listed.inUse === null ? null : { kind: "skill" };
  const applied: SkillChangeStanding = {
    change,
    name: listed === undefined ? change.name : skillName(listed),
    outcome: "applied",
    opens: { kind: "history", version: change.version },
    reviewable: false,
  };
  if (!change.waiting) return applied;
  const told = listTells(change, home, skills);
  if (told === "waits")
    return {
      ...applied,
      outcome: "waiting",
      opens: { kind: "review", version: change.version },
      reviewable: listed?.reviewer === true,
    };
  if (told === null)
    return { ...applied, outcome: "proposed", opens: opensSkill };
  const entry = history?.versions.find(
    ({ version }) => version === change.version,
  );
  if (entry === undefined)
    return { ...applied, outcome: "proposed", opens: null };
  if (entry.decided === "declined")
    return { ...applied, outcome: "declined", opens: opensSkill };
  // Taken as it was, or made live by a move to Self-evolving.
  return entry.decided === "accepted" || entry.shared
    ? applied
    : { ...applied, outcome: "proposed" };
}
