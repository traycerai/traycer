import { keepHeldBackMessage } from "@/lib/chats/held-back-message";
import {
  requireAccountStorageLock,
  supportsExclusiveDraftWrites,
} from "@/lib/persist/account-storage-lock";
import {
  type DraftOwnerLifetime,
  readDraftOwnerLifetimeSnapshot,
  subscribeDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import { desktopUndeliveredSends } from "@/lib/persist/undelivered-sends-port";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  useDraftRestoreRetryRevision,
  type ChatRestoreDraftTarget,
} from "@/hooks/chats/use-chat-restore-draft-target";
import {
  acknowledgeDesktopDraftRestore,
  consumeMainDraftHandBack,
  peekMainDraftHandBack,
  type MainDraftHandBack,
} from "@/lib/persist/landing-sends-port";
import type { ChatDraftRestoreClaim } from "@traycer-clients/shared/landing-send-operations";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import { pendingSandboxMessageOwnsAction } from "@/lib/sandboxes/pending-sandbox-send";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { useStore } from "zustand";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useShallow } from "zustand/react/shallow";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatQueueDeliveryPolicy } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  connectionChatAccessVerdict,
  type ChatSessionState,
  type ChatSessionStoreHandle,
  type FailedSendRestorationState,
} from "@/stores/chats/chat-session-store";
import {
  refreshInitialHandoff,
  isOpeningPendingConsume,
  interruptedOpening,
  trackSeedUpload,
  releaseRestoredFollowUps,
  restoreTaskFollowUps,
  taskFollowUpBlocks,
  selectInitialChatHandoff,
  selectSentDraftQueue,
  openingStopFor,
  selectSettledFollowUpIds,
  selectUnsettledFollowUps,
  trackChatView,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
  type InitialChatHandoffScope,
  type TaskFollowUp,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  composerShowsHandBack,
  readComposerDraftSnapshot,
  restoreComposerDraft,
  draftTookPrompt,
  restoreComposerDraftIdentity,
  selectComposerDraft,
  useComposerDraftStore,
  type ComposerDraftRestore,
} from "@/stores/composer/composer-draft-store";
import { mergedIntoDraft } from "./use-chat-message-delivery-restore-driver";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import {
  messageFiles,
  messageFilesReturnReason,
  NO_FILES,
  sendableContent,
  showMessageFilesRefusal,
  type MessageFilesOutcome,
  type MessageFilesRefusal,
  type SendableContent,
  type SuppliedFiles,
} from "@/lib/composer/message-files";
import type { ChatFilesSupply } from "@/hooks/composer/use-supply-message-files";
import { useSignInLifetimeWhile } from "@/hooks/auth/use-verified-session";
import { useWritePress } from "@/hooks/use-write-press";
import {
  hashOnlyImageHashes,
  inlineHashOnlyImageBytes,
} from "@/lib/composer/image-atoms";
import { submitHostHeldImageHashes } from "@/lib/composer/submit-host-held-image-hashes";
import { currentDraftBlobOwnerId } from "@/lib/drafts/draft-blob-transport";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import {
  draftImageInliningNeeded,
  prepareDraftImageInlining,
} from "@/lib/drafts/draft-image-inlining";
import {
  handoffMessageIsOut,
  nextHandoffTransition,
  type HandoffStep,
} from "@/lib/chats/next-handoff-transition";

import type { UserMessageSender } from "@traycer/protocol/persistence/epic/schemas";
import {
  sendsAsQueueOwner,
  type QueuedWriteSender,
} from "@/lib/auth/queued-write-owner";
import { useHostBinding } from "@/lib/host/runtime";
import {
  HOST_OWNER_CHANGED_MESSAGE,
  hostOwnerChanged,
  type HostOwnerRead,
} from "@/lib/host/host-owner";
import { tellHostOwnerChanged } from "@/lib/host/host-owner-notice";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { readMessageAccount } from "@/lib/traycer-accounts/traycer-accounts";
import { type UnsentMessage } from "@/stores/chats/unsent-message-store";

/**
 * Single owner for the chat-tile's initial-chat handoff lifecycle.
 *
 * The decision policy lives in the pure
 * `nextHandoffTransition` function so each transition is unit-testable
 * without rendering React.
 */
export interface InitialChatHandoffDriverOptions {
  readonly handle: ChatSessionStoreHandle;
  readonly nodeId: string;
  /**
   * Where a returned prompt and follow-ups go. Asked at each step; while it
   * answers `null` the steps that write the draft wait, and a send or a
   * consume without follow-ups proceeds.
   */
  readonly draftTarget: ChatRestoreDraftTarget;
  readonly scope: InitialChatHandoffScope;
  readonly profileUserId: string | null;
  /**
   * This chat's own live stream's draft-blob bridge capability, as a GETTER.
   *
   * A getter rather than a boolean for the same reason `useChatComposerSubmit`
   * takes one: the flag is a property of the stream at the moment the message
   * is dispatched, and the resend's dispatch can be several renders after this
   * hook was called - the handoff waits for `snapshotLoaded`, for `canAct`, and
   * for its own byte resolution. A boolean captured at mount would answer for
   * the session as it was before any of that.
   */
  readonly getDraftBlobBridgeSupported: () => boolean;
  /**
   * Whether a queued message of this chat is being edited, in ANY pane. The
   * composer draft is the chat's, and an edit's editor holds that message, not
   * an ordinary draft, so a returned draft is never adopted while one is open -
   * even while it is empty. A getter, asked at the moment of the decision: an
   * edit opened in another pane changes nothing this hook subscribes to.
   */
  readonly isQueueEditOpen: () => boolean;
  /** Supplies this chat's computer with the files of a message. */
  readonly supplyFiles: ChatFilesSupply;
}

const noEditSubscription = () => () => undefined;

const NO_MESSAGES: ChatSessionState["messages"] = [];

/** True while the withdrawn opening must wait for its follow-ups to be returned. */
export function useInitialChatHandoffDriver(
  options: InitialChatHandoffDriverOptions,
): boolean {
  const {
    handle,
    nodeId,
    draftTarget,
    scope: taskScope,
    profileUserId,
    getDraftBlobBridgeSupported,
    isQueueEditOpen,
    supplyFiles,
  } = options;
  const { handoff, scope, firstUnsettled, openingSettled, interrupted } =
    useInitialChatHandoffStore(
      useShallow((state) => {
        const current =
          selectSentDraftQueue(state, taskScope, nodeId) ??
          selectInitialChatHandoff(state, taskScope);
        return {
          handoff: current,
          scope: current?.sentDraftId === undefined ? taskScope : current,
          firstUnsettled:
            current?.chatId === nodeId
              ? selectUnsettledFollowUps(state, current).at(0)
              : undefined,
          interrupted: interruptedOpening(state, current) !== undefined,
          openingSettled: isOpeningPendingConsume(state, current),
        };
      }),
    );
  // A chat can confirm the folded first message before the task has a
  // snapshot. Its canvas and sidebar still need this window's opening.
  const taskReady = useMaybeEpicStore((state) => state.snapshotLoaded, true);
  const replaceDraftContent = useComposerDraftStore(
    (state) => state.replaceDraft,
  );
  // Subscribe to the chat-session pieces the driver actually reads so the
  // effect re-runs when any of them transitions (e.g. snapshotLoaded flips
  // from false to true, a new accepted action arrives, the persisted
  // messages array gains the user message). Without this subscription the
  // effect would only re-run when `handoff` or `scope` change, missing
  // state-change-driven transitions like waitingChat → send.
  const chatSnapshot = useStore(
    handle.store,
    useShallow((s) => ({
      connectionStatus: s.connectionStatus,
      snapshotLoaded: s.snapshotLoaded,
      canAct: connectionChatAccessVerdict(s).kind === "allowed",
      acceptedActions: s.acceptedActions,
      // Read only for a handoff of this chat; the slot can hold another chat's.
      // Following them without one would draw the chat's whole tile again for
      // every piece of a reply.
      messages: handoff?.chatId === nodeId ? s.messages : NO_MESSAGES,
      failedSendRestoration: s.failedSendRestoration,
      // An opening can change phase without changing its id.
      delivery: s.messageDelivery,
    })),
  );
  const {
    acceptedActions,
    canAct,
    connectionStatus,
    delivery,
    failedSendRestoration,
    messages,
    snapshotLoaded,
  } = chatSnapshot;
  const withdrawn = delivery?.state.phase === "withdrawn";
  const hasUnsettledFollowUps = firstUnsettled !== undefined;
  const watchEdits = hasUnsettledFollowUps || withdrawn || interrupted;
  // Closing the last edit publishes to the staging store even if no folder
  // was picked. Follow-ups still to settle listen for that change: none of
  // them goes back to the composer while an edit is open.
  const editing = useSyncExternalStore(
    watchEdits ? useWorktreeIntentStagingStore.subscribe : noEditSubscription,
    () => watchEdits && isQueueEditOpen(),
  );
  const stopping = useInitialChatHandoffStore(
    (state) =>
      openingStopFor(state, { ...scope, chatId: nodeId }) !== undefined,
  );
  const messageOut = ownMessageIsOut(handoff, chatSnapshot, openingSettled);
  const seed = seededMessage(handoff, firstUnsettled, {
    messageOut,
    stopping,
    interrupted,
  });
  const preparedActionId = seed?.clientActionId ?? null;
  const supplySeedFiles = useSeedFilesSupply(
    supplyFiles,
    chatTakesMessages(chatSnapshot) &&
      handoffTakesFiles(handoff, nodeId, profileUserId, messageOut),
  );
  const seededSend = useSeededSend(
    seed,
    nodeId,
    getDraftBlobBridgeSupported,
    supplySeedFiles,
  );
  // The request context every stream of this window dials with.
  const sender = useHostBinding()?.hostClient ?? null;
  const lifetime = useDraftOwnerLifetime();
  const retryRevision = useDraftRestoreRetryRevision();
  const failedPersistRef = useRef<FailedOpeningPersist | null>(null);

  useEffect(() => trackChatView(scope, nodeId), [nodeId, scope]);

  useEffect(() => {
    const state = handle.store.getState();
    if (
      state.failedSendRestoration !== null &&
      pendingSandboxMessageOwnsAction(
        state.failedSendRestoration.clientActionId,
      )
    )
      return;
    const draftAddress = draftTarget.resolve();
    const step = nextHandoffTransition(handoff, {
      nodeId,
      snapshotLoaded,
      canAct: connectionStatus === "open" && canAct && profileUserId !== null,
      acceptedActions,
      messages,
      failedSendRestoration,
      restorationHeld: refusedSendHeld(
        failedSendRestoration,
        draftAddress,
        editing,
      ),
      deliveryMessageId: delivery?.messageId ?? null,
      openingSettled,
    });
    if (stopping && (step.kind === "send" || step.kind === "consume")) return;
    if (step.kind !== "consume") {
      failedPersistRef.current = null;
    }
    const holdOpeningConsume =
      !openingSettled && holdsOpening(state, handoff, taskReady);
    const input: ApplyInitialChatHandoffStepInput = {
      draftAddress,
      failedPersistRef,
      handoff,
      holdOpeningConsume,
      isQueueEditOpen,
      nodeId,
      profileUserId,
      replaceDraftContent,
      retryRevision,
      scope,
      seededSend,
      preparedActionId,
      sender,
      state,
      readState: handle.store.getState,
      step,
    };
    if (step.kind === "consume" && needsStorageTurn(handoff))
      return consumeBrowserOpening(input, handoff, lifetime);
    applyInitialChatHandoffStep(input);
  }, [
    acceptedActions,
    canAct,
    connectionStatus,
    delivery,
    stopping,
    draftTarget,
    editing,
    failedSendRestoration,
    handle.store,
    handoff,
    isQueueEditOpen,
    lifetime,
    messages,
    nodeId,
    openingSettled,
    profileUserId,
    replaceDraftContent,
    retryRevision,
    scope,
    seededSend,
    preparedActionId,
    sender,
    snapshotLoaded,
    taskReady,
    withdrawn,
  ]);
  // Legacy openings return the queue first. A saved create is restored with
  // its queue by the delivery driver under one claim.
  return (
    withdrawn &&
    (editing ||
      (handoff?.chatId === nodeId &&
        delivery.messageId === handoff.messageId &&
        (handoff.opening ? !handoff.opening.committed : hasUnsettledFollowUps)))
  );
}

function useDraftOwnerLifetime(): DraftOwnerLifetime | null {
  return useSyncExternalStore(
    subscribeDraftOwnerLifetime,
    readDraftOwnerLifetimeSnapshot,
    readDraftOwnerLifetimeSnapshot,
  );
}

function ownMessageIsOut(
  handoff: InitialChatHandoff | null,
  chat: Pick<ChatSessionState, "messages"> & {
    readonly delivery: ChatSessionState["messageDelivery"];
  },
  openingSettled: boolean,
): boolean {
  return (
    handoff !== null &&
    handoffMessageIsOut(handoff, {
      messages: chat.messages,
      deliveryMessageId: chat.delivery?.messageId ?? null,
      openingSettled,
    })
  );
}

/** The next message to send: the handoff's own, or its first follow-up. */
function seededMessage(
  handoff: InitialChatHandoff | null,
  first: TaskFollowUp | undefined,
  {
    messageOut,
    stopping,
    interrupted,
  }: {
    readonly messageOut: boolean;
    readonly stopping: boolean;
    readonly interrupted: boolean;
  },
) {
  if (handoff === null || stopping || interrupted) return null;
  if (handoff.opening === undefined && !messageOut) return handoff;
  if (first?.content === undefined) return null;
  return {
    key: handoff.key,
    hostId: handoff.hostId,
    clientActionId: first.clientActionId,
    content: first.content,
    hostOwner: first.hostOwner,
  };
}

type SupplySeedFiles = (
  content: JsonContent,
  hostOwner: HostOwnerRead | null,
) => Promise<MessageFilesOutcome>;

/**
 * The computer is asked about files only once the chat there can take the
 * message: until then the create carries it, and has seen to its files.
 */
function useSeedFilesSupply(
  supplyFiles: ChatFilesSupply,
  chatTakesMessage: boolean,
): SupplySeedFiles | null {
  const takeWritePress = useWritePress();
  const supply = useCallback<SupplySeedFiles>(
    (content, hostOwner) => supplyFiles(content, takeWritePress(), hostOwner),
    [supplyFiles, takeWritePress],
  );
  return chatTakesMessage ? supply : null;
}

function chatTakesMessages(chat: {
  readonly connectionStatus: ChatSessionState["connectionStatus"];
  readonly snapshotLoaded: boolean;
  readonly canAct: boolean;
}): boolean {
  return chat.connectionStatus === "open" && chat.canAct && chat.snapshotLoaded;
}

function handoffTakesFiles(
  handoff: InitialChatHandoff | null,
  nodeId: string,
  profileUserId: string | null,
  messageOut: boolean,
): boolean {
  return (
    handoff !== null &&
    handoff.chatId === nodeId &&
    handoff.userId === profileUserId &&
    (handoff.opening !== undefined ||
      messageOut ||
      handoff.status === "waitingChat")
  );
}

/** A message ready to go out, or stopped for its files. */
type SeededSend =
  | { readonly kind: "ready"; readonly content: SendableContent }
  | { readonly kind: "stopped"; readonly refusal: MessageFilesRefusal };

function seededSendOf(content: JsonContent, files: SuppliedFiles): SeededSend {
  const sendable = sendableContent(content, files);
  return sendable === null
    ? { kind: "stopped", refusal: { kind: "failed" } }
    : { kind: "ready", content: sendable };
}

/**
 * The handoff's content in the shape THIS stream takes, once this chat's
 * computer has its files.
 *
 * The landing composer registers the HASH-ONLY document - that is what keeps
 * base64 out of `localStorage` under this key and what lets the handoff root
 * those bytes against GC - so the wire shape has to be decided somewhere, and
 * the resend is the only place that knows the message is actually going out.
 *
 * TWO SHAPES, and `getDraftBlobBridgeSupported()` plus this host's confirmed
 * blob custody pick between them, through exactly the seam an ordinary send
 * uses ({@link submitHostHeldImageHashes} + {@link draftImageInliningNeeded}).
 * A hash the bridge can carry AND this host is confirmed to hold for THIS
 * account ships bare, and the image never crosses the relay a second time;
 * everything else is resolved back to `b64content`, exactly as before.
 *
 * WHY THE CUSTODY CHECK AND NOT THE FLAG ALONE. The hashes this resend sees are
 * not only the ones the create sent by hash - the handoff records the fully
 * hash-only document on purpose, so it also names images the create INLINED,
 * whose bytes the host was never given. Shipping one of those bare because the
 * stream *could* have carried it is a dangling hash, and the custody set is what
 * separates the two. It is owner-keyed: a `null` owner (no signed-in account in
 * this window) confirms nothing, so every node inlines - which is the correct
 * answer rather than a degenerate one.
 *
 * `null` means "not ready yet, do not send": the files and the inline shape need
 * an await - an upload, a partition read, a `drafts.readBlob`, a cloud fetch. That await settling is
 * what re-renders this hook and lets the transition fire, so the send is delayed
 * rather than dropped.
 *
 * A legacy v3 handoff - already fully inlined, written before any of this - and
 * a prompt without images or files both take the FAST PATH below: nothing to
 * decide, no state, no extra render.
 */
function useSeededSend(
  handoff: Pick<
    InitialChatHandoff,
    "key" | "clientActionId" | "hostId" | "content" | "hostOwner"
  > | null,
  nodeId: string,
  getDraftBlobBridgeSupported: () => boolean,
  /** `null` while the chat cannot take the message. */
  supplyFiles: SupplySeedFiles | null,
): SeededSend | null {
  const content = handoff?.content ?? null;
  const hostOwner = handoff?.hostOwner ?? null;
  // The per-REGISTRATION identity, and deliberately not `handoff.key`. The key
  // is `[userId, epicId]`, and a second create in the same epic REPLACES the
  // entry under that same key - so a key match is true across exactly the
  // replacement it was introduced to exclude. The resolved content of handoff A
  // would still pass the guard below while the driver dispatched B's
  // `messageId` and `clientActionId`, which is A's message sent as B's.
  //
  // `clientActionId` is pre-minted per submit (`RegisterInitialChatHandoffInput`
  // declares it a required `string`), so it changes with every registration. A
  // persisted record from before that field falls back to the key, which is no
  // weaker there than what this did for every record until now.
  const identity =
    handoff === null ? null : (handoff.clientActionId ?? handoff.key);
  // The handoff's OWN host - the machine the chat was created on and is bound
  // to for life - not the window's effective one. Both the custody memo and the
  // host byte leg are per host, and this is the host the resend goes to.
  const hostId = handoff?.hostId ?? null;
  // Structural, so memoizing is safe: it asks about the recorded document's
  // shape, never about custody. The live questions are all inside the effect.
  const hasFiles = useMemo(
    () => content !== null && messageFiles(content).length > 0,
    [content],
  );
  const undecided = useMemo(
    () =>
      content === null || hasFiles || hashOnlyImageHashes(content).length > 0
        ? null
        : seededSendOf(content, NO_FILES),
    [content, hasFiles],
  );
  const [resolved, setResolved] = useState<{
    readonly identity: string;
    readonly send: SeededSend;
  } | null>(null);
  const supply = hasFiles ? supplyFiles : null;
  // Signing in again as the same person ends an upload and changes nothing
  // else here, and neither does a Clear of the drafts. The files are supplied
  // again after each.
  const signIn = useSignInLifetimeWhile(supply !== null);
  const lifetime = useDraftOwnerLifetime();
  const suppliedUnder = supply === null ? null : lifetime;
  useEffect(() => {
    if (content === null || identity === null || undecided !== null) return;
    let cancelled = false;
    // Recomputed, never captured - the same contract the submit path states.
    // A `drafts.putBlob` confirmed while this resolution runs should let its
    // node travel bare; a confirmation invalidated in that window must not.
    const readHeld = (): ReadonlySet<string> =>
      submitHostHeldImageHashes({
        surfaceKey: nodeId,
        incarnation: null,
        content,
        hostId,
        bridgeSupported: getDraftBlobBridgeSupported(),
        ownerUserId: currentDraftBlobOwnerId(),
      });
    const prepareImages = (files: SuppliedFiles): void => {
      const needed = draftImageInliningNeeded(content, readHeld());
      if (needed.length === 0) {
        // Every hash-only node is in the host's custody: the recorded document
        // IS the wire shape, and no byte ever leaves this window.
        setResolved({ identity, send: seededSendOf(content, files) });
        return;
      }
      void prepareDraftImageInlining({
        initialHashes: needed,
        target: draftImageByteTargetForHost(hostId),
        // The handoff's content is FROZEN - no editor owns it, nothing appends
        // to it while the reads run - so this re-read is constant and the
        // reconcile loop settles in one pass. The shared function is still the
        // right one: its other half, the synchronous `commit` contract, is what
        // keeps this rewrite in the same step as the final custody read.
        readRequiredHashes: () => draftImageInliningNeeded(content, readHeld()),
        commit: (base64ByHash) => {
          if (cancelled) return;
          setResolved({
            identity,
            send: seededSendOf(
              inlineHashOnlyImageBytes(content, base64ByHash),
              files,
            ),
          });
        },
      }).catch(() => {
        // No byte source could be reached at all. Send what we have rather than
        // stalling the handoff forever: a hash the host cannot resolve comes
        // back as the existing dangling-hash rejection, which surfaces as a
        // failed send and restores the prompt to the composer - a visible
        // failure the user can act on, and the honest outcome when the bytes
        // are genuinely unreachable.
        if (cancelled) return;
        setResolved({ identity, send: seededSendOf(content, files) });
      });
    };
    let done: (() => void) | undefined;
    if (!hasFiles) prepareImages(NO_FILES);
    else if (supply !== null) {
      done = trackSeedUpload(identity);
      void supply(content, hostOwner).then((outcome) => {
        done?.();
        if (cancelled || outcome.kind === "ended") return;
        if (outcome.kind === "supplied") prepareImages(outcome.files);
        else
          setResolved({
            identity,
            send: { kind: "stopped", refusal: outcome },
          });
      });
    }
    return () => {
      done?.();
      cancelled = true;
    };
  }, [
    content,
    getDraftBlobBridgeSupported,
    hasFiles,
    hostId,
    hostOwner,
    identity,
    nodeId,
    signIn,
    suppliedUnder,
    supply,
    undecided,
  ]);
  if (undecided !== null) return undecided;
  return resolved !== null && resolved.identity === identity
    ? resolved.send
    : null;
}

interface ApplyInitialChatHandoffStepInput {
  readonly failedPersistRef: { current: FailedOpeningPersist | null };
  readonly handoff: InitialChatHandoff | null;
  /** Keep the opening record until the task snapshot loads while still settling queued follow-ups. */
  readonly holdOpeningConsume: boolean;
  readonly nodeId: string;
  /**
   * The composer's slot, where a returned prompt and follow-ups go back into
   * the draft, or `null` while that composer cannot take them.
   */
  readonly draftAddress: ChatDraftAddress | null;
  readonly profileUserId: string | null;
  /** See {@link InitialChatHandoffDriverOptions.isQueueEditOpen}. */
  readonly isQueueEditOpen: () => boolean;
  readonly replaceDraftContent: (
    address: ChatDraftAddress,
    content: InitialChatHandoff["content"],
    selection: null,
  ) => void;
  readonly retryRevision: string;
  readonly scope: InitialChatHandoffScope;
  /**
   * The handoff's content in the shape this stream takes - see
   * {@link useSeededSend}. `null` while its bytes are still being resolved,
   * which HOLDS the send rather than shipping a document the host cannot
   * resolve.
   */
  readonly seededSend: SeededSend | null;
  readonly preparedActionId: string | null;
  /** What the resend goes out on; see {@link applyInitialChatHandoffStep}. */
  readonly sender: QueuedWriteSender | null;
  readonly state: ChatSessionState;
  readonly readState: () => ChatSessionState;
  readonly step: HandoffStep;
}

/**
 * Whether the composer for this node has nothing the user would miss.
 *
 * `contentIsSubmittable` is the canonical answer - text OR image atoms - and
 * it is deliberately shared so the rule stays in lockstep across surfaces. A
 * plain-text reading of this question calls an attachment-only draft empty,
 * and this guard would then overwrite images the user could have SENT with
 * the restored prompt: the very loss it exists to prevent, on content that
 * cannot be retyped at all.
 *
 * Read live rather than through a subscription: this runs inside an effect
 * that fires on the transition, and a stale read would decide the question
 * with the wrong draft.
 */
export function composerDraftIsEmpty(address: ChatDraftAddress): boolean {
  const draft = selectComposerDraft(
    useComposerDraftStore.getState().drafts,
    address,
  );
  if (draft === undefined) return true;
  return !contentIsSubmittable(draft.content);
}

function matchingDeliveryPhase(
  state: ChatSessionState,
  handoff: InitialChatHandoff,
) {
  const delivery = state.messageDelivery;
  return delivery?.messageId === handoff.messageId
    ? delivery.state.phase
    : null;
}

/**
 * Whether the opening stays once its follow-ups have gone: a new task's until
 * the task can draw it, and a host-owned one while it is prepared, to be drawn
 * until it starts or given back if it never does.
 */
function holdsOpening(
  state: ChatSessionState,
  handoff: InitialChatHandoff | null,
  taskReady: boolean,
): boolean {
  if (handoff === null) return false;
  if (
    handoff.opensNewTask &&
    !taskReady &&
    state.messageDelivery?.state.phase !== "withdrawn"
  )
    return true;
  return (
    handoff.opening !== undefined &&
    matchingDeliveryPhase(state, handoff) === "preparing"
  );
}

/**
 * The follow-ups of an opening go once the host prepares it: the host keeps
 * them through a disconnect and steers them into the opening's turn. A pending
 * opening is still the create's, and holds them here.
 */
function settleFollowUps(
  input: ApplyInitialChatHandoffStepInput,
  handoff: InitialChatHandoff,
  items: readonly TaskFollowUp[],
): boolean {
  const { scope } = input;
  const state = input.readState();
  const owner = handoff.userId;
  if (
    owner === null ||
    input.profileUserId !== owner ||
    scope.hostId !== handoff.hostId ||
    !state.snapshotLoaded ||
    state.connectionStatus !== "open" ||
    connectionChatAccessVerdict(state).kind !== "allowed" ||
    selectInitialChatHandoff(useInitialChatHandoffStore.getState(), scope) !==
      handoff
  )
    return false;
  if (openingStopFor(useInitialChatHandoffStore.getState(), handoff))
    return false;
  const phase = matchingDeliveryPhase(state, handoff);
  if (handoff.opening !== undefined)
    return deliverFollowUps(input, owner, items, handoff);
  if (phase === "pending") return false;
  return phase === "withdrawn"
    ? giveBackFollowUps(input, handoff, items)
    : deliverFollowUps(input, owner, items, handoff);
}

/**
 * The handoff's follow-ups put back in the composer, claimed once for its
 * opening: a pass after a restart that finds them saved there writes nothing
 * again. The claim stays owed until the opening is consumed.
 */
function restoreFollowUps(
  input: ApplyInitialChatHandoffStepInput,
  draftAddress: ChatDraftAddress,
  items: readonly TaskFollowUp[],
): ComposerDraftRestore {
  const result = restoreComposerDraft(
    draftAddress,
    () => restoreTaskFollowUps(draftAddress, items, null),
    followUpsClaim(input),
  );
  if (result !== "refused") releaseRestoredFollowUps(input.handoff, items);
  return result;
}

function followUpsClaim(
  input: ApplyInitialChatHandoffStepInput,
): ChatDraftRestoreClaim | null {
  const messageId = input.handoff?.messageId ?? null;
  return messageId === null
    ? null
    : input.state.draftRestoreClaim("handoff-follow-ups", messageId);
}

function followUpSend(
  item: TaskFollowUp,
  index: number,
  input: ApplyInitialChatHandoffStepInput,
): SeededSend | null {
  const content = item.content ?? {
    type: "doc",
    content: plainTextParagraphs(item.text),
  };
  const sendable = sendableContent(content, NO_FILES);
  if (sendable !== null && hashOnlyImageHashes(content).length === 0)
    return { kind: "ready", content: sendable };
  // Settled items can remain in storage if rewriting the queue failed.
  // Only the action whose bytes were prepared can use this document.
  return index === 0 && input.preparedActionId === item.clientActionId
    ? input.seededSend
    : null;
}

/**
 * Follow-ups that cannot go out, put back in the composer and off the handoff.
 * `false` while that composer cannot take them: kept off it while a queue edit
 * is open, as a withdrawn opening's are, and closing the edit settles them
 * again.
 */
function giveBackFollowUps(
  input: ApplyInitialChatHandoffStepInput,
  handoff: InitialChatHandoff,
  unsent: readonly TaskFollowUp[],
): boolean {
  const { draftAddress } = input;
  if (
    draftAddress === null ||
    input.isQueueEditOpen() ||
    restoreFollowUps(input, draftAddress, unsent) === "refused"
  )
    return false;
  useInitialChatHandoffStore.getState().markFollowUpsSettled(
    handoff,
    unsent.map((item) => item.clientActionId),
  );
  return true;
}

function ownerChangedSince(
  saved: InitialChatHandoff["hostOwner"],
  { hostId }: Pick<InitialChatHandoff, "hostId">,
): boolean {
  return hostId !== null && hostOwnerChanged(saved, hostId);
}

function followUpRun(
  item: TaskFollowUp,
  handoff: InitialChatHandoff,
): Pick<UnsentMessage, "settings" | "accountContext"> {
  const settings = item.settings ?? handoff.settings;
  return {
    settings,
    accountContext:
      item.accountContext ??
      handoff.accountContext ??
      readMessageAccount(settings, handoff.hostId),
  };
}

/** The first of `unsent` and those right behind it that go back with it. */
function followUpsForLastOwner(
  unsent: readonly TaskFollowUp[],
  handoff: InitialChatHandoff,
): readonly TaskFollowUp[] {
  const first = followUpRun(unsent[0], handoff);
  const end = unsent.findIndex(
    (item) =>
      !ownerChangedSince(item.hostOwner, handoff) ||
      !jsonValuesEqual(followUpRun(item, handoff), first),
  );
  return end === -1 ? unsent : unsent.slice(0, end);
}

/** Whether the composer shows what `run` was sent with, and can take it. */
function composerTakesRun(
  input: ApplyInitialChatHandoffStepInput,
  handoff: InitialChatHandoff,
  first: TaskFollowUp,
): boolean {
  const sentWith = followUpRun(first, handoff);
  const shown = input.readState().currentComposerSettings;
  return (
    !input.isQueueEditOpen() &&
    (shown === null || jsonValuesEqual(shown, sentWith.settings)) &&
    jsonValuesEqual(sentWith, followUpRun({ ...first, ...NO_OWN_RUN }, handoff))
  );
}

/** Keeps each of `run` in the chat as "Not sent", and answers those saved. */
function keepFollowUpsNotSent(
  run: readonly TaskFollowUp[],
  handoff: InitialChatHandoff,
  chat: {
    readonly userId: string;
    readonly hostId: string;
    readonly chatId: string;
  },
): readonly TaskFollowUp[] {
  const notSaved = run.findIndex((item) => {
    const content = item.content ?? {
      type: "doc",
      content: plainTextParagraphs(item.text),
    };
    return !keepHeldBackMessage({
      ...followUpRun(item, handoff),
      ...chat,
      epicId: handoff.epicId,
      messageId: item.messageId,
      content,
      restoreContent: content,
      browserAnnotations: [],
      sender: { type: "user", userId: chat.userId },
      sentFromHostId: readLocalHostIdSnapshot(),
      deliveryPolicy: item.deliveryPolicy ?? "after_turn",
      worktreeIntent: null,
      sentAt: Date.now(),
    });
  });
  return notSaved === -1 ? run : run.slice(0, notSaved);
}

/**
 * Takes the front of `unsent` that was typed under an earlier owner off the
 * handoff, and answers what is left: what was typed since still goes. It
 * returns to the composer where that shows the settings it was sent with;
 * otherwise, and while a queue edit has the composer, each message stays in
 * the chat as "Not sent" with its own. `null` while neither can take it, or
 * the shorter queue could not be saved.
 */
function returnFollowUpsForNewOwner(
  input: ApplyInitialChatHandoffStepInput,
  userId: string,
  handoff: InitialChatHandoff,
  unsent: readonly TaskFollowUp[],
): readonly TaskFollowUp[] | null {
  const { hostId, chatId, messageId } = handoff;
  if (hostId === null || chatId === null || messageId === null) return null;
  const changed = followUpsForLastOwner(unsent, handoff);
  const draftAddress = composerTakesRun(input, handoff, changed[0])
    ? input.draftAddress
    : null;
  const inBox = draftAddress !== null;
  // Its own claim: the opening's other follow-ups can still go back later.
  const claim = inBox
    ? input.state.draftRestoreClaim("handoff-follow-ups", changed[0].messageId)
    : null;
  if (
    inBox &&
    !draftTookPrompt(
      restoreComposerDraft(
        draftAddress,
        () => restoreTaskFollowUps(draftAddress, changed, null),
        claim,
      ),
    )
  )
    return null;
  const run = inBox
    ? changed
    : keepFollowUpsNotSent(changed, handoff, { userId, hostId, chatId });
  if (run.length === 0) return null;
  const rest = unsent.slice(run.length);
  releaseRestoredFollowUps(handoff, run);
  const store = useInitialChatHandoffStore.getState();
  store.markFollowUpsSettled(
    handoff,
    run.map((item) => item.clientActionId),
  );
  const saved = store.attachFollowUps(
    input.scope,
    input.nodeId,
    messageId,
    rest,
  );
  if (saved && claim !== null) acknowledgeDesktopDraftRestore(claim);
  if (inBox) tellHostOwnerChanged();
  return saved ? rest : null;
}

/** Reads a follow-up as one that took the chat's own settings. */
const NO_OWN_RUN = { settings: undefined, accountContext: undefined };

function followUpPolicy(
  item: TaskFollowUp,
  steerSupported: boolean,
): ChatQueueDeliveryPolicy {
  return item.deliveryPolicy === "after_safe_point" && steerSupported
    ? "after_safe_point"
    : "after_turn";
}

/** What a follow-up's send takes from it as it was typed. */
function followUpSeed(item: TaskFollowUp, handoff: InitialChatHandoff) {
  return {
    ...(item.desktopDraft === true ? { draftDeliveries: [] } : {}),
    hostOwner: item.hostOwner ?? null,
    messageId: item.messageId,
    clientActionId: item.clientActionId,
    settings: item.settings ?? handoff.settings,
    accountContext: item.accountContext ?? handoff.accountContext,
    worktreeIntent: null,
  };
}

/**
 * Sends the follow-ups in order, and gives back, at their turn, those typed
 * under an earlier owner: the queue is saved only from its front. One that cannot go out puts it and the rest
 * back in the composer; while that composer cannot take them, the unsent
 * suffix stays on the handoff for the next pass, and the opening is not
 * consumed.
 */
function deliverFollowUps(
  input: ApplyInitialChatHandoffStepInput,
  owner: string,
  items: readonly TaskFollowUp[],
  handoff: InitialChatHandoff,
): boolean {
  const { sender } = input;
  for (const [index, item] of items.entries()) {
    const unsent = items.slice(index);
    if (
      sendsAsQueueOwner(sender, owner) &&
      ownerChangedSince(item.hostOwner, handoff)
    ) {
      const rest = returnFollowUpsForNewOwner(input, owner, handoff, unsent);
      return rest === null
        ? keepUnsentFollowUps(input, handoff, unsent, index > 0)
        : deliverFollowUps(input, owner, rest, handoff);
    }
    const live = input.readState();
    if (
      !sendsAsQueueOwner(sender, owner) ||
      live.connectionStatus !== "open" ||
      connectionChatAccessVerdict(live).kind !== "allowed"
    )
      return keepUnsentFollowUps(input, handoff, unsent, index > 0);
    const deliveryPolicy = followUpPolicy(item, live.steerProtocolSupported);
    const prepared = followUpSend(item, index, input);
    if (prepared === null)
      return keepUnsentFollowUps(input, handoff, unsent, index > 0);
    if (prepared.kind === "stopped") {
      if (!giveBackFollowUps(input, handoff, unsent))
        return keepUnsentFollowUps(input, handoff, unsent, index > 0);
      showMessageFilesRefusal(prepared.refusal, "message");
      return true;
    }
    if (openingStopFor(useInitialChatHandoffStore.getState(), handoff))
      return keepUnsentFollowUps(input, handoff, unsent, index > 0);
    const sent = live.sendSeededUserMessage({
      ...followUpSeed(item, handoff),
      content: prepared.content,
      sender: { type: "user", userId: owner },
      deliveryPolicy,
    });
    if (sent !== null) {
      useInitialChatHandoffStore
        .getState()
        .markFollowUpsSettled(handoff, [item.clientActionId]);
      continue;
    }
    if (
      handoff.opening === undefined &&
      giveBackFollowUps(input, handoff, unsent)
    )
      return true;
    return keepUnsentFollowUps(input, handoff, unsent, index > 0);
  }
  return true;
}

/**
 * Leaves `unsent` as the handoff's follow-ups when this pass newly settled a
 * prefix (`settledPrefixInPass`), avoiding a write-reload spin if desktop
 * compaction fails. Always `false`: not settled.
 */
function keepUnsentFollowUps(
  input: ApplyInitialChatHandoffStepInput,
  handoff: InitialChatHandoff,
  unsent: readonly TaskFollowUp[],
  settledPrefixInPass: boolean,
): false {
  if (settledPrefixInPass && handoff.messageId !== null)
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(input.scope, input.nodeId, handoff.messageId, unsent);
  return false;
}

// File preparation may finish after Stop or after a new handoff took its place.
function maySendSeed(
  input: ApplyInitialChatHandoffStepInput,
  row: InitialChatHandoff,
): boolean {
  const state = useInitialChatHandoffStore.getState();
  return (
    !openingStopFor(state, row) &&
    !isOpeningPendingConsume(state, row) &&
    selectInitialChatHandoff(state, input.scope) === row
  );
}

/**
 * A handoff finishes for the account that registered it, once that account
 * signs back in or the app reloads, and never goes out under another
 * (`sendsAsQueueOwner`, asked with no await before the send). Another
 * account's handoff stays persisted under its own key until then.
 */
function applyInitialChatHandoffStep(
  input: ApplyInitialChatHandoffStepInput,
): void {
  switch (input.step.kind) {
    case "noop":
      return;
    case "send":
      sendOpeningSeed(input);
      return;
    case "consume":
      consumeOpening(input, input.step.clientActionId);
      return;
    case "markFailedByAction": {
      useInitialChatHandoffStore
        .getState()
        .markFailedByAction(
          input.scope,
          input.nodeId,
          input.step.clientActionId,
          input.step.reason,
        );
      return;
    }
    case "restoreAndAckFailed":
      restoreRefusedComposerDraft(input, input.step);
      return;
  }
}

function sendOpeningSeed(input: ApplyInitialChatHandoffStepInput): void {
  if (input.handoff === null) return;
  const owner = input.handoff.userId;
  if (owner === null || !sendsAsQueueOwner(input.sender, owner)) return;
  if (
    input.handoff.messageId === null ||
    input.handoff.clientActionId === null
  ) {
    return;
  }
  // Its images are still being resolved, or its files supplied. Holding is
  // the whole point of the `null`: the transition fires again when that
  // settles.
  const { seededSend } = input;
  if (seededSend === null || !maySendSeed(input, input.handoff)) return;
  const live = input.readState();
  if (
    live.connectionStatus !== "open" ||
    connectionChatAccessVerdict(live).kind !== "allowed"
  )
    return;
  const sender: UserMessageSender = { type: "user", userId: owner };
  if (ownerChangedSince(input.handoff.hostOwner, input.handoff)) {
    returnStoppedOpening(live, input, input.handoff, {
      sender,
      reason: HOST_OWNER_CHANGED_MESSAGE,
    });
    return;
  }
  if (seededSend.kind === "stopped") {
    returnStoppedOpening(live, input, input.handoff, {
      sender,
      reason: messageFilesReturnReason(seededSend.refusal),
    });
    return;
  }
  // Reuse the handoff's pre-minted ids so this send reconciles the
  // optimistic seed in place (and matches the host turn-overlap
  // idempotency gate) rather than rendering a second user message.
  const sent = live.sendSeededUserMessage({
    draftDeliveries: input.handoff.draftDeliveries,
    hostOwner: input.handoff.hostOwner ?? null,
    messageId: input.handoff.messageId,
    clientActionId: input.handoff.clientActionId,
    content: seededSend.content,
    browserAnnotations: input.handoff.browserAnnotations,
    accountContext: input.handoff.accountContext,
    sender,
    settings: input.handoff.settings,
    worktreeIntent: input.handoff.worktreeIntent,
  });
  if (sent === null) return;
  useInitialChatHandoffStore
    .getState()
    .markSending(
      input.scope,
      input.nodeId,
      sent.clientActionId,
      sent.messageId,
    );
}

/** Ends an opening that is not to be sent as a refused send ends. */
function returnStoppedOpening(
  live: ChatSessionState,
  input: ApplyInitialChatHandoffStepInput,
  handoff: InitialChatHandoff,
  stop: {
    readonly sender: UserMessageSender;
    readonly reason: string;
  },
): void {
  const { messageId, clientActionId } = handoff;
  if (messageId === null || clientActionId === null) return;
  const { reason } = stop;
  live.returnSeededUserMessage({
    browserAnnotations: handoff.browserAnnotations ?? [],
    draftDeliveries: handoff.draftDeliveries,
    accountContext: handoff.accountContext,
    messageId,
    clientActionId,
    content: handoff.content,
    sender: stop.sender,
    settings: handoff.settings,
    reason,
  });
  useInitialChatHandoffStore
    .getState()
    .markFailedByAction(input.scope, input.nodeId, clientActionId, reason);
}

/** Whether a host-owned opening is far enough along for its follow-ups to go. */
function openingTakesFollowUps(
  input: ApplyInitialChatHandoffStepInput,
  handoff: InitialChatHandoff,
): boolean {
  const live = input.readState();
  if (
    input.scope.hostId !== handoff.hostId ||
    input.profileUserId !== handoff.userId ||
    live.connectionStatus !== "open" ||
    connectionChatAccessVerdict(live).kind !== "allowed"
  )
    return false;
  const phase = matchingDeliveryPhase(live, handoff);
  if (phase === "withdrawn" || handoff.opening?.withdrawn) return false;
  return (
    phase === "preparing" ||
    phase === "started" ||
    handoff.opening?.intent?.kind === "delivered"
  );
}

function needsStorageTurn(
  row: InitialChatHandoff | null,
): row is InitialChatHandoff {
  if (!row) return false;
  return (
    row.sentDraftId !== undefined ||
    (row.opening !== undefined && !desktopUndeliveredSends())
  );
}

function consumeBrowserOpening(
  input: ApplyInitialChatHandoffStepInput,
  handoff: InitialChatHandoff,
  lifetime: DraftOwnerLifetime | null,
): (() => void) | undefined {
  if (
    !supportsExclusiveDraftWrites() ||
    lifetime?.owner !== handoff.userId ||
    (handoff.sentDraftId === undefined &&
      !openingTakesFollowUps(input, handoff))
  )
    return undefined;
  let active = true;
  void requireAccountStorageLock(() => {
    // A sibling's append needs a fresh render to prepare its own image bytes.
    if (
      !active ||
      !draftOwnerLifetimeCurrent(lifetime) ||
      !sendsAsQueueOwner(input.sender, handoff.userId) ||
      refreshInitialHandoff(input.scope, false) !== handoff ||
      !draftOwnerLifetimeCurrent(lifetime)
    )
      return;
    consumeOpening(input, null);
  }).catch(() => {
    // Keep the queue for a later delivery pass if storage is unavailable.
  });
  return () => {
    active = false;
  };
}

/**
 * Last failed persistence write for this mounted driver's opening handoff, so
 * a desktop reload of the exact same unchanged record after a persistent save
 * failure does not spin the driver in a tight write-reload loop. Cleared when
 * persistence succeeds, when the opening disappears or changes identity, or on
 * unmount.
 */
interface FailedOpeningPersist {
  readonly persistKey: string;
  readonly kind: "clear-follow-ups" | "consume";
  readonly handoffSignature: string;
  readonly retryRevision: string;
  readonly acceptedActions: ChatSessionState["acceptedActions"];
  readonly messages: ChatSessionState["messages"];
  readonly messageDelivery: ChatSessionState["messageDelivery"];
}

function openingPersistKey(
  input: ApplyInitialChatHandoffStepInput,
  handoff: InitialChatHandoff,
): string {
  const { hostId, userId, epicId } = input.scope;
  return JSON.stringify([
    hostId,
    userId,
    epicId,
    input.nodeId,
    handoff.messageId,
  ]);
}

function sameFailedPersistState(
  failed: FailedOpeningPersist,
  next: FailedOpeningPersist,
): boolean {
  return (
    failed.persistKey === next.persistKey &&
    failed.kind === next.kind &&
    failed.handoffSignature === next.handoffSignature &&
    failed.retryRevision === next.retryRevision &&
    failed.acceptedActions === next.acceptedActions &&
    failed.messages === next.messages &&
    failed.messageDelivery === next.messageDelivery
  );
}

function clearHeldFollowUps(
  input: ApplyInitialChatHandoffStepInput,
  handoff: InitialChatHandoff,
  claim: ChatDraftRestoreClaim | null,
): boolean {
  if (handoff.messageId === null) return false;
  const cleared = useInitialChatHandoffStore
    .getState()
    .attachFollowUps(input.scope, input.nodeId, handoff.messageId, []);
  if (cleared && claim !== null) acknowledgeDesktopDraftRestore(claim);
  return cleared;
}

function persistOpeningSettlement(
  input: ApplyInitialChatHandoffStepInput,
  handoff: InitialChatHandoff,
  claim: ChatDraftRestoreClaim | null,
  actionId: string | null,
): void {
  const attempt: FailedOpeningPersist = {
    persistKey: openingPersistKey(input, handoff),
    kind: input.holdOpeningConsume ? "clear-follow-ups" : "consume",
    handoffSignature: JSON.stringify(handoff),
    retryRevision: input.retryRevision,
    acceptedActions: input.state.acceptedActions,
    messages: input.state.messages,
    messageDelivery: input.state.messageDelivery,
  };
  const previousFailure = input.failedPersistRef.current;
  if (
    previousFailure !== null &&
    sameFailedPersistState(previousFailure, attempt)
  )
    return;
  if (
    previousFailure !== null &&
    previousFailure.persistKey !== attempt.persistKey
  ) {
    input.failedPersistRef.current = null;
  }
  const persisted = input.holdOpeningConsume
    ? clearHeldFollowUps(input, handoff, claim)
    : useInitialChatHandoffStore.getState().consume(input.scope);
  if (!persisted) {
    input.failedPersistRef.current = attempt;
    return;
  }
  input.failedPersistRef.current = null;
  if (input.holdOpeningConsume) return;
  if (claim !== null) acknowledgeDesktopDraftRestore(claim);
  if (actionId !== null) input.state.ackAcceptedAction(actionId);
}

function writableUploadSession(live: ChatSessionState): boolean {
  return (
    live.snapshotLoaded &&
    live.connectionStatus === "open" &&
    live.transcriptBaselineEpoch === live.connectionEpoch &&
    live.accessVerdictEpoch === live.connectionEpoch &&
    connectionChatAccessVerdict(live).kind === "allowed" &&
    live.access?.canAct === true
  );
}

/** A stopped local upload has never sent this fallback. Its prompt and
 * unsent queue belong to one draft write, even when the composer remounts. */
function returnUnsentOpening(
  input: ApplyInitialChatHandoffStepInput,
  handoff: InitialChatHandoff,
  items: readonly TaskFollowUp[],
  actionId: string | null,
): boolean {
  const stop = interruptedOpening(
    useInitialChatHandoffStore.getState(),
    handoff,
  );
  if (!stop) return false;
  const live = input.readState();
  if (!stop.queueCancelled && stop.hasHostWork(live)) {
    stop.resume(live);
    return true;
  }
  const { draftAddress, profileUserId } = input;
  if (
    !draftAddress ||
    input.isQueueEditOpen() ||
    (!stop.queueCancelled && handoff.status !== "waitingChat") ||
    profileUserId === null ||
    profileUserId !== handoff.userId ||
    input.scope.hostId !== handoff.hostId ||
    !sendsAsQueueOwner(input.sender, profileUserId) ||
    !writableUploadSession(live)
  )
    return true;
  const claim = followUpsClaim(input);
  const result = restoreComposerDraft(
    draftAddress,
    () => {
      const empty = composerDraftIsEmpty(draftAddress);
      restoreTaskFollowUps(draftAddress, items, handoff.content);
      if (empty)
        restoreComposerDraftIdentity(draftAddress, handoff, profileUserId);
      useComposerDraftStore
        .getState()
        .restoreBrowserAnnotations(
          draftAddress,
          handoff.browserAnnotations ?? [],
        );
    },
    claim,
  );
  if (result === "refused") return true;
  stop.returned = true;
  if (stop.queueCancelled) stop.finish(false);
  else live.adoptOpeningStop(stop);
  releaseRestoredFollowUps(handoff, items);
  useInitialChatHandoffStore.getState().markFollowUpsSettled(
    handoff,
    items.map((item) => item.clientActionId),
  );
  persistOpeningSettlement(input, handoff, claim, actionId);
  return true;
}

function consumeOpening(
  input: ApplyInitialChatHandoffStepInput,
  actionId: string | null,
): void {
  const handoff = input.handoff;
  const store = useInitialChatHandoffStore.getState();
  // A press since this render can have attached a follow-up to this very
  // action. Leave the new record for its own driver pass.
  if (
    handoff === null ||
    selectInitialChatHandoff(store, input.scope) !== handoff
  )
    return;
  if (openingStopFor(store, handoff)) return;
  if (handoff.opening !== undefined && !openingTakesFollowUps(input, handoff))
    return;
  const followUps = handoff.followUps?.length ? handoff.followUps : null;
  if (input.holdOpeningConsume && followUps === null) return;
  const unsettled =
    followUps === null ? [] : selectUnsettledFollowUps(store, handoff);
  if (returnUnsentOpening(input, handoff, unsettled, actionId)) return;
  if (unsettled.length > 0 && !settleFollowUps(input, handoff, unsettled))
    return;
  const claim =
    followUps === null && selectSettledFollowUpIds(store, handoff) === undefined
      ? null
      : followUpsClaim(input);
  persistOpeningSettlement(input, handoff, claim, actionId);
}

/** An empty list means an ordinary restoration. `null` leaves the handoff in
 * charge: another pane owns the edit or the saved queue changed. Read only:
 * the follow-ups leave the handoff once the composer has them. */
function refusedFollowUps(
  input: ApplyInitialChatHandoffStepInput,
  clientActionId: string,
  editing: boolean,
): readonly TaskFollowUp[] | null {
  const { handoff, nodeId, scope } = input;
  if (
    handoff?.chatId !== nodeId ||
    handoff.clientActionId !== clientActionId ||
    handoff.messageId === null ||
    !handoff.followUps?.length
  )
    return [];
  const store = useInitialChatHandoffStore.getState();
  if (editing || selectInitialChatHandoff(store, scope) !== handoff)
    return null;
  return handoff.followUps;
}

/**
 * Whether a refused send's restoration waits for a later pass while the
 * handoff's own transitions go on: a queue edit is open (none of those
 * transitions writes the composer while it is), the composer takes no restore
 * yet, main still holds the draft it hands back, or main put it back in this
 * composer's slot and the projection here does not show it yet.
 */
function refusedSendHeld(
  restoration: FailedSendRestorationState | null,
  draftAddress: ChatDraftAddress | null,
  editing: boolean,
): boolean {
  if (restoration === null) return false;
  return (
    editing ||
    draftAddress === null ||
    readRefusedHandBack(restoration, draftAddress) === null
  );
}

interface RefusedHandBack {
  readonly handBack: MainDraftHandBack | null;
  /**
   * `shown`: main put the prompt back in the slot this composer writes and
   * the projection here bears it. `elsewhere`: main cleared it, or put it in
   * a slot this composer does not show. `null`: main handed nothing back.
   */
  readonly handedBack: "shown" | "elsewhere" | null;
}

/**
 * Main's hand-back of a refused send as the composer at `draftAddress` takes
 * it, read again from main. `null` while it waits: main still holds the
 * draft, or put it in this composer's slot and the projection here does not
 * show it yet.
 */
function readRefusedHandBack(
  restoration: FailedSendRestorationState,
  draftAddress: ChatDraftAddress,
): RefusedHandBack | null {
  const handBack = peekMainDraftHandBack(
    restoration.messageId,
    restoration.clientActionId,
  );
  if (handBack === null) return { handBack, handedBack: null };
  if (handBack.outcome === "held") return null;
  if (handBack.outcome === "cleared")
    return { handBack, handedBack: "elsewhere" };
  const shown = composerShowsHandBack(draftAddress, handBack);
  if (shown === "pending") return null;
  return { handBack, handedBack: shown === "shown" ? "shown" : "elsewhere" };
}

/**
 * Takes the follow-ups {@link refusedFollowUps} read off the handoff, now the
 * composer has them. `false` when the handoff refused: they stay on it.
 */
function releaseRefusedFollowUps(
  input: ApplyInitialChatHandoffStepInput,
): boolean {
  const { handoff } = input;
  if (handoff === null || handoff.messageId === null) return false;
  return useInitialChatHandoffStore
    .getState()
    .attachFollowUps(input.scope, input.nodeId, handoff.messageId, []);
}

/**
 * What a refused send already wrote into the composer, per handoff action,
 * until it settles: a pass whose follow-ups the handoff would not release
 * settles on a later pass without writing them, or the prompt, twice.
 */
const writtenRefusedSends = new Map<string, ComposerDraftRestore | "kept">();

function refusedSendKey(
  input: ApplyInitialChatHandoffStepInput,
  clientActionId: string,
): string {
  const { hostId, userId, epicId } = input.scope;
  return JSON.stringify([hostId, userId, epicId, input.nodeId, clientActionId]);
}

/**
 * Puts a refused send back: the prompt (unless main handed it back itself)
 * and the handoff's follow-ups, into the composer at one slot. Nothing is
 * consumed until that lands; a restore main refused, a hand-back main still
 * holds, or one put back in this composer's slot that its projection does not
 * show yet, leaves the restoration pending for a later pass.
 */
function restoreRefusedComposerDraft(
  input: ApplyInitialChatHandoffStepInput,
  step: Extract<HandoffStep, { kind: "restoreAndAckFailed" }>,
): void {
  const { draftAddress } = input;
  const { restoration } = step;
  // Another pane's driver on the same chat can settle it earlier in the same
  // commit.
  if (
    draftAddress === null ||
    input.state.failedSendRestoration !== restoration
  )
    return;
  const { clientActionId, messageId } = restoration;
  const back = readRefusedHandBack(restoration, draftAddress);
  if (back === null) return;
  const { handBack, handedBack } = back;
  const editing = input.isQueueEditOpen();
  const queued = refusedFollowUps(input, clientActionId, editing);
  if (queued === null) return;
  const key = refusedSendKey(input, clientActionId);
  // Claimed once per send, so a pass after a restart that finds the write
  // saved does not write it again; owed until the follow-ups are released.
  const claim = input.state.draftRestoreClaim("refused-send", clientActionId);
  const written =
    writtenRefusedSends.get(key) ??
    writeRefusedPrompt({
      input,
      restoration,
      draftAddress,
      queued,
      handedBack,
      editing,
      claim,
    });
  if (written !== "kept" && !draftTookPrompt(written)) return;
  writtenRefusedSends.set(key, written);
  if (queued.length > 0) {
    releaseRestoredFollowUps(input.handoff, queued);
    if (!releaseRefusedFollowUps(input)) return;
  }
  writtenRefusedSends.delete(key);
  if (claim !== null) acknowledgeDesktopDraftRestore(claim);
  if (handBack?.outcome === "cleared")
    // Cleared on purpose: nothing went back, and nothing is said.
    input.state.ackRetainedRejectedSend(clientActionId);
  else if (written === "kept" || handedBack === "elsewhere")
    // A newer draft or an active queue edit keeps the composer, or main holds
    // the prompt in a slot this composer does not show. Either way the
    // prompt stays in its recovery notice rather than being called restored.
    input.state.stateFailedSendRestoration(clientActionId);
  else input.state.ackFailedSendRestoration(clientActionId);
  // Last: the session reads it to know where main left the prompt.
  consumeMainDraftHandBack(messageId, clientActionId);
}

/**
 * Writes what the composer takes back of a refused send, all at one slot: the
 * follow-ups, and the prompt with its identity and annotations unless main
 * handed it back itself (`handedBack`). Behind a hand-back this composer
 * shows, the follow-ups go after it, in order. `kept`, with nothing written,
 * when a newer draft keeps the composer and there is no follow-up to return.
 */
function writeRefusedPrompt(back: {
  readonly input: ApplyInitialChatHandoffStepInput;
  readonly restoration: FailedSendRestorationState;
  readonly draftAddress: ChatDraftAddress;
  readonly queued: readonly TaskFollowUp[];
  readonly handedBack: "shown" | "elsewhere" | null;
  readonly editing: boolean;
  readonly claim: ChatDraftRestoreClaim | null;
}): ComposerDraftRestore | "kept" {
  const { input, restoration, draftAddress, queued, handedBack } = back;
  if (queued.length === 0) {
    if (handedBack !== null) return "restored";
    if (back.editing || !composerDraftIsEmpty(draftAddress)) return "kept";
  }
  return restoreComposerDraft(
    draftAddress,
    () => {
      if (handedBack === "shown") {
        input.replaceDraftContent(
          draftAddress,
          appendBlocks(
            readComposerDraftSnapshot(draftAddress).content,
            taskFollowUpBlocks(queued),
          ),
          null,
        );
        return;
      }
      // Asked of the draft each write is made over: a sibling's typing since
      // is kept behind the prompt, and lends it no identity.
      const empty = !back.editing && composerDraftIsEmpty(draftAddress);
      if (queued.length > 0)
        restoreTaskFollowUps(
          draftAddress,
          queued,
          handedBack === null ? restoration.content : null,
        );
      else
        input.replaceDraftContent(
          draftAddress,
          mergedIntoDraft(
            restoration.content,
            readComposerDraftSnapshot(draftAddress).content,
          ),
          null,
        );
      if (handedBack !== null) return;
      if (empty)
        restoreComposerDraftIdentity(
          draftAddress,
          restoration,
          input.profileUserId,
        );
      useComposerDraftStore
        .getState()
        .restoreBrowserAnnotations(
          draftAddress,
          restoration.browserAnnotations,
        );
    },
    back.claim,
  );
}
