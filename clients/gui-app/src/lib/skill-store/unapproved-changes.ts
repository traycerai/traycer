import type { SkillHappened, SkillLogEntry } from "./skill-store-answers";
import { authorName } from "./skill-store-words";

/** The bell's line for one environment, and its newest change's time. */
export interface ChangedWithoutApproval {
  readonly text: string;
  readonly at: number;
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
    { readonly who: string; readonly did: string; readonly name: string }
  >();
  for (const { by, lines } of entries)
    for (const line of lines)
      if (line.about === "skill" && !skills.has(line.skillId))
        skills.set(line.skillId, {
          who: authorName(by),
          did: didOf(line.happened),
          name: line.name,
        });
  if (skills.size === 0) return null;
  const [newest, ...others] = skills.values();
  const { who, did, name } = newest;
  const all =
    did !== MOVED && others.every((each) => each.did === did) ? did : "changed";
  return {
    text:
      others.length === 0
        ? `${who} ${did} ${name}`
        : `${String(skills.size)} skills ${all} in ${environmentName}`,
    at: entries[0].at,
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
