import type { ProviderNoticeReceiptStep } from "@traycer/protocol/persistence/epic/content-blocks";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import type {
  ChatMessage,
  ErrorSegment,
  ProviderNoticeSegment,
} from "@/stores/composer/chat-store";

/** Turns of a bot that failed, as the transcript hands their rows to a view. */

export const SECOND = 1_000;
export const FAILED_AT = new Date(2026, 11, 26, 14, 53, 10).getTime();

export const RATE_LIMIT_MESSAGE =
  "You've hit your session limit · resets 6:30pm (UTC)";

export function errorId(index: number): string {
  return `error-${String(index)}`;
}

export function rateLimit(index: number): ErrorSegment {
  return {
    id: errorId(index),
    kind: "error",
    message: RATE_LIMIT_MESSAGE,
    recoverable: true,
    code: "rate_limit",
    failure: { reason: "rate_limit" },
    hostTimestamp: null,
  };
}

/** A turn that broke, for no reason the app has a name for. */
export function brokenTurn(index: number): ErrorSegment {
  return {
    ...rateLimit(index),
    message: "The provider closed the connection.",
    code: "RUNTIME",
    failure: null,
  };
}

/** A turn that failed `seconds` after the first and drew only `error`. */
export function failedRowAt(
  index: number,
  seconds: number,
  error: ErrorSegment,
): ChatMessage {
  const at = FAILED_AT + seconds * SECOND;
  return {
    ...makeMessageAt(index, "assistant", at),
    completedAt: at,
    turnId: `turn-${String(index)}`,
    manualRungAnchorId: error.id,
    segments: [{ ...error, hostTimestamp: at }],
  };
}

/** Turns that all hit the rate limit, `seconds` after the first. */
export function rateLimitedRows(
  from: number,
  seconds: ReadonlyArray<number>,
): ReadonlyArray<ChatMessage> {
  return seconds.map((second, index) =>
    failedRowAt(from + index, second, rateLimit(from + index)),
  );
}

function switchTo(profileLabel: string): ProviderNoticeReceiptStep {
  return {
    kind: "switch",
    providerLabel: "Claude Code",
    modelLabel: "Opus 5.6",
    profileLabel,
    resumedAt: null,
    endedLabel: "Rate limit reached",
  };
}

const TRIED = ["Claude 2", "Claude 3", "Claude 4", "Claude 5", "Claude 6"];

/** Routing's account of a turn it could not save on five other accounts. */
export function settledNotice(index: number): ProviderNoticeSegment {
  return {
    id: `notice-${String(index)}`,
    kind: "provider_notice",
    status: "completed",
    parentId: null,
    noticeKind: "fallback_settled",
    tone: "warning",
    title: "Routing couldn't recover this turn",
    message: "Every account that could take it was rate limited.",
    details: [],
    receipt: { causeLabel: "Rate limit reached", steps: TRIED.map(switchTo) },
  };
}

/** `row` with routing's settled account of its failure beside it. */
export function settledRow(row: ChatMessage, index: number): ChatMessage {
  const notice = settledNotice(index);
  return {
    ...row,
    routingSettledNoticeId: notice.id,
    segments: [notice, ...row.segments],
  };
}
