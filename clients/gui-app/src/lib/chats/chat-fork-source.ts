import type { CreateChatForkSourceV11 } from "@traycer/protocol/host/epic/unary-schemas";

/** Where a fork of `sourceChatId` is cut, and what it does with open questions. */
export interface ChatForkBoundary {
  readonly sourceChatId: string;
  /** `null` asks the destination for its latest available checkpoint. */
  readonly assistantMessageId: string | null;
  /** The Q&A block within that assistant row, or `null` for the whole row. */
  readonly interviewBlockId: string | null;
  readonly carriedInterviews: "pending" | "settled";
}

/**
 * What a fork carries from its source. Both shapes carry the rendered source
 * owner so a destination with no local chat record can verify the cloud
 * publication's owner.
 */
export function chatForkSource(
  boundary: ChatForkBoundary,
  sourceOwnerUserId: string | null,
): CreateChatForkSourceV11 {
  return boundary.assistantMessageId === null
    ? {
        boundary: "latest",
        sourceChatId: boundary.sourceChatId,
        sourceOwnerUserId,
      }
    : {
        boundary: "assistantMessage",
        sourceChatId: boundary.sourceChatId,
        assistantMessageId: boundary.assistantMessageId,
        interviewBlockId: boundary.interviewBlockId,
        carriedInterviews: boundary.carriedInterviews,
        sourceOwnerUserId,
      };
}

/**
 * The title preamble for each fork mode, shared by `ChatForkDialog` and
 * direct-to-thread forks (`crossQuestionInThread`).
 */
export function forkModeTitlePrefix(
  mode: "plain" | "cross-question" | "ab-worktree",
): string {
  if (mode === "cross-question") return "Cross Question";
  if (mode === "ab-worktree") return "A/B Fork";
  return "Fork";
}
