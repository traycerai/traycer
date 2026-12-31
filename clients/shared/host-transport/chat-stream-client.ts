import type { SubscribeWriteObserver } from "@traycer/protocol/host-transport/remote/stream-codec";
import {
  ChatRecordTransfer,
  type RecordStreamFrame,
  type WireRecordStreamFrame,
} from "./chat-record-transfer";
import {
  resolveTurnFrame,
  resolveTurnSnapshot,
  type RecordRef,
  type TurnManifest,
  type ReadTurnFrame,
  type ReleaseTurnFrame,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import { expandCompactIndexSuffix } from "@traycer/protocol/persistence/chat-transcript/compact-index-suffix";
import {
  chatSubscribeFullSnapshotSchemaVersion,
  chatSubscribeServerFrameSchema,
  chatSubscribeSnapshotServerFrameShallowSchema,
  chatSubscribeSnapshotServerFrameShallowSchemaV16,
  openChatSubscribeWindowedServerFrameSchema,
  openChatSubscribeWindowedServerFrameSchemaV183,
  type ChatSendStatus,
  type ChatSubscribeClientFrame,
  type ChatSubscribeServerFrame,
  type OpenChatSubscribeWindowedServerFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { chatSubscribeSupportsHeldRecords } from "@traycer/protocol/host/agent/gui/chat-subscribe-held-records";
import {
  CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR,
  CHAT_SUBSCRIBE_HISTORY_FACT_MINOR,
  CHAT_SUBSCRIBE_OPENING_TRANSCRIPT_MINOR,
  CHAT_SUBSCRIBE_RECORDS_MINOR,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  chatSubscribeSupportsAccessPublication,
  type ChatSubscribeAccessPublicationChangedServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import {
  CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
  type ChatOpenExpectation,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatSkeletonResume } from "@traycer/protocol/persistence/chat-transcript/skeleton-resume";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  awaitHostHandoff,
  guardHostDispatch,
  hostWithdrawal,
  withHostWithdrawal,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  CHAT_SUBSCRIBE_QUEUED_WORKTREE_INTENT_MINOR,
  CHAT_SUBSCRIBE_REQUEST_MINOR,
  CHAT_SUBSCRIBE_REMOTE_SHELLS_MINOR,
  CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR,
  CHAT_SUBSCRIBE_STEER_RESTART_CONFIRM_MINOR,
  normalizeV16BrowserPayloadsInFrame,
  normalizeV16InterviewFieldsInFrame,
  projectChatClientFrameForVersion,
  chatLineCarriesUltracode,
  chatSubscribeSteerWithOtherSettingsEndsTurn,
  supportsAutoPermissionMode,
  supportsInterviewSettlementActions,
  type ProjectedChatSubscribeClientFrame,
  chatSubscribeSupportsSendCheck,
  chatSubscribeSupportsSecretSaved,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type {
  IStreamSession,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IStreamClient, StreamParamsProvider } from "./i-stream-client";

// All other kinds keep their existing control handlers and parser.
const recordKinds: ReadonlySet<string> = new Set<
  RecordStreamFrame["kind"] | "part" | "skeletonChunk"
>([
  "part",
  "snapshot",
  "openingTranscript",
  "range",
  "turn",
  "record",
  "skeletonChunk",
]);

/**
 * Typed handlers for a `chat.subscribe@1.1` session. The GUI chat store binds
 * these directly into Zustand so raw stream envelopes do not leak into React.
 */
export interface ChatStreamCallbacks {
  /** Called for each wire subscribe, including retries without a status change. */
  readonly onSubscribeAttempt?: () => void;
  readonly onRecordFrame?: (frame: RecordStreamFrame) => void;
  readonly onRecordTransferBytes?: (bytes: number) => void;
  /** Local observation only. The store decides which snapshot was accepted. */
  readonly onOpenStream?: ((stream: IStreamSession) => void) | undefined;
  readonly onSnapshot: (
    frame: Extract<ChatSubscribeServerFrame, { readonly kind: "snapshot" }>,
  ) => void;
  readonly onActionAck: (
    frame: Extract<
      ChatSubscribeServerFrame | OpenChatSubscribeWindowedServerFrame,
      { readonly kind: "actionAck" }
    >,
  ) => void;
  readonly onMessageAccepted: (
    frame: Extract<
      OpenChatSubscribeWindowedServerFrame,
      { readonly kind: "messageAccepted" }
    >,
  ) => void;
  readonly onMessageDeliveryChanged: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "messageDeliveryChanged" }
    >,
  ) => void;
  readonly onQueueChanged: (
    frame: Extract<
      OpenChatSubscribeWindowedServerFrame,
      { readonly kind: "queueChanged" }
    >,
  ) => void;
  readonly onTurnStateChanged: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "turnStateChanged" }
    >,
  ) => void;
  readonly onWaitingTriggerStatus?: (
    frame: Extract<
      OpenChatSubscribeWindowedServerFrame,
      { kind: "waitingTriggerStatus" }
    >,
  ) => void;
  readonly onBlockDelta: (
    frame: Extract<
      OpenChatSubscribeWindowedServerFrame,
      { readonly kind: "blockDelta" }
    >,
  ) => void;
  readonly onApprovalRequested: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "approvalRequested" }
    >,
  ) => void;
  readonly onApprovalResolved: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "approvalResolved" }
    >,
  ) => void;
  readonly onFileEditApprovalRequested: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "fileEditApprovalRequested" }
    >,
  ) => void;
  readonly onFileEditApprovalResolved: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "fileEditApprovalResolved" }
    >,
  ) => void;
  readonly onInterviewRequested: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "interviewRequested" }
    >,
  ) => void;
  readonly onInterviewAnswered: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "interviewAnswered" }
    >,
  ) => void;
  readonly onInterviewErrored: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "interviewErrored" }
    >,
  ) => void;
  /** A request an agent raised opened, changed, or reached the agent. */
  readonly onRequestFrame: (
    frame: Extract<
      ChatSubscribeServerFrame | OpenChatSubscribeWindowedServerFrame,
      { readonly kind: "requestOpened" | "requestChanged" | "requestClosed" }
    >,
  ) => void;
  readonly onEventAppended: (
    frame: Extract<
      OpenChatSubscribeWindowedServerFrame,
      { readonly kind: "eventAppended" }
    >,
  ) => void;
  readonly onRestoreStarted: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "restoreStarted" }
    >,
  ) => void;
  readonly onRestoreProgress: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "restoreProgress" }
    >,
  ) => void;
  readonly onRestoreCompleted: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "restoreCompleted" }
    >,
  ) => void;
  readonly onErrorNotice: (
    frame: Extract<ChatSubscribeServerFrame, { readonly kind: "errorNotice" }>,
  ) => void;
  readonly onWorktreeStateChanged: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "worktreeStateChanged" }
    >,
  ) => void;
  readonly onManagedCommandsChanged: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "managedCommandsChanged" }
    >,
  ) => void;
  /**
   * The agent's port forwards changed (`chat.subscribe@1.14`): the whole set.
   * A host below that line never sends it, so against an older host this is
   * simply never called and the snapshot's `portForwards` stays `[]`.
   */
  readonly onPortForwardsChanged: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "portForwardsChanged" }
    >,
  ) => void;
  readonly onHeldUpdatesChanged: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "heldUpdatesChanged" }
    >,
  ) => void;
  /**
   * The active turn's thinking-token estimate moved (`chat.subscribe@1.20`),
   * coalesced host-side to at most one a second. Turn-scoped: apply it only
   * while `turnId` is the active turn. A host below `1.20` never sends it, so
   * against an older host this is simply never called.
   */
  readonly onThinkingTokens: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "thinkingTokens" }
    >,
  ) => void;
  /**
   * The chat's own host restates its answer to a person's write
   * (`chat.subscribe@1.52`): the committed kind and the refusal, `null` for a
   * write it takes. Sent only when it changed; a host below `1.52` never sends
   * it, and its snapshot carries neither key.
   */
  readonly onPersonWriteChanged: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "personWriteChanged" }
    >,
  ) => void;
  readonly onAccessPublicationChanged: (
    frame: ChatSubscribeAccessPublicationChangedServerFrame,
  ) => void;
  /**
   * The chat's revisioned history fact moved (`chat.subscribe@1.64`). A host
   * below `1.64` never sends it, and its snapshot omits `history`.
   */
  readonly onChatHistoryChanged: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "chatHistoryChanged" }
    >,
  ) => void;
  /**
   * A Codex chat's goal changed (`chat.subscribe@1.67`); `codexGoal` is `null`
   * once it is cleared. A host below `1.67` never sends it.
   */
  readonly onCodexGoalChanged: (
    frame: Extract<
      ChatSubscribeServerFrame,
      { readonly kind: "codexGoalChanged" }
    >,
  ) => void;
  /**
   * `retryCause` is the host's reason for a retryable close, on the
   * `reconnecting` transition it causes, and `null` otherwise (see
   * `StatusChangeHandler`).
   */
  readonly onConnectionStatus: (
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    retryCause: FatalErrorDetails | null,
    continuity: StreamContinuity,
  ) => void;
  readonly onPoolStreamHandshake?: (
    handshake: ReadonlyMap<string, SchemaVersion>,
  ) => void;
  readonly requiredPoolStreamHandshake?: ReadonlyMap<string, SchemaVersion>;
  readonly refusedPoolStreamHandshake?: ReadonlyMap<string, SchemaVersion>;

  // ─── The windowed line (`chat.subscribe@1.8`) ─────────────────────────────
  //
  // REQUIRED, not optional, and that is the point. These fire only on a
  // negotiated windowed line - so while `chatSubscribeV18` sat unregistered, a
  // consumer that omitted them would have compiled fine and then, the day the
  // line went live (it now is), silently dropped every hydration response and
  // rendered a chat that never fills in. A required member turns that into a
  // compile error at the one moment it is still cheap to fix.

  /**
   * The BOUNDED snapshot. A different shape from `onSnapshot`'s, not a variant
   * of it: it has no `chat.messages`/`chat.events` at all, and it carries the
   * `transcriptEpoch` / `rowCount` / `tail` / `derived` the legacy one does
   * not. Kept as its own callback so the legacy consumer's type stays exact
   * rather than becoming a union both sides have to narrow.
   */
  readonly onWindowedSnapshot: (
    frame: Extract<
      OpenChatSubscribeWindowedServerFrame,
      { readonly kind: "snapshot" }
    >,
  ) => void;
  readonly onSendStatus?: (frame: ChatSendStatus) => void;
  readonly onSkeletonChunk: (
    frame: Extract<
      OpenChatSubscribeWindowedServerFrame,
      { readonly kind: "skeletonChunk" }
    >,
  ) => void;
  readonly onIndexChanged: (
    frame: Extract<
      OpenChatSubscribeWindowedServerFrame,
      { readonly kind: "indexChanged" }
    >,
  ) => void;
  readonly onRange: (
    frame: Extract<
      OpenChatSubscribeWindowedServerFrame,
      { readonly kind: "range" }
    >,
  ) => void;
  readonly onAccumulatedChanges: (
    frame: Extract<
      OpenChatSubscribeWindowedServerFrame,
      { readonly kind: "accumulatedChanges" }
    >,
  ) => void;

  // ─── Skeleton resume (`chat.subscribe@1.19`) ──────────────────────────────

  /**
   * The skeleton this chat already holds, described for the host, or `null`
   * to claim nothing. Read immediately before EVERY wire subscribe - the first
   * one and each reconnect - and only when the subscribe is about to declare a
   * line that carries the claim, so a reconnect always describes what the
   * chat holds by then.
   *
   * A read, not an event: it must be synchronous and must not open anything.
   * Remembering what it offered is allowed, because the answer - the first
   * `skeletonChunk` of that connection - is where the offer is spent.
   */
  readonly readSkeletonResume: () => ChatSkeletonResume | null;

  /**
   * The Focused index this chat's transcript is to be counted in, or `null` for
   * the full one. Read with {@link readSkeletonResume}, under the same rules,
   * on a line that carries the ask. OPTIONAL: absent asks for the full index.
   */
  readonly readFocusedIndex?: () => ChatFocusedIndexAsk | null;

  /**
   * The chat before its first snapshot (`chat.subscribe@1.75`). OPTIONAL and
   * one member: a reader that cannot draw it does not ask for it.
   */
  readonly openingTranscript?: ChatOpeningTranscriptReader;
}

export type ChatOpeningTranscriptFrame = Extract<
  OpenChatSubscribeWindowedServerFrame,
  { readonly kind: "openingTranscript" }
>;

export type ChatOpeningTranscriptStateFrame = Extract<
  OpenChatSubscribeWindowedServerFrame,
  { readonly kind: "openingTranscriptState" }
>;

export interface ChatOpeningTranscriptReader {
  /**
   * Whether the chat has nothing of its transcript on screen. Read with
   * {@link ChatStreamCallbacks.readSkeletonResume}, under the same rules, on a
   * line that carries the ask.
   */
  readonly wanted: () => boolean;
  /**
   * The chat a host sent ahead of the first snapshot, to be drawn and not
   * acted on. Its index follows in {@link ChatStreamCallbacks.onSkeletonChunk},
   * and rows asked for meanwhile in {@link ChatStreamCallbacks.onRange}.
   */
  readonly onFrame: (frame: ChatOpeningTranscriptFrame) => void;
  /**
   * What the host may still show of that frame. `frozen`: what is on screen
   * stays, and nothing more of it is drawn. `ended`: none of it is.
   */
  readonly onState: (frame: ChatOpeningTranscriptStateFrame) => void;
}

/** Which rule's Focused index a chat is opened in. */
export interface ChatFocusedIndexAsk {
  readonly ruleVersion: number;
}

/**
 * The `chat.subscribe` minor that introduced browser context attachments and
 * annotations on user messages. Anything below it cannot author them.
 */
const CHAT_SUBSCRIBE_BROWSER_PAYLOAD_MINOR = 7;

/**
 * The `chat.subscribe` minor that carries the skeleton-resume claim on its
 * open request. A literal, not the registry's `latestMinor`: a floor written
 * as the ceiling slides up with the next minor and stops offering the claim to
 * every host still on this one.
 */
const CHAT_SUBSCRIBE_SKELETON_RESUME_MINOR = 19;

/**
 * `null` is a transport that cannot report the version (the worker proxy),
 * which by that parameter's contract means the newest line - so the claim goes.
 */
function carriesSkeletonResume(version: SchemaVersion | null): boolean {
  return (
    version === null ||
    (version.major === 1 &&
      version.minor >= CHAT_SUBSCRIBE_SKELETON_RESUME_MINOR)
  );
}

/** What an open says of the Focused index: nothing, unless it asks for one. */
function focusedIndexAsk(
  version: SchemaVersion | null,
  callbacks: ChatStreamCallbacks,
): { readonly focused?: ChatFocusedIndexAsk } {
  if (
    version !== null &&
    (version.major !== 1 || version.minor < CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR)
  ) {
    return {};
  }
  const focused = callbacks.readFocusedIndex?.() ?? null;
  return focused === null ? {} : { focused };
}

/** What an open says of the chat before its first snapshot: nothing, unless it wants it. */
function openingTranscriptAsk(
  version: SchemaVersion | null,
  callbacks: ChatStreamCallbacks,
): { readonly openingTranscript?: true } {
  if (
    version !== null &&
    (version.major !== 1 ||
      version.minor < CHAT_SUBSCRIBE_OPENING_TRANSCRIPT_MINOR)
  ) {
    return {};
  }
  return callbacks.openingTranscript?.wanted() === true
    ? { openingTranscript: true }
    : {};
}

/**
 * Opens the chat stream. An open whose expectation no 1.49 peer has accepted
 * yet pins the minor that carries it: a peer below would drop it unread, so
 * the open is refused before the subscribe is sent, and the session closes
 * with the pinned-version fatal error. A new session for an already accepted
 * open can negotiate below 1.49 and send its subscribe without the expectation.
 * Acceptance does not change the version floor of the current session.
 */
function openChatSubscribeSession(
  client: IStreamClient<HostStreamRpcRegistry>,
  pinned: boolean,
  paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, "chat.subscribe">,
): IStreamSession {
  if (!pinned) {
    return client.subscribeWithParamsProvider("chat.subscribe", paramsProvider);
  }
  if (client.subscribeWithParamsProviderAtVersion === undefined) {
    throw new Error("This stream transport cannot pin a schema version");
  }
  return client.subscribeWithParamsProviderAtVersion(
    "chat.subscribe",
    { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR },
    paramsProvider,
  );
}

/** What an open by address states about the chat, with the state of its check. */
export interface ChatStreamOpenExpectation {
  /**
   * What this open expects the chat to be, or null for an open that expects
   * nothing. Held in memory only: it carries an account identifier.
   */
  readonly expected: ChatOpenExpectation | null;
  /**
   * Whether a 1.49 peer has already accepted an open stating `expected`.
   * Until it has, the open is pinned at 1.49.
   */
  readonly expectationChecked: boolean;
  /** Called once, when a pinned open's first frame shows the peer accepted it. */
  readonly onExpectationChecked: () => void;
}

/**
 * An ordinary open supplies none of the expectation members, and is the same
 * open as one that supplies `expected: null`. The members come all together or
 * not at all.
 */
export type ChatStreamClientOptions = {
  readonly onSubscribeWritten?: SubscribeWriteObserver | undefined;
  readonly wsStreamClient: IStreamClient<HostStreamRpcRegistry>;
  readonly epicId: string;
  readonly chatId: string;
  readonly callbacks: ChatStreamCallbacks;
} & (
  | ChatStreamOpenExpectation
  | {
      readonly expected?: never;
      readonly expectationChecked?: never;
      readonly onExpectationChecked?: never;
    }
);

/** An open's expectation as the stream acts on it. */
interface ActiveOpenExpectation {
  readonly expected: ChatOpenExpectation | null;
  /** Whether the open is pinned at the minor that carries `expected`. */
  readonly pinned: boolean;
  readonly onChecked: () => void;
}

const NO_OPEN_EXPECTATION: ActiveOpenExpectation = {
  expected: null,
  pinned: false,
  onChecked: () => undefined,
};

/**
 * The one place an absent expectation and a null one become the same: neither
 * pins, both state `expected: null` on a line that carries the field, and
 * neither ever reports a check.
 */
function activeOpenExpectation(
  options: ChatStreamClientOptions,
): ActiveOpenExpectation {
  if (options.expected === undefined || options.expected === null) {
    return NO_OPEN_EXPECTATION;
  }
  return {
    expected: options.expected,
    pinned: !options.expectationChecked,
    onChecked: options.onExpectationChecked,
  };
}

/** The candidate stopped being usable before anything was sent. */
export class PoolChatHandshakeChanged extends Error {}

/**
 * Typed wrapper over `WsStreamClient` for a single host-owned GUI chat.
 *
 * Chat frames are text-only, so outbound action methods always send a null
 * binary payload. Every action is still modeled as the protocol's concrete
 * client-frame type so callers cannot accidentally send a partial frame.
 */
export class ChatStreamClient {
  private readonly session: IStreamSession;
  private readonly callbacks: ChatStreamCallbacks;
  private readonly epicId: string;
  private readonly chatId: string;
  private closed: boolean;
  private transfer: ChatRecordTransfer | null = null;
  private rejectedTransfer = false;
  // Only the manifests actually received on this subscription count. A
  // record may be dropped and releaseTurn can cross a queued publication.
  private receivedSnapshot = false;
  private readonly runningOrders = new Map<string, readonly RecordRef[]>();

  constructor(options: ChatStreamClientOptions) {
    const { requiredPoolStreamHandshake, refusedPoolStreamHandshake } =
      options.callbacks;
    if (
      requiredPoolStreamHandshake !== undefined ||
      refusedPoolStreamHandshake !== undefined
    ) {
      const ready = options.wsStreamClient.getReadyPoolStreamHandshake?.();
      // This read and the immediate subscribe use the same client. No
      // generation can interleave between them.
      if (
        (requiredPoolStreamHandshake !== undefined &&
          ready !== requiredPoolStreamHandshake) ||
        (refusedPoolStreamHandshake !== undefined &&
          ready === refusedPoolStreamHandshake)
      ) {
        throw new PoolChatHandshakeChanged();
      }
    }
    this.callbacks = options.callbacks;
    this.epicId = options.epicId;
    this.chatId = options.chatId;
    this.closed = false;
    // Re-read on every wire subscribe, so a reconnect describes the skeleton
    // the chat holds THEN rather than the empty one it opened with. Against a
    // line below the claim nothing is read at all: the older line's open
    // request would strip the claim anyway, and reading would record an offer
    // no host will ever answer.
    const expectation = activeOpenExpectation(options);
    const paramsProvider = (onWireVersion: SchemaVersion | null) => {
      this.resetRecordStream();
      this.rejectedTransfer = false;
      this.callbacks.onSubscribeAttempt?.();
      return {
        epicId: options.epicId,
        chatId: options.chatId,
        resume: carriesSkeletonResume(onWireVersion)
          ? this.callbacks.readSkeletonResume()
          : null,
        ...focusedIndexAsk(onWireVersion, this.callbacks),
        ...openingTranscriptAsk(onWireVersion, this.callbacks),
        expected: expectation.expected,
      };
    };
    if (options.onSubscribeWritten)
      paramsProvider.onSubscribeWritten = options.onSubscribeWritten;
    const { pinned } = expectation;
    this.session = openChatSubscribeSession(
      options.wsStreamClient,
      pinned,
      paramsProvider,
    );
    options.callbacks.onOpenStream?.(this.session);
    // The serving peer checks the expectation before it sends anything, so a
    // pinned session's first frame is the acceptance.
    let acceptanceReported = !pinned;
    this.session.onServerFrame((envelope, binaryPayload) => {
      if (!acceptanceReported) {
        acceptanceReported = true;
        expectation.onChecked();
      }
      this.handleServerFrame(envelope, binaryPayload);
    });
    let awaitingRecoveryOpen = requiredPoolStreamHandshake !== undefined;
    this.session.onStatusChange((status, reason, retryCause, continuity) => {
      const handshake = this.session.getPoolStreamHandshake?.();
      if (handshake !== null && handshake !== undefined) {
        this.callbacks.onPoolStreamHandshake?.(handshake);
      }
      if (status === "open") awaitingRecoveryOpen = false;
      if (
        status === "closed" ||
        (status === "reconnecting" && continuity !== "held")
      )
        this.resetRecordStream();
      this.callbacks.onConnectionStatus(status, reason, retryCause, continuity);
      // An unproved recovery must not replay on another generation. The
      // canvas will select and fence the next attempt when its carrier opens.
      if (awaitingRecoveryOpen && status === "reconnecting") {
        this.close();
      }
    });
  }

  sendCheckProtocolSupported(): boolean {
    return (
      !this.closed &&
      chatSubscribeSupportsSendCheck(this.session.getNegotiatedSchemaVersion())
    );
  }

  /**
   * Send an action, ENCODED for the line this session negotiated.
   *
   * Callers build the live frame and nothing else; the downgrade is applied
   * here, once, from the session's own negotiated version. Sending the live
   * frame verbatim and letting an older host's zod strip the fields it does
   * not know is not a downgrade mechanism - it is unknown-field parsing
   * standing in for negotiation, and it fails silently the first time a new
   * field is not merely ignorable. See `projectChatClientFrameForVersion` for
   * exactly what a pre-`1.7` peer receives.
   */
  sendAction(frame: ChatSubscribeClientFrame): void {
    const withdrawal = hostWithdrawal(frame);
    if (withdrawal !== undefined) awaitHostHandoff(withdrawal);
    if (this.closed || !hostDispatchIsCurrent(frame)) return;
    let projected: ProjectedChatSubscribeClientFrame;
    try {
      projected = projectChatClientFrameForVersion(
        frame,
        this.session.getNegotiatedSchemaVersion(),
      );
    } catch {
      return;
    }
    this.session.sendClientFrame(
      projected === frame
        ? projected
        : withHostWithdrawal(
            guardHostDispatch(projected, () => hostDispatchIsCurrent(frame)),
            withdrawal,
          ),
      null,
    );
  }

  /**
   * Whether the negotiated `chat.subscribe` protocol version understands the
   * `after_safe_point` explicit-steer delivery policy (minor >= 5, added with
   * same-turn steering). A new renderer paired with a released <=1.4 host must
   * degrade `Mod-Enter` to a plain queued send: that host predates steering and
   * would inject the message under whatever ordering/settings it does
   * understand. Read lazily from the handshake, mirroring
   * `TerminalStreamClient`'s per-frame version read.
   */
  sameTurnSteeringProtocolSupported(): boolean {
    // THIS session's negotiated version, not the client-wide one. Every open
    // chat tab is its own `chat.subscribe` session, and the client-wide
    // accessor reports whichever of them reconciliation reached first - so a
    // tab talking to a <=1.4 host could be told steering is supported because a
    // sibling tab negotiated 1.5. That gates a SEND, not a parse: the message
    // would be injected into a host that predates the ordering policy, which is
    // the exact failure this guard exists to prevent.
    const version = this.session.getNegotiatedSchemaVersion();
    return version !== null && version.major === 1 && version.minor >= 5;
  }

  /** Whether this session lets the host decide queued-steer restart consent. */
  queuedSteerRestartConfirmationSupported(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      version.major === 1 &&
      version.minor >= CHAT_SUBSCRIBE_STEER_RESTART_CONFIRM_MINOR
    );
  }

  /**
   * Whether this session's host ends the running turn for a person's steer
   * with other settings, instead of running it after the turn.
   */
  steerWithOtherSettingsEndsTurn(): boolean {
    return chatSubscribeSteerWithOtherSettingsEndsTurn(
      this.session.getNegotiatedSchemaVersion(),
    );
  }

  /** Whether THIS session's line can say a message was spoken on a call. */
  spokenSendProtocolSupported(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      version.major === 1 &&
      version.minor >= CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR
    );
  }

  /**
   * Whether THIS session's line can carry a queued message's own workspace
   * choice on `queueEdit`. Below it the projection refuses a real choice and
   * this client drops the frame, so a caller must not build one.
   */
  queuedWorktreeIntentProtocolSupported(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      version.major === 1 &&
      version.minor >= CHAT_SUBSCRIBE_QUEUED_WORKTREE_INTENT_MINOR
    );
  }

  /**
   * Whether THIS session's line carries requests an agent raised: the
   * `pendingRequests` snapshot field, the request frames, `requestAnswer` and
   * `attention`. Below it the client sends neither.
   */
  requestsProtocolSupported(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      version.major === 1 &&
      version.minor >= CHAT_SUBSCRIBE_REQUEST_MINOR
    );
  }

  /** Whether THIS session's line carries `requestSecretSaved`. */
  secretSavedProtocolSupported(): boolean {
    return chatSubscribeSupportsSecretSaved(
      this.session.getNegotiatedSchemaVersion(),
    );
  }

  deferredTriggerProtocolSupported(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      version.major === 1 &&
      version.minor >= CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR
    );
  }

  /**
   * The negotiated minor when THIS session's line carries held records
   * (`chat.subscribe@1.60`), or `null` below it. A caller keeps the records it
   * may declare apart per line, because a later line can serve a record in a
   * shape an earlier one did not.
   */
  heldRecordsLine(): number | null {
    const version = this.session.getNegotiatedSchemaVersion();
    return version !== null && chatSubscribeSupportsHeldRecords(version)
      ? version.minor
      : null;
  }

  /**
   * Whether THIS session's negotiated line states `chatRole`, `accessVerdict`
   * and `publication` (`chat.subscribe@1.63`), or `null` while the handshake has
   * not yet reported a negotiated version.
   */
  accessPublicationProtocolSupported(): boolean | null {
    const version = this.session.getNegotiatedSchemaVersion();
    if (version === null) return null;
    return chatSubscribeSupportsAccessPublication(version);
  }

  /** Whether THIS session's host can materialize hash-only draft images at send. */
  draftBlobBridgeSupported(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return version !== null && version.major === 1 && version.minor >= 12;
  }

  /**
   * Whether THIS session's negotiated line can CARRY `permissionMode: "auto"`
   * on a client frame.
   *
   * The same question {@link projectChatClientFrameForVersion} asks one layer
   * down, asked EARLY so a surface can decline to offer the mode instead of
   * throwing at the projection cliff once the user has already chosen it. Both
   * read `supportsAutoPermissionMode`, so the offer and the send can never
   * disagree about a line.
   *
   * **This is the only honest source for that fact, and the obvious substitute
   * is silently wrong.** `chat.subscribe` is a STREAM method, and the
   * negotiated-manifest registry behind `useHostMethodSchemaVersion` is fed
   * from exactly one place - the UNARY connection's `openAck`, whose manifest
   * the host derives from the unary registry alone. So
   * `getNegotiatedHostMethodVersion(hostId, "chat.subscribe")` is `null` for
   * every host that has ever connected, and a gate built on it would read
   * "cannot carry auto" everywhere, including on hosts that carry it fine.
   *
   * It is also per-SESSION and not per-host, for the reason
   * {@link sameTurnSteeringProtocolSupported} gives: every open chat tab
   * negotiates its own line, so there is no host-wide answer to read even in
   * principle.
   */
  autoPermissionModeProtocolSupported(): boolean {
    return supportsAutoPermissionMode(
      this.session.getNegotiatedSchemaVersion(),
    );
  }

  ultracodeProtocolSupported(): boolean {
    return chatLineCarriesUltracode(this.session.getNegotiatedSchemaVersion());
  }

  /**
   * Whether THIS session's negotiated line publishes why its queue is paused
   * (`queue.pausedReason`, `chat.subscribe@1.18`).
   *
   * Asked of the session for the reason {@link autoPermissionModeProtocolSupported}
   * gives: `chat.subscribe` is a stream method, so the unary manifest cannot
   * answer it. A host on an older line still writes the transcript's
   * queue-pause notice and sends no reason, so the notice is the only place
   * that line's user learns why the queue stopped - which is what the answer
   * decides.
   */
  queuePauseReasonProtocolSupported(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return version !== null && version.major === 1 && version.minor >= 18;
  }

  /**
   * Whether THIS session's negotiated line sends only open managed commands
   * (`chat.subscribe@1.51`), omitting ended shells except at most one latest
   * failed shell for the Background pill pulse.
   */
  managedCommandsOpenOnlyProtocolSupported(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      version.major === 1 &&
      version.minor >= CHAT_SUBSCRIBE_REMOTE_SHELLS_MINOR
    );
  }

  /**
   * Whether THIS session's negotiated line carries revisioned live history
   * facts, `chatHistoryChanged`, and `retryHistoryBackfill`
   * (`chat.subscribe@1.64`).
   */
  historyFactProtocolSupported(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      version.major === 1 &&
      version.minor >= CHAT_SUBSCRIBE_HISTORY_FACT_MINOR
    );
  }

  /**
   * Whether THIS session's negotiated line lets a subscribe ask for the Focused
   * index ({@link CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR}).
   */
  focusedIndexProtocolSupported(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      version.major === 1 &&
      version.minor >= CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR
    );
  }

  private usesRecords(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version?.major === 1 && version.minor >= CHAT_SUBSCRIBE_RECORDS_MINOR
    );
  }

  requestTurn(frame: ReadTurnFrame | ReleaseTurnFrame): boolean {
    if (this.closed || this.rejectedTransfer || !this.usesRecords())
      return false;
    if (frame.epicId !== this.epicId || frame.chatId !== this.chatId)
      return false;
    this.session.sendClientFrame(frame, null);
    return true;
  }

  /**
   * Ask for a span of bodies. No-op off the windowed line.
   *
   * A READ, so it deliberately does not go through `sendAction`: it carries no
   * `clientActionId`, is never acked, and must not be gated on ownership - a
   * viewer scrolling a chat they do not own still has to hydrate what they are
   * looking at.
   */
  requestTranscriptRange(request: ChatLoadRangeRequest): void {
    if (this.closed || this.rejectedTransfer || !this.isOnWindowedLine())
      return;
    if (this.usesRecords() && request.heldTurn) {
      request = { ...request };
      delete request.heldTurn;
    }
    this.session.sendClientFrame(
      {
        kind: "loadRange",
        hasBinaryPayload: false,
        epicId: this.epicId,
        chatId: this.chatId,
        request,
      },
      null,
    );
  }

  /**
   * Re-base from scratch: a fresh bounded snapshot and a fresh skeleton.
   *
   * The recovery path for the cases where the client's own index cannot be
   * trusted - an epoch it never saw the `indexChanged` for, a `reindexed`
   * change, a skeleton that finished short. Those are the states where a
   * `loadRange` is exactly the wrong move, because it would seat bodies
   * against a coordinate space the client has already left.
   */
  requestResnapshot(): void {
    if (this.closed || this.rejectedTransfer || !this.isOnWindowedLine())
      return;
    this.session.sendClientFrame(
      {
        kind: "resnapshot",
        hasBinaryPayload: false,
        epicId: this.epicId,
        chatId: this.chatId,
      },
      null,
    );
  }

  /**
   * Whether this chat session can send the settled-interview owner actions
   * introduced on `chat.subscribe@1.7`.
   */
  interviewSettlementActionsProtocolSupported(): boolean {
    return supportsInterviewSettlementActions(
      this.session.getNegotiatedSchemaVersion(),
    );
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.resetRecordStream();
    this.session.close();
  }

  /**
   * Whether THIS session negotiated the windowed transcript line.
   *
   * Unlike its siblings above this is not a field-level capability gate - it
   * selects which UNION the incoming envelope is parsed against, so it cannot
   * be "try both". The two lines share the `snapshot` kind and disagree about
   * its shape, so a legacy snapshot fails the windowed parse and a windowed
   * one fails the legacy parse. Guessing wrong silently drops every snapshot.
   *
   * `>= 8` mirrors the host's `chatSubscribeSupportsWindowedTranscript` rather
   * than pinning `1.8` exactly, so the two sides state one rule. Note it can
   * only ever be true AT `1.8` in this build - negotiation picks the highest
   * minor both peers know, and this client knows no higher - so a future `1.9`
   * with its own union must revisit the parse below, not just this predicate.
   *
   * The bound was `>= 7` while this line was drafted as `1.7`. `1.7` shipped as
   * the interview-settlement line instead - a FULL-snapshot line - so leaving
   * the bound where it was would route every live snapshot into the windowed
   * union, where it fails to parse and is dropped in silence. A renumber moves
   * this predicate, not only the contract.
   */
  private isOnWindowedLine(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return version !== null && version.major === 1 && version.minor >= 8;
  }

  /**
   * Dispatch one frame off the windowed line.
   *
   * The shared frames (`blockDelta`, `turnStateChanged`, the approval and
   * restore families, …) reach the SAME callbacks the legacy line uses,
   * because they are the same schemas - `chatSubscribeSharedServerFrameSchemas`
   * builds both unions' members. Only the five transcript frames are new, and
   * only the `snapshot` differs in shape between the lines.
   */
  private handleWindowedFrame(envelope: StreamFrameEnvelope): void {
    const parsed =
      openChatSubscribeWindowedServerFrameSchema.safeParse(envelope);
    if (!parsed.success) {
      // Every other parse failure in this file is announced, and this one is
      // the least self-evident of them: a dropped `snapshot` or `skeletonChunk`
      // leaves the transcript blank or stuck on placeholders with nothing on
      // screen or in the log to say a frame was refused - which reads as a
      // routing bug rather than as a schema mismatch.
      //
      // A FIXED label, like every sibling call. `envelope.kind` would name the
      // frame, but it is unvalidated wire data and this reporter's whole rule
      // is that nothing off the envelope reaches the log - the issue paths
      // identify the frame shape without taking that trade.
      warnDroppedFrame("windowed frame", parsed.error.issues);
      return;
    }
    const frame: OpenChatSubscribeWindowedServerFrame = parsed.data;
    switch (frame.kind) {
      case "snapshot": {
        if (frame.snapshot.compactIndexSuffix) {
          const { compactIndexSuffix, ...snapshot } = frame.snapshot;
          this.callbacks.onWindowedSnapshot({
            ...frame,
            snapshot: {
              ...snapshot,
              indexSuffix: expandCompactIndexSuffix(compactIndexSuffix),
            },
          });
        } else this.callbacks.onWindowedSnapshot(frame);
        return;
      }
      case "sendStatus": {
        if (this.sendCheckProtocolSupported())
          this.callbacks.onSendStatus?.(frame);
        return;
      }
      case "openingTranscript": {
        this.callbacks.openingTranscript?.onFrame(frame);
        return;
      }
      case "openingTranscriptState": {
        this.callbacks.openingTranscript?.onState(frame);
        return;
      }
      case "skeletonChunk": {
        this.callbacks.onSkeletonChunk(frame);
        return;
      }
      case "indexChanged": {
        this.callbacks.onIndexChanged(frame);
        return;
      }
      case "range": {
        this.callbacks.onRange(frame);
        return;
      }
      case "accumulatedChanges": {
        this.callbacks.onAccumulatedChanges(frame);
        return;
      }
      case "actionAck": {
        this.callbacks.onActionAck(frame);
        return;
      }
      case "messageAccepted": {
        this.callbacks.onMessageAccepted(frame);
        return;
      }
      case "messageDeliveryChanged": {
        this.callbacks.onMessageDeliveryChanged(frame);
        return;
      }
      case "queueChanged": {
        this.callbacks.onQueueChanged(frame);
        return;
      }
      case "turnStateChanged": {
        this.callbacks.onTurnStateChanged(frame);
        return;
      }
      case "waitingTriggerStatus": {
        if (this.deferredTriggerProtocolSupported())
          this.callbacks.onWaitingTriggerStatus?.(frame);
        return;
      }
      case "blockDelta": {
        this.callbacks.onBlockDelta(frame);
        return;
      }
      case "approvalRequested": {
        this.callbacks.onApprovalRequested(frame);
        return;
      }
      case "approvalResolved": {
        this.callbacks.onApprovalResolved(frame);
        return;
      }
      case "fileEditApprovalRequested": {
        this.callbacks.onFileEditApprovalRequested(frame);
        return;
      }
      case "fileEditApprovalResolved": {
        this.callbacks.onFileEditApprovalResolved(frame);
        return;
      }
      case "interviewRequested": {
        this.callbacks.onInterviewRequested(frame);
        return;
      }
      case "interviewAnswered": {
        this.callbacks.onInterviewAnswered(frame);
        return;
      }
      case "interviewErrored": {
        this.callbacks.onInterviewErrored(frame);
        return;
      }
      case "eventAppended": {
        this.callbacks.onEventAppended(frame);
        return;
      }
      case "restoreStarted": {
        this.callbacks.onRestoreStarted(frame);
        return;
      }
      case "restoreProgress": {
        this.callbacks.onRestoreProgress(frame);
        return;
      }
      case "restoreCompleted": {
        this.callbacks.onRestoreCompleted(frame);
        return;
      }
      case "errorNotice": {
        this.callbacks.onErrorNotice(frame);
        return;
      }
      case "worktreeStateChanged": {
        this.callbacks.onWorktreeStateChanged(frame);
        return;
      }
      case "managedCommandsChanged": {
        this.callbacks.onManagedCommandsChanged(frame);
        return;
      }
      case "portForwardsChanged": {
        this.callbacks.onPortForwardsChanged(frame);
        return;
      }
      case "heldUpdatesChanged": {
        this.callbacks.onHeldUpdatesChanged(frame);
        return;
      }
      case "thinkingTokens": {
        this.callbacks.onThinkingTokens(frame);
        return;
      }
      case "requestOpened":
      case "requestChanged":
      case "requestClosed": {
        this.callbacks.onRequestFrame(frame);
        return;
      }
      case "personWriteChanged": {
        this.callbacks.onPersonWriteChanged(frame);
        return;
      }
      case "accessPublicationChanged": {
        this.callbacks.onAccessPublicationChanged(frame);
        return;
      }
      case "chatHistoryChanged": {
        this.callbacks.onChatHistoryChanged(frame);
        return;
      }
      case "codexGoalChanged": {
        this.callbacks.onCodexGoalChanged(frame);
        return;
      }
      case "pong": {
        return;
      }
      default: {
        // Same exhaustiveness contract the legacy switch below carries, and it
        // has to be its own: the two unions are siblings, so a kind added to
        // the windowed one is invisible to that check.
        const _exhaustive: never = frame;
        void _exhaustive;
        return;
      }
    }
  }

  /**
   * Whether THIS session negotiated exactly the newest FULL-SNAPSHOT
   * `chat.subscribe` line. Gates the shallow snapshot path: on any older line
   * the host sends pre-image shapes that only the deep parse's compatibility
   * defaults up-convert to the current `Message`/`ChatEvent` types, and on the
   * windowed line there is no embedded transcript to skip in the first place.
   */
  private isOnFullSnapshotSchemaLine(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      version.major === chatSubscribeFullSnapshotSchemaVersion.major &&
      version.minor === chatSubscribeFullSnapshotSchemaVersion.minor
    );
  }

  /**
   * Whether THIS session negotiated `chat.subscribe@1.6` - the one
   * down-negotiated line that keeps a shallow snapshot path.
   *
   * `1.6` is a SHIPPED line (`host-v1.2.0-rc.1`) and the first one with
   * full-chat-on-subscribe, so its snapshots are the multi-hundred-megabyte
   * ones. Opening `1.7` above it moved "the live line" but changed nothing
   * about what a `1.6` host sends, and dropping it to the generic deep parser
   * would impose seconds of render-thread CPU per snapshot on that whole
   * cohort for a change they cannot observe.
   */
  private isOnV16SchemaLine(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return version !== null && version.major === 1 && version.minor === 6;
  }

  /**
   * Whether THIS session negotiated any line BELOW `1.7` - the minor that put
   * browser context attachments and annotations on the wire.
   *
   * Deliberately wider than {@link isOnV16SchemaLine}, which stays exact
   * because it selects a FROZEN `1.6` parse. This one gates the browser-payload
   * normalize on the live union, and every pre-`1.7` line has the same problem:
   * the host that negotiated it cannot author those fields, so a payload
   * carrying them is mislabeled, stale or hostile whether it says `1.6` or
   * `1.2`.
   */
  private isOnPreAnnotationSchemaLine(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version !== null &&
      version.major === 1 &&
      version.minor < CHAT_SUBSCRIBE_BROWSER_PAYLOAD_MINOR
    );
  }

  private resetRecordStream(): void {
    this.receivedSnapshot = false;
    this.runningOrders.clear();
    this.resetTransfer();
  }

  private resetTransfer(): void {
    if (!this.transfer) return;
    this.transfer = null;
    this.callbacks.onRecordTransferBytes?.(0);
  }

  rejectRecordStream(): void {
    if (this.closed || this.rejectedTransfer) return;
    this.rejectedTransfer = true;
    this.resetRecordStream();
    if (this.session.requestFreshSubscription)
      this.session.requestFreshSubscription();
    else this.session.requestReconnect();
  }

  /** Every part is contiguous in the subscriber FIFO. Resuming after a
   * malformed publication could apply a sibling delta to the wrong group. */
  private handleRecordEnvelope(envelope: StreamFrameEnvelope): void {
    const parsed =
      openChatSubscribeWindowedServerFrameSchemaV183.safeParse(envelope);
    if (
      !parsed.success ||
      envelope.epicId !== this.epicId ||
      envelope.chatId !== this.chatId
    ) {
      this.rejectRecordStream();
      return;
    }
    const frame = parsed.data;
    switch (frame.kind) {
      case "snapshot":
      case "openingTranscript":
      case "range":
      case "turn":
      case "record":
        this.dispatchRecordFrame(frame);
        return;
      case "skeletonChunk":
        this.callbacks.onSkeletonChunk(frame);
        return;
      case "part":
        break;
      default:
        this.rejectRecordStream();
        return;
    }
    this.transfer ??= new ChatRecordTransfer(frame);
    let complete: WireRecordStreamFrame | null;
    try {
      complete = this.transfer.append(frame);
    } catch {
      this.rejectRecordStream();
      return;
    }
    this.callbacks.onRecordTransferBytes?.(this.transfer.receivedBytes);
    if (complete) {
      this.resetTransfer();
      this.dispatchRecordFrame(complete);
    }
  }

  private rememberOrders(turns: TurnManifest[]): void {
    for (const { turnId, terminal, state, order } of turns) {
      if (terminal || state !== "present") this.runningOrders.delete(turnId);
      else this.runningOrders.set(turnId, order);
    }
  }

  private dispatchRecordFrame(frame: WireRecordStreamFrame): void {
    if (frame.kind === "turn") {
      const resolved = resolveTurnFrame(frame, this.runningOrders);
      if (!resolved) return this.rejectRecordStream();
      this.rememberOrders(resolved.turns);
      this.callbacks.onRecordFrame?.(resolved);
      return;
    }
    if (frame.kind !== "snapshot") {
      this.callbacks.onRecordFrame?.(frame);
      return;
    }
    const resolved = resolveTurnSnapshot(
      frame.snapshot,
      this.receivedSnapshot ? this.runningOrders : undefined,
    );
    if (!resolved) return this.rejectRecordStream();
    this.receivedSnapshot = true;
    this.rememberOrders(resolved.turns);
    if (!resolved.compactIndexSuffix) {
      this.callbacks.onRecordFrame?.({ ...frame, snapshot: resolved });
      return;
    }
    const { compactIndexSuffix, ...snapshot } = resolved;
    this.callbacks.onRecordFrame?.({
      ...frame,
      snapshot: {
        ...snapshot,
        indexSuffix: expandCompactIndexSuffix(compactIndexSuffix),
      },
    });
  }

  private handleServerFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    if (this.usesRecords()) {
      if (this.closed || this.rejectedTransfer) return;
      if (
        binaryPayload !== null ||
        (this.transfer && envelope.kind !== "part")
      ) {
        this.rejectRecordStream();
        return;
      }
      if (recordKinds.has(envelope.kind)) {
        this.handleRecordEnvelope(envelope);
        return;
      }
    }
    if (binaryPayload !== null) return;
    // The line fork comes FIRST, before either legacy path. A windowed peer's
    // frames are a different union, and two of the kinds it can send
    // (`snapshot`, and the four transcript frames) either fail the legacy parse
    // or - worse - would take the shallow branch below, which exists to skip a
    // deep walk over transcript arrays a windowed snapshot does not have.
    if (this.isOnWindowedLine()) {
      this.handleWindowedFrame(envelope);
      return;
    }
    if (envelope.kind === "snapshot" && this.isOnFullSnapshotSchemaLine()) {
      // Snapshots are the one frame whose size scales with chat history
      // (10s-100s of MB under full-chat-on-subscribe); a deep zod parse over
      // the message/event histories is seconds of render-thread CPU per
      // snapshot. Envelope + every bounded field stay deep-validated; the two
      // history arrays are checked structurally - same trust domain as the
      // blockDelta frames that stream the identical content.
      //
      // FULL-SNAPSHOT-LINE ONLY: the deep schemas' compatibility defaults
      // (`imageResolutions: []`, `serviceTier: null`, ...) are what
      // up-convert a down-negotiated host's pre-image messages; the
      // structural check skips them, so a 1.6 snapshot taken shallow would
      // hand the GUI assistant messages missing fields it types as present
      // (`imageResolutions.map` throws). Down-negotiated hosts predate
      // full-chat-on-subscribe, so their snapshots are the small ones the
      // deep parse below always handled.
      const shallow =
        chatSubscribeSnapshotServerFrameShallowSchema.safeParse(envelope);
      if (shallow.success) {
        this.callbacks.onSnapshot(shallow.data);
      }
      return;
    }
    if (envelope.kind === "snapshot" && this.isOnV16SchemaLine()) {
      // Same trade for the shipped `1.6` line - see `isOnV16SchemaLine`. The
      // envelope is validated deeply against the FROZEN `1.6` shapes, so this
      // is exact rather than permissive; the histories stay structural.
      //
      // `1.6` lacks interview settlement and browser payload fields. BOTH
      // histories are structural on this path - `chat.events` is
      // `z.custom(isStructuralRecord)` exactly like `chat.messages` - so
      // neither parse strips anything inside them, and a chat event's
      // `metadata` is where interview settlement reaches a subscriber the
      // second way. Hence the whole-frame pass rather than the message-only
      // one: it delegates the messages to `normalizeV16MessagesInShallowSnapshot`
      // and walks the event log beside them. Then run the live SHALLOW schema
      // to apply bounded defaults (notably queue payloads) and recover the
      // exact live consumer type.
      const shallowV16 =
        chatSubscribeSnapshotServerFrameShallowSchemaV16.safeParse(envelope);
      if (shallowV16.success) {
        normalizeV16InterviewFieldsInFrame(shallowV16.data);
        const upgraded =
          chatSubscribeSnapshotServerFrameShallowSchema.safeParse(
            shallowV16.data,
          );
        if (upgraded.success) {
          this.callbacks.onSnapshot(upgraded.data);
        } else {
          warnDroppedFrame("1.6 snapshot re-parse", upgraded.error.issues);
        }
      } else {
        warnDroppedFrame("1.6 snapshot", shallowV16.error.issues);
      }
      return;
    }
    const parsed = chatSubscribeServerFrameSchema.safeParse(envelope);
    if (!parsed.success) {
      warnDroppedFrame("live frame", parsed.error.issues);
      return;
    }

    const frame: ChatSubscribeServerFrame = parsed.data;
    if (this.isOnPreAnnotationSchemaLine()) {
      // The parse above is the LIVE union whatever line was negotiated, so a
      // pre-`1.7` peer's browser payload on `messageAccepted` / `queueChanged`
      // would arrive VALIDATED - the smuggling the 1.6 snapshot path already
      // refuses, through the door beside it. Snapshots return above and are
      // neutralized by their frozen parse; every other kind is untouched.
      normalizeV16BrowserPayloadsInFrame(frame);
      // The third door: every remaining pre-`1.7` carrier of an interview -
      // `1.0`-`1.5` snapshots (which match NEITHER fast path above and reach
      // here whole), the durable event log on both frames that carry it, the
      // two interview lifecycle frames, and `blockDelta`'s two arms.
      // `messageAccepted` has an arm too, but defensively: its `message` binds
      // `userMessageSchema`, so a parsed frame cannot hold an assistant
      // message with interview blocks.
      //
      // That set was DERIVED from the outbound projector's case list rather
      // than recalled - see the function's own comment, which also says why
      // that is a heuristic and not a completeness proof.
      normalizeV16InterviewFieldsInFrame(frame);
    }
    switch (frame.kind) {
      case "snapshot": {
        this.callbacks.onSnapshot(frame);
        return;
      }
      case "actionAck": {
        this.callbacks.onActionAck(frame);
        return;
      }
      case "messageAccepted": {
        this.callbacks.onMessageAccepted(frame);
        return;
      }
      case "messageDeliveryChanged": {
        this.callbacks.onMessageDeliveryChanged(frame);
        return;
      }
      case "queueChanged": {
        this.callbacks.onQueueChanged(frame);
        return;
      }
      case "turnStateChanged": {
        this.callbacks.onTurnStateChanged(frame);
        return;
      }
      case "waitingTriggerStatus": {
        if (this.deferredTriggerProtocolSupported())
          this.callbacks.onWaitingTriggerStatus?.(frame);
        return;
      }
      case "blockDelta": {
        this.callbacks.onBlockDelta(frame);
        return;
      }
      case "approvalRequested": {
        this.callbacks.onApprovalRequested(frame);
        return;
      }
      case "approvalResolved": {
        this.callbacks.onApprovalResolved(frame);
        return;
      }
      case "fileEditApprovalRequested": {
        this.callbacks.onFileEditApprovalRequested(frame);
        return;
      }
      case "fileEditApprovalResolved": {
        this.callbacks.onFileEditApprovalResolved(frame);
        return;
      }
      case "interviewRequested": {
        this.callbacks.onInterviewRequested(frame);
        return;
      }
      case "interviewAnswered": {
        this.callbacks.onInterviewAnswered(frame);
        return;
      }
      case "interviewErrored": {
        this.callbacks.onInterviewErrored(frame);
        return;
      }
      case "eventAppended": {
        this.callbacks.onEventAppended(frame);
        return;
      }
      case "restoreStarted": {
        this.callbacks.onRestoreStarted(frame);
        return;
      }
      case "restoreProgress": {
        this.callbacks.onRestoreProgress(frame);
        return;
      }
      case "restoreCompleted": {
        this.callbacks.onRestoreCompleted(frame);
        return;
      }
      case "errorNotice": {
        this.callbacks.onErrorNotice(frame);
        return;
      }
      case "worktreeStateChanged": {
        this.callbacks.onWorktreeStateChanged(frame);
        return;
      }
      case "managedCommandsChanged": {
        this.callbacks.onManagedCommandsChanged(frame);
        return;
      }
      case "portForwardsChanged": {
        this.callbacks.onPortForwardsChanged(frame);
        return;
      }
      case "heldUpdatesChanged": {
        this.callbacks.onHeldUpdatesChanged(frame);
        return;
      }
      case "thinkingTokens": {
        this.callbacks.onThinkingTokens(frame);
        return;
      }
      case "requestOpened":
      case "requestChanged":
      case "requestClosed": {
        this.callbacks.onRequestFrame(frame);
        return;
      }
      case "personWriteChanged": {
        this.callbacks.onPersonWriteChanged(frame);
        return;
      }
      case "accessPublicationChanged": {
        this.callbacks.onAccessPublicationChanged(frame);
        return;
      }
      case "chatHistoryChanged": {
        this.callbacks.onChatHistoryChanged(frame);
        return;
      }
      case "codexGoalChanged": {
        this.callbacks.onCodexGoalChanged(frame);
        return;
      }
      case "pong": {
        return;
      }
      default: {
        // Adding a new ChatSubscribeServerFrame kind to the schema without wiring it
        // here is a compile-time error rather than a silent no-op that leaves
        // the renderer stale with no diagnostic. `heldUpdatesChanged` was added
        // without this arm present, so nothing would have caught the omission.
        const _exhaustive: never = frame;
        void _exhaustive;
        return;
      }
    }
  }
}

/**
 * Warn-and-drop, matching the sibling stream clients: issue PATHS only, never
 * the raw error or envelope - chat frames carry prompt text and attachments.
 */
function warnDroppedFrame(
  what: string,
  issues: ReadonlyArray<{ readonly path: ReadonlyArray<PropertyKey> }>,
): void {
  const issuePaths = issues
    .map((issue) =>
      issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)",
    )
    .join(", ");
  console.warn(
    `[stream] chat.subscribe ${what} failed schema validation (issues=[${issuePaths}]); dropping frame`,
  );
}
