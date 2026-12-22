import { randomUUID } from "node:crypto";

/**
 * One renderer-answered decision main is waiting on. The `requestId` lets a
 * late acknowledgement or answer from a previous attempt be told apart from
 * the current one.
 */
export interface RendererDecisionWaiter<TDecision> {
  readonly requestId: string;
  readonly windowId: string;
  readonly resolve: (decision: TDecision) => void;
  readonly reject: (error: Error) => void;
  timer: NodeJS.Timeout | undefined;
  acknowledged: boolean;
  retryReady: boolean;
  readonly retryable: boolean;
  sent: boolean;
  requiredSnapshotRevision: number;
}

/**
 * The rejection texts of one kind of decision. Kept per kind so each failure
 * still names the prompt it belongs to in the log (the unsynced-edits prompt's
 * texts are pinned by its existing tests).
 */
export interface RendererDecisionMessages {
  readonly noWindow: string;
  readonly notReady: string;
  readonly superseded: string;
  readonly notAcknowledged: string;
  readonly cannotReceive: string;
  readonly rendererReset: string;
  readonly windowClosed: string;
  readonly disposed: string;
}

export interface RendererDecisionTarget {
  readonly windowId: string;
}

/**
 * The machinery behind every quit-time question main asks a renderer: the
 * unsynced-edits intercept (`requestQuitDecision`) and the host quit modal
 * (`requestHostQuitDecision`). One implementation, so the two cannot drift:
 *
 * - The caller supplies the target. A caller can require that the window has
 *   advertised readiness before sending; every request still has to be
 *   acknowledged.
 * - The target is revealed (shown and focused) before the request is sent:
 *   after a close-to-tray the most recent window is hidden, and a question
 *   answered in a hidden window is one the person never sees.
 * - One request per window: a newer request rejects the window's older one.
 * - A servicing ack within `serviceAckTimeoutMs`, or the request fails - a
 *   renderer that received the request but is frozen, or has no handler,
 *   never answers.
 * - Rejection when the window's renderer resets, the window closes, or the
 *   bridge is disposed, so no caller waits on a renderer that is gone.
 *
 * A rejection always means "this renderer could not answer"; a renderer that
 * answered - including with a refusal - resolves.
 */
export class RendererDecisionRequests<TDecision> {
  readonly waiters: RendererDecisionWaiter<TDecision>[] = [];
  private readonly readyWindowIds: ReadonlySet<string>;
  private readonly serviceAckTimeoutMs: number;
  private readonly messages: RendererDecisionMessages;
  private readonly revealTarget: (windowId: string) => void;
  private readonly onAbandoned:
    | ((waiter: RendererDecisionWaiter<TDecision>) => void)
    | null;

  constructor(options: {
    readonly readyWindowIds: ReadonlySet<string>;
    readonly serviceAckTimeoutMs: number;
    readonly messages: RendererDecisionMessages;
    /** Show and focus the target window; called right before each send. */
    readonly revealTarget: (windowId: string) => void;
    /**
     * Called for every request main gives up on (ack timeout, superseded,
     * window reset or closed, disposed, withdrawn) before its caller hears,
     * so a renderer that did receive it can close what it showed. `null` when
     * the prompt needs no such notice.
     */
    readonly onAbandoned:
      | ((waiter: RendererDecisionWaiter<TDecision>) => void)
      | null;
  }) {
    this.readyWindowIds = options.readyWindowIds;
    this.serviceAckTimeoutMs = options.serviceAckTimeoutMs;
    this.messages = options.messages;
    this.revealTarget = options.revealTarget;
    this.onAbandoned = options.onAbandoned;
  }

  /**
   * Ask `target` for a decision. `send` delivers the request carrying the
   * minted `requestId` and reports whether it could be sent.
   */
  request(
    target: RendererDecisionTarget | null,
    send: (windowId: string, requestId: string) => boolean,
    options: {
      readonly requireReady: boolean;
      readonly retryable: boolean;
    },
  ): Promise<TDecision> {
    if (target === null) {
      return Promise.reject(new Error(this.messages.noWindow));
    }
    if (options.requireReady && !this.readyWindowIds.has(target.windowId)) {
      return Promise.reject(new Error(this.messages.notReady));
    }
    this.rejectWhere(
      (waiter) => waiter.windowId === target.windowId,
      new Error(this.messages.superseded),
    );
    const requestId = randomUUID();
    return new Promise<TDecision>((resolve, reject) => {
      const serviceTimer = setTimeout(() => {
        const waiter = this.remove(requestId);
        if (waiter === null) {
          return;
        }
        this.onAbandoned?.(waiter);
        waiter.reject(new Error(this.messages.notAcknowledged));
      }, this.serviceAckTimeoutMs);
      const waiter: RendererDecisionWaiter<TDecision> = {
        requestId,
        windowId: target.windowId,
        resolve,
        reject,
        timer: serviceTimer,
        acknowledged: false,
        retryReady: false,
        retryable: options.retryable,
        sent: false,
        requiredSnapshotRevision: 0,
      };
      this.waiters.push(waiter);
      this.revealTarget(target.windowId);
      if (!this.waiters.includes(waiter)) {
        return;
      }
      waiter.sent = true;
      if (send(target.windowId, requestId)) {
        return;
      }
      const removed = this.remove(requestId);
      if (removed !== null) {
        removed.reject(new Error(this.messages.cannotReceive));
      }
    });
  }

  /**
   * The window started servicing `requestId`: the ack timer stops, and a
   * retryable prompt becomes eligible for explicit retry after the ack grace
   * window without ever timing out on a responsive user.
   */
  acknowledge(windowId: string, requestId: string): boolean {
    const waiter = this.waiters.find(
      (entry) => entry.windowId === windowId && entry.requestId === requestId,
    );
    if (waiter === undefined) {
      return false;
    }
    if (waiter.acknowledged) return true;
    waiter.acknowledged = true;
    clearTimeout(waiter.timer);
    waiter.timer = waiter.retryable
      ? setTimeout(() => {
          waiter.retryReady = true;
          waiter.timer = undefined;
        }, this.serviceAckTimeoutMs)
      : undefined;
    return true;
  }

  /**
   * Consume a reply only from the window and request that are waiting for it.
   */
  take(
    windowId: string,
    requestId: string,
  ): RendererDecisionWaiter<TDecision> | null {
    const waiterIndex = this.waiters.findIndex(
      (entry) => entry.windowId === windowId && entry.requestId === requestId,
    );
    if (waiterIndex === -1) {
      return null;
    }
    const waiter = this.waiters.splice(waiterIndex, 1)[0];
    clearTimeout(waiter.timer);
    return waiter;
  }

  remove(requestId: string): RendererDecisionWaiter<TDecision> | null {
    const waiterIndex = this.waiters.findIndex(
      (entry) => entry.requestId === requestId,
    );
    if (waiterIndex === -1) {
      return null;
    }
    const waiter = this.waiters.splice(waiterIndex, 1)[0];
    clearTimeout(waiter.timer);
    return waiter;
  }

  /** The active sent request id waiting on `windowId`, if any. */
  activeRequestId(windowId: string): string | null {
    return (
      this.waiters.find((entry) => entry.windowId === windowId && entry.sent)
        ?.requestId ?? null
    );
  }

  /**
   * Raises the minimum snapshot revision a discard decision must carry for
   * `requestId` so a click on an older displayed task list cannot discard a
   * newly reported task unseen.
   */
  setRequiredSnapshotRevision(
    windowId: string,
    requestId: string,
    revision: number,
  ): void {
    const waiter = this.waiters.find(
      (entry) => entry.windowId === windowId && entry.requestId === requestId,
    );
    if (waiter !== undefined && revision > waiter.requiredSnapshotRevision) {
      waiter.requiredSnapshotRevision = revision;
    }
  }

  /**
   * Resolve `windowId`'s pending request with `decision` and notify the
   * renderer that the prompt is withdrawn (when it was already sent).
   */
  resolveWindowAndWithdraw(windowId: string, decision: TDecision): boolean {
    const waiterIndex = this.waiters.findIndex(
      (entry) => entry.windowId === windowId,
    );
    if (waiterIndex === -1) {
      return false;
    }
    const waiter = this.waiters.splice(waiterIndex, 1)[0];
    clearTimeout(waiter.timer);
    if (waiter.sent) {
      this.onAbandoned?.(waiter);
    }
    waiter.resolve(decision);
    return true;
  }

  /** Reject `windowId`'s pending request with `error`. */
  rejectWindow(windowId: string, error: Error): void {
    this.rejectWhere((waiter) => waiter.windowId === windowId, error);
  }

  rejectRequest(windowId: string, requestId: string, error: Error): void {
    this.rejectWhere(
      (waiter) =>
        waiter.windowId === windowId && waiter.requestId === requestId,
      error,
    );
  }

  retryAcknowledgedDecision(windowId: string): void {
    this.rejectWhere(
      (waiter) =>
        waiter.windowId === windowId && waiter.retryable && waiter.retryReady,
      new Error("Window close requested again"),
    );
  }

  rejectRendererReset(windowId: string): void {
    this.rejectWhere(
      (waiter) => waiter.windowId === windowId,
      new Error(this.messages.rendererReset),
    );
  }

  rejectClosedWindows(liveWindowIds: ReadonlySet<string>): void {
    this.rejectWhere(
      (waiter) => !liveWindowIds.has(waiter.windowId),
      new Error(this.messages.windowClosed),
    );
  }

  rejectAll(): void {
    this.rejectWhere(() => true, new Error(this.messages.disposed));
  }

  /** Reject every pending request with `error`; for a caller withdrawing its question. */
  rejectAllWith(error: Error): void {
    this.rejectWhere(() => true, error);
  }

  private rejectWhere(
    predicate: (waiter: RendererDecisionWaiter<TDecision>) => boolean,
    error: Error,
  ): void {
    const retained: RendererDecisionWaiter<TDecision>[] = [];
    for (const waiter of this.waiters) {
      if (!predicate(waiter)) {
        retained.push(waiter);
        continue;
      }
      clearTimeout(waiter.timer);
      if (waiter.sent) {
        this.onAbandoned?.(waiter);
      }
      waiter.reject(error);
    }
    this.waiters.length = 0;
    this.waiters.push(...retained);
  }
}
