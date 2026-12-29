import { z } from "zod";
import type { JsonContent } from "@traycer/protocol/common/registry";

export const SKILL_REVIEW_NODE_TYPE = "skillReview";

const skillToReviewSchema = z.object({
  skillId: z.string(),
  name: z.string(),
  /** What waits on it, as a request says it: "new skill", "2 changes". */
  what: z.string(),
  /** The same as its row in Needs approval says it: "New skill", "2 changes". */
  kind: z.string(),
  changes: z.number(),
  /** False once it is taken out. It stays in the list, to be put back. */
  included: z.boolean(),
});

const skillReviewSchema = z.object({
  environmentId: z.string(),
  environmentName: z.string(),
  skills: z.array(skillToReviewSchema).readonly(),
});

/** The skills a message asks an agent to go through, attached to it as one thing. */
export type SkillReview = z.infer<typeof skillReviewSchema>;

/**
 * The attachment as a node of the message's document. Its text is what the
 * agent reads: a reader that does not know the kind, as each computer and the
 * transcript, takes a node's own text. So the names travel with the message
 * wherever it goes, and need no field of their own.
 */
export function skillReviewNode(review: SkillReview): JsonContent {
  const names = review.skills
    .filter(({ included }) => included)
    .map(({ name, what }) => `${name} (${what})`);
  const text = `Skills to review in ${review.environmentName}: ${names.join(", ")}.`;
  return {
    type: SKILL_REVIEW_NODE_TYPE,
    attrs: { ...review },
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** The attachment a node's attributes hold, or null when they are not one's. */
export function skillReviewFromAttrs(attrs: unknown): SkillReview | null {
  const parsed = skillReviewSchema.safeParse(attrs);
  return parsed.success ? parsed.data : null;
}
