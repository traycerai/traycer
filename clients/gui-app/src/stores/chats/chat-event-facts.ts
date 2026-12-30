import type { OpenChatEvent } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  readMetadataNumber,
  readMetadataString,
} from "@traycer/protocol/persistence/chat-transcript/event-metadata";
import { SETUP_DERIVATION_EVENT_TYPES } from "@traycer/protocol/persistence/chat-transcript/setup-card-windows";
import type { ChatSessionState } from "./chat-session-store";
import { MAX_LIVE_EVENTS } from "./transcript-window";

/** Shared by both views. None of these observations owns a transcript row. */
export interface ChatEventFacts {
  readonly cancelledQueueItemIds?: ReadonlySet<string>;
  readonly setupFacts?: readonly OpenChatEvent[];
  readonly approvalTimes?: ReadonlyMap<
    string,
    { turnId: string; timestamp: number }
  >;
}

/** The same input as the legacy setup folds, stripped of display content,
 * arbitrary metadata, credentials and sender information. */
function setupFact(event: OpenChatEvent): OpenChatEvent {
  return {
    type: event.type,
    timestamp: event.timestamp,
    eventId: event.eventId,
    messageId: event.messageId,
    clientActionId: event.clientActionId,
    metadata: {
      workspacePath: readMetadataString(event, "workspacePath"),
      triggeringMessageId: readMetadataString(event, "triggeringMessageId"),
      terminalSessionId: readMetadataString(event, "terminalSessionId"),
      setupExitCode: readMetadataNumber(event, "setupExitCode"),
    },
    message: null,
    actor: null,
    turnId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
  };
}

export function appendedFacts(
  state: ChatSessionState,
  event: OpenChatEvent,
): ChatEventFacts | null {
  if (event.type === "queue.cancelled" && event.queueItemId !== null) {
    // Even a late cancellation can retire a carry in the other view.
    // Earlier IDs matter only for items still waiting in the shared queue.
    const ids = new Set(
      state.queue.items
        .map((item) => item.queueItemId)
        .filter((id) => state.cancelledQueueItemIds?.has(id)),
    );
    ids.add(event.queueItemId);
    return { cancelledQueueItemIds: ids };
  }
  if (SETUP_DERIVATION_EVENT_TYPES.includes(event.type)) {
    const held = state.setupFacts ?? [];
    if (held.some((fact) => fact.eventId === event.eventId)) return null;
    return { setupFacts: [...held, setupFact(event)].slice(-MAX_LIVE_EVENTS) };
  }
  if (
    event.type === "approval.requested" &&
    event.approvalId !== null &&
    event.turnId !== null
  ) {
    const times = new Map(state.approvalTimes);
    times.set(event.approvalId, {
      turnId: event.turnId,
      timestamp: event.timestamp,
    });
    return { approvalTimes: times };
  }
  return null;
}

/** Setup actions also need the part of a lifecycle whose manifest was
 * already loaded. A tagged event can arrive on either side of its notice. */
export function setupEventsForActions(
  events: readonly OpenChatEvent[],
  facts: ChatEventFacts["setupFacts"],
): readonly OpenChatEvent[] {
  if (!facts?.length) return events;
  const ids = new Set(facts.map((fact) => fact.eventId));
  return [...events.filter((event) => !ids.has(event.eventId)), ...facts];
}

/** A snapshot can close a request whose resolution frame was missed. */
export function retainedApprovals(
  state: ChatSessionState,
  retain: (id: string) => boolean,
): ChatEventFacts {
  if (!state.approvalTimes?.size) return {};
  return {
    approvalTimes: new Map(
      [...state.approvalTimes].filter(([id]) => retain(id)),
    ),
  };
}
