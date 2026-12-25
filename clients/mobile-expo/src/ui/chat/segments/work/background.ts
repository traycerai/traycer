import { backgroundEventEnding } from "@/stores/chats/background-event-fold";
import type {
  BackgroundEventEnding,
  ChatMessage,
  FoldedBackgroundEvent,
  MessageSegment,
} from "@/stores/composer/chat-store";

export interface TurnBackground {
  /** The background event that draws the ending and the folded events. */
  readonly segmentId: string;
  readonly ending: BackgroundEventEnding | null;
  readonly folded: readonly FoldedBackgroundEvent[];
}

const NONE: readonly FoldedBackgroundEvent[] = [];

/**
 * How the background event a turn started from ended, and the silent events
 * from the same source that folded into it. A turn that went on to reply has
 * folded events but no ending of its own.
 */
export function turnBackground(message: ChatMessage): TurnBackground | null {
  const segmentId = startingEventId(message.segments);
  if (segmentId === null) return null;
  const ending = silentEnding(message);
  const folded = message.foldedBackgroundEvents ?? NONE;
  return ending === null && folded.length === 0
    ? null
    : { segmentId, ending, folded };
}

function startingEventId(segments: readonly MessageSegment[]): string | null {
  let id: string | null = null;
  for (const segment of segments) {
    if (
      segment.kind !== "autonomous_resume" ||
      segment.deliveryPlacement === "in_turn"
    )
      break;
    id = segment.id;
  }
  return id;
}

/** Whether a turn is a background event that drew no reply of its own. */
export function isSilentBackground(message: ChatMessage): boolean {
  return (
    message.stopped === null &&
    message.turnHasOnlyAutonomousResumeSegments === true
  );
}

function silentEnding(message: ChatMessage): BackgroundEventEnding | null {
  if (
    !isSilentBackground(message) ||
    message.runState !== null ||
    message.completedAt === null
  )
    return null;
  const ran = message.showCompletionFooter ?? true;
  if (!ran && message.autonomousResumeOwed === true) return null;
  return backgroundEventEnding({
    showCompletionFooter: ran,
    completedAt: message.completedAt,
    elapsedStartedAt: message.elapsedStartedAt ?? message.createdAt,
    pausedDurationMs: message.pausedDurationMs ?? 0,
  });
}
