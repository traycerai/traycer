/**
 * Marks a control whose press starts a comment draft, or ends comment mode,
 * through `yieldOpenDraft`, which asks the task's open draft its own question
 * before replacing or closing it. The open draft's box leaves a press on such
 * a control alone, so the opener asks, once. Each press gets its own
 * question: a pick in a frame that already has focus reaches the parent as no
 * press at all.
 */
export const COMMENT_OPENER_ATTRIBUTE = "data-comment-opener";

export const COMMENT_OPENER = { [COMMENT_OPENER_ATTRIBUTE]: "" } as const;

/**
 * Marks a control that takes nothing from an open comment draft, wherever it
 * is drawn: a running call's End and Mute. The draft's box leaves a press on
 * one alone, so it acts at once and the draft stays.
 */
export const KEEPS_COMMENT_DRAFT_ATTRIBUTE = "data-keeps-comment-draft";

export const KEEPS_COMMENT_DRAFT = {
  [KEEPS_COMMENT_DRAFT_ATTRIBUTE]: "",
} as const;
