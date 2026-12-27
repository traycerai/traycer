import type { SkillOpened } from "@/stores/tabs/settings-open-intent-store";
import type { SkillHappened, SkillLogEntry } from "./skill-store-answers";
import { authorName } from "./skill-store-words";

/** What the bell's line for one environment says and opens. */
export interface ChangedWithoutApproval {
  /** One skill's change by name, or how many skills changed. */
  readonly text: string;
  /**
   * The newest change the line counts: where it sorts among Recent
   * activity's rows, and how far reading it moves the person's seen moment,
   * so a change that arrives after the line was drawn stays unread.
   */
  readonly at: number;
  /** The one skill it names, at its change; null where History has to tell. */
  readonly skill: NamedSkill | null;
}

export interface NamedSkill {
  readonly skillId: string;
  readonly opens: SkillOpened;
}

const MOVED = "changed who gets";

/**
 * The bell's line for one environment, from what nobody approved since the
 * person last looked (`entries`, newest first): what became of one skill, by
 * its name, or of how many, never how many edits. Null when nothing did.
 */
export function changedWithoutApproval(
  entries: readonly SkillLogEntry[],
  environmentName: string,
): ChangedWithoutApproval | null {
  // What the newest entry about a skill did to it first tells of it.
  const skills = new Map<
    string,
    {
      readonly at: number;
      readonly who: string;
      readonly did: string;
      readonly name: string;
      readonly skill: NamedSkill | null;
    }
  >();
  for (const { at, by, lines } of entries)
    for (const line of lines)
      if (line.about === "skill" && !skills.has(line.skillId))
        skills.set(line.skillId, {
          at,
          who: authorName(by),
          did: didOf(line.happened),
          name: line.name,
          skill: namedSkill(line.skillId, line.happened),
        });
  if (skills.size === 0) return null;
  const [newest, ...others] = skills.values();
  const { at, who, did, name, skill } = newest;
  const all =
    did !== MOVED && others.every((each) => each.did === did) ? did : "changed";
  return {
    text:
      others.length === 0
        ? `${who} ${did} ${name}`
        : `${String(skills.size)} skills ${all} in ${environmentName}`,
    at,
    skill: others.length === 0 ? skill : null,
  };
}

/** Null for one that nobody here gets any more: only History still has it. */
function namedSkill(
  skillId: string,
  happened: SkillHappened,
): NamedSkill | null {
  if (happened.kind === "changed" && happened.places?.length === 0) return null;
  return {
    skillId,
    opens:
      "version" in happened
        ? { kind: "history", version: happened.version }
        : { kind: "skill" },
  };
}

function didOf(happened: SkillHappened): string {
  switch (happened.kind) {
    case "created":
      return happened.from === null ? "created" : "added";
    case "changed":
      return happened.what === "places" ? MOVED : "edited";
    case "updated":
      return "updated";
    case "deleted":
      return "deleted";
    case "restored":
      return "restored";
    case "turned":
      return happened.on ? "turned on" : "turned off";
    // Only an admin does these.
    case "mode":
    case "accepted":
    case "declined":
    case "kept":
      return "changed";
  }
}
