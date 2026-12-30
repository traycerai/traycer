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
  readonly resolvedApprovalIds?: ReadonlySet<string>;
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
    event.turnId !== null &&
    event.turnId === liveTurnId(state.activeTurn) &&
    !state.resolvedApprovalIds?.has(event.approvalId)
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

function liveTurnId(turn: ChatSessionState["activeTurn"]): string | null {
  switch (turn?.status) {
    case "starting":
    case "running":
    case "stopping":
      return turn.turnId;
    default:
      return null;
  }
}

function emptyApprovals() {
  return {
    approvalTimes: new Map<string, { turnId: string; timestamp: number }>(),
    resolvedApprovalIds: new Set<string>(),
  };
}

export function emptyEventFacts() {
  return {
    cancelledQueueItemIds: new Set<string>(),
    setupFacts: [],
    ...emptyApprovals(),
  };
}

/** The host can publish a snapshot between journaling an approval and
 * publishing its card. Only resolution or the end of its turn retires it. */
export function approvalsForTurn(
  state: ChatSessionState,
  next: ChatSessionState["activeTurn"],
): ChatEventFacts {
  if (!state.approvalTimes?.size && !state.resolvedApprovalIds?.size) return {};
  const id = liveTurnId(next);
  return id && id === state.activeTurn?.turnId ? {} : emptyApprovals();
}

/** A sweep can resolve a request while its notice is still appending.
 * Remember that ID until the turn ends so the late notice cannot revive it. */
export function resolvedApproval(
  state: ChatSessionState,
  id: string,
): ChatEventFacts {
  if (!state.transcriptWindow.turns || liveTurnId(state.activeTurn) === null)
    return {};
  const approvalTimes = new Map(state.approvalTimes);
  approvalTimes.delete(id);
  return {
    approvalTimes,
    resolvedApprovalIds: new Set(state.resolvedApprovalIds).add(id),
  };
}
