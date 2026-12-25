import type { SkillOpened } from "@/stores/tabs/settings-open-intent-store";
import type {
  SkillChangeOutcome,
  SkillChangeStanding,
} from "./skill-change-standing";
import { workersBehind } from "./worker-skills";

/**
 * What a run did to a skill: what the changes that took effect left it as, or,
 * when none did, how it settled what waited on it.
 */
type SkillDone = "created" | "updated" | "removed" | "declining" | "decided";

/** One skill a run of changes touched, once however often it changed. */
export interface ChangedSkill {
  readonly skillId: string;
  readonly name: string;
  /** `null` when its changes only waited. */
  readonly done: SkillDone | null;
  /** How many of its changes updated it. */
  readonly updates: number;
  /** Where its latest change stands, or the one that waits when there is one. */
  readonly outcome: SkillChangeOutcome;
  /** Who declined that change, `null` where that is not certain. */
  readonly declinedBy: string | null;
  /** What that change opens on the Skills page, `null` for nothing. */
  readonly opens: SkillOpened | null;
  /** That change waits, and the person may decide it. */
  readonly reviewable: boolean;
}

/**
 * What a line counts of a run, for what was done, who did it and when alike:
 * a decision on a change the run holds is no change of its own, since that one
 * says what became of it. Neither is one still being read, so a line never says
 * a thing that its answer takes back.
 */
export function madeChanges(
  run: readonly SkillChangeStanding[],
): readonly SkillChangeStanding[] {
  return run.filter(
    (standing, index) =>
      standing.outcome !== "deciding" &&
      (!standing.onlyDecides ||
        !run.slice(0, index).some((earlier) => tellsOf(earlier, standing))),
  );
}

/** Whether what `earlier` says became of it can be what `decision` decided. */
function tellsOf(
  earlier: SkillChangeStanding,
  decision: SkillChangeStanding,
): boolean {
  // An accept took another change than one that was declined.
  const tookAnother =
    decision.outcome === "applied" && earlier.outcome === "declined";
  return (
    earlier.decidable &&
    !tookAnother &&
    earlier.change.skillId === decision.change.skillId
  );
}

/** The skills of {@link madeChanges}, each once, the one changed last first. */
export function changedSkills(
  made: readonly SkillChangeStanding[],
): readonly ChangedSkill[] {
  const skillIds = new Set(
    made.toReversed().map(({ change }) => change.skillId),
  );
  return [...skillIds].map((skillId) =>
    changedSkill(
      skillId,
      made.filter(({ change }) => change.skillId === skillId),
    ),
  );
}

function changedSkill(
  skillId: string,
  ofSkill: readonly SkillChangeStanding[],
): ChangedSkill {
  const { name, outcome, declinedBy, opens, reviewable } =
    ofSkill.findLast((standing) => standing.outcome === "waiting") ??
    ofSkill[ofSkill.length - 1];
  return {
    skillId,
    name,
    done: doneTo(ofSkill),
    updates: ofSkill.filter(
      (standing) =>
        standing.outcome === "applied" &&
        standing.change.operation === "update",
    ).length,
    outcome,
    declinedBy,
    opens,
    reviewable,
  };
}

function doneTo(ofSkill: readonly SkillChangeStanding[]): SkillDone | null {
  const inEffect = ofSkill.filter(({ outcome }) => outcome === "applied");
  if (inEffect.length === 0) {
    const settling = ofSkill.findLast(({ onlyDecides }) => onlyDecides);
    if (settling === undefined) return null;
    return settling.outcome === "declining" ? "declining" : "decided";
  }
  if (inEffect[inEffect.length - 1].change.operation === "delete")
    return "removed";
  return inEffect[0].change.operation === "create" ? "created" : "updated";
}

/**
 * What a run counts a skill as: one that waits by what somebody has to act on,
 * and any other by what was done to it, if something was.
 */
function countedAs(skill: ChangedSkill): SkillDone | SkillChangeOutcome {
  return skill.outcome === "waiting"
    ? "waiting"
    : (skill.done ?? skill.outcome);
}

const DONE = [
  "created",
  "updated",
  "removed",
  "declining",
  "decided",
] as const satisfies readonly SkillDone[];

/** A sentence's verb before one skill's name, and before how many skills. */
const DONE_VERBS = {
  created: { one: "Created", several: "Created" },
  updated: { one: "Updated", several: "Updated" },
  removed: { one: "Removed", several: "Removed" },
  declining: { one: "Declined a change to", several: "Declined changes to" },
  decided: {
    one: "Decided on a change to",
    several: "Decided on changes to",
  },
} as const satisfies Record<
  SkillDone,
  { readonly one: string; readonly several: string }
>;

/**
 * What a line says about a run, in the order it is drawn: "Updated" ✨
 * "notes", or "Created" ✨ "1 skill" ", updated 2, 1 waiting for approval".
 */
interface SkillsSentence {
  readonly verb: string;
  /** Behind the skill mark: the one skill's name, or how many. */
  readonly skills: string;
  /** Follows `skills` with no space of its own; empty for nothing. */
  readonly rest: string;
}

/**
 * The room a name takes in a line: what the other words leave, up to its own
 * width. It grows from a small start, because a least width to shrink to would
 * leave a gap behind a shorter name.
 */
export const NAME_ROOM = "min-w-0 max-w-max shrink-0 grow basis-11";

function skillsSentence(skills: readonly ChangedSkill[]): SkillsSentence {
  return skills.length === 1
    ? oneSkillSentence(skills[0])
    : severalSkillsSentence(skills);
}

/** What a line says, behind who did it where the changes are workers'. */
export function skillsLineWords(
  made: readonly SkillChangeStanding[],
  skills: readonly ChangedSkill[],
): SkillsSentence {
  const sentence = skillsSentence(skills);
  if (workersBehind(made).length === 0) return sentence;
  const { verb } = sentence;
  return {
    ...sentence,
    verb: `${verb.charAt(0).toLowerCase()}${verb.slice(1)}`,
  };
}

/**
 * Where a change that waited can stand, short of having taken effect. One that
 * was replaced is not told beside what did take effect.
 */
const PROPOSED: readonly SkillChangeOutcome[] = [
  "waiting",
  "declined",
  "proposed",
];

function oneSkillSentence(skill: ChangedSkill): SkillsSentence {
  const by = skill.declinedBy === null ? "" : ` by ${skill.declinedBy}`;
  const declined = skill.outcome === "declined" ? ` · declined${by}` : "";
  if (skill.done === null)
    return {
      verb: "Proposed a change to",
      skills: skill.name,
      // Not "Declined a change to": the bot declined nothing.
      rest: skill.outcome === "replaced" ? " · replaced" : declined,
    };
  const times =
    skill.done === "updated" && skill.updates > 1
      ? ` ${String(skill.updates)} times`
      : "";
  const proposed = PROPOSED.includes(skill.outcome)
    ? ", proposed another change"
    : "";
  return {
    verb: DONE_VERBS[skill.done].one,
    skills: skill.name,
    rest: `${times}${proposed}${declined}`,
  };
}

function severalSkillsSentence(
  skills: readonly ChangedSkill[],
): SkillsSentence {
  const count = (as: SkillDone | SkillChangeOutcome): number =>
    skills.filter((skill) => countedAs(skill) === as).length;
  const done = DONE.filter((as) => count(as) > 0);
  const first = done.at(0);
  // The menu lists the replaced ones too.
  const told = skills.length - count("replaced");
  // Counted twice, a single one makes a reader look for another.
  const onlyOne = first === undefined && told === 1;
  const said = (as: SkillChangeOutcome, words: string): readonly string[] => {
    if (count(as) === 0) return [];
    return [onlyOne ? words : `${String(count(as))} ${words}`];
  };
  const decisions = [
    ...said("waiting", "waiting for approval"),
    ...said("declined", "declined"),
  ];
  if (first === undefined)
    return {
      verb: onlyOne ? "Proposed a change to" : "Proposed changes to",
      skills: skillCount(told === 0 ? skills.length : told),
      rest: told === 0 ? " · replaced" : listed(decisions),
    };
  return {
    verb: DONE_VERBS[first].several,
    skills: skillCount(count(first)),
    rest: listed([
      ...done
        .slice(1)
        .map(
          (as) =>
            `${DONE_VERBS[as].several.toLowerCase()} ${String(count(as))}`,
        ),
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
    ...DONE,
    "proposed",
    "declined",
    "replaced",
  ];
  return skills.toSorted(
    (a, b) => order.indexOf(countedAs(a)) - order.indexOf(countedAs(b)),
  );
}

/**
 * What a menu says beside a skill: what was done to it, and where its latest
 * change stands when that is another thing. Under a heading that already says
 * it waits, that is not said again.
 */
export function changedSkillTag(
  skill: ChangedSkill,
  underWaiting: boolean,
): string {
  const words = [
    skill.done === null ? null : doneTag(skill.done, skill.updates),
    skill.outcome === "declined" ? "Declined" : null,
    skill.outcome === "waiting" && !underWaiting ? "Waiting" : null,
    skill.outcome === "proposed" && skill.done === null ? "Proposed" : null,
    skill.outcome === "replaced" && skill.done === null ? "Replaced" : null,
  ].filter((word) => word !== null);
  return words
    .map((word, index) => (index === 0 ? word : word.toLowerCase()))
    .join(" · ");
}

function doneTag(done: SkillDone, updates: number): string {
  switch (done) {
    case "created":
      return "New";
    case "updated":
      return updates > 1 ? `${String(updates)} updates` : "Updated";
    case "removed":
      return "Removed";
    case "declining":
      return "Declined";
    case "decided":
      return "Decided";
  }
}
