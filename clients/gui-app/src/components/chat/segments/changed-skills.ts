import type { SkillOpened } from "@/stores/tabs/settings-open-intent-store";
import type {
  SkillChangeOutcome,
  SkillChangeStanding,
} from "./skill-change-standing";

/** What changes that took effect left a skill as. */
type SkillApplied = "created" | "updated" | "removed";

/** One skill a run of changes touched, once however often it changed. */
export interface ChangedSkill {
  readonly skillId: string;
  readonly name: string;
  /** `null` when none of its changes took effect. */
  readonly applied: SkillApplied | null;
  /** How many of its changes took effect. */
  readonly appliedChanges: number;
  /** Where its latest change stands, or the one that waits when there is one. */
  readonly outcome: SkillChangeOutcome;
  /** What that change opens on the Skills page, `null` for nothing. */
  readonly opens: SkillOpened | null;
  /** That change waits, and the person may decide it. */
  readonly reviewable: boolean;
}

/** The skills of a run, each once, the one it changed last first. */
export function changedSkills(
  standings: readonly SkillChangeStanding[],
): readonly ChangedSkill[] {
  const skillIds = new Set(
    standings.toReversed().map(({ change }) => change.skillId),
  );
  return [...skillIds].map((skillId) =>
    changedSkill(
      skillId,
      standings.filter(({ change }) => change.skillId === skillId),
    ),
  );
}

function changedSkill(
  skillId: string,
  ofSkill: readonly SkillChangeStanding[],
): ChangedSkill {
  const inEffect = ofSkill.filter(({ outcome }) => outcome === "applied");
  const { name, outcome, opens, reviewable } =
    ofSkill.findLast((standing) => standing.outcome === "waiting") ??
    ofSkill[ofSkill.length - 1];
  return {
    skillId,
    name,
    applied: appliedAs(inEffect),
    appliedChanges: inEffect.length,
    outcome,
    opens,
    reviewable,
  };
}

function appliedAs(
  inEffect: readonly SkillChangeStanding[],
): SkillApplied | null {
  if (inEffect.length === 0) return null;
  if (inEffect[inEffect.length - 1].change.operation === "delete")
    return "removed";
  return inEffect[0].change.operation === "create" ? "created" : "updated";
}

/**
 * What a run counts a skill as: one that waits by what somebody has to act on,
 * and any other by what took effect, if something did.
 */
function countedAs(skill: ChangedSkill): SkillApplied | SkillChangeOutcome {
  return skill.outcome === "waiting"
    ? "waiting"
    : (skill.applied ?? skill.outcome);
}

const APPLIED = ["created", "updated", "removed"] as const;

const APPLIED_VERBS = {
  created: "Created",
  updated: "Updated",
  removed: "Removed",
} as const satisfies Record<SkillApplied, string>;

/**
 * What a line says about a run, in the order it is drawn: "Updated" ✨
 * "notes", or "Created" ✨ "1 skill" ", updated 2, 1 waiting for approval".
 */
export interface SkillsSentence {
  readonly verb: string;
  /** Behind the skill mark: the one skill's name, or how many. */
  readonly skills: string;
  /** Follows `skills` with no space of its own; empty for nothing. */
  readonly rest: string;
}

export function skillsSentence(
  skills: readonly ChangedSkill[],
): SkillsSentence {
  return skills.length === 1
    ? oneSkillSentence(skills[0])
    : severalSkillsSentence(skills);
}

function oneSkillSentence(skill: ChangedSkill): SkillsSentence {
  const declined = skill.outcome === "declined" ? " · declined" : "";
  if (skill.applied === null)
    return {
      verb: "Proposed a change to",
      skills: skill.name,
      // Not "Declined a change to": the bot declined nothing.
      rest: declined,
    };
  const times =
    skill.applied === "updated" && skill.appliedChanges > 1
      ? ` ${String(skill.appliedChanges)} times`
      : "";
  const proposed =
    skill.outcome === "applied" ? "" : ", proposed another change";
  return {
    verb: APPLIED_VERBS[skill.applied],
    skills: skill.name,
    rest: `${times}${proposed}${declined}`,
  };
}

function severalSkillsSentence(
  skills: readonly ChangedSkill[],
): SkillsSentence {
  const count = (as: SkillApplied | SkillChangeOutcome): number =>
    skills.filter((skill) => countedAs(skill) === as).length;
  const applied = APPLIED.filter((as) => count(as) > 0);
  const first = applied.at(0);
  const said = (as: SkillChangeOutcome, words: string): readonly string[] =>
    count(as) === 0 ? [] : [`${String(count(as))} ${words}`];
  const decisions = [
    ...said("waiting", "waiting for approval"),
    ...said("declined", "declined"),
  ];
  if (first === undefined)
    return {
      verb: "Proposed changes to",
      skills: skillCount(skills.length),
      rest: listed(decisions),
    };
  return {
    verb: APPLIED_VERBS[first],
    skills: skillCount(count(first)),
    rest: listed([
      ...applied.slice(1).map((as) => `${as} ${String(count(as))}`),
      ...said("proposed", "proposed"),
      ...decisions,
    ]),
  };
}

function skillCount(count: number): string {
  return `${String(count)} ${count === 1 ? "skill" : "skills"}`;
}

function listed(parts: readonly string[]): string {
  return parts.map((part) => `, ${part}`).join("");
}

/** The skills as a menu lists them: what waits, then as a sentence counts them. */
export function changedSkillsInOrder(
  skills: readonly ChangedSkill[],
): readonly ChangedSkill[] {
  const order: readonly string[] = [
    "waiting",
    ...APPLIED,
    "proposed",
    "declined",
  ];
  return skills.toSorted(
    (a, b) => order.indexOf(countedAs(a)) - order.indexOf(countedAs(b)),
  );
}

/** What a menu says beside a skill was done to it; empty for one that only waits. */
export function changedSkillTag(skill: ChangedSkill): string {
  const applied = skill.applied === null ? null : appliedTag(skill);
  if (skill.outcome === "declined")
    return applied === null ? "Declined" : `${applied} · declined`;
  if (applied !== null) return applied;
  return skill.outcome === "proposed" ? "Proposed" : "";
}

function appliedTag(skill: ChangedSkill): string {
  if (skill.applied === "created") return "New";
  if (skill.applied === "removed") return "Removed";
  return skill.appliedChanges > 1
    ? `${String(skill.appliedChanges)} updates`
    : "Updated";
}
