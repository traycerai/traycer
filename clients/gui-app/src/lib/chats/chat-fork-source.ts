import type { CreateChatForkSourceV11 } from "@traycer/protocol/host/epic/unary-schemas";

/** Where a fork of `sourceChatId` is cut. */
interface ChatForkBoundary {
  readonly sourceChatId: string;
  /** `null` asks the destination for its latest available checkpoint. */
  readonly assistantMessageId: string | null;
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
        interviewBlockId: null,
        carriedInterviews: "settled",
        sourceOwnerUserId,
      };
}
