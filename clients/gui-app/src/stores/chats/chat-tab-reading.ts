import { useLayoutEffect } from "react";
import { HOST_OLDER_THAN_DATA_FATAL_CODE } from "@traycer/protocol/host/store-formats";

/**
 * Whether a chat's tab has something of the chat to read, or an edit the
 * person has not sent. `unreadable` is a finding, never a guess: a live tab
 * that draws its computer's refusal and nothing else, or a copy's tab that
 * found no copy. `unknown` is a tab still loading, or not drawn since the app
 * started.
 */
export type ChatTabReading = "readable" | "unreadable" | "unknown";

/** Kept while a tab is not drawn, until it closes. */
const readings = new Map<string, ChatTabReading>();

/**
 * Read by the chat open gate alone (`chat-open-gate.ts`): what a tab may be
 * replaced on is decided there.
 */
export function readChatTabReading(instanceId: string): ChatTabReading {
  return readings.get(instanceId) ?? "unknown";
}

/**
 * Notes what the tab `instanceId` has to read. `null` leaves what was found
 * before because another view of the same tab owns the note. A read whose
 * result is pending or failed reports `unknown`.
 */
export function useNoteChatTabReading(
  instanceId: string,
  reading: ChatTabReading | null,
): void {
  useLayoutEffect(() => {
    if (reading !== null) readings.set(instanceId, reading);
  }, [instanceId, reading]);
}

/** What the view a live tab and a copy's tab share has drawn. */
export function readingOfDrawnChat(drawn: {
  readonly isCopy: boolean;
  /** A transcript row, or an open edit of a sent or a queued message. */
  readonly holdsRowsOrEdit: boolean;
  readonly fatalCode: string | null;
}): ChatTabReading {
  if (drawn.isCopy || drawn.holdsRowsOrEdit) return "readable";
  return drawn.fatalCode === HOST_OLDER_THAN_DATA_FATAL_CODE
    ? "unreadable"
    : "unknown";
}

export function evictChatTabReadings(instanceIds: readonly string[]): void {
  for (const instanceId of instanceIds) readings.delete(instanceId);
}
