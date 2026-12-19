import { useSkillReviewRequests } from "@/stores/notifications/skill-review-requests-store";

/**
 * The skills waiting for the viewer to decide, by environment: the number
 * beside each environment in the Skills picker, and summed, the sidebar's.
 * Derived from the bell's requests, deduplicated by skill id per environment so
 * a skill with competing changes counts as one row, matching Needs approval. A
 * team's skill is counted once, in the team, though it is also listed in
 * Personal; a member decides nothing in a team, so a team has no count for
 * them.
 */
export function useSkillsWaitingCounts(): ReadonlyMap<string, number> {
  const skillsByEnvironment = new Map<string, Set<string>>();
  for (const request of useSkillReviewRequests()) {
    let skills = skillsByEnvironment.get(request.environmentId);
    if (skills === undefined) {
      skills = new Set();
      skillsByEnvironment.set(request.environmentId, skills);
    }
    skills.add(request.skill.skillId);
  }
  const counts = new Map<string, number>();
  for (const [environmentId, skills] of skillsByEnvironment) {
    counts.set(environmentId, skills.size);
  }
  return counts;
}
