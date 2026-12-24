import type { AgentFailureReason } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  agentFailureHeadline,
  agentFailurePresentation,
  presentationForUntypedCode,
  type AgentFailurePresentation,
} from "@traycer/protocol/host/agent/gui/agent-failure-presentation";
import { sandboxRefusalCopyFor } from "@traycer/protocol/host/agent/gui/sandbox-refusal-copy";
import { visibleErrorMessage } from "@/stores/chats/hidden-transcript-notices";
import type { MessageSegment } from "@/stores/composer/chat-store";

/** What a bot's conversation says of an error with no reason of its own. */
export const BOT_COULD_NOT_REPLY = "The bot couldn't reply.";

/**
 * How the row presents, and its headline when it is an interruption.
 *
 * A typed reason decides it; a row with none is red unless its CODE is one the
 * client can vouch for (`presentationForUntypedCode` - a torn-down session is
 * "Session ended", not an error).
 */
export function errorRowPresentation(
  reason: AgentFailureReason | null,
  code: string | null,
): {
  readonly presentation: AgentFailurePresentation;
  readonly headline: string | null;
} {
  if (reason === null) {
    const untyped = presentationForUntypedCode(code);
    if (untyped !== null) return untyped;
  }
  return {
    presentation: agentFailurePresentation(reason),
    headline: agentFailureHeadline(reason),
  };
}

/** An error's words in a bot's conversation: its heading, then what it folds. */
export function conversationErrorText(
  segment: Extract<MessageSegment, { kind: "error" }>,
): string {
  const { code, message } = segment;
  const refusal = sandboxRefusalCopyFor(code, message);
  if (refusal !== null)
    return [refusal.headline, refusal.description].join("\n");
  const { presentation, headline } = errorRowPresentation(
    segment.failure?.reason ?? null,
    code,
  );
  return [
    presentation === "interrupted" && headline !== null
      ? headline
      : BOT_COULD_NOT_REPLY,
    visibleErrorMessage(code, message),
  ].join("\n");
}
