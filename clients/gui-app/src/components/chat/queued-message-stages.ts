import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { createContext } from "react";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { QueueItemInFlight } from "@/stores/chats/queue-edit-custody";

/**
 * What this client knows about its own unanswered frames, for the queue rows
 * and the status line beside the composer.
 *
 * Kept apart from the queue itself on purpose. The queue is the HOST's account
 * of each row; these are local facts about frames still in flight, and a row
 * that mixed the two could no longer say which of them a label came from.
 */
export interface QueuedMessageStages {
  /** Only this stream's acknowledgement can release a Send pressed during Stop. */
  readonly stop?: {
    readonly pendingId: string | undefined;
    readonly epoch: number;
    readonly accepted: (id: string) => boolean;
  };
  /**
   * The chat's queue holds a steer that ends the running turn, which the panel
   * may not list: a focused conversation draws it in the transcript.
   */
  readonly steerRestartPending?: boolean;
  /** Rows with a mutation the host has not answered, by `queueItemId`. */
  readonly inFlight: ReadonlyMap<string, QueueItemInFlight>;
  /**
   * `clientActionId`s of sends that have passed the display deadline
   * with no ack. Never evidence that a send failed.
   */
  readonly unconfirmedSendActionIds: ReadonlySet<string>;
  /** Asks the host what became of those sends; `null` where nothing can ask. */
  readonly onCheckDelivery: (() => void) | null;
  /**
   * This chat's own stream is not open after its snapshot had loaded, so every
   * action is refused until it reconnects. The stream's status, not host
   * reachability: a host can be reachable while this chat's stream is down.
   */
  readonly streamReconnecting: boolean;
  /** Keep the notice visible without telling file uploads the socket is down. */
  readonly awaitingReconnectAccess?: boolean;
  readonly sendingPausedForAccess: boolean;
  /** Keep the editor visible during computer recovery, even before the stream closes. */
  readonly waitingForComputer: boolean;
  readonly accessDenial: "unconfirmed" | "lost" | null;
  readonly onRetryConnection: (() => void) | null;
  /**
   * This chat's stream status, or `null` where no session backs the surface.
   * Used to discard a pending Stop press on disconnect and log refusals. The UI keys
   * on `streamReconnecting`.
   */
  readonly connectionStatus: StreamConnectionStatus | null;
}

export function composerStopAction(
  state: Pick<
    ChatSessionState,
    "pendingActions" | "heldStop" | "lastAcceptedStopId" | "connectionEpoch"
  >,
): NonNullable<QueuedMessageStages["stop"]> {
  // A lost connection cannot answer its Stop. The next snapshot sweeps
  // the old action, but the button and the draft must let go immediately.
  const pending = Object.values(state.pendingActions).find(
    (action) =>
      action.action === "stop" &&
      action.connectionEpoch === state.connectionEpoch,
  );
  const acceptedId = state.lastAcceptedStopId;
  return {
    pendingId: state.heldStop?.opening
      ? state.heldStop.clientActionId
      : (pending?.clientActionId ?? state.heldStop?.clientActionId),
    epoch: state.connectionEpoch,
    accepted: (id) => acceptedId === id,
  };
}

export const NO_QUEUED_MESSAGE_STAGES: QueuedMessageStages = {
  inFlight: new Map(),
  unconfirmedSendActionIds: new Set(),
  onCheckDelivery: null,
  streamReconnecting: false,
  sendingPausedForAccess: false,
  waitingForComputer: false,
  accessDenial: null,
  onRetryConnection: null,
  connectionStatus: null,
};

/**
 * Provided by the chat tile, which owns the session store. A context rather
 * than a prop through the dock: the dock and its panels are also drawn by
 * surfaces with no session at all (the layout editor's sample workspace), and
 * for those the default - nothing in flight - is simply true.
 */
export const QueuedMessageStagesContext = createContext<QueuedMessageStages>(
  NO_QUEUED_MESSAGE_STAGES,
);

/**
 * What the chat runs on, for a queued message that another account pays for.
 * `null` where no session backs the surface.
 */
export const QueueChatSettingsContext = createContext<ChatRunSettings | null>(
  null,
);

export const ReconnectNotice = createContext<string | null>(null);
