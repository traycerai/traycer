import { create } from "zustand";
import type { ConfigurationId } from "@/lib/settings-environment-pages";
import type {
  ListedSkill,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * One change waiting for this person's decision: an item in the bell's Needs
 * you group. It is read from the store's lists and never kept as a
 * notification, so it goes for every reviewer the moment one of them decides.
 */
export interface SkillReviewRequest {
  /** Where Review opens: Personal, or the team's configuration. */
  readonly configurationId: ConfigurationId;
  /** The environment whose list holds it, as the Skills page reads it there. */
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
}

const NO_REQUESTS: readonly SkillReviewRequest[] = [];

/**
 * The requests as the window's one reader last derived them
 * (`useSkillReviewReader`), with the person they were read for. Published
 * rather than read by each surface, so every bell, badge and sheet shows the
 * same requests from one set of reads.
 */
export const useSkillReviewRequestsStore = create<{
  readonly userId: string | null;
  readonly requests: readonly SkillReviewRequest[];
}>(() => ({ userId: null, requests: NO_REQUESTS }));

/**
 * Every change waiting for the signed-in person's decision, newest first.
 * Another account's requests are never theirs, even for the moment before
 * the reader has read for the new one.
 */
export function useSkillReviewRequests(): readonly SkillReviewRequest[] {
  const userId = useAuthStore((state) =>
    state.status === "signed-in"
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  return useSkillReviewRequestsStore((state) =>
    userId !== null && state.userId === userId ? state.requests : NO_REQUESTS,
  );
}

/** The id the feed's Up and Down keys reach a request by, beside the notification rows' own. */
export function skillReviewFeedId(request: SkillReviewRequest): string {
  return `skill-review:${request.skill.skillId}:${request.change.version}`;
}
