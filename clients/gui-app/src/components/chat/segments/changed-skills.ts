import type { SkillOpened } from "@/stores/tabs/settings-open-intent-store";
import type {
  SkillChangeOutcome,
  SkillChangeStanding,
} from "./skill-change-standing";
import { skillWorkersPhrase, workersBehind } from "./worker-skills";

/**
 * What a run did to a skill: what the changes that took effect left it as, or,
 * when none did, how it settled what waited on it.
 */
type SkillDone = "created" | "updated" | "removed" | "declining" | "reviewed";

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
  /** What that change opens on the Skills page, `null` for nothing. */
  readonly opens: SkillOpened | null;
  /** That change waits, and the person may decide it. */
  readonly reviewable: boolean;
}

/**
 * What a line counts of a run, for what was done, who did it and when alike:
 * a decision on a change the run holds is no change of its own, since that one
 * says what became of it.
 */
export function madeChanges(
  run: readonly SkillChangeStanding[],
): readonly SkillChangeStanding[] {
  return run.filter(
    ({ onlyDecides, accepts, change: { skillId } }, index) =>
      !onlyDecides ||
      !run.slice(0, index).some(
        // One that was live here at once can still have waited for others.
        ({ change }) =>
          change.skillId === skillId &&
          (change.waiting || change.version === accepts),
      ),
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
  const { name, outcome, opens, reviewable } =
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
    opens,
    reviewable,
  };
}

function doneTo(ofSkill: readonly SkillChangeStanding[]): SkillDone | null {
  const inEffect = ofSkill.filter(({ outcome }) => outcome === "applied");
  if (inEffect.length === 0) {
    const settling = ofSkill.findLast(({ onlyDecides }) => onlyDecides);
    if (settling === undefined) return null;
    return settling.outcome === "declining" ? "declining" : "reviewed";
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
  "reviewed",
] as const satisfies readonly SkillDone[];

/** A sentence's verb before one skill's name, and before how many skills. */
const DONE_VERBS = {
  created: { one: "Created", several: "Created" },
  updated: { one: "Updated", several: "Updated" },
  removed: { one: "Removed", several: "Removed" },
  declining: { one: "Declined a change to", several: "Declined changes to" },
  reviewed: { one: "Reviewed a change to", several: "Reviewed changes to" },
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

function skillsSentence(skills: readonly ChangedSkill[]): SkillsSentence {
  return skills.length === 1
    ? oneSkillSentence(skills[0])
    : severalSkillsSentence(skills);
}

/**
 * What a line says, in the order it is drawn. A line of workers' changes starts
 * with `who`, which is `null` for the bot's own.
 */
export function skillsLineWords(
  made: readonly SkillChangeStanding[],
  skills: readonly ChangedSkill[],
) {
  const sentence = skillsSentence(skills);
  const workers = workersBehind(made);
  if (workers.length === 0) return { who: null, ...sentence };
  return {
    ...sentence,
    who: skillWorkersPhrase(workers),
    verb: `${sentence.verb.charAt(0).toLowerCase()}${sentence.verb.slice(1)}`,
  };
}

/** The skills and the workers a line counts instead of naming, which its menus list; empty when it names each. */
export function countedNames(
  made: readonly SkillChangeStanding[],
  skills: readonly ChangedSkill[],
): string {
  const workers = workersBehind(made);
  return [
    ...(skills.length === 1 ? [] : skills.map(({ name }) => name)),
    ...(workers.length === 1 ? [] : workers.map(({ worker }) => worker.name)),
  ].join("\n");
}

/** Where a change that waited can stand, short of having taken effect. */
const PROPOSED: readonly SkillChangeOutcome[] = [
  "waiting",
  "declined",
  "proposed",
];

function oneSkillSentence(skill: ChangedSkill): SkillsSentence {
  const declined = skill.outcome === "declined" ? " · declined" : "";
  if (skill.done === null)
    return {
      verb: "Proposed a change to",
      skills: skill.name,
      // Not "Declined a change to": the bot declined nothing.
      rest: declined,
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
  const order: readonly string[] = ["waiting", ...DONE, "proposed", "declined"];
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
    case "reviewed":
      return "Reviewed";
  }
}
