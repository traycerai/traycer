import { confirmAcceptedSendByMessageId } from "./chat-queue-reconciler";
import { completeSendIndex, namesSentMessage } from "./transcript-window";
import {
  composerTurnStatus,
  resolvedHostTurnStatus,
} from "@/stores/chats/chat-run-activity";
import { hasDrainingQueueItems } from "@/stores/chats/chat-effective-queue";
import type {
  ChatActiveTurn,
  ChatRunSettings,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  AcceptedChatAction,
  PendingChatAction,
  PendingUserMessage,
  ChatSessionState,
} from "@/stores/chats/chat-session-store";
import {
  appendOptimisticQueuedItem,
  isOptimisticQueuedItem,
  optimisticQueuedItemId,
} from "@/stores/chats/optimistic-queue";
export { queueWithDrainingPrompts } from "@/stores/chats/chat-effective-queue";

type PresentationSettings = Pick<
  ChatRunSettings,
  "harnessId" | "model" | "profileId" | "reasoningEffort" | "serviceTier"
>;

export interface PendingTurn {
  readonly messageId: string;
  readonly sentAt: number;
  /** Set at drain for a prompt that waited in the dock. */
  readonly timerOrigin?: number;
  readonly settings: ChatRunSettings;
}

/** Placement is about the next turn, never the chat's background activity. */
export function sendPlacement(
  state: Pick<
    ChatSessionState,
    | "activeTurn"
    | "turnInProgress"
    | "queue"
    | "sendWouldQueue"
    | "pendingTurn"
    | "drainingQueueItems"
  >,
): "transcript" | "queue" {
  // Local sends can be newer than the host's admission frame. Their custody
  // must take precedence until the host has placed or settled them.
  if (state.pendingTurn || state.queue.items.some(isOptimisticQueuedItem))
    return "queue";
  if (state.sendWouldQueue !== undefined) {
    return state.sendWouldQueue ? "queue" : "transcript";
  }
  return state.activeTurn !== null ||
    state.turnInProgress === true ||
    state.queue.items.length > 0 ||
    hasDrainingQueueItems(state)
    ? "queue"
    : "transcript";
}

export interface TurnPresentation {
  readonly settings: PresentationSettings | null;
  readonly elapsedStartedAt: number;
  readonly verbSeed: string;
  readonly rowAnchorAt: number;
}

/** Shared by the placeholder, live row and active persisted turn. */
export function resolveTurnPresentation(input: {
  readonly chatId: string;
  readonly pendingTurn: PendingTurn | null;
  readonly activeTurn: ChatActiveTurn | null;
  readonly observedAt: number;
  readonly localMessageCreatedAt: number | null;
  readonly hostAnchorAt: number | null;
}): TurnPresentation {
  const { activeTurn, pendingTurn } = input;
  const ownsTurn =
    pendingTurn !== null &&
    (activeTurn === null || activeTurn.userMessageId === pendingTurn.messageId);
  const elapsedStartedAt = ownsTurn
    ? (pendingTurn.timerOrigin ?? pendingTurn.sentAt)
    : hostTurnOrigin(activeTurn, input.observedAt);
  return {
    settings: activeTurn ?? pendingTurn?.settings ?? null,
    elapsedStartedAt,
    verbSeed: `${input.chatId}:${presentationMessageId(activeTurn, pendingTurn)}`,
    rowAnchorAt: Math.max(
      input.hostAnchorAt ?? activeTurn?.startedAt ?? elapsedStartedAt,
      input.localMessageCreatedAt === null
        ? 0
        : input.localMessageCreatedAt + 1,
    ),
  };
}

function hostTurnOrigin(
  activeTurn: ChatActiveTurn | null,
  observedAt: number,
): number {
  return activeTurn?.startedAt ?? observedAt;
}

function presentationMessageId(
  active: ChatActiveTurn | null,
  pending: PendingTurn | null,
): string {
  return active?.userMessageId ?? pending?.messageId ?? active?.turnId ?? "";
}

const DRAIN_INPUTS = [
  "messages",
  "messageDelivery",
  "events",
  "cancelledQueueItemIds",
  "queueBaselineEpoch",
] as const;

type SendAction = PendingChatAction | AcceptedChatAction;
type TurnEvidence = NonNullable<ChatSessionState["pendingTurnEvidence"]>;
const SEND_STATE_KEYS: ReadonlyArray<keyof ChatSessionState> = [
  "pendingUserMessages",
  "pendingActions",
  "acceptedActions",
  "queue",
  ...DRAIN_INPUTS,
  "activeTurn",
  "turnInProgress",
  "pendingTurn",
  "heldStop",
  "hashOnlyRecoveries",
  "sendHostFrameRevision",
  "unplacedSendIds",
  "sendWouldQueue",
  "runStatus",
  "backgroundItems",
  "fatalClose",
];

// A steer is saved alongside the running turn. Its arrival cannot make
// Stop switch from that turn to a queue cancellation.
export function isOwnNextTurnPrompt(
  item: OpenChatQueuedPromptItem,
  userId: string | null,
): boolean {
  return (
    item.message.kind === "user" &&
    item.sender.type === "user" &&
    item.sender.userId === userId &&
    item.delivery === "next_turn" &&
    item.steerRequest === null &&
    item.targetTurnId === null
  );
}

/** Fold local send identity alongside the existing custody reducers. */
export function reconcileSendState(
  previous: ChatSessionState,
  next: ChatSessionState,
  userId: string | null,
): Partial<ChatSessionState> {
  if (
    SEND_STATE_KEYS.every((key) => previous[key] === next[key]) &&
    (previous.transcriptWindow === next.transcriptWindow ||
      !(next.pendingUserMessages.length || next.drainingUserMessages?.length))
  )
    return {};
  // A terminal stream cannot finish an optimistic turn. Keep send custody for
  // recovery, but release its presentation and any Stop that cannot be sent.
  if (next.fatalClose !== null) {
    return {
      pendingTurn: null,
      pendingTurnEvidence: null,
      heldStop: next.heldStop?.opening ? next.heldStop : null,
      queueTurnContinuity: false,
    };
  }
  return new SendStateReconciler(previous, next, userId, previous).reconcile();
}

/** The session keeps custody. Its window and the other view can publish
 * the same prompt in either order. Only a confirmed send may outlive custody. */
export function drainingPromptsForWindow(
  previous: ChatSessionState,
  next: ChatSessionState,
  session: ChatSessionState,
  previousSession: ChatSessionState | null,
) {
  if (
    !previous.queue.items.length &&
    !previous.drainingQueueItems?.length &&
    !next.drainingQueueItems?.length &&
    !previous.pendingUserMessages.length &&
    !previous.drainingUserMessages?.length &&
    !next.drainingUserMessages?.length
  )
    return {};
  return new SendStateReconciler(
    previous,
    next,
    null,
    previousSession,
  ).windowDrain(session);
}

class SendStateReconciler {
  private readonly userId: string | null;
  private readonly previous: ChatSessionState;
  private readonly previousSession: ChatSessionState | null;
  private readonly next: ChatSessionState;
  private readonly patch: Partial<ChatSessionState> = {};
  private readonly revision: number;
  private readonly hostFrame: boolean;
  private readonly actions: ReadonlyArray<SendAction>;
  private queue: ChatSessionState["queue"];
  private pendingUsers: ReadonlyArray<PendingUserMessage>;
  private savedMessageIds: ReadonlySet<string> | null = null;

  constructor(
    previous: ChatSessionState,
    next: ChatSessionState,
    userId: string | null,
    previousSession: ChatSessionState | null,
  ) {
    this.userId = userId;
    this.previousSession = previousSession;
    this.previous = previous;
    this.next = next;
    this.revision = next.sendHostFrameRevision ?? 0;
    this.hostFrame = this.revision !== (previous.sendHostFrameRevision ?? 0);
    this.queue = next.queue;
    this.pendingUsers = next.pendingUserMessages;
    this.actions = [
      ...Object.values(next.pendingActions),
      ...Object.values(next.acceptedActions),
    ];
  }

  reconcile(): Partial<ChatSessionState> {
    this.rememberNamedSends();
    this.observeTurn();
    this.placeBufferedSends();
    this.retainDrainingPrompts(this.next.drainingQueueItems, this.next);
    // A cancellation is needed through the update that removes its item.
    // The other view still sees it in its previous session snapshot.
    const cancelled = this.next.cancelledQueueItemIds;
    if (cancelled?.size && this.queue !== this.previous.queue) {
      const ids = this.queue.items.map((item) => item.queueItemId);
      Object.assign(this.patch, {
        cancelledQueueItemIds: new Set(ids.filter((id) => cancelled.has(id))),
      });
    }
    if (
      this.next.drainingUserMessages?.length ||
      (this.next.transcriptWindow.turns &&
        this.previous.pendingUserMessages.length > 0)
    )
      this.retainDirectSends(this.next);
    this.keepComposerAcrossDrain();
    this.reconcilePendingTurn();
    return this.patch;
  }

  /** A manifest or index part can precede settlement, even on a stream
   * which is itself lost before the body arrives. Reuse the queue's receipt. */
  private rememberNamedSends() {
    const { transcriptWindow, pendingUserMessages } = this.next;
    if (!transcriptWindow.turns) return;
    let acceptedActions = this.next.acceptedActions;
    for (const row of pendingUserMessages) {
      if (!Object.hasOwn(acceptedActions, row.clientActionId)) continue;
      const action = acceptedActions[row.clientActionId];
      if (
        !action.confirmedByHost &&
        namesSentMessage(transcriptWindow, row.messageId)
      )
        acceptedActions = confirmAcceptedSendByMessageId(
          acceptedActions,
          row.messageId,
        );
    }
    if (acceptedActions !== this.next.acceptedActions)
      Object.assign(this.patch, { acceptedActions });
  }

  private observeTurn(): void {
    const wasActive = hostTurnInProgress(this.previous);
    const active = hostTurnInProgress(this.next);
    // Older hosts can move straight from a named turn into the next turn's
    // activation gap without lowering turnInProgress between them.
    const previousTurnId = this.previous.activeTurn?.turnId;
    const changedTurn =
      previousTurnId !== undefined &&
      previousTurnId !== this.next.activeTurn?.turnId;
    if (active && (!wasActive || changedTurn))
      Object.assign(this.patch, { turnObservedAt: Date.now() });
  }

  private keepComposerAcrossDrain(): void {
    const wasActive = hostTurnInProgress(this.previous);
    const active = hostTurnInProgress(this.next);
    const carry =
      this.patch.drainingQueueItems ?? this.next.drainingQueueItems ?? [];
    const runnable =
      this.queue.status !== "paused" &&
      (this.queue.items.length > 0 || carry.length > 0);
    const justEnded = this.hostFrame && wasActive && !active;
    const continuity =
      !active &&
      runnable &&
      (justEnded || this.previous.queueTurnContinuity === true);
    if (continuity !== this.next.queueTurnContinuity)
      Object.assign(this.patch, { queueTurnContinuity: continuity });
  }

  private placeBufferedSends(): void {
    const ids = this.next.unplacedSendIds;
    if (!this.hostFrame || ids === undefined || ids.size === 0) return;
    if (this.next.transcriptBaselineEpoch !== this.next.connectionEpoch) return;
    const pendingTurn = this.next.pendingTurn;
    let placement = sendPlacement({
      ...this.next,
      // Buffered sends have only tentative transcript ownership. The fresh
      // baseline places the first one; the remaining sends follow it in FIFO.
      pendingTurn:
        pendingTurn && ids.has(pendingTurn.messageId) ? null : pendingTurn,
    });
    const docked = new Set<string>();
    for (const message of this.pendingUsers) {
      if (!ids.has(message.messageId)) continue;
      if (
        this.next.activeTurn?.userMessageId === message.messageId ||
        this.hasSavedRow(message.messageId)
      )
        continue;
      if (placement === "queue") {
        this.queue = appendOptimisticQueuedItem(
          this.queue,
          this.optimisticItem(message),
        );
        docked.add(message.messageId);
      }
      placement = "queue";
    }
    this.pendingUsers = this.pendingUsers.filter(
      (message) => !docked.has(message.messageId),
    );
    Object.assign(this.patch, {
      unplacedSendIds: new Set<string>(),
      queue: this.queue,
      pendingUserMessages: this.pendingUsers,
    });
  }

  private optimisticItem(
    message: PendingUserMessage,
  ): OpenChatQueuedPromptItem {
    return {
      kind: "prompt",
      queueItemId: optimisticQueuedItemId(message.clientActionId),
      messageId: message.messageId,
      message: {
        kind: "user",
        content: message.content,
        browserAnnotations: [...(message.restore?.browserAnnotations ?? [])],
      },
      sender: message.sender,
      settings: message.settings,
      accountContext: message.accountContext,
      sentFromHostId:
        this.next.pendingActions[message.clientActionId]?.sentFromHostId ??
        null,
      delivery:
        message.deliveryPolicy === "after_safe_point"
          ? "same_turn"
          : "next_turn",
      status: "pending",
      targetTurnId: null,
      steerRequest: null,
      fallbackReason: null,
      createdAt: message.timestamp,
      updatedAt: message.timestamp,
    };
  }

  private hasSavedRow(messageId: string): boolean {
    if (this.next.transcriptWindow.turns)
      return (
        this.next.transcriptWindow.records.messages.get(messageId)?.record
          .role === "user"
      );
    if (this.savedMessageIds === null) {
      this.savedMessageIds = new Set(
        this.next.messages
          .filter((message) => message.role === "user")
          .map((message) => message.messageId),
      );
    }
    return this.savedMessageIds.has(messageId);
  }

  private newlySaved(messageId: string): boolean {
    if (this.next.messages === this.previous.messages) return false;
    return (
      this.hasSavedRow(messageId) &&
      !this.previous.messages.some((message) => message.messageId === messageId)
    );
  }

  private queued(messageId: string): boolean {
    return this.queue.items.some(
      (item) => item.kind === "prompt" && item.messageId === messageId,
    );
  }

  private withdrawn(messageId: string): boolean {
    return (
      this.next.messageDelivery?.state.phase === "withdrawn" &&
      this.next.messageDelivery.messageId === messageId
    );
  }

  private cancelled(item: OpenChatQueuedPromptItem): boolean {
    if (
      this.next.cancelledQueueItemIds?.has(item.queueItemId) ||
      this.previous.cancelledQueueItemIds?.has(item.queueItemId)
    )
      return true;
    const previous = [
      ...Object.values(this.previous.pendingActions),
      ...Object.values(this.previous.acceptedActions),
    ];
    if (
      this.next.events.some(
        (event) =>
          event.type === "queue.cancelled" &&
          event.queueItemId === item.queueItemId,
      )
    )
      return true;
    return [...previous, ...this.actions].some(
      (action) =>
        action.action === "queueCancel" &&
        action.queueItemId === item.queueItemId,
    );
  }

  private sendActionExists(messageId: string): boolean {
    return this.actions.some(
      (action) => action.action === "send" && action.messageId === messageId,
    );
  }

  windowDrain(session: ChatSessionState) {
    this.retainDrainingPrompts(this.previous.drainingQueueItems, session);
    if (
      this.previous.drainingUserMessages?.length ||
      this.previous.pendingUserMessages.length
    )
      this.retainDirectSends(session);
    return {
      drainingQueueItems:
        this.patch.drainingQueueItems ?? this.previous.drainingQueueItems,
      drainingUserMessages:
        this.patch.drainingUserMessages ?? this.previous.drainingUserMessages,
    };
  }

  private collectAcceptedSends(
    session: ChatSessionState,
    rows: Set<PendingUserMessage>,
  ): void {
    if (session.pendingUserMessages === this.previous.pendingUserMessages)
      return;
    for (const row of this.previous.pendingUserMessages) {
      if (
        session.pendingUserMessages.some((p) => p.messageId === row.messageId)
      )
        continue;
      if (
        session.drainingUserMessages?.includes(row) ||
        namesSentMessage(session.transcriptWindow, row.messageId) ||
        session.transcriptWindow.records.messages.get(row.messageId)?.record
          .role === "user"
      )
        rows.add(row);
    }
  }

  private newSendIndex(session: ChatSessionState) {
    // A second view has its own skeleton. Only a change to the session's
    // own index can retire an accepted echo before that view draws it.
    const before = this.previousSession;
    return (
      before !== null &&
      session.transcriptBaselineEpoch === session.connectionEpoch &&
      completeSendIndex(session.transcriptWindow) &&
      (session.lastSendSnapshotRevision !== before.lastSendSnapshotRevision ||
        session.transcriptWindow.skeleton !==
          before.transcriptWindow.skeleton ||
        session.transcriptWindow.skeletonComplete !==
          before.transcriptWindow.skeletonComplete)
    );
  }

  private retainDirectSends(session: ChatSessionState) {
    const held =
      session === this.next
        ? this.next.drainingUserMessages
        : this.previous.drainingUserMessages;
    const rows = new Set(held);
    // The snapshot can confirm the send before publishing its body. Keep
    // the optimistic row for display only, in either window, until then.
    this.collectAcceptedSends(session, rows);
    const complete = this.newSendIndex(session);
    for (const row of rows) {
      if (
        !this.next.transcriptWindow.turns ||
        (complete && !stillHandingOff(session, row.messageId)) ||
        this.hasSavedRow(row.messageId) ||
        this.withdrawn(row.messageId) ||
        this.queued(row.messageId)
      )
        rows.delete(row);
    }
    if (
      rows.size !== (held?.length ?? 0) ||
      held?.some((row) => !rows.has(row))
    )
      Object.assign(this.patch, { drainingUserMessages: [...rows] });
  }

  private retainDrainingPrompts(
    held: ChatSessionState["drainingQueueItems"],
    session: ChatSessionState,
  ): void {
    if (
      this.queue === this.previous.queue &&
      DRAIN_INPUTS.every((key) => this.next[key] === this.previous[key])
    )
      return;
    const retained = new Map(
      (this.previous.drainingQueueItems ?? []).map((item) => [
        item.messageId,
        item,
      ]),
    );
    for (const item of this.previous.queue.items) {
      if (
        item.kind !== "prompt" ||
        this.cancelled(item) ||
        this.queued(item.messageId)
      )
        continue;
      if (
        isOptimisticQueuedItem(item) &&
        !this.sendActionExists(item.messageId)
      )
        continue;
      retained.set(item.messageId, item);
    }
    // A new subscription can miss the cancellation entirely. Once its
    // authoritative queue and tail are in, an old waiting row has no claim
    // unless the host still names it. A mere disconnect proves nothing.
    const freshBaseline =
      this.next.transcriptWindow.turns &&
      this.next.queueBaselineEpoch === this.next.connectionEpoch &&
      this.previous.queueBaselineEpoch !== this.next.queueBaselineEpoch;
    const drainingQueueItems = [...retained.values()].filter(
      (item) =>
        (!freshBaseline || stillHandingOff(session, item.messageId)) &&
        !this.queued(item.messageId) &&
        !this.hasSavedRow(item.messageId) &&
        !this.withdrawn(item.messageId) &&
        !this.cancelled(item),
    );
    const current = held ?? [];
    if (
      drainingQueueItems.length === current.length &&
      drainingQueueItems.every((item, index) => item === current[index])
    )
      return;
    Object.assign(this.patch, { drainingQueueItems });
  }

  private createPendingTurn(): PendingTurn | null {
    const local = this.pendingUsers.find(
      (message) =>
        !this.queued(message.messageId) &&
        !this.previous.pendingUserMessages.some(
          (old) => old.messageId === message.messageId,
        ),
    );
    if (local !== undefined)
      return {
        messageId: local.messageId,
        sentAt: local.timestamp,
        settings: local.settings,
      };
    for (const action of this.actions) {
      const turn = this.promotedTurn(action);
      if (turn !== null) return turn;
    }
    return this.pendingTurnFromQueue();
  }

  private promotedTurn(action: SendAction): PendingTurn | null {
    const { messageId, settings } = action;
    if (action.action !== "send" || messageId === null || settings === null)
      return null;
    const named = this.newlyNamedTurn(messageId);
    if (!named && !this.newlySaved(messageId)) return null;
    // The queue row can disappear before the host saves the steer.
    // Only a turn naming that steer proves it started its own response.
    const prompt = this.priorQueueItems().find(
      (item) => item.kind === "prompt" && item.messageId === messageId,
    );
    if (
      !named &&
      prompt?.kind === "prompt" &&
      !isOwnNextTurnPrompt(prompt, this.userId)
    )
      return null;
    return {
      messageId,
      sentAt:
        "createdAt" in action
          ? action.createdAt
          : (action.sentAt ?? action.acceptedAt),
      settings,
      ...(prompt === undefined ? {} : { timerOrigin: Date.now() }),
    };
  }

  private newlyNamedTurn(messageId: string): boolean {
    const turn = this.next.activeTurn;
    return (
      turn?.userMessageId === messageId &&
      (this.previous.activeTurn?.userMessageId !== messageId ||
        this.previous.activeTurn.turnId !== turn.turnId)
    );
  }

  private priorQueueItems() {
    return [
      ...this.previous.queue.items,
      ...(this.previous.drainingQueueItems ?? []),
    ];
  }

  private pendingTurnFromQueue(): PendingTurn | null {
    const item = this.priorQueueItems().find(
      (candidate) =>
        candidate.kind === "prompt" &&
        isOwnNextTurnPrompt(candidate, this.userId) &&
        (this.newlyNamedTurn(candidate.messageId) ||
          this.newlySaved(candidate.messageId)),
    );
    if (item?.kind !== "prompt") return null;
    return {
      messageId: item.messageId,
      sentAt: item.createdAt,
      timerOrigin: Date.now(),
      settings: item.settings,
    };
  }

  private reconcilePendingTurn(): void {
    let turn = this.next.pendingTurn ?? null;
    let evidence = this.next.pendingTurnEvidence ?? null;
    if (turn === null) {
      turn = this.createPendingTurn();
      if (turn !== null)
        evidence = {
          messageId: turn.messageId,
          turnSeen: false,
          savedRevision: null,
        };
    }
    if (turn !== null) {
      const seen = evidence?.messageId === turn.messageId ? evidence : null;
      if (this.pendingTurnEnded(turn, seen)) {
        turn = null;
        evidence = null;
      } else {
        evidence = this.observePendingTurn(turn, seen);
      }
    }
    if (turn !== this.next.pendingTurn)
      Object.assign(this.patch, { pendingTurn: turn });
    if (!sameEvidence(evidence, this.next.pendingTurnEvidence))
      Object.assign(this.patch, { pendingTurnEvidence: evidence });
    this.reconcileHeldStop(turn);
  }

  private reconcileHeldStop(turn: PendingTurn | null): void {
    const held = this.next.heldStop;
    if (!held || held.opening) return;
    const named = this.next.activeTurn?.userMessageId === held.messageId;
    if (
      this.withdrawn(held.messageId) ||
      (named && isTerminalTurn(this.next.activeTurn))
    ) {
      Object.assign(this.patch, { heldStop: null });
      return;
    }
    if (held.queueCancellation !== undefined) {
      const id = held.messageId;
      const savedRevision = held.savedRevision ?? null;
      if (
        this.settledUnseen(
          id,
          { messageId: id, turnSeen: false, savedRevision },
          named,
        ) ||
        this.cancelledBeforeSnapshot(held)
      ) {
        Object.assign(this.patch, { heldStop: null });
      } else if (savedRevision === null && this.hasSavedRow(id)) {
        Object.assign(this.patch, {
          heldStop: { ...held, savedRevision: this.revision },
        });
      }
      return;
    }
    if (turn?.messageId !== held.messageId && !this.queued(held.messageId)) {
      Object.assign(this.patch, { heldStop: null });
    }
  }

  private cancelledBeforeSnapshot(
    held: NonNullable<ChatSessionState["heldStop"]>,
  ): boolean {
    const id = held.messageId;
    const attempt = held.queueCancellation;
    // Only a newer connection's complete baseline can settle a cancellation
    // whose ACK was lost. Prunable action history and a same-epoch snapshot
    // are not evidence that an in-flight Stop obligation has ended.
    return (
      attempt !== undefined &&
      this.hostFrame &&
      this.next.lastSendSnapshotRevision === this.revision &&
      this.next.transcriptBaselineEpoch === this.next.connectionEpoch &&
      attempt.connectionEpoch < this.next.connectionEpoch &&
      this.next.sendWouldQueue === false &&
      this.next.activeTurn?.userMessageId !== id &&
      !this.queued(id) &&
      !this.hasSavedRow(id) &&
      !this.actions.some(
        (action) =>
          action.action === "send" &&
          action.messageId === id &&
          action.connectionEpoch >= this.next.connectionEpoch,
      ) &&
      !Object.values(this.next.hashOnlyRecoveries).some(
        (recovery) => recovery.messageId === id,
      )
    );
  }

  private pendingTurnEnded(
    turn: PendingTurn,
    seen: TurnEvidence | null,
  ): boolean {
    const id = turn.messageId;
    if (this.withdrawn(id)) return true;
    const named = this.next.activeTurn?.userMessageId === id;
    if (named && isTerminalTurn(this.next.activeTurn)) return true;
    if (this.queued(id) && !named && !this.hasSavedRow(id)) return true;
    if (this.hostFrame && seen?.turnSeen === true && !named) return true;
    if (this.settledUnseen(id, seen, named)) return true;
    if (this.hasSavedRow(id) || this.sendActionExists(id)) return false;
    if (this.pendingUsers.some((message) => message.messageId === id))
      return false;
    return !Object.values(this.next.hashOnlyRecoveries).some(
      (recovery) => recovery.messageId === id,
    );
  }

  private settledUnseen(
    id: string,
    seen: TurnEvidence | null,
    named: boolean,
  ): boolean {
    if (!this.hostFrame || !this.hasSavedRow(id) || named || this.queued(id))
      return false;
    const snapshot = this.next.lastSendSnapshotRevision === this.revision;
    const savedPreviously =
      seen?.savedRevision !== undefined &&
      seen.savedRevision !== null &&
      this.revision > seen.savedRevision;
    if (!snapshot && !savedPreviously) return false;
    if (this.next.sendWouldQueue !== undefined) return true;
    if (this.next.activeTurn !== null) return false;
    if (this.next.turnInProgress !== undefined)
      return !this.next.turnInProgress;
    return !hostTurnInProgress(this.next);
  }

  private observePendingTurn(
    turn: PendingTurn,
    seen: TurnEvidence | null,
  ): TurnEvidence {
    return {
      messageId: turn.messageId,
      turnSeen:
        (seen?.turnSeen ?? false) ||
        this.next.activeTurn?.userMessageId === turn.messageId,
      savedRevision: this.hasSavedRow(turn.messageId)
        ? (seen?.savedRevision ?? this.revision)
        : null,
    };
  }
}

// Both views use the session's baseline, even when one's manifest or
// saved row is still in flight. Only that view can retire its own carry.
function stillHandingOff(session: ChatSessionState, id: string): boolean {
  if (
    session.activeTurn?.userMessageId === id ||
    session.transcriptWindow.turnLayout?.messageOwners.has(id)
  )
    return true;
  return namesSentMessage(session.transcriptWindow, id);
}

function isTerminalTurn(turn: ChatActiveTurn | null): boolean {
  if (turn === null) return false;
  return (
    turn.status === "completed" ||
    turn.status === "stopped" ||
    turn.status === "interrupted" ||
    turn.status === "errored"
  );
}

function sameEvidence(
  a: TurnEvidence | null,
  b: TurnEvidence | null | undefined,
): boolean {
  return (
    a?.messageId === b?.messageId &&
    a?.turnSeen === b?.turnSeen &&
    a?.savedRevision === b?.savedRevision
  );
}

function hostTurnInProgress(state: ChatSessionState): boolean {
  return (
    resolvedHostTurnStatus(state, composerTurnStatus(state.runStatus)) !== null
  );
}
