import { createContext, use, type ReactNode } from "react";
import type {
  ChatRequestOutcome,
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { courierDayLabel } from "@/components/courier/courier-time-label";
import { RequestAnswerDownLink } from "@/components/chat/segments/request-shell";
import {
  requestAnswerMessageId,
  requestIdOfAnswerMessage,
} from "@/components/chat/segments/use-request-session";
import { useTranscriptJump } from "@/components/chat/use-open-chat-requests";
import { useSampledNow } from "@/lib/relative-time";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

/**
 * Where a person's answer to a request sits relative to the request, for each
 * request whose answer message this transcript has: `adjacent` when it comes
 * right after the request with nothing in between (the closing card already
 * shows it, so the answer draws nothing), `apart` otherwise. A request whose
 * answer is not the person's (a permission the host allowed) is `hidden`.
 */
export type RequestAnswerPlacement = "adjacent" | "apart" | "hidden";

export const RequestAnswerPlacementsContext = createContext<
  ReadonlyMap<string, RequestAnswerPlacement>
>(new Map());

/** Whether a person, rather than the agent or the host, settled it. */
export function settledByPerson(settlement: ChatRequestSettlement): boolean {
  return settlement.by === "owner" || settlement.by === "member";
}

/**
 * Whom a settlement's account id names: the viewer or another person, `null`
 * where it has no id and so says neither.
 */
export type RequestSettler = "viewer" | "other" | null;

export function useSettler(settlement: ChatRequestSettlement): RequestSettler {
  const viewerUserId = useAuthStore((state) => state.profile?.userId ?? null);
  if (viewerUserId === null || settlement.byUserId === undefined) return null;
  return settlement.byUserId === viewerUserId ? "viewer" : "other";
}

/** The request a segment raised, settled or not; `null` for one that raised none. */
export function requestStampOf(
  segment: MessageSegment,
): ChatRequestStamp | null {
  if (segment.kind === "file_change") return segment.request?.stamp ?? null;
  if (segment.kind === "tool" || segment.kind === "approval") {
    return segment.request ?? null;
  }
  return null;
}

/** A text segment that draws nothing: empty, or only a zero-width space. */
function isBlankText(segment: MessageSegment): boolean {
  return segment.kind === "text" && !/[^\s\u200b]/.test(segment.markdown);
}

/** The row's last segment that draws something. */
function lastDrawnSegment(row: ChatMessage): MessageSegment | undefined {
  return row.segments.findLast((segment) => !isBlankText(segment));
}

/**
 * Each answered request's placement, from the rows the view draws
 * (`rows`, in order) and the ids of every row it has, loaded or not
 * (`rowIds`, from the windowed index; `null` when every row is loaded).
 */
export function requestAnswerPlacements(
  rows: ReadonlyArray<ChatMessage>,
  rowIds: Iterable<string> | null,
): ReadonlyMap<string, RequestAnswerPlacement> {
  const placements = new Map<string, RequestAnswerPlacement>();
  for (const id of rowIds ?? []) {
    const requestId = requestIdOfAnswerMessage(id);
    if (requestId !== null) placements.set(requestId, "apart");
  }
  const settlements = new Map<string, ChatRequestSettlement>();
  rows.forEach((row, index) => {
    for (const segment of row.segments) {
      const stamp = requestStampOf(segment);
      if (stamp !== null && stamp.settlement !== null) {
        settlements.set(stamp.requestId, stamp.settlement);
      }
    }
    const requestId = requestIdOfAnswerMessage(row.id);
    if (row.role !== "user" || requestId === null) return;
    const before = index === 0 ? null : rows[index - 1];
    const last =
      before?.role === "assistant" ? lastDrawnSegment(before) : undefined;
    const adjacent =
      last !== undefined && requestStampOf(last)?.requestId === requestId;
    placements.set(requestId, adjacent ? "adjacent" : "apart");
  });
  for (const [requestId, placement] of placements) {
    const settlement = settlements.get(requestId);
    if (
      placement !== "hidden" &&
      settlement !== undefined &&
      !settledByPerson(settlement)
    ) {
      placements.set(requestId, "hidden");
    }
  }
  return placements;
}

/**
 * `rows` without the answer messages that draw nothing: one right after its
 * own request, and one that is not a person's answer.
 */
export function withoutHiddenRequestAnswers(
  rows: ReadonlyArray<ChatMessage>,
  placements: ReadonlyMap<string, RequestAnswerPlacement>,
): ReadonlyArray<ChatMessage> {
  const kept = rows.filter((row) => {
    const requestId = requestIdOfAnswerMessage(row.id);
    if (row.role !== "user" || requestId === null) return true;
    return placements.get(requestId) === "apart";
  });
  return kept.length === rows.length ? rows : kept;
}

/** The verb on a settled request's link down to the answer. */
const ANSWER_VERB: Partial<Record<ChatRequestOutcome, string>> = {
  answered: "answered",
  skipped: "skipped",
  allowedOnce: "allowed",
  allowedInChat: "allowed",
  allowedAlways: "allowed",
  denied: "denied",
  provided: "saved",
  declined: "skipped",
};

/** A day as a link names it: "today", "yesterday", a weekday, else the date. */
export function requestDayWord(at: number, now: number): string {
  const label = courierDayLabel(at, now);
  return label === "Today" || label === "Yesterday"
    ? label.toLowerCase()
    : label;
}

/**
 * The link on a settled request down to the person's answer, when the answer
 * sits apart from it; `null` otherwise.
 */
export function useRequestAnswerDownLink(
  requestId: string,
  settlement: ChatRequestSettlement,
): ReactNode {
  const placement = use(RequestAnswerPlacementsContext).get(requestId);
  const jump = useTranscriptJump();
  const now = useSampledNow();
  const verb = ANSWER_VERB[settlement.outcome];
  if (placement !== "apart" || verb === undefined) return null;
  return (
    <RequestAnswerDownLink
      label={`${verb} ${requestDayWord(settlement.at, now)}`}
      onJump={() =>
        jump({ kind: "message", messageId: requestAnswerMessageId(requestId) })
      }
    />
  );
}
