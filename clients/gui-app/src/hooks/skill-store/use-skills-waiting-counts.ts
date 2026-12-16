import { useSkillReviewRequests } from "@/stores/notifications/skill-review-requests-store";

/**
 * The changes waiting for the viewer to decide, by environment: the number
 * beside each environment in the Skills picker, and summed, the sidebar's.
 * They are the bell's requests, read once for the whole app, so the bell, the
 * picker and the sidebar never disagree. A team's change is counted once, in
 * the team, though it is also listed in Personal; a member decides nothing in
 * a team, so a team has no count for them.
 */
export function useSkillsWaitingCounts(): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const request of useSkillReviewRequests())
    counts.set(
      request.environmentId,
      (counts.get(request.environmentId) ?? 0) + 1,
    );
  return counts;
}
