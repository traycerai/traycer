import { v4 as uuidv4 } from "uuid";
import type { ChatSessionState } from "./chat-session-store";
import type { TaskOpening } from "../epics/initial-chat-handoff-store";

export interface OpeningTarget {
  readonly sentDraftId?: string;
  readonly hostId: string;
  readonly userId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly messageId: string;
  readonly clientActionId: string;
}

interface Attempt {
  readonly epoch: number;
  readonly wireId: string;
  readonly turnId: string;
  readonly owner: () => ChatSessionState;
}

/** One press outlives both the handoff row and the session which first saw it. */
export class OpeningStop {
  readonly id = uuidv4();
  owner: (() => ChatSessionState) | null = null;
  detach: (() => void) | null = null;
  attempt: Attempt | null = null;
  accepted = false;
  seen = false;
  readonly refused = new Set<string>();
  finished = false;
  reserved = false;
  confirming = false;
  queueCancelled = false;
  // Keep the dispatch boundary across store replacement, without retaining
  // the old session or carrying its pending action into a new connection.
  lastCancel: { readonly owner: symbol; readonly epoch: number } | null = null;
  confirmed = false;
  // An interrupted local upload can be handed back before an older host
  // names the turn created from initialMessage. Watch only this message
  // without keeping the composer busy on an idle chat.
  interrupted = false;
  parked = false;
  returned = false;

  cancelQueuedDraft(): void {
    this.detach?.();
    this.queueCancelled = true;
    this.parked = true;
    this.settle(true);
  }

  resume(session: ChatSessionState): void {
    this.detach?.();
    this.interrupted = false;
    this.parked = false;
    this.settle(false);
    session.adoptOpeningStop?.(this);
  }

  hasHostWork(state: ChatSessionState): boolean {
    const { messageId, clientActionId } = this.target;
    return (
      this.seen ||
      state.activeTurn?.userMessageId === messageId ||
      state.messageDelivery?.messageId === messageId ||
      state.queue.items.some(
        (row) => row.kind === "prompt" && row.messageId === messageId,
      ) ||
      Object.hasOwn(state.pendingActions, clientActionId) ||
      Object.hasOwn(state.acceptedActions, clientActionId) ||
      state.pendingUserMessages.some(
        (message) => message.messageId === messageId,
      ) ||
      state.failedSendRestoration?.clientActionId === clientActionId ||
      state.messages.some(
        (message) => message.role === "user" && message.messageId === messageId,
      )
    );
  }

  constructor(
    public target: OpeningTarget,
    readonly readyForIdle: () => boolean,
    readonly settle: (retireFallback: boolean) => void,
  ) {}

  follow(session: ChatSessionState, ready: boolean): void {
    // Keep confirmation across reconnects even after the opening row is consumed.
    if (ready) this.confirmed = true;
    session.adoptOpeningStop?.(this);
  }

  finish(retireFallback: boolean): void {
    if (this.finished) return;
    this.finished = true;
    this.detach?.();
    this.detach = null;
    this.owner = null;
    this.attempt = null;
    this.settle(retireFallback);
  }

  currentAttempt(
    owner: () => ChatSessionState,
    wireId: string,
  ): Attempt | null {
    const attempt = this.attempt;
    if (
      this.finished ||
      this.accepted ||
      this.owner !== owner ||
      attempt?.owner !== owner ||
      attempt.epoch !== owner().connectionEpoch ||
      attempt.wireId !== wireId
    )
      return null;
    return attempt;
  }

  reserve(owner: () => ChatSessionState, turnId: string): Attempt | null {
    const epoch = owner().connectionEpoch;
    if (
      this.finished ||
      this.accepted ||
      this.owner !== owner ||
      this.refused.has(turnId)
    )
      return null;
    const previous = this.attempt;
    if (
      previous?.owner === owner &&
      previous.epoch === epoch &&
      Object.hasOwn(owner().pendingActions, previous.wireId)
    )
      return null;
    const wireId = previous?.turnId === turnId ? previous.wireId : uuidv4();
    return (this.attempt = { owner, epoch, wireId, turnId });
  }
}

export interface OpeningStopEntry {
  readonly stop: OpeningStop;
  readonly intent: TaskOpening["intent"];
  readonly committed: boolean;
}
