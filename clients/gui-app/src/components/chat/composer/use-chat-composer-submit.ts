import { occupyChatDraft } from "@/stores/chats/pending-queue-moves";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";
import { useStore } from "zustand";
import type { ComposerImageJobs } from "@/lib/composer/composer-image-jobs";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import type {
  ChatActiveTurn,
  ChatQueueDeliveryPolicy,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";

import { useChatStore } from "@/stores/composer/chat-store";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { toast } from "sonner";

import { appLogger } from "@/lib/logger";
import { parkReconnectDraft } from "@/hooks/chats/reconnect-draft-return";
import {
  type QueuedMessageStages,
  QueuedMessageStagesContext,
} from "@/components/chat/queued-message-stages";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import {
  appendImageAttachmentAtoms,
  containsImageAtoms,
  hashOnlyImageHashes,
  inlineHashOnlyImageBytes,
} from "@/lib/composer/image-atoms";
import { containsFileAttachments } from "@/lib/composer/file-attachments";
import {
  messageFiles,
  NO_FILES,
  suppliedOrTold,
  type MessageFilesOutcome,
  type SuppliedFiles,
} from "@/lib/composer/message-files";
import { NO_HOST_HELD_HASHES } from "@/lib/composer/host-held-image-hashes";
import { submitHostHeldImageHashes } from "@/lib/composer/submit-host-held-image-hashes";
import {
  captureComposerSubmitGeneration,
  submitAccountChangedOnHost,
  type ComposerSubmitAccount,
} from "@/lib/composer/composer-submit-generation";
import { reinlineRefusedSendContent } from "@/lib/drafts/draft-image-retry-content";
import { currentDraftBlobOwnerId } from "@/lib/drafts/draft-blob-transport";
import {
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  holdComposerContentImageRoots,
  releaseComposerContentImageRoots,
  withHeldComposerContentImageRoots,
} from "@/lib/composer/composer-content-image-roots";
import {
  draftImageInliningNeeded,
  prepareDraftImageInlining,
} from "@/lib/drafts/draft-image-inlining";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import {
  resolveAnnotationImageAtoms,
  type AnnotationImageAtom,
} from "@/lib/composer/annotation-image-atoms";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import type { ChatSendRestore } from "@/stores/chats/chat-session-store";
import {
  buildAttachmentsFromJSONContent,
  buildSubmittedChatJSONContent,
  extractPlainTextFromComposerJSONContent,
} from "@/lib/composer/tiptap-json-content";
import { normalizeComposerContent } from "@/lib/composer/composer-content-normalizer";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import {
  composerModelUnresolved,
  composerSendRefusal,
} from "@/lib/chats/composer-send-gates";
import {
  decideSteerSettings,
  type AgentSwitch,
} from "@/lib/chats/decide-steer-settings";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  resolveSubmitDeliveryPolicy,
  type ChatComposerSubmitSource,
} from "@/lib/chats/resolve-steer-submit";
import {
  startsSidePrompt,
  splitLeadingSideChatCommand,
  type SideChatCommandName,
} from "@/lib/chats/side-chat-command";
import type { ComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import {
  stillReadyAfterCapture,
  type ComposerToolbarStore,
  type ComposerToolbarState,
} from "@/stores/composer/composer-toolbar-store";
import type { Attachment } from "@/lib/composer/types";
import type { JsonContent } from "@traycer/protocol/common/registry";

import type { ComposerSendNotice } from "@/components/home/composer/composer-send-notice-context";
import type { ChatComposerSubmitInput } from "./chat-composer";
import type { ComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import type { ComposerPromptEditorHandle } from "./composer-prompt-editor";
import { clearChatComposerDraft } from "./clear-chat-composer-draft";
import { readDisplayedComposerDraftId } from "./composer-displayed-draft";
import { captureComposerDraftDeliveries } from "@/lib/drafts/draft-mirror-coordinator";
import type { DesktopDraftDelivery } from "@/lib/persist/landing-sends-port";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";

import { useDraftHandover, type HandoverStatus } from "./use-draft-handover";

/**
 * A default steer the running turn can't take goes after the turn instead:
 * in a bot's or a thread's chat, a person's send never asks before ending a
 * turn, and the save of a queued message's edit is only a save. Every other
 * policy is kept.
 */
function defaultSteerOrNextTurn(input: {
  readonly policy: ChatQueueDeliveryPolicy;
  readonly steerByDefault: boolean;
  readonly wouldRestart: () => boolean;
}): ChatQueueDeliveryPolicy {
  return input.steerByDefault &&
    input.policy === "after_safe_point" &&
    input.wouldRestart()
    ? "auto"
    : input.policy;
}

interface LocalStop {
  readonly id: string;
  readonly epoch: number;
}

// A remote Stop has no acknowledgement in this composer. Never adopt a
// previous acceptance just because a newly opened chat says "stopping".
function observedLocalStop(
  previous: LocalStop | undefined,
  stop: NonNullable<QueuedMessageStages["stop"]>,
): LocalStop | undefined {
  if (
    previous?.epoch === stop.epoch &&
    (stop.pendingId
      ? stop.pendingId === previous.id
      : stop.accepted(previous.id))
  )
    return previous;
  return stop.pendingId ? { id: stop.pendingId, epoch: stop.epoch } : undefined;
}

function stopDisposition(
  press: LocalStop,
  stop: QueuedMessageStages["stop"],
  waiting: boolean,
) {
  if (stop?.epoch !== press.epoch) return "drop";
  if (stop.pendingId)
    return waiting && stop.pendingId === press.id ? "wait" : "drop";
  if (!stop.accepted(press.id)) return "drop";
  return waiting ? "wait" : "send";
}

/**
 * Gives the computer that is to run the message its files, or answers `null`
 * while the message would be held for one: it takes that step on delivery. A
 * side chat waits, unsent, for a sleeping sandbox alone.
 */
export type ComposerFilesSupply = (
  content: JsonContent,
  press: WritePress,
  toSideChat: boolean,
) => Promise<MessageFilesOutcome> | null;

const UNCONFIRMED_SEND = "Couldn't confirm the send. Try again.";

interface UseChatComposerSubmitArgs {
  /** Which engine this bound chat checked. Undefined when both actions use the default. */
  readonly sidePrompt?: boolean | undefined;
  readonly editorReadyTick?: number;
  readonly activeBox?: boolean;
  readonly readBoxRevision?: () => number;
  readonly taskId: string;
  /** This composer's chat in its task: where its draft is kept. */
  readonly draftAddress: ChatDraftAddress;
  /**
   * Whether the draft is kept in the store at `draftAddress`: not while the
   * box waits for its chat (`openingDraft`), whose accepted send clears only
   * the editor.
   */
  readonly draftStored: boolean;
  /**
   * The box takes text only: it sends its text as written, a leading `/name`
   * included, and reads nothing of the chat's stored draft.
   */
  readonly textOnly: boolean;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly pickerStore: ComposerPickerStore;
  /**
   * Toolbar settings source. Read via `getState()` at submit time (the
   * sanctioned escape hatch) so this callback stays referentially stable
   * across model/permission/reasoning changes. This also owns the
   * model-resolution gate: an empty slug is the transient "catalog still
   * loading" marker and must never reach the wire as `model: ""` - the
   * editor's Enter handler calls this directly, bypassing the send button's
   * `canSubmit` gate, so the block is checked here.
   */
  readonly toolbarStore: ComposerToolbarStore;
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  /**
   * Whether the running turn's harness supports same-turn steering, projected
   * from the host `activeTurn.sameTurnSteeringSupported` capability. Gates
   * whether a `Mod-Enter` steers or falls back to plain queueing (decision 5).
   */
  readonly steerCapable: boolean;
  /** App-wide opt-out preference (default ON - decision 17). */
  readonly steerEnabled: boolean;
  /**
   * A bot's or a thread's chat: every send while a turn runs is steered into
   * it, whichever key sent it, and nothing asks. A send that switches folders
   * runs after the turn instead, and so does one with other settings on a
   * host that does not end the turn for it.
   */
  readonly steerByDefault?: boolean;
  /** Whether a folder change is staged to ride the next send. */
  readonly hasStagedWorktreeIntent?: () => boolean;
  /**
   * Whether the tab's negotiated `chat.subscribe` protocol version understands
   * `after_safe_point` (host handshake minor >= 5). `false` degrades `Mod-Enter`
   * to plain-Enter queueing so a new renderer never steers a released <=1.4 host
   * that predates same-turn steering.
   */
  readonly steerProtocolSupported: boolean;
  /**
   * Reads the live active turn at submit time (not a reactive prop) so the
   * settings-drift comparison never re-creates this callback per streamed
   * token - mirrors `steerQueuedItemNow`'s live-turn read.
   */
  readonly getActiveTurnForSteer: () => ChatActiveTurn | null;
  readonly hasPendingApprovals: boolean;
  readonly sendDisabled: boolean | undefined;
  /**
   * The reason shown in the composer's tooltip or status line. An attempted
   * send blocked by `sendDisabled` or `workspaceBlocked` shows it.
   * `null` when there is no hint.
   */
  readonly sendDisabledHint: string | null;
  /**
   * The tooltip of a Send that is off, which says `sendDisabledHint`. A toast
   * says the hint where this is `null` or no Send has joined it.
   */
  readonly sendNoticeRef: RefObject<ComposerSendNotice | null> | null;
  /**
   * True when the bound workspace folder can't back a turn (none linked, or
   * the host resolved no existing folder). The editor's Enter handler calls
   * this directly, bypassing the send button's `canSubmit` gate, so the block
   * is re-checked here.
   */
  readonly workspaceBlocked: boolean;
  readonly imagesUnsupported: boolean;
  readonly attachmentPreparationPending: boolean;
  readonly imageJobs?: ComposerImageJobs | undefined;
  readonly isIngestingImages?: boolean;
  /**
   * Takes the submitted draft. `true` means it was sent and the composer
   * clears; `false` keeps the text (a refusal). A promise means the tile is
   * asking the person first - the "Send in the new folder?" dialog - and
   * settles the same way once they answer: the draft stays put until then.
   */
  readonly onSubmitMessage:
    | ((input: ChatComposerSubmitInput) => boolean | Promise<boolean>)
    | null;
  /**
   * Handles a prompt that leads with `/btw` / `/side`
   * (`lib/chats/side-chat-command.ts`): fork the chat and ask the remainder
   * there, instead of sending it here. Returning `false` keeps the composer
   * text, exactly like a refused `onSubmitMessage`; a promise keeps it until
   * the side chat is made and clears it only then, so a create that fails
   * leaves the question in place. `null` where there is no chat to fork; the
   * prompt then goes through the ordinary send untouched.
   */
  readonly onSideChat:
    | ((input: ChatComposerSideChatInput) => boolean | Promise<boolean>)
    | null;
  /**
   * The host this composer submits to - its tab's host, which is also the host
   * its draft mirror uploaded blobs to. That equivalence is what makes
   * `drafts.readBlob` the right second leg when submit has to resolve a
   * hash-only image node's bytes.
   */
  readonly targetHostId: string | null;
  /**
   * The queued prompt this composer is currently editing, or `null` for an
   * ordinary send. Part of the submit INTENT: `onSubmitMessage`'s destination
   * is chosen from this id, so a preparation that started while editing Q must
   * not deliver into whatever the composer is pointed at when it finishes.
   */
  readonly queueEditTargetId: string | null;
  /**
   * Whether THIS chat's live stream can materialize a hash-only draft image at
   * send (`chat.subscribe` 1.12 capability). The gate is per-session and
   * not app-wide: one host can serve one chat on a bridging stream and another
   * on a 1.9 one.
   *
   * A GETTER bound to the session store, deliberately - the same shape as
   * `getActiveTurnForSteer`, and for a sharper version of the same reason. A
   * render prop is a value from the last COMMITTED render, and a ref refreshed
   * in an effect is the last committed EFFECT; neither is the store. A stream
   * transition to a non-bridging session queued between two microtasks of an
   * image preparation is visible in the store and not yet in either copy, and
   * the final required-hash read then authorizes a bare hash on a stream that
   * cannot resolve it. Reading the store at the decision is the only version
   * of this that is true when it is asked.
   */
  readonly getDraftBlobBridgeSupported: () => boolean;
  readonly supplyFiles: ComposerFilesSupply;
  readonly getQueuedSteerRestartConfirmationSupported?: () => boolean;
  /**
   * Reads the live session: a steer with other settings ends the running turn
   * (`true`) rather than running after it. Absent reads as `false`.
   */
  readonly getSteerWithOtherSettingsEndsTurn?: () => boolean;
}

export interface ChatComposerSideChatInput {
  /** Which of the two names was typed; it picks the side chat's title prefix. */
  readonly command: SideChatCommandName;
  readonly browserAnnotations?: readonly BrowserAnnotationRecord[];
  /** The prompt with the command token stripped; may be empty (bare `/btw`). */
  readonly content: JsonContent;
  readonly files: SuppliedFiles;
  readonly settings: ChatRunSettings;
  readonly draftDeliveries?: readonly DesktopDraftDelivery[];
}

/**
 * What a staged steer with other settings asks: whether to run after the turn
 * (`runs_next`), to end the turn (`ends_turn`, where Wait queues it), or to
 * end the turn for a queued message's edit (`edit_steer`).
 */
type SteerConflictQuestion = "runs_next" | "ends_turn" | "edit_steer";

/**
 * Whether a steer's settings are this composer's to ask about: not in a bot's
 * or a thread's chat, which never asks, and not for a queued message's edit
 * on a host that asks about it itself.
 */
function steerMayAsk(input: {
  readonly deliveryPolicy: ChatQueueDeliveryPolicy;
  readonly steerCapable: boolean;
  readonly steerByDefault: boolean;
  readonly queueEdit: boolean;
  readonly hostAsksForEdit: (() => boolean) | undefined;
}): boolean {
  return (
    input.deliveryPolicy === "after_safe_point" &&
    input.steerCapable &&
    !input.steerByDefault &&
    !(input.queueEdit && input.hostAsksForEdit?.() === true)
  );
}

/** The question to ask, or `null` where the person asked not to be asked. */
function steerConflictQuestion(input: {
  readonly queueEdit: boolean;
  readonly endsTurn: boolean;
}): SteerConflictQuestion | null {
  if (!input.queueEdit && !input.endsTurn) return "runs_next";
  if (!useSettingsStore.getState().askBeforeEndingTurn) return null;
  return input.queueEdit ? "edit_steer" : "ends_turn";
}

/** What the dialog shows; kept after it closes so its closing frames don't change. */
interface SteerConflictAsked {
  readonly question: SteerConflictQuestion;
  readonly changed: ReadonlyArray<string>;
  readonly agentSwitch: AgentSwitch | null;
}

// An explicit pick while files load must not turn the original automatic
// choice into an explicit one when desktop first sees the draft.
function automaticAccountAtPress(
  toolbar: ComposerToolbarState,
  hostId: string | null,
): ComposerSubmitAccount | null {
  return toolbar.catalog.defaultsSignedOutAccount === true &&
    !toolbar.accountChosen
    ? { ...toolbar.selection, hostId }
    : null;
}

interface PendingSteerConflict {
  readonly draftStillCurrent: () => boolean;
  readonly automaticAccount: ComposerSubmitAccount | null;
  readonly press: WritePress;
  // The submit INTENT only - deliberately NOT the resolved `deliveryPolicy`. The
  // policy is re-resolved from the CURRENT connection/turn state at confirmation
  // time (see `onRestart`), so a host reconnect/downgrade or turn-end while the
  // dialog is open can never let a stale `after_safe_point` slip past the
  // negotiated gate.
  readonly content: JsonContent;
  readonly files: SuppliedFiles;
  readonly contentText: string;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly restore: ChatSendRestore;
  readonly settings: ChatRunSettings;
  // The turnId this consent was DISPLAYED for. The composer persists across turn
  // replacement, so a dialog opened for turn T1 must never confirm into a
  // successor T2: at confirm time `onRestart` re-reads the live turn and only
  // steers/restarts when it is still this same turn. `null` when the drift was
  // computed against no active turn (defensive; a real interrupt_restart drift
  // always has one).
  readonly originTurnId: string | null;
  // Whether the line ended the turn for this send when the question was
  // shown. A restart answer is honoured only while it still does, so a
  // "runs next" question can never end the turn, nor the reverse.
  readonly endsTurn: boolean;
}

export interface ChatComposerSubmitResult {
  readonly hasPendingPress: () => boolean;
  readonly canWaitForStop: boolean;
  readonly handover: HandoverStatus;
  readonly submitDraft: (source: ChatComposerSubmitSource) => void;
  readonly annotationPreparationPending: boolean;
  /**
   * Confirm-dialog state for a `Mod-Enter` steer whose settings differ from the
   * running turn's baked settings (decision 6). Open means the send is staged
   * behind an interrupt-and-restart confirmation; the composer text is kept
   * until the user confirms or cancels.
   */
  readonly steerConflict: {
    readonly open: boolean;
    readonly changed: ReadonlyArray<string>;
    readonly agentSwitch: AgentSwitch | null;
    /** The send runs after the turn rather than ending it. */
    readonly runsNext: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly onRestart: () => void;
    /** Wait sends it after the turn; `null` where Wait only closes. */
    readonly onWait: (() => void) | null;
  };
}

export function useChatComposerSubmit(
  args: UseChatComposerSubmitArgs,
): ChatComposerSubmitResult {
  const {
    taskId,
    sidePrompt,
    activeBox,
    readBoxRevision,
    editorReadyTick,
    draftAddress,
    draftStored,
    textOnly,
    editorRef,
    pickerStore,
    toolbarStore,
    activeTurnStatus,
    steerCapable,
    steerEnabled,
    steerByDefault = false,
    hasStagedWorktreeIntent,
    steerProtocolSupported,
    getActiveTurnForSteer,
    hasPendingApprovals,
    sendDisabled,
    sendDisabledHint,
    sendNoticeRef,
    workspaceBlocked,
    imagesUnsupported,
    attachmentPreparationPending,
    imageJobs,
    isIngestingImages,
    onSubmitMessage,
    onSideChat,
    targetHostId,
    queueEditTargetId,
    getDraftBlobBridgeSupported,
    supplyFiles,
    getQueuedSteerRestartConfirmationSupported,
    getSteerWithOtherSettingsEndsTurn,
  } = args;
  // The stored draft this submit reads: none for a box that takes text only,
  // whose draft is its editor's text and nothing else.
  const storedDraft = textOnly ? undefined : draftAddress;
  const appendMessage = useChatStore((state) => state.appendMessage);
  const takeWritePress = useWritePress();
  const { connectionStatus, stop } = use(QueuedMessageStagesContext);
  const gates = {
    activeTurnStatus,
    hasPendingApprovals,
    sendDisabled,
    workspaceBlocked,
    imagesUnsupported,
    attachmentPreparationPending,
  };
  const gate = composerSendRefusal(gates);
  // Stop alone can defer a new Send. A real refusal never becomes a send
  // just because the connection or permission later comes back.
  const waitingForStop =
    gate === "stopping" &&
    queueEditTargetId === null &&
    composerSendRefusal({ ...gates, activeTurnStatus: null }) === null;
  // LIVE, for the same reason `submitBlockedRef` is: the re-checks that run
  // after an awaited read log from a continuation that holds the closure of the
  // render that started it, and the stream going away is exactly what it is
  // there to name.
  const liveSendBlockRef = useRef({
    connectionStatus,
    gate,
    sendDisabledHint,
  });
  useLayoutEffect(() => {
    liveSendBlockRef.current = {
      connectionStatus,
      gate,
      sendDisabledHint,
    };
  }, [connectionStatus, gate, sendDisabledHint]);
  // When the last refused-submit line was written, for the window above.
  const lastRefusedSubmitLogAt = useRef<number | null>(null);
  const refusedSubmitLogDue = useCallback((): boolean => {
    const last = lastRefusedSubmitLogAt.current;
    return last === null || Date.now() - last >= REFUSED_SUBMIT_LOG_WINDOW_MS;
  }, []);
  const noteRefusedSubmit = useCallback(
    (stage: RefusedSubmitStage): void => {
      const live = liveSendBlockRef.current;
      const tooltip =
        live.sendDisabledHint === null
          ? null
          : (sendNoticeRef?.current ?? null);
      tooltip?.open();
      if (!refusedSubmitLogDue()) return;
      lastRefusedSubmitLogAt.current = Date.now();
      let reason: string | null = live.gate;
      if (stage === "not-accepted" || stage === "preparing") reason = stage;
      else if (
        live.gate === "send-disabled" &&
        live.connectionStatus !== "open"
      )
        reason = "stream-not-open";
      // Ids and a status only - never the draft, and no account identifier.
      appLogger.info("[composer] submit refused: send disabled", {
        chatId: taskId,
        hostId: targetHostId,
        connectionStatus: live.connectionStatus,
        reason,
        stage,
      });
      // The same refusal, said to the user where no tooltip says it. Shares
      // the log's window, so a held Enter raises one notice, and the id makes
      // a repeat replace it in place instead of stacking.
      if (tooltip === null) {
        toast.info(live.sendDisabledHint ?? UNCONFIRMED_SEND, {
          id: `chat-composer-send-disabled:${taskId}`,
        });
      }
    },
    [refusedSubmitLogDue, sendNoticeRef, targetHostId, taskId],
  );
  // The LIVE queue-edit target, for the continuation to re-check. A captured
  // value cannot answer "is this still the submit the user asked for" - that is
  // precisely the question, and the closure froze its answer at preparation
  // time. Same shape the other latest-value bridges in this tree use.
  //
  // LAYOUT-timed, like every other latest-value bridge in this hook. A passive
  // effect can run after an awaited read resumes in the post-commit microtask,
  // so the "live" value would be the one from the render before the change -
  // which is the staleness these refs exist to remove.
  const queueEditTargetIdRef = useRef(queueEditTargetId);
  useLayoutEffect(() => {
    queueEditTargetIdRef.current = queueEditTargetId;
  }, [queueEditTargetId]);
  const [pendingConflict, setPendingConflict] =
    useState<PendingSteerConflict | null>(null);
  const [conflictAsked, setConflictAsked] = useState<SteerConflictAsked>({
    question: "runs_next",
    changed: [],
    agentSwitch: null,
  });
  // The LIVE staged conflict, for the deferred confirm's continuation to
  // re-check. Its closure froze `pendingConflict` at the render that started
  // the read, which is precisely the value that cannot answer "is this consent
  // still standing".
  const conflictStagedRef = useRef<PendingSteerConflict | null>(null);
  useLayoutEffect(() => {
    conflictStagedRef.current = pendingConflict;
  }, [pendingConflict]);
  // One confirmation flight at a time, so repeated clicks cannot start a
  // second read or produce a second send.
  const conflictInliningFlight = useRef(false);
  // GC root while the interrupt-restart dialog is open. This is the one send
  // path that parks a fully built document in component state and waits for a
  // HUMAN: `clearAcceptedDraft` has not run - the send has not gone out - but
  // any other composer sending in the meantime schedules the reconcile, and the
  // confirm would then dispatch hash-only nodes whose bytes were deleted while
  // the dialog sat there. `restore.content` is the same document hash-only, so
  // rooting `content` covers both.
  //
  // This module rather than a holder registry of its own, and the release is
  // why: it SCHEDULES a sweep, closing the hole a plain unregister leaves -
  // dropping the last root for a hash otherwise makes it an orphan with nothing
  // to trigger the reconcile that would collect it.
  useEffect(() => {
    const content = pendingConflict?.content ?? null;
    if (content === null) return;
    const holderId = `steer-conflict:${taskId}`;
    holdComposerContentImageRoots(holderId, content);
    return () => {
      releaseComposerContentImageRoots(holderId);
    };
  }, [pendingConflict, taskId]);
  const [annotationPreparationPending, setAnnotationPreparationPending] =
    useState(false);
  const annotationPrepFlight = useRef(false);
  /**
   * The re-entry half of the submit generation guard.
   *
   * `requested` is set by the commit below when the draft moved under an
   * in-flight preparation; `attempt` bounds the re-entry to ONE, so a user
   * typing through both passes sends nothing and clears nothing rather than
   * looping. Both are read and reset by the latch owner - the preparation's
   * single exit - so the re-entry is not turned away by its own predecessor's
   * flight. Same shape as the new-conversation modal's and for the same reason;
   * see `composer-submit-generation.ts`.
   */
  const submitReentryRequested = useRef(false);
  const submitReentryAttempt = useRef(0);
  /**
   * The re-entry's trigger, as STATE rather than a ref holding `submitDraft`.
   *
   * The latch owner cannot call `submitDraft` directly - it lives inside it -
   * and the obvious way round, a ref refreshed to the latest `submitDraft`, is
   * refused by `react-hooks/immutability`: `submitDraft` captures that ref, so
   * the write can never precede the capture, and hoisting the write above the
   * `useCallback` only trades the error for a forward reference the compiler
   * also refuses.
   *
   * So the latch owner records the source, bumps the tick, and the layout
   * effect below performs the call - on the CURRENT `submitDraft`, which is
   * what the ref was for. The tick is consumed by a ref rather than cleared,
   * because clearing state inside an effect body is its own rule.
   */
  type SubmitReentry = {
    readonly queueEditTargetId: string | null;
    readonly resetEpoch: number;
    readonly afterStop?: LocalStop;
    readonly automaticAccount: ComposerSubmitAccount | null;
    readonly submittedAt: number;
    readonly source: ChatComposerSubmitSource;
    readonly account: ComposerSubmitAccount | null;
    readonly press: WritePress;
  };
  const submitReentry = useRef<
    | (SubmitReentry & {
        readonly incarnation: ComposerEditorIncarnation | null;
      })
    | null
  >(null);
  const startingReentry = useRef<SubmitReentry | null>(null);
  const [submitReentryTick, setSubmitReentryTick] = useState(0);
  const handledSubmitReentryTick = useRef(0);

  // Shared by the send and the side-chat paths so a refused one leaves the
  // text in place on both.
  const clearAcceptedDraft = useCallback(
    (deferHostDelete: boolean): void => {
      clearChatComposerDraft({
        taskId,
        draftAddress,
        pickerStore,
        editorRef,
        deferHostDelete,
        draftStored,
      });
    },
    [draftAddress, draftStored, editorRef, pickerStore, taskId],
  );
  const submitSideChat = useCallback(
    (
      submit: (input: ChatComposerSideChatInput) => boolean | Promise<boolean>,
      input: ChatComposerSideChatInput,
      press: WritePress,
    ): void => {
      // While a create is out the question stays in the box; a second submit
      // of it is refused by `submit` itself, which outlives this composer.
      const submitted = readComposerDraftSnapshot(storedDraft);
      const editor = editorRef.current;
      const accepted = submit(input);
      // Main holds desktop drafts through delivery and compares their identities.
      if (accepted === false) return;
      const clear = (created: boolean) => {
        const current = readComposerDraftSnapshot(storedDraft);
        if (
          created &&
          input.draftDeliveries === undefined &&
          !writePressEnded(press) &&
          editor === editorRef.current &&
          current.draftId === submitted.draftId &&
          current.revision === submitted.revision
        )
          clearAcceptedDraft(false);
      };
      if (accepted === true) {
        clear(true);
        return;
      }
      // Ending the pencil can remount this composer before creation finishes.
      // A Move must wait for this question's own clear (or refusal).
      const release = occupyChatDraft(draftAddress);
      void accepted.then(clear).finally(release);
    },
    [clearAcceptedDraft, draftAddress, editorRef, storedDraft],
  );

  const handover = useDraftHandover(
    draftAddress,
    onSubmitMessage,
    draftStored && queueEditTargetId === null,
    { hostId: targetHostId, blocked: gate !== null, toolbarStore },
  );
  const { attempt, busy } = handover;

  const finalizeSend = useCallback(
    (
      input: ChatComposerSubmitInput,
      automaticAccount: ComposerSubmitAccount | null,
      press: WritePress,
    ): boolean => {
      const deferHostDelete = (input.restore.draftDeliveries?.length ?? 0) > 0;
      const draft = { keepProjection: false };
      const submit =
        deferHostDelete && draftStored && targetHostId !== null
          ? {
              ...input,
              parkReconnectDraft: (message: ChatComposerSubmitInput) => {
                const before = readComposerDraftSnapshot(draftAddress);
                const parked = parkReconnectDraft(
                  draftAddress,
                  targetHostId,
                  message,
                );
                // Main can project a sibling's newer edit during the take.
                draft.keepProjection =
                  readComposerDraftSnapshot(draftAddress) !== before;
                return parked;
              },
            }
          : input;
      // A confirmed folder change runs dispatch synchronously in the tile.
      // Retire the submitted correction there, before the tile puts back the
      // first pencil's draft. The later promise must leave that draft alone.
      let message: ChatComposerSubmitInput = submit;
      if (queueEditTargetId !== null) {
        const incarnation = editorRef.current?.getEditorIncarnation();
        const edits = readBoxRevision?.();
        message = {
          ...submit,
          queueEdit: {
            current: () => {
              const editor = editorRef.current;
              return (
                !writePressEnded(press) &&
                (automaticAccount === null ||
                  !submitAccountChangedOnHost(automaticAccount, {
                    ...toolbarStore.getState().selection,
                    hostId: targetHostId,
                  })) &&
                queueEditTargetIdRef.current === queueEditTargetId &&
                editor !== null &&
                editor.getEditorIncarnation() === incarnation &&
                edits === readBoxRevision?.() &&
                jsonValuesEqual(editor.getJSON(), input.restore.content)
              );
            },
            clear: () => {
              draft.keepProjection = true;
              clearAcceptedDraft(deferHostDelete);
            },
          },
        };
      }
      const accepted =
        onSubmitMessage !== null
          ? attempt(message, automaticAccount)
          : (
              appendMessage(taskId, {
                role: "user",
                content: input.content,
                contentText: input.contentText,
                attachments: input.attachments,
                settings: input.settings,
              }),
              true
            );
      if (accepted === "refusal-reported") return false;
      if (accepted === false) {
        noteRefusedSubmit("not-accepted");
        return false;
      }
      if (accepted === true) {
        if (!draft.keepProjection) clearAcceptedDraft(deferHostDelete);
        return true;
      }
      // The tile can defer for consent or for the opening queue's storage
      // lock. The queue reports its own refusal; dismissing consent is quiet.
      // Neither path may clear an edit made while the answer was pending.
      const sentEdits = readBoxRevision?.();
      const sentRevision = readComposerDraftSnapshot(storedDraft).revision;
      void accepted.then((confirmed) => {
        if (!confirmed || sentEdits !== readBoxRevision?.()) return;
        if (
          draft.keepProjection ||
          readComposerDraftSnapshot(storedDraft).revision !== sentRevision
        )
          return;
        clearAcceptedDraft(deferHostDelete);
      });
      return true;
    },
    [
      appendMessage,
      toolbarStore,
      editorRef,
      queueEditTargetId,
      clearAcceptedDraft,
      draftAddress,
      draftStored,
      onSubmitMessage,
      attempt,
      storedDraft,
      targetHostId,
      readBoxRevision,
      noteRefusedSubmit,
      taskId,
    ],
  );

  // The conditions that block a live submit, shared verbatim between the live
  // `submitDraft` path and the deferred `onRestart` confirm so a guard added to
  // one path can never miss the other.
  // A reconnect invalidates the store synchronously, before the next
  // render has applied the disabled state to Send.
  const submitBlocked = useCallback(
    (pressed: ComposerToolbarState | null) => {
      const now = toolbarStore.getState();
      return gate !== null || !stillReadyAfterCapture(pressed ?? now, now);
    },
    [gate, toolbarStore],
  );
  // The LIVE blocking predicate, for the deferred confirmation's continuation.
  // `submitBlocked` is rebuilt per render from props; a continuation holds the
  // one from the render it started in, which is the render before the block.
  //
  // Published in a LAYOUT effect, not a passive one. A passive effect runs
  // after the browser has had a chance to hand control back, so an awaited
  // image read can resume in the post-commit microtask BEFORE it - and the
  // "live" gate then answers with the value from the render before the block,
  // which is exactly the staleness it exists to remove. React commits layout
  // effects synchronously with the commit, ahead of any such continuation.
  const submitBlockedRef = useRef(submitBlocked);
  useLayoutEffect(() => {
    submitBlockedRef.current = submitBlocked;
  }, [submitBlocked]);

  // The steering inputs, live for the same reason and read at the same moment.
  // `getActiveTurnForSteer` is already a getter - the turn was the fact most
  // obviously able to move while a dialog is open - but the other three inputs
  // to the policy were still the staging render's. A host that reconnected and
  // negotiated a line without same-turn steering during the byte read would
  // have its restart dispatched as a STEER it can no longer serve.
  //
  // `steerCapable` rides with them. It gates the settings-drift comparison
  // rather than the policy, so it looked like a different kind of fact - but it
  // is the same kind: preparation can span a turn being REPLACED, and a capable
  // turn arriving where an incapable one was would have its settings drift
  // injected without the restart confirmation, while the reverse would offer a
  // confirmation for a turn that can only fall back.
  const steerInputsRef = useRef({
    activeTurnStatus,
    steerCapable,
    steerEnabled,
    steerByDefault,
    steerProtocolSupported,
  });
  useLayoutEffect(() => {
    steerInputsRef.current = {
      activeTurnStatus,
      steerCapable,
      steerEnabled,
      steerByDefault,
      steerProtocolSupported,
    };
  }, [
    activeTurnStatus,
    steerCapable,
    steerEnabled,
    steerByDefault,
    steerProtocolSupported,
  ]);

  // This is an intent to send the visible document. It never owns a copy
  // to dispatch later. Readiness must still find the very same box and text.
  const pendingPress = useRef<{
    readonly intent: SubmitReentry;
    readonly current: (
      editor: ComposerPromptEditorHandle,
      stored: boolean,
    ) => boolean;
  } | null>(null);
  const selection = useStore(toolbarStore, (state) => state.selection);
  useLayoutEffect(
    () => () => {
      pendingPress.current = null;
    },
    [
      activeBox,
      taskId,
      draftAddress.epicId,
      draftAddress.chatId,
      targetHostId,
      queueEditTargetId,
      toolbarStore,
      selection.harnessId,
      selection.profileId,
    ],
  );

  const waitForReady = useCallback(
    (
      intent: SubmitReentry,
      editor: ComposerPromptEditorHandle | null,
      editorContent: JsonContent,
    ) => {
      if (activeBox === false) {
        noteRefusedSubmit("not-accepted");
        return;
      }
      const lifetime = captureDraftOwnerLifetime();
      const capture = () => {
        const edits = readBoxRevision?.();
        const generation = captureComposerSubmitGeneration(
          () => readComposerDraftSnapshot(storedDraft).revision,
        );
        const content = editorRef.current?.getJSON() ?? editorContent;
        return () =>
          edits === readBoxRevision?.() &&
          (!draftStored || generation.stillCurrent()) &&
          jsonValuesEqual(editorRef.current?.getJSON(), content);
      };
      const unchanged = imageJobs?.captureDraft(capture) ?? capture();
      const incarnation = editor?.getEditorIncarnation() ?? null;
      const model = toolbarStore.getState().selection.modelSlug;
      pendingPress.current = {
        intent,
        current: (live, stored) =>
          !writePressEnded(intent.press) &&
          intent.queueEditTargetId === queueEditTargetIdRef.current &&
          intent.resetEpoch ===
            readComposerDraftSnapshot(storedDraft).resetEpoch &&
          (lifetime === null
            ? captureDraftOwnerLifetime() === null
            : draftOwnerLifetimeCurrent(lifetime)) &&
          (!draftStored || stored) &&
          (incarnation === null ||
            live.getEditorIncarnation() === incarnation) &&
          (composerModelUnresolved(model) ||
            toolbarStore.getState().selection.modelSlug === model) &&
          unchanged(),
      };
      let reason = editor?.isReady() ? "model" : "editor";
      if (waitingForStop) reason = "stop";
      appLogger.info("[composer] submit waiting", {
        chatId: taskId,
        reason: isIngestingImages || imageJobs?.pending ? "image" : reason,
      });
    },
    [
      activeBox,
      editorRef,
      imageJobs,
      isIngestingImages,
      readBoxRevision,
      waitingForStop,
      draftStored,
      noteRefusedSubmit,
      storedDraft,
      taskId,
      toolbarStore,
    ],
  );

  const waitingForPictures = useCallback(
    () =>
      (isIngestingImages || imageJobs?.pending) &&
      (gate === null || gate === "attachments-preparing"),
    [gate, imageJobs, isIngestingImages],
  );

  // The acknowledgement and the frame lifting the send gate can arrive
  // in either order. Keep the local action only while this Stop blocks Send.
  const [observedStop, setObservedStop] =
    useState<SubmitReentry["afterStop"]>();
  const localStop =
    waitingForStop && connectionStatus === "open" && stop
      ? observedLocalStop(observedStop, stop)
      : undefined;
  if (observedStop !== localStop) setObservedStop(localStop);
  const pendingStopAtPress = useCallback(
    (source: ChatComposerSubmitSource, reentry: SubmitReentry | null) =>
      source === "enter" && reentry === null ? localStop : undefined,
    [localStop],
  );

  const submitDraft = useCallback(
    (source: ChatComposerSubmitSource): void => {
      const reentry = startingReentry.current;
      startingReentry.current = null;
      if (busy) return;
      // Re-enter the same press with its original account and send time.
      const toolbar = toolbarStore.getState();
      const sendPress: SubmitReentry = reentry ?? {
        queueEditTargetId,
        resetEpoch: readComposerDraftSnapshot(storedDraft).resetEpoch,
        automaticAccount: automaticAccountAtPress(toolbar, targetHostId),
        submittedAt: Date.now(),
        source,
        account: null,
        press: takeWritePress(),
      };
      const { submittedAt, press, automaticAccount } = sendPress;
      // The checks that decide whether there is a message to send at all. A
      // blocked submit runs them too, so an empty composer raises no notice.
      //
      // Split from the model gate below: an unresolved model slug (catalog
      // not answered yet, which a fresh tab on a reconnecting host is) says
      // nothing about whether the user typed a message, and a refused send
      // with a typed message is exactly what the notice is for.
      pendingPress.current = null;
      const editor = editorRef.current;
      const { annotationRecords } = readDraftSidecars(storedDraft);
      const editorContent = contentAtPress(editor, storedDraft);
      // A file paste may not have put its first node in the editor yet.
      // Keep the same press as for editor/model startup, including its sign-in.
      if (waitingForPictures()) {
        waitForReady(sendPress, editor, editorContent);
        return;
      }
      if (
        isEmptyComposerSubmit({
          contentText: extractPlainTextFromComposerJSONContent(editorContent),
          editorContent,
          annotationRecords,
        })
      )
        return;
      const afterStop = pendingStopAtPress(source, reentry);
      if (afterStop) {
        waitForReady({ ...sendPress, afterStop }, editor, editorContent);
        return;
      }
      if (submitBlocked(null)) {
        noteRefusedSubmit("initial");
        return;
      }
      if (annotationPrepFlight.current) {
        noteRefusedSubmit("preparing");
        return;
      }
      if (
        !editor?.isReady() ||
        composerModelUnresolved(toolbar.selection.modelSlug)
      ) {
        waitForReady(sendPress, editor, editorContent);
        return;
      }

      const submitPreparedDraft = (
        annotationImages: ReadonlyArray<AnnotationImageAtom>,
        draftImageBase64ByHash: ReadonlyMap<string, string>,
        files: SuppliedFiles,
      ): void => {
        // LIVE, not the `submitBlocked` this render built. Every call below
        // reaches here after an awaited image read, and a workspace that became
        // blocked, a send that became disabled or a draft that became read-only
        // during it moves none of the identity checks that follow - so the
        // captured predicate would send the prompt and clear the composer
        // against a block that is already in force. Same reason the deferred
        // staged-conflict continuation reads the ref.
        if (submitBlockedRef.current(toolbar)) {
          noteRefusedSubmit("after-attachments");
          return;
        }
        // Re-read the document rather than comparing the `revision` captured
        // before the async annotation-image read. `revision` bumps on every
        // keystroke, so a single character typed during that read dropped the
        // send silently; and the pre-flight capture is not what the user is
        // looking at by the time we clear the editor, so sending it would
        // discard those keystrokes. The live document is both.
        const liveContent = editor.getJSON();
        const liveContentText =
          extractPlainTextFromComposerJSONContent(liveContent);
        // Re-inline against the RE-READ document, not the captured one, for the
        // same reason. An image node that appeared during the read keeps
        // whatever payload it has: inline stays inline, and a hash nothing
        // resolved is left hash-only for the host's dangling-hash guard, which
        // is the only authority on whether that send may proceed.
        //
        // `restore.content` below deliberately keeps the UN-inlined document:
        // it is what goes back into the composer on a failed send, and the
        // composer's own shape is not the wire's. Its hashes stay rooted
        // through `chat-session-store`'s restore-content root source.
        const sendableContent = inlineHashOnlyImageBytes(
          liveContent,
          draftImageBase64ByHash,
        );
        // Re-read the sidecar array for the same reason the document is
        // re-read: the `clearDraft` below wipes it, so it must be read live,
        // and `readDraftSidecars` is the single accessor precisely so the
        // pre-flight read and this one cannot diverge.
        //
        // They cannot diverge for a second reason on the async path: a sidecar
        // change bumps `revision`, so the generation guard in `commit` has
        // already re-entered rather than reaching here. `annotationImages`
        // therefore describes the records read back on this line, which is what
        // lets `appendImageAttachmentAtoms` pair each record with its crop.
        const { annotationRecords: liveAnnotationRecords } =
          readDraftSidecars(storedDraft);
        const settings = buildChatRunSettings(toolbar);
        const submittedContent = appendImageAttachmentAtoms(
          textOnly
            ? normalizeComposerContent(sendableContent)
            : buildSubmittedChatJSONContent(
                sendableContent,
                pickerStore.getState().knownSlashCommands,
              ),
          annotationImages,
        );
        const attachments: ReadonlyArray<Attachment> = [
          ...buildAttachmentsFromJSONContent(submittedContent),
          ...liveAnnotationRecords,
        ];
        const custody = storedDraftDeliveries(
          storedDraft,
          targetHostId,
          liveContent,
          readDisplayedComposerDraftId(editor.getEditorIncarnation()),
        );
        const restore: ChatSendRestore = {
          content: liveContent,
          browserAnnotations: liveAnnotationRecords,
          ...custody,
        };

        // A `/btw` prompt never reaches this chat: the remainder is asked in a
        // fork instead. Decided AFTER chip conversion (so a typed `/btw` and a
        // picked chip read the same) and BEFORE the delivery/steer decision
        // below - a side question asked mid-turn is the whole point, and it
        // must neither steer nor queue. It sits inside the prepared-draft path
        // so it reads the same live document the send would, and the annotation
        // atoms appended above are transparent to the leading-token scan.
        if (onSideChat !== null) {
          // Chips, held edits and resolved crops must still target the line
          // whose readiness the composer checked at this press.
          if (!samePromptTarget(sidePrompt, submittedContent)) {
            noteRefusedSubmit("after-attachments");
            return;
          }
          const sideChat = splitLeadingSideChatCommand(submittedContent);
          if (sideChat !== null) {
            // A `/btw` prompt does NOT go to this chat's stream - it becomes a
            // forked chat's `initialMessage` through `epic.createChat`. That
            // is a CREATE, and the settled decision is that every create
            // travels inline: there is no negotiated session yet whose bridge
            // capability could have been consulted, and nothing on the create
            // path re-inlines. So a memo-confirmed hash that the gate quite
            // correctly let through for an ordinary send has to be inlined
            // again on its way out here. Missing this made `/btw` the one
            // create path that could forward a bare hash.
            // Whatever bytes this needed were resolved by the preparation
            // loop ABOVE, because the pre-flight required set forces every
            // hash-only node on a would-be side chat (see `sideChatPreflight`).
            // Nothing is awaited here, so this commit keeps the pending flag,
            // the incarnation check, the intent token and the live re-read the
            // ordinary send has. A detached read placed here instead froze the
            // document, left the pending flag false, and cleared text typed
            // during it.
            //
            // Two very different situations produce a surviving hash here, and
            // the first version treated both as the race and returned - which
            // made a `/btw` whose image resolves NOWHERE into a permanently
            // dead send button: every Enter did the read, returned, and said
            // nothing, and a second Enter could not help because the pre-flight
            // had agreed with the document the first time too.
            //
            //  - The command appeared DURING the read (`sideChatPreflight`
            //    disagreed with this commit). The required set was computed
            //    for a non-side-chat, so these bytes were never asked for and
            //    the next Enter will pre-flight correctly. Abandon, keeping
            //    the draft.
            //  - The pre-flight DID ask and every leg missed. This used to
            //    send anyway, on the policy that an unresolved hash is the
            //    HOST's guard to rule on - which is true of an ordinary send
            //    and false here. `startSideChat` is a unary `epic.createChat`
            //    with no `chat.subscribe` session behind it, so there is no
            //    negotiated bridge to resolve the hash, no
            //    `MISSING_ATTACHMENT_BYTES` acknowledgement to retry from, and
            //    `markFailedByAction` makes the handoff terminal with nothing
            //    restoring the content to this composer. Same asymmetry the
            //    new-conversation create path answers the same way: keep the
            //    draft.
            //
            // So an unresolved hash abandons either way, and only the WORDING
            // differs - a command that appeared mid-read is worth retrying
            // immediately, a genuine miss is not.
            if (hashOnlyImageHashes(sideChat.rest).length > 0) {
              toast.info(
                sideChatPreflight
                  ? "An image in this side question could not be loaded."
                  : "Send again to ask this as a side question.",
                {
                  description: sideChatPreflight
                    ? "The draft has been kept - try removing and re-attaching it."
                    : "The side question was typed while its images were being prepared.",
                },
              );
              return;
            }
            submitSideChat(
              onSideChat,
              {
                command: sideChat.command,
                browserAnnotations: liveAnnotationRecords,
                content: sideChat.rest,
                files,
                settings,
                ...custody,
              },
              press,
            );
            return;
          }
        }

        // LIVE, for the same reason the blocking predicate above is: this
        // runs after an awaited image read, and a reconnect during it sets
        // `steerProtocolSupported` false until the new handshake completes.
        // The render-captured `true` would resolve `after_safe_point`, and
        // `sendMessage` does not revalidate the policy - the host would be
        // asked to steer on a line that no longer offers it. The synchronous
        // path reads the same ref on the same render, so nothing changes there.
        const liveSteerInputs = steerInputsRef.current;
        const deliveryPolicy = defaultSteerOrNextTurn({
          policy: resolveSubmitDeliveryPolicy({
            source,
            // A returned message may already own the next turn. A press
            // held through Stop belongs behind it, never inside that turn.
            activeTurnStatus: sendPress.afterStop
              ? null
              : liveSteerInputs.activeTurnStatus,
            steerEnabled: liveSteerInputs.steerEnabled,
            steerProtocolSupported: liveSteerInputs.steerProtocolSupported,
            steerByDefault: liveSteerInputs.steerByDefault,
          }),
          steerByDefault: liveSteerInputs.steerByDefault,
          wouldRestart: () =>
            queueEditTargetId !== null ||
            hasStagedWorktreeIntent?.() === true ||
            (decideSteerSettings(getActiveTurnForSteer(), settings).kind ===
              "interrupt_restart" &&
              getSteerWithOtherSettingsEndsTurn?.() !== true),
        });
        const sendInput: ChatComposerSubmitInput = {
          submittedAt,
          content: submittedContent,
          files,
          contentText: liveContentText,
          attachments,
          settings,
          deliveryPolicy,
          restore,
          restartConfirmed: false,
        };
        if (
          steerMayAsk({
            deliveryPolicy,
            steerCapable: liveSteerInputs.steerCapable,
            steerByDefault: liveSteerInputs.steerByDefault,
            queueEdit: queueEditTargetId !== null,
            hostAsksForEdit: getQueuedSteerRestartConfirmationSupported,
          })
        ) {
          const originTurn = getActiveTurnForSteer();
          const decision = decideSteerSettings(originTurn, settings);
          // A switch the running turn takes (`fold_in`) ends nothing: no ask.
          if (decision.kind === "interrupt_restart") {
            const endsTurn = getSteerWithOtherSettingsEndsTurn?.() === true;
            const question = steerConflictQuestion({
              queueEdit: queueEditTargetId !== null,
              endsTurn,
            });
            // Not asking ends the turn this press was made against.
            if (question === null) {
              finalizeSend(
                { ...sendInput, restartConfirmed: true },
                automaticAccount,
                press,
              );
              return;
            }
            setConflictAsked({
              question,
              changed: decision.changed,
              agentSwitch: decision.agentSwitch,
            });
            // Desktop writers can project different drafts at the same revision.
            // Compare the original document, before preparing it for the wire.
            const staged = readComposerDraftSnapshot(storedDraft);
            setPendingConflict({
              draftStillCurrent: () => {
                const current = readComposerDraftSnapshot(storedDraft);
                const live = editorRef.current;
                return (
                  generation.stillCurrent() &&
                  current.draftId === staged.draftId &&
                  current.draftEditId === staged.draftEditId &&
                  jsonValuesEqual(current.content, staged.content) &&
                  live?.getEditorIncarnation() === incarnation &&
                  jsonValuesEqual(live.getJSON(), liveContent)
                );
              },
              automaticAccount,
              press,
              content: submittedContent,
              files,
              contentText: liveContentText,
              attachments,
              restore,
              settings: decision.newSettings,
              originTurnId: originTurn?.turnId ?? null,
              endsTurn,
            });
            return;
          }
        }
        finalizeSend(sendInput, automaticAccount, press);
      };

      // Hash-only image nodes this client still owes bytes for. A hash the
      // composer INHERITED from the host - the queued prompt a queue-edit
      // re-opened - is already an epic attachment, so it travels bare exactly
      // as it always has; re-inlining one would put megabytes back on a wire
      // that has been carrying a 64-character hash since message editing
      // existed. Keyed to this editor incarnation, so a re-created editor never
      // carries a previous one's inheritance forward.
      const incarnation = editor.getEditorIncarnation();
      // Recomputed per document rather than captured once: an upload confirmed
      // (or a confirmation invalidated) while the async leg runs must be
      // visible to the live re-read below, and so must a capability the store
      // has changed since preparation began.
      // A `/btw` prompt forks a new chat, and a CREATE always travels inline -
      // there is no negotiated session whose bridge capability could have been
      // consulted, and nothing on the create path re-inlines. So when this
      // document reads as a side chat, nothing is host-held for it and every
      // hash-only node joins the required set, resolved by the same loop and
      // committed under the same guards as an ordinary send.
      //
      // Checked against the CONVERTED document, the same one
      // `splitLeadingSideChatCommand` sees at commit, so a typed `/btw` and a
      // picked chip agree here exactly as they do there.
      const sideChatPreflight =
        onSideChat !== null &&
        splitLeadingSideChatCommand(
          buildSubmittedChatJSONContent(
            editorContent,
            pickerStore.getState().knownSlashCommands,
          ),
        ) !== null;
      const hostHeldFor = (content: JsonContent): ReadonlySet<string> =>
        sideChatPreflight
          ? NO_HOST_HELD_HASHES
          : submitHostHeldImageHashes({
              surfaceKey: taskId,
              incarnation,
              content,
              hostId: targetHostId,
              bridgeSupported: getDraftBlobBridgeSupported(),
              ownerUserId: currentDraftBlobOwnerId(),
            });
      const pendingImageHashes = draftImageInliningNeeded(
        editorContent,
        hostHeldFor(editorContent),
      );
      // The submit INTENT, captured whole. The incarnation alone cannot answer
      // "is this still the submit the user asked for": `restoreQueuedEditDraft`
      // and every other document REPLACEMENT swap the document via `resetEpoch`
      // WITHOUT recreating the editor. So a cancelled queue-edit passes an
      // incarnation check, and the continuation would then send the restored,
      // unrelated draft into the cancelled item's destination and clear it.
      // `resetEpoch` moves on replacement and NOT on a keystroke (`setSnapshot` passes `bumpResetEpoch: false`), which is
      // exactly the distinction this needs - ordinary typing must still reach
      // the live-document re-read below.
      //
      // `resetEpoch` also bumps when a HOST document replaces the row, which
      // looked at first like a source of spurious abandons on the routine
      // upsert round-trip. It is not, and the reason is worth stating exactly,
      // because an earlier version of this comment got it wrong: the composer's
      // own dirty-write ACK does not call the apply path AT ALL - it updates the
      // held revision and calls `rememberSynced` and nothing else
      // (`draft-mirror-session.ts`'s dirty-write ACK). The apply-before-remember
      // sequence belongs to `publishImmutable`, which is the STASH flow, not
      // this one. Own subscribe echoes are suppressed twice over: by the
      // local-dirty gate before the ACK, and by the equal held revision after
      // it.
      //
      // What remains is a genuine replacement - another window, a clear, or a
      // clean reconnect bootstrap. Abandoning there is the accepted behaviour,
      // and note it includes a bootstrap whose content EQUALS the current text:
      // nothing compares documents at that point, so an in-flight send can be
      // cancelled with the text unchanged. Fail-safe - no send, no clear, the
      // draft stands - and the user's next Enter goes through.
      const intent = {
        queueEditTargetId,
        resetEpoch: readComposerDraftSnapshot(storedDraft).resetEpoch,
      };
      // The draft this submit is FOR, by its OTHER carrier. `resetEpoch` above
      // answers "is this still the same submit"; this answers "is this still the
      // same draft", and the two deliberately move on different events -
      // `resetEpoch` only on a replacement, `revision` on every real change.
      //
      // For THIS surface `revision` is the right carrier because it is exactly
      // what `clearAcceptedDraft` wipes: the document AND the browser-annotation
      // sidecar, which bumps it too (see `DraftState.revision`). So a crop
      // attached or taken back during the read moves it, the same as a
      // keystroke, and neither needs a guard of its own.
      const generation = captureComposerSubmitGeneration(
        () => readComposerDraftSnapshot(storedDraft).revision,
      );

      const hasFiles = messageFiles(editorContent).length > 0;
      if (
        annotationRecords.length === 0 &&
        pendingImageHashes.length === 0 &&
        !hasFiles
      ) {
        // This exit never enters the flight, so the latch owner below never
        // runs to reset the bound. Without this, a re-entry that lands here -
        // the user deleted the image during the read - leaves `attempt` at 1
        // and the NEXT unrelated submit that needs a re-entry is silently
        // refused one.
        submitReentryAttempt.current = 0;
        submitPreparedDraft([], NO_DRAFT_IMAGE_BYTES, NO_FILES);
        return;
      }

      const submittedAccount =
        toolbar.catalog.defaultsSignedOutAccount === true
          ? { ...toolbar.selection, hostId: targetHostId }
          : null;
      annotationPrepFlight.current = true;
      setAnnotationPreparationPending(true);
      // The captured document is the only thing still naming these bytes if the
      // draft row is replaced mid-read, so it is a GC root for exactly as long
      // as the preparation runs.
      // A LABEL, not a key - the helper mints a per-acquisition key so two
      // overlapping preparations under one `taskId` cannot release each other.
      const rootsLabel = `chat-composer-submit:${taskId}`;
      // The hold/release try/finally lives in the helper, not here: a `try`
      // without a `catch` inside a hook body is something the React Compiler
      // cannot lower, and it would cost this whole hook its memoization. The
      // helper deliberately does not swallow a rejection, so the `catch` below
      // is where one lands: `void` alone left it unhandled, and the send is
      // already abandoned by then - what was missing was saying so.
      void withHeldComposerContentImageRoots(
        rootsLabel,
        editorContent,
        async () => {
          // Awaited BEFORE the reconcile loop, not beside it. As one leg of a
          // `Promise.all` the image leg could finish while this one was still
          // pending, and an image added during the remaining wait was never
          // attempted - the loop had already stopped looking.
          const annotationImages =
            annotationRecords.length === 0
              ? EMPTY_ANNOTATION_IMAGES
              : await resolveAnnotationImageAtoms(annotationRecords);
          if (writePressEnded(press)) return;
          if (annotationImages === "timed-out") {
            reportableErrorToast(
              "The capture's image didn't load in time.",
              { description: "The capture is kept. Try sending again." },
              {
                title: "Annotation image read timed out",
                message: null,
                code: null,
                source: "Composer",
              },
            );
            return;
          }
          if (annotationImages === null) {
            reportableErrorToast(
              "Couldn't attach the annotation image.",
              {
                description: "The crop is missing. Try attaching again.",
              },
              {
                title: "Annotation image missing",
                message: null,
                code: null,
                source: "Composer",
              },
            );
            return;
          }
          const supplied = hasFiles
            ? await supplyFiles(editorContent, press, sideChatPreflight)
            : null;
          const files =
            supplied === null ? NO_FILES : suppliedOrTold(supplied, "message");
          if (files === null) return;
          await prepareDraftImageInlining({
            initialHashes: pendingImageHashes,
            // Resolved inside the continuation: a draft mirror is acquired and
            // released as tiles mount, so the live session is the one that can
            // answer.
            target: draftImageByteTargetForHost(targetHostId),
            readRequiredHashes: () => {
              const live = editorRef.current;
              if (live === null) return [];
              const liveContent = live.getJSON();
              return draftImageInliningNeeded(
                liveContent,
                hostHeldFor(liveContent),
              );
            },
            // Synchronous with the final required-set read above it: no image
            // can arrive between that check and this send.
            commit: (draftImageBase64ByHash) => {
              // A different SUBMIT, not merely a different draft: the
              // queue-edit destination was cancelled or switched, or the
              // document was REPLACED underneath (a restore, another window, a
              // clear). The gesture this flight was started by no longer names
              // anything, so there is nothing to re-enter for - re-running it
              // would send the restored, unrelated draft into the cancelled
              // item's destination. The only plain abort here.
              if (
                queueEditTargetIdRef.current !== intent.queueEditTargetId ||
                readComposerDraftSnapshot(storedDraft).resetEpoch !==
                  intent.resetEpoch
              ) {
                return;
              }
              // THE DRAFT MOVED UNDER THIS FLIGHT, by either of its two
              // carriers.
              //
              // A re-created editor is a different document, and so is a bumped
              // draft revision - typing, or attaching/removing a browser
              // annotation. Both mean the same thing for this decision, so they
              // are asked together rather than as two guards that could
              // disagree. `editor` here is the handle captured before the read:
              // committing on it would send a document the user can no longer
              // see and let `clearAcceptedDraft` wipe the one they can.
              //
              // The answer is to RE-ENTER, not to abort, and the annotation
              // sidecar is why it cannot be the re-read alone. `annotationImages`
              // holds the crops resolved for the sidecar as it stood at the
              // first submit, and `commit` is synchronous by contract, so this
              // preparation can neither grow an atom nor drop one. Committing
              // anyway appends a crop for an annotation the user has since
              // REMOVED - an ordinary image, with no record beside it saying
              // what it is - and sends one attached during the read with no crop
              // at all. Aborting instead leaves a user who pressed Enter with
              // nothing sent; re-entry resolves the sidecar that is actually on
              // screen.
              //
              // This replaced an added/removed comparison of the two crop sets,
              // which asked the same question through a strictly weaker carrier:
              // it was blind to a swap that keeps the hash set identical, and it
              // could not see a keystroke at all.
              if (
                editorRef.current?.getEditorIncarnation() !== incarnation ||
                !generation.stillCurrent()
              ) {
                // Bounded to ONE: typing through both passes sends nothing and
                // clears nothing, leaving the draft intact to send again.
                if (!sideChatPreflight && submitReentryAttempt.current === 0) {
                  submitReentryRequested.current = true;
                }
                return;
              }
              // The Send's hand-over to its message, after the image and
              // annotation reads: a Send made as one account is never sent as
              // the next. It ends here unsent, the text still in the composer.
              if (writePressEnded(press)) return;
              submitPreparedDraft(
                annotationImages,
                draftImageBase64ByHash,
                files,
              );
            },
          });
        },
        () => {
          // The single exit. The latch is released FIRST so the re-entry below
          // is not turned away by its own predecessor's flight, and the
          // re-entry runs from here rather than from `commit` for exactly that
          // reason: `commit` is still inside the preparation, and the helper's
          // own release would land after a nested flight had claimed the latch.
          annotationPrepFlight.current = false;
          setAnnotationPreparationPending(false);
          if (!submitReentryRequested.current) {
            // Only when nothing is QUEUED. The tick below is delivered on a
            // macrotask, so between it and the layout effect a second chain can
            // start and settle here - and resetting the count then would wipe
            // the bound belonging to a re-entry that has not run yet.
            // Unreachable today (a second chain with images cannot settle
            // first, and one without sends and empties the draft, so the queued
            // re-entry dies on the empty-draft guard), which is exactly why it
            // is written down: it holds by ARGUMENT about today's control flow,
            // not by construction, and the argument dies the day someone adds
            // an await to the fast path.
            if (submitReentry.current === null) {
              submitReentryAttempt.current = 0;
            }
            return;
          }
          submitReentryRequested.current = false;
          submitReentryAttempt.current += 1;
          // From the TOP, not from the annotation stage: the empty-draft guard,
          // the live blocking guards and the sidecar read all live there, and
          // one of the things the draft can have changed into is empty.
          // THE GAP IS A MACROTASK, NOT A COMMIT. This runs in a promise
          // continuation, so React schedules the render through the Scheduler's
          // MessageChannel instead of flushing inline, and the browser can
          // dispatch queued input before the layout effect runs. The latch was
          // released at the top of this arm, so an Enter landing in that window
          // starts its OWN flight and the queued re-entry is then turned away
          // by `annotationPrepFlight` and silently dropped.
          //
          // That costs nothing: the user's own submit re-reads the live
          // document and sends it, which is the same outcome the re-entry
          // existed to produce - one send, current text. Recorded because the
          // direct call this replaced could not be dropped, so the property is
          // new.
          submitReentry.current = {
            ...sendPress,
            account: submittedAccount,
            incarnation,
          };
          setSubmitReentryTick((tick) => tick + 1);
        },
      ).catch((error: unknown) => {
        if (writePressEnded(press)) return;
        appLogger.error(
          "[chat-composer] submit image preparation failed",
          { taskId },
          error,
        );
        // The draft is kept - `onSettled` has already cleared the pending flag
        // - but kept is not the same as EXPLAINED. Without this the user
        // presses Send, waits out the preparation, and sees nothing happen at
        // all. The new-conversation sibling raises its own notice for exactly
        // this; this surface has no notice channel, so it toasts.
        toast.error("Couldn't prepare the images in this message.", {
          description: "The draft has been kept - try sending again.",
        });
      });
    },
    [
      // `activeTurnStatus`, `steerCapable`, `steerEnabled` and
      // `steerProtocolSupported` are deliberately ABSENT: every reader in this
      // callback now goes through `steerInputsRef`, precisely because a value
      // captured at this render is stale by the time an awaited image read
      // returns. Listing them would rebuild the callback for values it no
      // longer reads.
      takeWritePress,
      busy,
      submitSideChat,
      storedDraft,
      textOnly,
      editorRef,
      finalizeSend,
      onSideChat,
      pickerStore,
      getActiveTurnForSteer,
      hasStagedWorktreeIntent,
      queueEditTargetId,
      getDraftBlobBridgeSupported,
      supplyFiles,
      getQueuedSteerRestartConfirmationSupported,
      getSteerWithOtherSettingsEndsTurn,
      noteRefusedSubmit,
      waitForReady,
      waitingForPictures,
      pendingStopAtPress,
      sidePrompt,
      submitBlocked,
      targetHostId,
      taskId,
      toolbarStore,
    ],
  );
  // Pictures, editor readiness and catalogue resolution are observable. Consume
  // before re-entry so another render cannot send the same press twice.
  useLayoutEffect(() => {
    const pending = pendingPress.current;
    if (pending?.intent.afterStop) {
      const disposition = stopDisposition(
        pending.intent.afterStop,
        connectionStatus === "open" ? stop : undefined,
        waitingForStop,
      );
      if (disposition === "wait") return;
      if (disposition === "drop" || gate !== null) {
        pendingPress.current = null;
        return;
      }
    }
    const editor = editorRef.current;
    if (
      !pending ||
      isIngestingImages ||
      imageJobs?.pending ||
      !editor?.isReady() ||
      composerModelUnresolved(selection.modelSlug)
    )
      return;
    pendingPress.current = null;
    if (!pending.current(editor, draftStored)) return;
    startingReentry.current = pending.intent;
    submitDraft(pending.intent.source);
  }, [
    stop,
    connectionStatus,
    waitingForStop,
    gate,
    draftStored,
    imageJobs,
    isIngestingImages,
    editorReadyTick,
    selection.modelSlug,
    editorRef,
    submitDraft,
  ]);

  // The re-entry itself. Declared AFTER `submitDraft` so it can name it
  // directly - that is the whole point of routing through state instead of a
  // ref. The source is taken and cleared before the call, so a `submitDraft`
  // identity change on a later render re-runs this to a no-op.
  //
  // RECORDING THE TICK BEFORE CALLING IS WHAT MAKES THIS STRICTMODE-SAFE, and
  // it is not a stylistic ordering. Dev double-invokes effects on the same
  // component instance, and refs survive that simulated remount - so the second
  // invoke reads its own write and early-returns. The naive
  // `useLayoutEffect(() => submitDraft(source), [tick])` would send TWICE in
  // dev and once in prod, which is the worst shape that bug can take.
  //
  // LAYOUT-timed against a PAINTED FRAME, not merely for promptness. The commit
  // that delivers the tick also carries `annotationPreparationPending === false`
  // from the line above - spinner gone, send button live - and this effect
  // re-enters before the browser paints, so that intermediate frame never
  // reaches the screen. Under `useEffect` the spinner blinks AND the macrotask
  // window becomes one in which the user can see and click an enabled button.
  //
  // What keeps that from being circular: the hook's own pending flag is not
  // what gates the re-entry. `attachmentPreparationPending` arriving here is
  // the PASTE flag (`chat-composer.tsx:675` passes `pastePending`), and it is a
  // term in `submitBlocked`, which is `submitDraft`'s first guard - so were the
  // hook's own flag fed back in, that intermediate commit would re-arm the gate
  // mid-flight. Re-entrancy is held by `annotationPrepFlight` instead, and that
  // split is why this works.
  useLayoutEffect(() => {
    if (submitReentryTick === handledSubmitReentryTick.current) return;
    handledSubmitReentryTick.current = submitReentryTick;
    const reentry = submitReentry.current;
    if (reentry === null) return;
    submitReentry.current = null;
    if (
      reentry.account !== null &&
      submitAccountChangedOnHost(reentry.account, {
        ...toolbarStore.getState().selection,
        hostId: targetHostId,
      })
    ) {
      submitReentryAttempt.current = 0;
      return;
    }
    // The re-entered Send's hand-over: the wait it follows can outlast the
    // account the Send was made as, and then it ends unsent.
    if (
      writePressEnded(reentry.press) ||
      reentry.queueEditTargetId !== queueEditTargetId ||
      (queueEditTargetId !== null &&
        reentry.incarnation !== editorRef.current?.getEditorIncarnation()) ||
      reentry.resetEpoch !== readComposerDraftSnapshot(storedDraft).resetEpoch
    ) {
      submitReentryAttempt.current = 0;
      return;
    }
    startingReentry.current = reentry;
    submitDraft(reentry.source);
  }, [
    submitReentryTick,
    editorRef,
    submitDraft,
    targetHostId,
    toolbarStore,
    queueEditTargetId,
    storedDraft,
  ]);

  const restartStagedConflict = useCallback(
    (pendingConflict: PendingSteerConflict, answer: ConflictAnswer): void => {
      if (writePressEnded(pendingConflict.press)) {
        setPendingConflict(null);
        return;
      }
      // The same guards the live submit path enforces (submitDraft) must block this
      // deferred confirm too. If any holds now, the consent cannot be honored -
      // dismiss the dialog (the composer text is kept, so the user can retry once it
      // clears) rather than pushing the send through the guards.
      if (submitBlocked(null)) {
        noteRefusedSubmit("after-confirmation");
        setPendingConflict(null);
        return;
      }
      // Bind the consent to the turn it was DISPLAYED for. The composer persists
      // across turn replacement, so if the running turn changed (a successor turn
      // is live, or none is) since the dialog opened, steering/restarting it would
      // act on consent shown for a DIFFERENT turn. Only re-resolve to a steer when
      // it is still that same turn; otherwise degrade to a plain queued send - never
      // interrupt-restart a successor turn on stale consent. (Re-resolving also
      // degrades to "auto" if the host reconnected/downgraded while the dialog was
      // open.) It was always a `mod-enter` chord that opened this dialog.
      // Wait sends it as a plain queued send, whatever turn runs now. A line
      // that changed whether the send ends the turn degrades the same way.
      const currentTurn = getActiveTurnForSteer();
      const consentStands =
        currentTurn !== null &&
        pendingConflict.originTurnId !== null &&
        currentTurn.turnId === pendingConflict.originTurnId &&
        (getSteerWithOtherSettingsEndsTurn?.() === true) ===
          pendingConflict.endsTurn;
      const restart = answer === "restart" && consentStands;
      const steerInputs = steerInputsRef.current;
      const deliveryPolicy = restart
        ? resolveSubmitDeliveryPolicy({
            source: "mod-enter",
            activeTurnStatus: steerInputs.activeTurnStatus,
            steerEnabled: steerInputs.steerEnabled,
            steerProtocolSupported: steerInputs.steerProtocolSupported,
          })
        : "auto";
      if (
        finalizeSend(
          {
            content: pendingConflict.content,
            files: pendingConflict.files,
            contentText: pendingConflict.contentText,
            attachments: pendingConflict.attachments,
            settings: pendingConflict.settings,
            deliveryPolicy,
            restore: pendingConflict.restore,
            restartConfirmed: restart,
          },
          pendingConflict.automaticAccount,
          pendingConflict.press,
        )
      ) {
        setPendingConflict(null);
      }
    },
    [
      finalizeSend,
      getActiveTurnForSteer,
      getSteerWithOtherSettingsEndsTurn,
      noteRefusedSubmit,
      submitBlocked,
    ],
  );

  const answerStagedConflict = useCallback(
    (answer: ConflictAnswer): void => {
      if (pendingConflict === null) return;
      if (
        writePressEnded(pendingConflict.press) ||
        !pendingConflict.draftStillCurrent()
      ) {
        setPendingConflict(null);
        return;
      }
      // The staged content was prepared when the dialog OPENED, and a steer
      // conflict can sit open for as long as the user takes to read it. If the
      // bridge capability has gone false in that time, whatever bare hashes this
      // content carries can no longer be resolved by the stream it is about to
      // go out on - the same staleness F5 fixes for the async submit path, one
      // dialog further out. Re-inline through the one inlining path before
      // dispatching, and only when it is actually needed.
      // RR4: full ELIGIBILITY, not just the capability boolean. A dialog can sit
      // open long enough for a mirror close or new bootstrap to invalidate the
      // confirmation, or for another refusal to mark the hash unbridgeable,
      // while the stream still speaks 1.12. Checking only the flag sent the old
      // bare hash in all of those cases. `submitHostHeldImageHashes` is the one
      // place that knows the whole question, so ask it rather than a piece of it.
      const stagedHashes = hashOnlyImageHashes(pendingConflict.content);
      const stillHeld = submitHostHeldImageHashes({
        surfaceKey: taskId,
        // `null` matches any incarnation, which is the right answer here: the
        // staged content is frozen, so the question is whether its hashes are
        // still eligible, not which editor instance is mounted now.
        incarnation: null,
        content: pendingConflict.content,
        hostId: targetHostId,
        bridgeSupported: getDraftBlobBridgeSupported(),
        ownerUserId: currentDraftBlobOwnerId(),
      });
      if (stagedHashes.some((hash) => !stillHeld.has(hash))) {
        // Single owner. A second confirmation while this read is outstanding
        // must not start a second one, and must not dispatch: the click that
        // opened this flight is the consent, and there is exactly one of it.
        if (conflictInliningFlight.current) return;
        conflictInliningFlight.current = true;
        const staged = pendingConflict;
        const intent = {
          queueEditTargetId: queueEditTargetIdRef.current,
          resetEpoch: readComposerDraftSnapshot(storedDraft).resetEpoch,
        };
        void reinlineRefusedSendContent({
          content: staged.content,
          hostId: targetHostId,
        })
          .then(({ content }) => {
            // Consent is re-checked OUTSIDE the state updater, and the dispatch
            // is gated on that check rather than following it unconditionally.
            // Guarding only the updater left the send running after the dialog
            // was cancelled: the old prompt went out and cleared a replacement
            // draft the user had typed in the meantime.
            //
            // `conflictStagedRef` is the live value, not the closed-over one -
            // `pendingConflict` here is from the render that started the read.
            if (conflictStagedRef.current !== staged) return;
            if (writePressEnded(staged.press) || !staged.draftStillCurrent()) {
              setPendingConflict(null);
              return;
            }
            // And the same submit intent the ordinary path re-checks: the
            // queue-edit destination may have moved, or the document been
            // replaced, across this newly added wait.
            if (
              queueEditTargetIdRef.current !== intent.queueEditTargetId ||
              readComposerDraftSnapshot(storedDraft).resetEpoch !==
                intent.resetEpoch
            ) {
              return;
            }
            // RR3: the BLOCKING guards, read live. `restartStagedConflict`
            // closes over the `submitBlocked` of the render that staged this
            // dialog, so a workspace that became blocked or a draft that became
            // read-only during the byte read was invisible to it - the old
            // prompt went out and the composer was cleared against a live block.
            // Neither the staged identity nor `resetEpoch` moves for those.
            if (submitBlockedRef.current(null)) {
              noteRefusedSubmit("after-confirmation");
              setPendingConflict(null);
              return;
            }
            // Attachments are DERIVED from the content, so re-inlining above
            // invalidates the staged ones: they still name hashes this document
            // no longer carries, and the optimistic pending message keeps them
            // for its gallery - which then renders an unavailable image beside
            // the very bytes that were just put back. Rebuilt the same way the
            // ordinary submit path builds them, sidecar records included, since
            // those are attachments too and are not derivable from content.
            restartStagedConflict(
              {
                ...staged,
                content,
                attachments: [
                  ...buildAttachmentsFromJSONContent(content),
                  ...staged.restore.browserAnnotations,
                ],
              },
              answer,
            );
          })
          .finally(() => {
            conflictInliningFlight.current = false;
          });
        return;
      }
      restartStagedConflict(pendingConflict, answer);
    },
    [
      getDraftBlobBridgeSupported,
      noteRefusedSubmit,
      pendingConflict,
      storedDraft,
      restartStagedConflict,
      targetHostId,
      taskId,
    ],
  );
  const onRestart = useCallback((): void => {
    answerStagedConflict("restart");
  }, [answerStagedConflict]);
  const onWait = useCallback((): void => {
    answerStagedConflict("wait");
  }, [answerStagedConflict]);

  const onOpenChange = useCallback((open: boolean): void => {
    if (open) return;
    setPendingConflict(null);
  }, []);

  return {
    hasPendingPress: () =>
      pendingPress.current !== null || annotationPrepFlight.current,
    canWaitForStop: localStop !== undefined,
    handover,
    submitDraft,
    annotationPreparationPending,
    steerConflict: {
      open: pendingConflict !== null,
      changed: conflictAsked.changed,
      agentSwitch: conflictAsked.agentSwitch,
      runsNext: conflictAsked.question === "runs_next",
      onOpenChange,
      onRestart,
      onWait: conflictAsked.question === "ends_turn" ? onWait : null,
    },
  };
}

/** The staged steer's answer: end the turn and send, or send after it. */
type ConflictAnswer = "restart" | "wait";

/** A composer draft with something in it, read for a submit. */

/**
 * At most one refused-submit line (and toast) per this window, counted from
 * the last one written: a held Enter repeats the refusal every few tens of
 * milliseconds and would otherwise write one each.
 */
const REFUSED_SUBMIT_LOG_WINDOW_MS = 2_000;

/** Which of the submit's block checks refused: the first, or a live re-check. */
type RefusedSubmitStage =
  | "preparing"
  | "not-accepted"
  | "initial"
  | "after-attachments"
  | "after-confirmation";

/**
 * The synchronous path's empty resolution map. Shared so the "nothing to
 * re-inline" send reads as the deliberate case it is rather than allocating a
 * map per keystroke-free submit.
 */
const NO_DRAFT_IMAGE_BYTES: ReadonlyMap<string, string> = new Map<
  string,
  string
>();

/** Shared empty for the no-annotation branch, so it allocates nothing. */
const EMPTY_ANNOTATION_IMAGES: ReadonlyArray<AnnotationImageAtom> = [];

interface ComposerDraftSidecars {
  readonly annotationRecords: ReadonlyArray<BrowserAnnotationRecord>;
}

function samePromptTarget(
  sidePrompt: boolean | undefined,
  content: JsonContent,
) {
  return (
    sidePrompt === undefined || startsSidePrompt(content, false) === sidePrompt
  );
}

/** The deliveries a stored draft is held by; a box with none has none. */
function storedDraftDeliveries(
  storedDraft: ChatDraftAddress | undefined,
  hostId: string | null,
  submittedContent: JsonContent,
  displayedDraftId: string | null | undefined,
): Pick<ChatSendRestore, "draftDeliveries"> {
  return storedDraft === undefined
    ? {}
    : captureComposerDraftDeliveries(
        { address: storedDraft, submittedContent, displayedDraftId },
        hostId,
      );
}

/**
 * The draft's non-document sidecar array, read live. Both the pre-flight read
 * and the post-async finalize go through here so they can never diverge.
 */
function readDraftSidecars(
  draftAddress: ChatDraftAddress | undefined,
): ComposerDraftSidecars {
  const draft = readComposerDraftSnapshot(draftAddress);
  return { annotationRecords: draft.browserAnnotations };
}

/** Before the editor mounts, keep a press against the displayed stored draft. */
function contentAtPress(
  editor: ComposerPromptEditorHandle | null,
  storedDraft: ChatDraftAddress | undefined,
): JsonContent {
  return editor?.getJSON() ?? readComposerDraftSnapshot(storedDraft).content;
}

function isEmptyComposerSubmit(input: {
  readonly contentText: string;
  readonly editorContent: JsonContent;
  readonly annotationRecords: ReadonlyArray<BrowserAnnotationRecord>;
}): boolean {
  return (
    input.contentText.trim().length === 0 &&
    !containsImageAtoms(input.editorContent) &&
    !containsFileAttachments(input.editorContent) &&
    input.annotationRecords.length === 0
  );
}
