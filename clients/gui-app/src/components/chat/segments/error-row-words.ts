import { ENVIRONMENT_SPEND_LIMIT_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { providerSignedOutMessage } from "@traycer/protocol/host/provider-display";
import type { AgentFailureReason } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  agentFailureHeadline,
  agentFailurePresentation,
  presentationForUntypedCode,
  type AgentFailurePresentation,
} from "@traycer/protocol/host/agent/gui/agent-failure-presentation";
import {
  FROZEN_ENDED_TURN,
  isSandboxFrozenRefusal,
  sandboxRefusalCopyFor,
  type SandboxRefusalCopy,
} from "@traycer/protocol/host/agent/gui/sandbox-refusal-copy";
import { unknownPayerFrozenRefusalCopy } from "@/components/chat/segments/sandbox-refusal-copy";
import {
  sessionContinuation,
  visibleErrorMessage,
} from "@/stores/chats/hidden-transcript-notices";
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
  message: string,
): {
  readonly presentation: AgentFailurePresentation;
  readonly headline: string | null;
} {
  if (reason === null) {
    // Only change the heading. Issue reports retain the original code.
    const untyped = presentationForUntypedCode(
      sessionContinuation(code, message) !== null ? "HOST_SHUTDOWN" : code,
    );
    if (untyped !== null) return untyped;
  }
  return {
    presentation: agentFailurePresentation(reason),
    headline: agentFailureHeadline(reason),
  };
}

type ErrorMessageSegment = Extract<MessageSegment, { kind: "error" }>;

// Live controls own sign-in advice. Even the latest saved error
// can outlive the sign-in, and a focused copy can have a scrubbed code.
export function codexSignOutHistory(
  reason: AgentFailureReason | null,
  message: string,
): FailureWords | null {
  return reason === "auth" && message === providerSignedOutMessage("codex")
    ? {
        title: "Codex couldn’t reply",
        detail: "Codex was signed out for this turn.",
        broke: false,
      }
    : null;
}

/**
 * An error's words in the full transcript: its heading or its code, then what
 * went wrong. The fixed "Error" beside a code is not among them.
 */
export function transcriptErrorText(segment: ErrorMessageSegment): string {
  const { code, message } = segment;
  const refusal = turnRefusalText(segment);
  if (refusal !== null) return refusal;
  const history = codexSignOutHistory(segment.failure?.reason ?? null, message);
  if (history !== null) return history.detail;
  const { presentation, headline } = errorRowPresentation(
    segment.failure?.reason ?? null,
    code,
    message,
  );
  return [
    presentation === "interrupted" && headline !== null ? headline : code,
    visibleErrorMessage(code, message),
  ].join("\n");
}

const MENTION_FAILURE = "ARTIFACT_MENTION_RESOLUTION_FAILED";

// Older hosts saved these two diagnostics on the error row. Match the whole
// host template, including its bounded ID alphabet, before replacing it.
const UNRESOLVED_MENTION =
  /^Unable to resolve mentioned artifact before sending\. Artifact mention could not be resolved: epicId=([A-Za-z0-9_.-]{1,128}|<none>|<overlong>|<unprintable>) artifactType=(spec|ticket|story|review|html|canvas|file) artifactId=([A-Za-z0-9_.-]{1,128}|<none>|<overlong>|<unprintable>)$/;
const INCOMPLETE_MENTION =
  /^Unable to resolve mentioned artifact before sending\. Artifact mention is missing epicId or artifactId: contextType=(spec|ticket|story|review|html|canvas|file)$/;

/** A refused turn shows its remedy up front. For mentions the host supplies it. */
export function turnRefusalCopyFor(
  code: string | null,
  message: string,
): SandboxRefusalCopy | null {
  if (code === ENVIRONMENT_SPEND_LIMIT_CODE)
    return { code, headline: message, description: "", hostDetail: null };
  if (code !== MENTION_FAILURE) return sandboxRefusalCopyFor(code, message);
  return {
    code,
    headline: "Couldn't open the mentioned document",
    description:
      UNRESOLVED_MENTION.test(message) || INCOMPLETE_MENTION.test(message)
        ? "Remove the mention or pick the document again, then send the message."
        : message,
    hostDetail: null,
  };
}

export function isSandboxRefusal(copy: SandboxRefusalCopy | null): boolean {
  return (
    copy !== null &&
    copy.code !== MENTION_FAILURE &&
    copy.code !== ENVIRONMENT_SPEND_LIMIT_CODE
  );
}

/** The same words for Find in both chat views. */
function turnRefusalText({
  code,
  message,
}: ErrorMessageSegment): string | null {
  const refusal = turnRefusalCopyFor(code, message);
  if (refusal === null) return null;
  // Its heading and remedy are worded for whoever pays, which only the drawn
  // row knows. This sentence opens every wording.
  if (isSandboxFrozenRefusal(code, message)) return FROZEN_ENDED_TURN;
  return [refusal.headline, refusal.description, refusal.hostDetail].join("\n");
}

/** An error's words in a bot's conversation: its heading, then what it folds. */
export function conversationErrorText(segment: ErrorMessageSegment): string {
  const refusal = turnRefusalText(segment);
  if (refusal !== null) return refusal;
  const { title, detail } = failureWords(segment);
  return [title, detail].join("\n");
}

/** An error as a list of failures names it, and what opens under its name. */
export interface FailureWords {
  readonly title: string;
  /** The turn broke, where any other was only refused or held up. */
  readonly broke: boolean;
  readonly detail: string;
}

/**
 * A sandbox's refusal is worded for nobody in particular: a list can outlive
 * whoever paid for the sandbox, so it tells no remedy as the reader's.
 */
export function failureWords({
  code,
  message,
  failure,
}: ErrorMessageSegment): FailureWords {
  const refusal = turnRefusalCopyFor(code, message);
  if (refusal !== null) {
    const { headline, description, hostDetail } = isSandboxFrozenRefusal(
      code,
      message,
    )
      ? unknownPayerFrozenRefusalCopy(refusal)
      : refusal;
    return {
      title: headline,
      broke: false,
      detail:
        hostDetail === null ? description : `${description}\n${hostDetail}`,
    };
  }
  const history = codexSignOutHistory(failure?.reason ?? null, message);
  if (history !== null) return history;
  const { presentation, headline } = errorRowPresentation(
    failure?.reason ?? null,
    code,
    message,
  );
  const named = presentation === "interrupted" && headline !== null;
  return {
    title: named ? headline : BOT_COULD_NOT_REPLY,
    broke: !named,
    detail: visibleErrorMessage(code, message),
  };
}
