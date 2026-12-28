import { createContext } from "react";
import type {
  ChatAccessRefusalCode,
  ChatAccessUnavailableReason,
  ChatAccessVerdict,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";

/**
 * A chat on another computer that runs an older Traycer: the host its notice
 * names and whose update it offers.
 */
export interface OlderComputerReason {
  readonly hostId: string;
}

/**
 * Why the chat a tile shows closes its message box in place of a viewer or
 * writable composer (`null` when closed as an agent's chat, or when open).
 * `"unchecked"` offers Try again (on the task's lane host) and Report;
 * `"unchecked-elsewhere"` offers Report only.
 */
export type ChatReadOnlyReason =
  | "checking"
  | "unchecked"
  | "unchecked-elsewhere"
  | "updating"
  | "set-aside"
  | "conflict"
  | "access-unconfirmed"
  | "access-unavailable"
  | "task-moving"
  | OlderComputerReason;

export const ChatReadOnlyReasonContext =
  createContext<ChatReadOnlyReason | null>(null);

export interface ClosedInputDecision {
  readonly closed: boolean;
  readonly agent: boolean;
  readonly reason: ChatReadOnlyReason | null;
}

/** A task that is moving takes no person's message until the move ends. */
export const TASK_MOVING_INPUT: ClosedInputDecision = {
  closed: true,
  agent: false,
  reason: "task-moving",
};

const OPEN_INPUT: ClosedInputDecision = {
  closed: false,
  agent: false,
  reason: null,
};

/**
 * The message box for a chat of a task: closed with the `task-moving` reason
 * while the task moves, else as the host's verdict says.
 */
export function closedInputForTask(
  taskMoving: boolean,
  verdict: ChatAccessVerdict,
  view: {
    readonly hostId: string;
    readonly onLaneHost: boolean;
  },
): ClosedInputDecision {
  return taskMoving
    ? TASK_MOVING_INPUT
    : closedInputFromAccessVerdict(verdict, view);
}

/**
 * Maps the host's per-subscriber `ChatAccessVerdict` to whether the tile's
 * message box is replaced by a closed-chat notice (`AgentChatNotice`), and the
 * reason that notice renders. Viewer/pool/copy verdicts leave `closed: false`
 * so `ViewerComposerSurface` (or resting-sandbox / evicted local park) owns the
 * slot; `pending` leaves `closed: false` so a live composer stays mounted with
 * Send disabled until the active connection's snapshot lands.
 */
export function closedInputFromAccessVerdict(
  verdict: ChatAccessVerdict,
  view: {
    readonly hostId: string;
    readonly onLaneHost: boolean;
  },
): ClosedInputDecision {
  switch (verdict.kind) {
    case "allowed":
    case "pending":
    case "inapplicable":
      return OPEN_INPUT;
    case "refused":
      return closedInputForRefusalCode(verdict.code, view.onLaneHost);
    case "unavailable":
      return closedInputForUnavailableReason(verdict.reason, view.hostId);
  }
}

function closedInputForRefusalCode(
  code: ChatAccessRefusalCode,
  onLaneHost: boolean,
): ClosedInputDecision {
  switch (code) {
    case "not-owner":
    case "task-denied":
    case "not-live-owner":
    case "read-only-pool":
      return OPEN_INPUT;
    case "agent":
      return { closed: true, agent: true, reason: null };
    case "updating":
      return { closed: true, agent: false, reason: "updating" };
    case "unchecked-unreachable":
      return {
        closed: true,
        agent: false,
        reason: onLaneHost ? "unchecked" : "unchecked-elsewhere",
      };
    case "unchecked-no-evidence":
    case "unchecked-team":
      return { closed: true, agent: false, reason: "unchecked-elsewhere" };
    case "set-aside":
      return { closed: true, agent: false, reason: "set-aside" };
    case "conflict":
      return { closed: true, agent: false, reason: "conflict" };
  }
}

function closedInputForUnavailableReason(
  reason: ChatAccessUnavailableReason,
  hostId: string,
): ClosedInputDecision {
  switch (reason) {
    case "older-host":
      return { closed: true, agent: false, reason: { hostId } };
    case "task-role-unconfirmed":
    case "host-plane-unknown":
      return { closed: true, agent: false, reason: "access-unconfirmed" };
    case "read-error":
    case "missing-chat-facts":
      return { closed: true, agent: false, reason: "access-unavailable" };
  }
}
