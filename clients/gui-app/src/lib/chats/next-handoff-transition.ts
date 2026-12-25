import type {
  AcceptedChatAction,
  FailedSendRestorationState,
} from "@/stores/chats/chat-session-store";
import type { InitialChatHandoff } from "@/stores/epics/initial-chat-handoff-store";

import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";

/**
 * Pure policy for the initial-chat-handoff state machine.
 *
 * The chat tile drives the machine forward by feeding it `(handoff,
 * ctx)` after every render. The function returns one of a small fixed
 * set of `HandoffStep` actions; the driver hook executes the side
 * effects. Splitting the policy out makes each transition unit-testable
 * without mounting a React component.
 *
 * Policy summary (matches the in-flight machine in the store):
 *
 *   pending → waitingProjection → waitingChat
 *      └── (driver may be terminated by markFailed at any of the above)
 *   pending / waitingProjection + message in messages[] or delivery view names
 *      it (not importedPending) → "consume" (no send; direct proof the host
 *      holds it)
 *   waitingChat (here) → tile mounts → "send"
 *   waitingChat + message in messages[] or delivery view names it → "consume" (no send)
 *   "send" → markSending → driver returns "noop" until the host acks
 *   "sending" + acceptedAction("send") → "consume"
 *   "sending" + message in messages[] → "consume"
 *   "sending" + delivery view names the message → "consume"
 *   any state + failedSendRestoration matches → "markFailedByAction"
 *   failedSendRestoration exists → "restoreAndAckFailed" (idempotent;
 *      the chat-session-store's ackFailedSendRestoration clears the slot)
 *   failedSendRestoration held (`restorationHeld`) → the handoff's own
 *      transitions above, the restoration left pending for a later pass
 *
 * ASYNC WORKTREE PROVISIONING adds no state and no transition, and the reason
 * is worth stating because the failure it would otherwise leave is invisible.
 * A deferred `epic.create` seeds the initial message as a QUEUED item at the
 * commit point, so this resend always meets a non-empty queue and the host
 * takes its queue-only duplicate path - which still acks the `send`. That ack
 * is the "sending" + acceptedAction("send") → "consume" row above. So even a
 * provision failure the user walks away from (card showing Retry, row still
 * queued, turn never run) leaves NO handoff entry stuck in `sending`: the
 * handoff was consumed seconds after the create, by the duplicate's ack, and
 * the 60 s orphan deadline never has to fire.
 */
export type HandoffStep =
  | { readonly kind: "noop" }
  | { readonly kind: "send" }
  | { readonly kind: "consume"; readonly clientActionId: string | null }
  | {
      readonly kind: "markFailedByAction";
      readonly clientActionId: string;
      readonly reason: string;
    }
  | {
      readonly kind: "restoreAndAckFailed";
      readonly restoration: FailedSendRestorationState;
    };

export interface HandoffTransitionContext {
  readonly nodeId: string;
  readonly snapshotLoaded: boolean;
  readonly canAct: boolean;
  readonly acceptedActions: Readonly<Record<string, AcceptedChatAction>>;
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly failedSendRestoration: FailedSendRestorationState | null;
  /**
   * Whether the failed restoration cannot be settled now: no composer can
   * take it yet, or main still holds the draft it hands back. It stays
   * pending without holding up the handoff's own transitions.
   */
  readonly restorationHeld: boolean;
  /**
   * The message the host's delivery view names (`chat.subscribe@1.15`), in any
   * phase, or `null` without one. Naming the handoff's message means the host
   * already holds it and will hand it back itself if it never starts, so the
   * resend is never sent: a duplicate while the opening is unresolved, refused
   * once it is withdrawn, and a second restorer either way.
   */
  readonly deliveryMessageId: string | null;
  /**
   * Whether final `consume()` already ran for this opening while desktop
   * deletion failed or conflicted. Once settled, the opening is eligible only
   * for cleanup and must never fall back to `send` if `deliveryMessageId`
   * clears before storage deletion finishes.
   */
  readonly openingSettled: boolean;
}

type HandoffDeliveryContext = Pick<
  HandoffTransitionContext,
  "messages" | "deliveryMessageId" | "openingSettled"
>;

/**
 * The chat-tile renders frequently; for ordering we evaluate the
 * `failedSendRestoration` branch FIRST so a stale failed send is
 * cleared before any send→consume transition runs.
 */
export function nextHandoffTransition(
  handoff: InitialChatHandoff | null,
  ctx: HandoffTransitionContext,
): HandoffStep {
  // Failed-send restoration is one-shot: the chat-session-store clears
  // the slot when `ackFailedSendRestoration` runs, so the next render
  // sees `failedSendRestoration === null`. The two-step transition fires
  // `markFailedByAction` first (only when the handoff has not already
  // been moved to `failed`) so the originating handoff sees the failure
  // before the prompt restore consumes the slot.
  if (ctx.failedSendRestoration !== null) {
    const step = failedSendStep(handoff, ctx, ctx.failedSendRestoration);
    if (step.kind === "markFailedByAction" || !ctx.restorationHeld) return step;
  }

  if (handoff === null || handoff.chatId !== ctx.nodeId) {
    return { kind: "noop" };
  }

  if (handoff.opening !== undefined) return hostOpeningStep(handoff, ctx);

  if (ctx.openingSettled) {
    return {
      kind: "consume",
      clientActionId:
        handoff.status === "sending" ? handoff.clientActionId : null,
    };
  }

  if (canConsumeBeforeWaitingChat(handoff, ctx)) {
    return { kind: "consume", clientActionId: null };
  }

  if (handoff.status === "waitingChat") {
    if (!ctx.snapshotLoaded) {
      return { kind: "noop" };
    }
    // Nothing was sent, so there is no action to acknowledge.
    if (
      messageInTranscript(handoff, ctx) ||
      deliveryViewNamesHandoff(handoff, ctx)
    ) {
      return { kind: "consume", clientActionId: null };
    }
    if (!ctx.canAct) {
      return { kind: "noop" };
    }
    return { kind: "send" };
  }

  if (handoff.status === "sending") {
    return sendingStep(handoff, ctx);
  }

  return { kind: "noop" };
}

function hostOpeningStep(
  handoff: InitialChatHandoff,
  ctx: HandoffTransitionContext,
): HandoffStep {
  // A receipt only identifies the chat. Only the host can dispatch the opening.
  return handoff.opening?.committed &&
    ctx.snapshotLoaded &&
    ctx.canAct &&
    (handoff.opening.intent?.kind === "delivered" ||
      deliveryViewNamesHandoff(handoff, ctx))
    ? { kind: "consume", clientActionId: null }
    : { kind: "noop" };
}

function canConsumeBeforeWaitingChat(
  handoff: InitialChatHandoff,
  ctx: HandoffTransitionContext,
): boolean {
  return (
    (handoff.status === "pending" || handoff.status === "waitingProjection") &&
    handoff.importedPending !== true &&
    ctx.snapshotLoaded &&
    (messageInTranscript(handoff, ctx) ||
      deliveryViewNamesHandoff(handoff, ctx))
  );
}

function failedSendStep(
  handoff: InitialChatHandoff | null,
  ctx: HandoffTransitionContext,
  failed: FailedSendRestorationState,
): HandoffStep {
  if (
    handoff !== null &&
    handoff.chatId === ctx.nodeId &&
    handoff.status !== "failed" &&
    handoff.clientActionId === failed.clientActionId
  ) {
    return {
      kind: "markFailedByAction",
      clientActionId: failed.clientActionId,
      reason: failed.reason,
    };
  }
  return { kind: "restoreAndAckFailed", restoration: failed };
}

function sendingStep(
  handoff: InitialChatHandoff,
  ctx: HandoffTransitionContext,
): HandoffStep {
  if (handoff.clientActionId !== null) {
    const ack = Object.hasOwn(ctx.acceptedActions, handoff.clientActionId)
      ? ctx.acceptedActions[handoff.clientActionId]
      : null;
    if (ack?.action === "send") {
      return { kind: "consume", clientActionId: handoff.clientActionId };
    }
  }
  if (
    messageInTranscript(handoff, ctx) ||
    deliveryViewNamesHandoff(handoff, ctx)
  ) {
    return { kind: "consume", clientActionId: handoff.clientActionId };
  }
  return { kind: "noop" };
}

/** Whether the handoff's own message went out, so only its follow-ups are left to send. */
export function handoffMessageIsOut(
  handoff: InitialChatHandoff,
  ctx: HandoffDeliveryContext,
): boolean {
  return (
    handoff.status === "sending" ||
    ctx.openingSettled ||
    messageInTranscript(handoff, ctx) ||
    deliveryViewNamesHandoff(handoff, ctx)
  );
}

function messageInTranscript(
  handoff: InitialChatHandoff,
  ctx: Pick<HandoffTransitionContext, "messages">,
): boolean {
  return (
    handoff.messageId !== null &&
    ctx.messages.some(
      (message) =>
        message.role === "user" && message.messageId === handoff.messageId,
    )
  );
}

function deliveryViewNamesHandoff(
  handoff: InitialChatHandoff,
  ctx: Pick<HandoffTransitionContext, "deliveryMessageId">,
): boolean {
  return (
    handoff.messageId !== null && handoff.messageId === ctx.deliveryMessageId
  );
}
