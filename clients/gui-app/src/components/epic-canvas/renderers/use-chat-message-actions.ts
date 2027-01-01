import {
  hostOwnerAtPress,
  type HostOwnerRead,
  hostOwnerChanged,
} from "@/lib/host/host-owner";
import { stoppedForNewOwner } from "@/lib/host/host-owner-notice";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { v4 as uuidv4 } from "uuid";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatMessageDelivery } from "@traycer/protocol/host/agent/gui/message-delivery";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import type {
  ChatMessageActions,
  ChatMessageDeliveryPhase,
  ChatMessageEditing,
  ChatMessageUserActions,
} from "@/components/chat/chat-message";
import { isUnstoredLocalSend } from "@/stores/composer/chat-store";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { buildForkWorkspaceSeed } from "@/lib/worktree/fork-workspace-seed";
import {
  readStagedWorktreeIntent,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { clearChatForkWorkspacesForEpic } from "@/lib/worktree/chat-fork-workspace-staging";
import { registerChatCloneOpener } from "@/lib/chats/chat-clone-registry";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import type {
  ChatSessionState,
  InterviewDeliveryRetryIdentity,
} from "@/stores/chats/chat-session-store";
import type { AuthProfile } from "@/stores/auth/auth-store";
import type { ChatForkDialogTarget } from "@/components/chat/chat-fork-dialog";
import type { ChatSurfaceNode } from "./chat-tile-types";
import {
  editSubmitNeedsRevertPrompt,
  revertPromptArtifactCount,
} from "@/lib/chat/file-edits-below-message";
import { useEditFacts } from "@/hooks/chats/use-edit-facts";
import {
  editOwnContent,
  withCourierReplyTarget,
} from "@/components/courier/courier-reply-quote";
import {
  ownEditableMessageIds,
  messagesInEditOrder,
} from "@/lib/chat/person-edit-gate";
import {
  clearCourierReply,
  readCourierReply,
  type CourierQuotedMessage,
  type CourierReplyKey,
} from "@/stores/courier/courier-reply-store";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import {
  buildSubmittedChatJSONContent,
  type SlashCommandCatalog,
} from "@/lib/composer/tiptap-json-content";
import {
  hashOnlyImageHashes,
  commentPictureNodes,
  inlineHashOnlyImageBytes,
} from "@/lib/composer/image-atoms";
import { withHeldComposerContentImageRoots } from "@/lib/composer/composer-content-image-roots";
import { editIsSubmittable } from "@/lib/composer/composer-content";
import {
  messageFiles,
  NO_FILES,
  sendableOrTold,
  suppliedOrTold,
  type SuppliedFiles,
} from "@/lib/composer/message-files";
import type { ChatFilesSupply } from "@/hooks/composer/use-supply-message-files";
import { toast } from "sonner";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";

import { appLogger } from "@/lib/logger";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import {
  confirmedDraftBlobHashes,
  currentDraftBlobOwnerId,
  isDraftBlobUnbridgeable,
  putDraftBlobs,
  guardedBlobClient,
} from "@/lib/drafts/draft-blob-transport";
import {
  blobClientOnPress,
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { blobHashesFromContent } from "@/lib/drafts/draft-write-codec";
import {
  draftImageInliningNeeded,
  prepareDraftImageInlining,
} from "@/lib/drafts/draft-image-inlining";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import {
  chatMessageEditingForInlineEdit,
  closeRestoreDetails,
  editablePersistentMessageId,
  forkableAssistantMessageId,
  inlineEditForPersistentMessage,
  inlineEditIsPending,
  inlineEditLocksMessageActions,
  userMessageSenderForProfile,
} from "./chat-tile-session-state";
import type {
  ChatTileUiAction,
  InlineEditState,
} from "./chat-tile-session-state";

const NOOP = (): void => undefined;

const NO_EDITABLE_MESSAGES: ReadonlySet<string> = new Set();

/** The pending reply an edit's send clears once the host takes the edit. */
interface ReplyClearOnTake {
  readonly clientActionId: string;
  /** The replacement message the edit adds. */
  readonly messageId: string;
  readonly replyKey: CourierReplyKey;
  readonly quoted: CourierQuotedMessage;
}

function sameQuotedMessage(
  left: CourierQuotedMessage,
  right: CourierQuotedMessage,
): boolean {
  if (left.kind === "block") {
    return right.kind === "block" && right.blockId === left.blockId;
  }
  return right.kind === "message" && right.messageId === left.messageId;
}

/**
 * Edit and Delete from here share one gate: each removes the message and
 * every row after it, so a message offers both or neither.
 */
function historyRewritesFor(
  editable: boolean,
  onEdit: () => void,
  onDeleteRequest: () => void,
): Pick<ChatMessageUserActions, "onEdit" | "onDeleteRequest"> {
  return editable
    ? { onEdit, onDeleteRequest }
    : { onEdit: null, onDeleteRequest: null };
}

function deliveringUserMessageActions(
  phase: ChatMessageDeliveryPhase | null,
): ChatMessageUserActions {
  return {
    type: "user",
    enabled: false,
    deliveryPhase: phase,
    confirmingDelete: false,
    editing: null,
    onEdit: null,
    onDeleteRequest: NOOP,
    onDeleteConfirm: NOOP,
    onDeleteCancel: NOOP,
  };
}

/**
 * The actions of a row still on its way to the model: a local copy the host
 * has not stored, or a chat's opening prompt the host has not started. It
 * offers copy and nothing else - no edit, no delete - and its overline shows
 * where it is. Once it starts it is an ordinary message; if
 * it is withdrawn it leaves the transcript and its text goes back to the
 * composer, so there is never a state in which it waits on the user.
 *
 * One object per phase, so a row whose phase has not moved keeps the same
 * actions across renders.
 */
const DELIVERING_USER_MESSAGE_ACTIONS: Readonly<
  Record<ChatMessageDeliveryPhase, ChatMessageUserActions>
> = {
  pending: deliveringUserMessageActions("pending"),
  preparing: deliveringUserMessageActions("preparing"),
};

/**
 * A preparing row whose wait is already on screen: still copy-only, with no
 * status of its own. See {@link deliveringUserMessageActionsFor}.
 */
const PREPARING_WAIT_SHOWN_ACTIONS = deliveringUserMessageActions(null);

/**
 * The actions of a row the host has accepted and not started. `pending` always
 * shows its status - "Sent · waiting for" the bot in a bot's conversation,
 * "Sending" elsewhere (`userRowStatusLabel`): the model does not have the
 * prompt yet, and nothing else on screen says so.
 *
 * `preparing` reads "Setting up" only when nothing else on screen shows the
 * wait, and a status here would repeat it. Two things can: the setup card,
 * which spins while a workspace is still being created or set up, and the
 * pre-turn "Working…" row, which a send owns from Enter and which
 * `useRenderedMessages` suppresses only while that card is in flight.
 */
export function deliveringUserMessageActionsFor(
  phase: ChatMessageDeliveryPhase,
  setupCardShown: boolean,
  workingRowShown: boolean,
): ChatMessageUserActions {
  if (phase === "preparing" && (setupCardShown || workingRowShown)) {
    return PREPARING_WAIT_SHOWN_ACTIONS;
  }
  return DELIVERING_USER_MESSAGE_ACTIONS[phase];
}

/**
 * The phase of `messageId` while the host has accepted it and not started it,
 * `null` for every other row. A withdrawn row is not asked about: it has already
 * left the rendered transcript (`useRenderedMessages`).
 */
function unstartedDeliveryPhase(
  delivery: ChatMessageDelivery | null,
  messageId: string,
): ChatMessageDeliveryPhase | null {
  if (delivery === null || delivery.messageId !== messageId) return null;
  const phase = delivery.state.phase;
  return phase === "pending" || phase === "preparing" ? phase : null;
}

/**
 * How the fork dialog opens. Where its host picker starts and what it lists:
 * `initialHostId` preselects (`null` is the source chat's own host),
 * `onlyHostIds` narrows the list (a team's hosts; `null` is every host), and
 * `carriesComposerDraft` copies the source composer's unsent draft to the clone
 * once the clone exists.
 */
interface ForkDialogOpening {
  readonly initialHostId: string | null;
  readonly onlyHostIds: ReadonlySet<string> | null;
  readonly carriesComposerDraft: boolean;
}

/** Every per-message fork: the source chat's host, every host listed. */
const FORK_ON_SOURCE_HOST: ForkDialogOpening = {
  initialHostId: null,
  onlyHostIds: null,
  carriesComposerDraft: false,
};

/**
 * Whole-chat clones keep the unsent composer draft, including when a
 * sandbox refused a send and the person chose another host.
 */
const CLONE_CARRYING_DRAFT: ForkDialogOpening = {
  ...FORK_ON_SOURCE_HOST,
  carriesComposerDraft: true,
};

/**
 * The parent a fork of this chat is created under. A thread's is its bot,
 * never the chat it was started from; until the tile knows the bot of a chat
 * its host says is a thread, the fork waits (`awaiting-bot`). A chat in the
 * assistant task, which holds one bot and no threads, is not forked (`none`).
 */
export type ChatForkParent =
  | { readonly kind: "known"; readonly parentId: string | null }
  | { readonly kind: "awaiting-bot" }
  | { readonly kind: "none" };

export interface ChatMessageActionsInput {
  readonly dispatchUi: (action: ChatTileUiAction) => void;
  readonly activeInlineEdit: InlineEditState | null;
  readonly canModifyMessages: boolean;
  /**
   * Whether a message has to wait: the chat's agent is still being installed
   * on its computer, the model of a picked one is loading, or its sandbox is
   * not awake. An edit's Save starts a turn, so it waits like Send; Delete does
   * not.
   */
  readonly sendWaits: boolean;
  /**
   * Why it has to wait, as of the call, or `null` once it can go: for an edit
   * whose send is decided after the press (the revert question answered, its
   * images uploaded).
   */
  readonly sendWaitsRefusal: () => string | null;
  readonly canAct: boolean;
  /**
   * The host's delivery view of this chat's opening prompt, or `null` when there
   * is none - every chat past its opening, and every host older than
   * `chat.subscribe@1.15`. It decides one row: the one it names, while that row
   * has not started.
   */
  readonly messageDelivery: ChatMessageDelivery | null;
  /**
   * Whether the rendered transcript carries a worktree setup card
   * (`transcriptShowsSetupCard`). A preparing opening prompt drops its own
   * "Setting up" status while it does - see `deliveringUserMessageActionsFor`.
   */
  readonly setupCardShown: boolean;
  /**
   * Whether the rendered transcript carries the pre-turn "Working…" row
   * (`transcriptShowsWorkingRow`). A preparing opening prompt drops its own
   * "Setting up" status while it does, as it does beside a setup card.
   */
  readonly workingRowShown: boolean;
  readonly interviewDeliveryRetryProtocolSupported: boolean;
  readonly currentComposerSettings: ChatRunSettings;
  readonly editSettings: ChatRunSettings;
  /**
   * The tile's loaded command catalog, or null when it has not loaded. An edit
   * resubmit re-runs `buildSubmittedChatJSONContent`, so it needs the same
   * catalog the original send used - otherwise a `$skill` the user retyped
   * after deleting its chip would silently stay prose.
   */
  readonly slashCatalog: SlashCommandCatalog | null;
  readonly mentionRoots: ReadonlyArray<string>;
  readonly fallbackToGlobalMentionRoots: boolean;
  readonly isActive: boolean;
  readonly currentEpicId: string;
  /** A published copy can be served by a different computer. */
  readonly ownerHostId?: string | undefined;
  readonly node: ChatSurfaceNode;
  readonly chatTitle: string | null;
  readonly forkParent: ChatForkParent;
  readonly messages: ChatSessionState["messages"];
  readonly events: ChatSessionState["events"];
  /**
   * The hydration state behind `messages`/`events`, or `null` on the legacy
   * line where those two ARE the whole transcript. Read only by the
   * revert-scope resolution, which is the one thing here that scans DOWNWARD
   * from a message and so cannot treat the two arrays as complete.
   */
  readonly transcriptWindow: TranscriptWindow | null;
  /** The windows of the chat's two views, for what the one above leaves out. */
  readonly transcripts?: ChatTranscriptViews | undefined;
  readonly profile: AuthProfile | null;
  readonly chatActions: ChatActions;
  readonly pendingActions: ChatSessionState["pendingActions"];
  readonly acceptedActions: ChatSessionState["acceptedActions"];
  readonly confirmingDeleteMessageId: string | null;
  readonly setForkTarget: (target: ChatForkDialogTarget | null) => void;
  // The source chat's live binding, used to seed the fork dialog's workspace
  // picker so a fork starts from the same folders / worktree modes.
  readonly worktreeBinding: WorktreeBinding | null;
  readonly revertOnEditOpen: boolean;
  /** The revert question's "Also revert artifacts" choice. */
  readonly revertOnEditRevertArtifacts: boolean;
  /**
   * Whether a person may write to this chat at all: false for an agent's.
   * An edit open when it turns false closes, with its revert question.
   */
  readonly messageInput: boolean;
  /**
   * Items currently parked in the message queue. They survive a history edit
   * untouched and send after the replacement turn; the revert-on-edit dialog
   * surfaces the count so that isn't a surprise.
   */
  readonly queuedCount: number;
  /**
   * Whether THIS chat's live stream can materialize a draft blob from a bare
   * hash (`chat.subscribe@1.12`).
   *
   * A GETTER, not the boolean, and the same shape `useChatComposerSubmit` and
   * the initial-handoff driver take - for the reason
   * `submit-host-held-image-hashes.ts` states at length: an edit's image read is
   * asynchronous, and the capability can change under it. A reconnect onto a
   * downgraded host between Save and the byte read would leave a captured `true`
   * sending bare hashes into a session that cannot resolve them. Read at each
   * consultation, the answer is the one the send will actually meet.
   *
   * It is a per-CHAT fact rather than a per-host one: one host can serve this
   * chat on a stream that understands the bridge and its neighbour on one that
   * does not, which is why it arrives from the tile rather than being read from
   * a module here.
   */
  readonly getDraftBlobBridgeSupported: () => boolean;
  /** Whether an edit sent now may keep the message's comments; see above. */
  readonly getEditCommentsSupported: () => boolean;
  readonly supplyFiles: ChatFilesSupply;
}

export interface ChatMessageActionsResult {
  readonly messageActionsFor: (
    message: ChatMessageModel,
  ) => ChatMessageActions | null;
  readonly cloneChat: () => void;
  readonly continueOnTeamHosts: (teamHostIds: ReadonlySet<string>) => void;
  readonly revertOnEdit: {
    readonly targetMessageId: string | null;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    /** "Also revert artifacts", as the tile's UI state holds it. */
    readonly revertArtifacts: boolean;
    readonly onRevertArtifactsChange: (revertArtifacts: boolean) => void;
    readonly onRevert: (revertArtifacts: boolean) => void;
    readonly onDontRevert: () => void;
    /**
     * `null` when the transcript below the edit point is not fully hydrated, so
     * the count would be an under-count rather than a measurement. The dialog
     * renders the artifact opt-out without a number in that case - see
     * {@link RevertScope}.
     */
    readonly artifactCount: number | null;
    readonly queuedCount: number;
  };
}

/** The bytes an edit's preparation settled for it. */
interface SuppliedEditBytes {
  readonly imageBase64ByHash: ReadonlyMap<string, string>;
  /** Who owned the chat's computer at the press. */
  readonly hostOwner: HostOwnerRead | null;
  readonly files: SuppliedFiles;
}

/**
 * The synchronous path's empty resolution map - every edit whose images came
 * from the sent message it is editing, which is all of them until a composer
 * starts minting hashes of its own.
 */
const NO_DRAFT_IMAGE_BYTES: ReadonlyMap<string, string> = new Map<
  string,
  string
>();

/**
 * The inline edit as it is RIGHT NOW, published synchronously at every dispatch
 * site rather than read back after React commits.
 *
 * The reducer's copy is a VIEW, and a view arrives late: `dispatchUi` only
 * queues, so an update made while an image preparation is awaiting - an async
 * paste settling, a keystroke - is invisible to every reader outside React
 * until the commit. A layout effect does not help, because the interval that
 * matters is BEFORE any commit happens: the preparation resumes in a microtask
 * and reads a ref that no effect has had a chance to move yet. The send then
 * carried the previous document while the reducer went on to apply the newer
 * one and mark THAT pending, so the acknowledgement closed the editor over an
 * edit that was never sent.
 *
 * So the authority for the DOCUMENT lives here, written before the dispatch that
 * queues the same change, and every send publishes the `revision` it carried.
 *
 * Identity and acknowledgement state are NOT this record's to answer. Which
 * message is being edited, and whether a send is already pending, move through
 * the committed projection - including moves this hook never dispatched, like a
 * rejected dispatch clearing the pending ids so the user can retry. Reading
 * those from here would freeze an editor the projection had already reopened.
 */
interface LiveInlineEdit {
  readonly sessionId: string;
  readonly targetMessageId: string;
  readonly initialContent: JsonContent;
  readonly content: JsonContent;
  readonly comments: InlineEditState["comments"];
  readonly revision: number;
  /**
   * The revision this hook last put on the wire for this session, or `null`
   * when nothing is outstanding.
   *
   * Not a boolean, and not read from the committed `pendingClientActionId`: a
   * send is dispatched and marked pending in the same breath, so between the
   * send and the commit the committed state still says "nothing pending" and a
   * keystroke landing in that gap passed every gate. The reducer then DROPPED
   * it (its own pending guard had caught up by the time it applied) while this
   * record kept it - leaving a document only the next send could see. Cleared
   * when the committed projection shows the send settled, which is what keeps a
   * REJECTED dispatch editable.
   */
  readonly sentRevision: number | null;
}

function commentPictureHashes(
  comments: InlineEditState["comments"],
): ReadonlyArray<string> {
  return (comments ?? []).flatMap(({ imageHash }) =>
    imageHash === null ? [] : [imageHash],
  );
}

/** `content` without the pictures of `comments`, which their cards show. */
function withoutCommentPictures(
  content: JsonContent,
  comments: InlineEditState["comments"],
): JsonContent {
  const pictures = commentPictureNodes(content, commentPictureHashes(comments));
  if (pictures.length === 0) return content;
  return {
    ...content,
    content: content.content?.filter((node) => !pictures.includes(node)),
  };
}

/** `null` leaves the ids out, for a computer that does not know them. */
function keptIds(
  comments: LiveInlineEdit["comments"],
): ReadonlyArray<string> | null {
  if (comments === null) return null;
  return comments.map((comment) => comment.annotationId);
}

/** Says so when the computer stopped keeping comments while the edit was open. */
function commentsRefusedOrTold(
  comments: ReadonlyArray<BrowserAnnotationRecord>,
  getSupported: () => boolean,
): boolean {
  if (comments.length === 0 || getSupported()) return false;
  toast.error("This computer can't keep comments in an edited message", {
    description: "Update Traycer on it, or remove the comments to send.",
  });
  return true;
}

/** `content` with the pictures of the comments an edit keeps back at its end. */
function withCommentPictures(
  content: JsonContent,
  original: JsonContent | null,
  comments: ReadonlyArray<BrowserAnnotationRecord>,
): JsonContent {
  if (original === null || comments.length === 0) return content;
  const pictures = commentPictureNodes(
    original,
    commentPictureHashes(comments),
  );
  return { ...content, content: [...(content.content ?? []), ...pictures] };
}

/**
 * Is a send outstanding for this edit? Both records answer half of it.
 *
 * The LIVE one covers the window the committed copy cannot: a send is
 * dispatched and marked pending in the same breath, so until that mark commits
 * the projection still says nothing is pending. The COMMITTED one covers a mark
 * this hook instance did not make - a renderer remounted around an open editor
 * inherits a send it never issued.
 */
function inlineEditSendOutstanding(
  live: LiveInlineEdit,
  committed: InlineEditState | null,
): boolean {
  if (live.sentRevision !== null) return true;
  return (
    committed !== null &&
    committed.sessionId === live.sessionId &&
    committed.pendingClientActionId !== null
  );
}

/**
 * The ways to fork this chat: from a message, as a whole, or onto a team's
 * hosts.
 *
 * A hook of its own because a callback keeps every value captured in the scope
 * it was made in. These renew with the chat's settings and the tile's send
 * callbacks with the turn. Made in one scope they would hold each other's
 * earlier renders, each with that render's transcript, for as long as the chat
 * stays open.
 */
function useChatForkActions(
  input: Pick<
    ChatMessageActionsInput,
    | "currentEpicId"
    | "node"
    | "chatTitle"
    | "forkParent"
    | "currentComposerSettings"
    | "worktreeBinding"
    | "setForkTarget"
  > & {
    readonly tabHostId: string;
  },
): Pick<ChatMessageActionsResult, "cloneChat" | "continueOnTeamHosts"> & {
  readonly forkAtAssistantMessage: (
    assistantMessageId: string | null,
    hosts: ForkDialogOpening,
  ) => void;
} {
  const {
    tabHostId,
    currentEpicId,
    node,
    chatTitle,
    forkParent,
    currentComposerSettings,
    worktreeBinding,
    setForkTarget,
  } = input;
  // Open the fork dialog seeded to branch the source chat through
  // `assistantMessageId`, or the latest available checkpoint when null. Shared
  // by the host picker and per-message fork buttons.
  const forkAtAssistantMessage = useCallback(
    (assistantMessageId: string | null, hosts: ForkDialogOpening) => {
      const sourceStagingKey: WorktreeStagingKey = {
        surface: "owner",
        hostId: tabHostId,
        epicId: currentEpicId,
        ownerKind: "chat",
        ownerId: node.id,
      };
      const seedInput = {
        binding: worktreeBinding,
        stagedIntent: readStagedWorktreeIntent(sourceStagingKey),
      };
      // Every fork entry point lands here, so none can send a thread's origin
      // as its parent while the bot is unknown.
      if (forkParent.kind !== "known") return;
      const workspaceSeed = buildForkWorkspaceSeed({
        ...seedInput,
        hostId: tabHostId,
      });
      // Seed the fork dialog's picker from the source chat's currently visible
      // workspace (its binding overlaid with any unsent staged choices) so it
      // opens exactly where the source chat's composer is. The dialog applies
      // this through the shared seedIntent -> seedEntryForFolder path.
      // Every host's slot, not just this tab's: the dialog can retarget while
      // it is open, so a previous fork that moved to another machine before
      // closing would otherwise leave that machine's folders staged for the
      // next open.
      clearChatForkWorkspacesForEpic(currentEpicId);
      setForkTarget({
        sourceChatId: node.id,
        sourceChatTitle: chatTitle ?? node.name,
        assistantMessageId,
        parentId: forkParent.parentId,
        settingsSeed: currentComposerSettings,
        workspaceSeed,
        initialHostId: hosts.initialHostId,
        onlyHostIds: hosts.onlyHostIds,
        stagedSandbox: null,
        carriesComposerDraft: hosts.carriesComposerDraft,
      });
    },
    [
      forkParent,
      chatTitle,
      tabHostId,
      currentComposerSettings,
      currentEpicId,
      node.id,
      node.name,
      setForkTarget,
      worktreeBinding,
    ],
  );

  const cloneChat = useCallback(() => {
    forkAtAssistantMessage(null, CLONE_CARRYING_DRAFT);
  }, [forkAtAssistantMessage]);

  // A chat on a host no team owns, in a team's task, continues on that team's
  // hosts - the fork dialog lists them only.
  const continueOnTeamHosts = useCallback(
    (teamHostIds: ReadonlySet<string>): void => {
      const first = teamHostIds.values().next();
      if (first.done === true) return;
      forkAtAssistantMessage(null, {
        initialHostId: first.value,
        onlyHostIds: teamHostIds,
        carriesComposerDraft: false,
      });
    },
    [forkAtAssistantMessage],
  );

  return { forkAtAssistantMessage, cloneChat, continueOnTeamHosts };
}

/**
 * Encapsulates the inline-edit lifecycle (begin, update, submit, delete) and the
 * `messageActionsFor` factory that wires them into the per-message action surface.
 */
export function useChatMessageActions(
  input: ChatMessageActionsInput,
): ChatMessageActionsResult {
  const takeWritePress = useWritePress();
  // The chat is bound to this tab's host for life, so both its own staged
  // slot and the fork scratch slot it seeds belong to that host.
  const tabHostId = useTabHostId();
  // The chat's own host, not the app-wide one, for the same reason `tabHostId`
  // is: the bytes an edit uploads must land where the edit will be sent.
  const tabHostClient = useTabHostClient();
  const {
    dispatchUi,
    activeInlineEdit,
    canModifyMessages,
    sendWaits,
    sendWaitsRefusal,
    canAct,
    messageDelivery,
    setupCardShown,
    workingRowShown,
    interviewDeliveryRetryProtocolSupported,
    currentComposerSettings,
    editSettings,
    slashCatalog,
    mentionRoots,
    fallbackToGlobalMentionRoots,
    isActive,
    currentEpicId,
    node,
    chatTitle,
    forkParent,
    messages: storedMessages,
    events,
    transcriptWindow,
    transcripts,
    profile,
    chatActions,
    pendingActions,
    acceptedActions,
    confirmingDeleteMessageId,
    setForkTarget,
    worktreeBinding,
    getDraftBlobBridgeSupported,
    getEditCommentsSupported,
    supplyFiles,
    messageInput,
    revertOnEditOpen,
  } = input;
  const canSaveEdit = canModifyMessages && !sendWaits;
  // The chat an inline edit is re-sent to; its @-menu leaves the chat out.
  const chatId = node.id;

  /**
   * What the edit does to the messages after it.
   *
   * Resolved once for all its readers below, because the submit gate and the
   * dialog's artifact count are two halves of one prompt and must not be able
   * to disagree about its scope.
   */
  const {
    revertScope,
    clearsLaterMessages: editClearsLater,
    loading: revertScopeLoading,
    clearsQuotedMessage,
  } = useEditFacts({
    messages: storedMessages,
    events,
    transcriptWindow,
    transcripts,
    // The target id alone, NOT `activeInlineEdit`: that object gets a fresh
    // identity on every `updateInlineEdit`, i.e. per keystroke, while
    // the answers depend only on which message is being edited.
    editedMessageId: activeInlineEdit?.targetMessageId ?? null,
  });
  const editIndex =
    canModifyMessages && transcriptWindow !== null
      ? transcriptWindow.skeleton
      : null;
  const messages = useMemo(
    () =>
      editIndex === null
        ? storedMessages
        : messagesInEditOrder(storedMessages, editIndex),
    [storedMessages, editIndex],
  );
  /**
   * The person's messages that offer Edit; see `ownEditableMessageIds`. None
   * while no message can be changed, so a streaming turn, which replaces
   * `messages` on every delta, does not walk them.
   */
  const editableMessageIds = useMemo(
    () =>
      canModifyMessages
        ? ownEditableMessageIds({ messages, profile })
        : NO_EDITABLE_MESSAGES,
    [canModifyMessages, messages, profile],
  );
  // A Delete armed on a message that no longer offers it (another person's
  // message has loaded below it) is disarmed. While nothing can be changed
  // the set is empty on purpose, so an armed Delete waits out that window.
  useEffect(() => {
    if (!canModifyMessages || confirmingDeleteMessageId === null) return;
    if (editableMessageIds.has(confirmingDeleteMessageId)) return;
    dispatchUi({
      type: "setConfirmingDeleteMessageId",
      confirmingDeleteMessageId: null,
    });
  }, [
    canModifyMessages,
    confirmingDeleteMessageId,
    dispatchUi,
    editableMessageIds,
  ]);

  /** A pending reply an edit in flight clears once the host takes it. */
  const replyClearOnTakeRef = useRef<ReplyClearOnTake | null>(null);
  /**
   * The edit whose Send waits for the rows its revert question reads, and then
   * for `sendWaits` to end. `revision` is the text it was pressed on.
   */
  const awaitingScopeRef = useRef<{
    readonly sessionId: string;
    readonly revision: number;
    readonly press: WritePress;
    readonly hostOwner: HostOwnerRead | null;
  } | null>(null);
  /** See `LiveInlineEdit`: the authority for what a send would carry. */
  const liveInlineEditRef = useRef<LiveInlineEdit | null>(null);
  // An agent's chat takes no person's edit: one open when the chat was
  // labelled closes, and so does its revert question. Neither could send.
  const agentClosesOpenEdit =
    !messageInput && (activeInlineEdit !== null || revertOnEditOpen);
  useEffect(() => {
    if (!agentClosesOpenEdit) return;
    liveInlineEditRef.current = null;
    dispatchUi({ type: "clearInlineEdit" });
    dispatchUi({ type: "setRevertOnEditOpen", open: false });
  }, [agentClosesOpenEdit, dispatchUi]);
  /**
   * The reducer can outlive this hook. Keep the committed edit so a
   * remounted renderer can recover the open editor and still save.
   */
  const committedInlineEditRef = useRef(activeInlineEdit);

  /**
   * The live record, adopting the committed edit when this hook has none yet.
   * Seeds the live ref on adoption so the async continuations below - which have
   * no render-time value to fall back on - always find one.
   */
  const currentLiveInlineEdit = useCallback((): LiveInlineEdit | null => {
    const committed = committedInlineEditRef.current;
    const live = liveInlineEditRef.current;
    if (committed === null) return null;
    // Identity from the COMMITTED state, document from the live record: a
    // committed edit that disagrees about which session or which message is
    // being edited is a different edit, and the live record belongs to the one
    // it replaced.
    if (
      live !== null &&
      live.sessionId === committed.sessionId &&
      live.targetMessageId === committed.targetMessageId
    ) {
      return live;
    }
    const adopted: LiveInlineEdit = {
      sessionId: committed.sessionId,
      targetMessageId: committed.targetMessageId,
      initialContent: committed.initialContent,
      content: committed.currentContent,
      comments: committed.comments,
      revision: committed.revision,
      // A remount around an open editor adopts whatever the projection says,
      // including a send that is still outstanding.
      sentRevision:
        committed.pendingClientActionId === null ? null : committed.revision,
    };
    liveInlineEditRef.current = adopted;
    return adopted;
  }, []);

  const beginInlineEdit = useCallback(
    (message: ChatMessageModel) => {
      if (!canModifyMessages) return;
      if (message.persistentMessageId === null) return;
      if (message.structuredContent === null) return;
      const persistentMessageId = message.persistentMessageId;
      if (!editableMessageIds.has(persistentMessageId)) return;
      if (
        activeInlineEdit !== null &&
        activeInlineEdit.targetMessageId !== persistentMessageId &&
        activeInlineEdit.dirty
      ) {
        return;
      }
      // A comment is its card, and the edit keeps its picture with it. A host
      // that keeps none gets the message as it always did, pictures included.
      const comments = getEditCommentsSupported()
        ? (message.browserAnnotations ?? [])
        : null;
      const content = withoutCommentPictures(
        structuredClone(message.structuredContent),
        comments,
      );
      // Minted here, not in the reducer: React may invoke a reducer twice and
      // `uuidv4()` would answer differently each time.
      const sessionId = uuidv4();
      liveInlineEditRef.current = {
        sessionId,
        targetMessageId: persistentMessageId,
        initialContent: content,
        content,
        comments,
        revision: 0,
        sentRevision: null,
      };
      dispatchUi({
        type: "beginInlineEdit",
        sessionId,
        targetMessageId: persistentMessageId,
        originalMessage: message,
        initialContent: content,
        comments,
      });
    },
    [
      activeInlineEdit,
      canModifyMessages,
      dispatchUi,
      editableMessageIds,
      getEditCommentsSupported,
    ],
  );

  const changeInlineEdit = useCallback(
    (change: Partial<Pick<LiveInlineEdit, "content" | "comments">>) => {
      const live = currentLiveInlineEdit();
      if (live === null) return;
      // Mirrors the reducer's own guard: once a send is out, the editor is
      // frozen until it settles.
      if (inlineEditSendOutstanding(live, committedInlineEditRef.current)) {
        return;
      }
      const revision = live.revision + 1;
      const { content, comments } = { ...live, ...change };
      liveInlineEditRef.current = { ...live, content, comments, revision };
      dispatchUi({ type: "updateInlineEdit", content, comments, revision });
    },
    [currentLiveInlineEdit, dispatchUi],
  );
  const updateInlineEdit = useCallback(
    (content: JsonContent, _selection: { from: number; to: number }) =>
      changeInlineEdit({ content }),
    [changeInlineEdit],
  );
  const updateInlineEditComments = useCallback<
    ChatMessageEditing["onCommentsChange"]
  >((comments) => changeInlineEdit({ comments }), [changeInlineEdit]);

  /**
   * The edit send itself, over the inline-edit state that is going to be sent.
   *
   * `edit` is a parameter rather than the closed-over `activeInlineEdit`
   * because the byte-resolution branch below re-reads the LIVE edit after its
   * await - the reducer mints a fresh `currentContent` on every keystroke, so
   * the captured one is stale by the time a host read returns.
   */
  const submitPreparedEdit = useCallback(
    (
      edit: LiveInlineEdit,
      supplied: SuppliedEditBytes,
      revertFileChanges: boolean,
      revertArtifacts: boolean,
    ) => {
      if (!canModifyMessages) return;
      const waits = sendWaitsRefusal();
      if (waits !== null) {
        toast(waits);
        return;
      }
      // Read again at the send itself: an image removed while its upload was
      // in flight can empty an edit Send was pressed on. With nothing of the
      // person's own left, a reply's held quote included, nothing is sent and
      // the edit stays open.
      if (
        !editIsSubmittable(
          editOwnContent(edit.initialContent, edit.content),
          edit.comments,
        )
      ) {
        return;
      }
      const comments = edit.comments ?? [];
      if (commentsRefusedOrTold(comments, getEditCommentsSupported)) return;
      const sender = userMessageSenderForProfile(profile);
      if (sender === null) return;
      const committed = committedInlineEditRef.current;
      const original =
        committed?.sessionId === edit.sessionId
          ? committed.originalMessage.structuredContent
          : null;
      const content = sendableOrTold(
        withCourierReplyTarget(
          original,
          withCommentPictures(
            buildSubmittedChatJSONContent(
              inlineHashOnlyImageBytes(
                edit.content,
                supplied.imageBase64ByHash,
              ),
              slashCatalog,
            ),
            original,
            comments,
          ),
        ),
        supplied.files,
      );
      if (content === null) return;
      const sent = chatActions.editUserMessage({
        targetMessageId: edit.targetMessageId,
        content,
        keptAnnotationIds: keptIds(edit.comments),
        sender,
        settings: editSettings,
        revertFileChanges,
        revertArtifacts,
        hostOwner: supplied.hostOwner,
      });
      if (sent === null) return;
      // A complete Revert sends no result, so retire the old list here.
      if (revertFileChanges) closeRestoreDetails();
      // Before the dispatch, for the same reason the content is live at all:
      // this is what freezes the editor, and a value that only becomes true at
      // commit is not read by anything running before it.
      if (liveInlineEditRef.current?.sessionId === edit.sessionId) {
        liveInlineEditRef.current = { ...edit, sentRevision: edit.revision };
      }
      dispatchUi({
        type: "markInlineEditPending",
        targetMessageId: edit.targetMessageId,
        clientActionId: sent.clientActionId,
        messageId: sent.messageId,
        // What this send actually carried. The reducer refuses the mark if the
        // committed edit has moved past it.
        sentRevision: edit.revision,
      });
      dispatchUi({
        type: "setConfirmingDeleteMessageId",
        confirmingDeleteMessageId: null,
      });
      // A reply the message box holds to a message this edit clears would
      // quote, and lead to, a message that is gone once the host takes the
      // edit; one it refuses keeps it.
      const replyKey = { hostId: tabHostId, chatId };
      const reply = readCourierReply(replyKey);
      if (
        reply !== null &&
        clearsQuotedMessage(edit.targetMessageId, reply.quoted)
      ) {
        replyClearOnTakeRef.current = {
          clientActionId: sent.clientActionId,
          messageId: sent.messageId,
          replyKey,
          quoted: reply.quoted,
        };
      }
    },
    [
      sendWaitsRefusal,
      canModifyMessages,
      chatActions,
      chatId,
      clearsQuotedMessage,
      dispatchUi,
      editSettings,
      getEditCommentsSupported,
      profile,
      slashCatalog,
      tabHostId,
    ],
  );
  // Settles the reply owed a clear by an edit sent above: cleared once the
  // host takes the edit (its action accepted, or its replacement row in the
  // transcript), kept once it refuses it, and only while the box still holds
  // the same quote.
  useEffect(() => {
    const owed = replyClearOnTakeRef.current;
    if (owed === null) return;
    const taken =
      Object.hasOwn(acceptedActions, owed.clientActionId) ||
      messages.some(
        (message) =>
          message.role === "user" && message.messageId === owed.messageId,
      );
    if (!taken && Object.hasOwn(pendingActions, owed.clientActionId)) return;
    replyClearOnTakeRef.current = null;
    if (!taken) return;
    const reply = readCourierReply(owed.replyKey);
    if (reply !== null && sameQuotedMessage(reply.quoted, owed.quoted)) {
      clearCourierReply(owed.replyKey);
    }
  }, [acceptedActions, messages, pendingActions]);
  // The LATEST send, for the continuation below: `submitPreparedEdit` gets a
  // fresh identity whenever its own inputs move, and a value captured before an
  // await is stale by construction. LAYOUT-timed so it is in place before the
  // browser paints the render that produced it.
  const submitPreparedEditRef = useRef(submitPreparedEdit);
  useLayoutEffect(() => {
    submitPreparedEditRef.current = submitPreparedEdit;
  }, [submitPreparedEdit]);
  // The document itself is NOT mirrored through an effect - see `LiveInlineEdit`
  // for why no effect timing can cover it. What an effect IS right for is the
  // projection: `activeInlineEdit` can become null with no dispatch at all (an
  // acknowledgement settles the edit through `projectInlineEditAgainstState`),
  // and the live record has to follow it down or it outlives its editor.
  useLayoutEffect(() => {
    committedInlineEditRef.current = activeInlineEdit;
    if (activeInlineEdit === null) {
      liveInlineEditRef.current = null;
      return;
    }
    // A send that is no longer pending has settled, and a REJECTED dispatch
    // settles by reopening the editor - so the freeze has to lift here rather
    // than stay latched on the record. Accepted sends never reach this: the
    // projection answers `null` for them and the branch above runs instead.
    const live = liveInlineEditRef.current;
    if (
      live !== null &&
      live.sessionId === activeInlineEdit.sessionId &&
      live.sentRevision !== null &&
      activeInlineEdit.pendingClientActionId === null
    ) {
      liveInlineEditRef.current = { ...live, sentRevision: null };
    }
  }, [activeInlineEdit]);
  /**
   * The edit SESSION whose image preparation is in flight, or `null`.
   *
   * A reopened edit must not wait for an obsolete read to finish.
   * The continuation checks sessionId so the old read cannot send.
   */
  const editImagePrepFlight = useRef<string | null>(null);

  const performEditSubmit = useCallback(
    (
      revertFileChanges: boolean,
      revertArtifacts: boolean,
      hostOwner: HostOwnerRead | null,
    ) => {
      // Always dismiss the modal first - if any guard below bails (the inline
      // edit was invalidated by an incoming snapshot, etc.) the modal must not
      // be left open with dead buttons.
      dispatchUi({ type: "setRevertOnEditOpen", open: false });
      // The live record, not the committed projection: the whole decision below
      // - which hashes need inlining, and therefore whether this send is
      // synchronous at all - is about the document that would be SENT.
      const live = currentLiveInlineEdit();
      if (live === null) return;
      if (inlineEditSendOutstanding(live, committedInlineEditRef.current)) {
        return;
      }
      // The account this Save is made as, taken at the press before any wait.
      const press = takeWritePress();
      // The images this editor was SEEDED with are the sent message's own, so
      // the epic already holds them and they travel as bare hashes exactly as
      // they always have. Only what the user added since is this client's to
      // supply. Re-inlining the inherited ones would put the whole screenshot
      // back on a wire that has been carrying a 64-character hash.
      const inherited = new Set(blobHashesFromContent(live.initialContent));
      // ...and what this client has since PUT on the host joins them, because a
      // digest the host acknowledges holding is a digest it can materialize.
      //
      // The ordinary send's `submitHostHeldImageHashes` in the same union, and
      // deliberately not a call to it: that function's inherited half comes from
      // the composer incarnation registry, which an inline edit has no entry in -
      // its seeded document IS its record. Everything below the first line is
      // that function, so read its docblock for the argument; what follows is
      // only what differs.
      //
      // Recomputed at every call rather than captured: the upload below widens
      // it mid-flight, and the chat's stream can lose the bridge while an
      // image read is still running. Both readings have to be as of NOW - which
      // is also why `getDraftBlobBridgeSupported` is a getter and not the
      // boolean this render saw.
      const hostHeldFor = (content: JsonContent): ReadonlySet<string> => {
        if (!getDraftBlobBridgeSupported()) return inherited;
        const confirmed = confirmedDraftBlobHashes(
          tabHostId,
          currentDraftBlobOwnerId(),
          hashOnlyImageHashes(content),
        );
        if (confirmed.size === 0) return inherited;
        const held = new Set(inherited);
        for (const hash of confirmed) {
          // A digest this host has refused by FORMAT is subtracted even when it
          // is otherwise confirmed: both can be true after a downgrade, and the
          // refusal is the more recent and more specific fact.
          if (isDraftBlobUnbridgeable(tabHostId, hash)) continue;
          held.add(hash);
        }
        return held;
      };
      const pending = draftImageInliningNeeded(
        live.content,
        hostHeldFor(live.content),
      );
      // The editing SESSION, not just its target. Cancel-and-reopen of the same
      // message keeps `targetMessageId` and is a different edit entirely - the
      // user did not press send on it.
      const sessionId = live.sessionId;
      const hasFiles = messageFiles(live.content).length > 0;
      if (pending.length === 0 && !hasFiles) {
        submitPreparedEdit(
          live,
          {
            imageBase64ByHash: NO_DRAFT_IMAGE_BYTES,
            files: NO_FILES,
            hostOwner,
          },
          revertFileChanges,
          revertArtifacts,
        );
        return;
      }
      if (editImagePrepFlight.current === sessionId) return;
      editImagePrepFlight.current = sessionId;
      const targetMessageId = live.targetMessageId;
      // `currentContent` lives only in this tile's reducer, so while the read
      // runs it is the sole thing naming these bytes to the image GC.
      // A LABEL; the helper mints the per-acquisition key. See its doc.
      const rootsLabel = `inline-edit-submit:${targetMessageId}`;
      // The hold/release try/finally lives in the helper: a `try` without a
      // `catch` in a hook body defeats the React Compiler's memoization.
      // The live document's hash-only images MINUS anything host-held, read as
      // of NOW. Hoisted out of the `prepareDraftImageInlining` argument because
      // the upload below has to be followed by exactly this read: the set that
      // survives an upload is the set that still owes bytes.
      const readRequiredHashes = (): ReadonlyArray<string> => {
        const current = currentLiveInlineEdit();
        if (current === null) return [];
        if (current.sessionId !== sessionId) return [];
        return draftImageInliningNeeded(
          current.content,
          hostHeldFor(current.content),
        );
      };
      void withHeldComposerContentImageRoots(
        rootsLabel,
        live.content,
        async () => {
          // UPLOAD FIRST, and inline only what the upload could not place.
          //
          // The order is the whole point of the arm. `prepareDraftImageInlining`
          // reads bytes for its `initialHashes` unconditionally on the first
          // pass, so a set computed before the upload would be read, base64'd
          // and committed even for digests the host had meanwhile acked - the
          // megabyte back on a wire that was about to carry 64 characters.
          //
          // Inside the held roots, so the bytes this reads are the ones the GC
          // is being told not to collect. Before the reconcile loop, because
          // that loop's first act is the read this upload exists to avoid.
          //
          // FAIL-CLOSED per digest and by construction, not by checking: the
          // return value is ignored because the only thing that widens
          // `hostHeldFor` is the confirmation `putDraftBlobs` records, and it
          // records one only for a digest the host acked. A missing local blob,
          // a digest mismatch, an over-cap body, a failed put, a host that
          // withholds the methods - every one of them simply leaves the hash in
          // the required set below, where it inlines exactly as it did before
          // this arm existed.
          //
          // Only `pending` is offered. An image pasted DURING the upload is not
          // chased with a second one: it arrives in the reconcile loop and
          // travels inline, which costs bytes and never an image.
          if (tabHostClient !== null && getDraftBlobBridgeSupported()) {
            await putDraftBlobs(
              tabHostId,
              blobClientOnPress(
                press,
                guardedBlobClient(
                  tabHostClient,
                  () => !hostOwnerChanged(hostOwner, tabHostId),
                ),
              ),
              pending,
              currentDraftBlobOwnerId(),
            );
          }
          // A file may have been removed from the edit during the upload.
          const edited = currentLiveInlineEdit();
          if (edited === null || edited.sessionId !== sessionId) return;
          const supplied =
            messageFiles(edited.content).length > 0
              ? await supplyFiles(edited.content, press, hostOwner)
              : null;
          const files =
            supplied === null ? NO_FILES : suppliedOrTold(supplied, "edit");
          if (files === null) return;
          await prepareDraftImageInlining({
            // Post-upload, so a digest the host just acked is never read for
            // bytes. Empty is the ordinary outcome of a successful upload, and
            // it is a real state here rather than a degenerate one: the loop
            // resolves nothing, finds nothing missing, and commits an empty map
            // - which is the synchronous send with every node left hash-only.
            initialHashes: readRequiredHashes(),
            // The edit composer's bytes are mirrored to the CHAT's own host,
            // not the app-wide one, and the live mirror session is resolved
            // here rather than captured in render.
            target: draftImageByteTargetForHost(tabHostId),
            readRequiredHashes,
            // Synchronous with the final required-set read: no image can
            // arrive between that check and this send.
            commit: (base64ByHash) => {
              const current = currentLiveInlineEdit();
              // A different target, a closed edit, or one the user already sent
              // is a different intent; sending the captured document would send
              // text the user can no longer see.
              if (
                current === null ||
                current.targetMessageId !== targetMessageId
              ) {
                return;
              }
              // A cancelled-and-reopened edit of the SAME message is a new
              // session, and this preparation belongs to the old one.
              if (current.sessionId !== sessionId) return;
              if (
                inlineEditSendOutstanding(
                  current,
                  committedInlineEditRef.current,
                )
              ) {
                return;
              }
              // The Save's hand-over to its send, after the upload and the
              // byte reads: an edit saved as one account is never sent as the
              // next. It ends here unsent, the edit still open.
              if (writePressEnded(press)) return;
              if (stoppedForNewOwner(hostOwner, tabHostId)) return;
              submitPreparedEditRef.current(
                current,
                { imageBase64ByHash: base64ByHash, files, hostOwner },
                revertFileChanges,
                revertArtifacts,
              );
            },
          });
        },
        () => {
          // Only if this flight still owns the slot: a newer session'"'"'s
          // preparation may have claimed it while this one was in the air, and
          // clearing it then would unblock a double-send for that session.
          if (editImagePrepFlight.current === sessionId) {
            editImagePrepFlight.current = null;
          }
        },
      ).catch((error: unknown) => {
        if (writePressEnded(press)) return;
        // The helper propagates rather than swallowing, so `void` alone left
        // this unhandled. The flag is cleared by its `finally` either way.
        appLogger.error(
          "[chat-tile] inline edit image preparation failed",
          { targetMessageId },
          error,
        );
        // Without feedback, Save appears to do nothing and leaves the
        // editor open.
        toast.error("Couldn't prepare the images in this edit.", {
          description: "The edit is still open - try saving again.",
        });
      });
    },
    [
      currentLiveInlineEdit,
      takeWritePress,
      dispatchUi,
      getDraftBlobBridgeSupported,
      supplyFiles,
      submitPreparedEdit,
      tabHostClient,
      tabHostId,
    ],
  );

  const submitInlineEditFor = useCallback(
    (hostOwner: HostOwnerRead | null) => {
      if (activeInlineEdit === null) return;
      if (!canSaveEdit) return;
      if (userMessageSenderForProfile(profile) === null) return;
      if (revertScopeLoading) {
        const live = currentLiveInlineEdit();
        if (live === null) return;
        // The last press counts: an earlier one may be another account's, or
        // have been made on another text.
        awaitingScopeRef.current = {
          sessionId: live.sessionId,
          revision: live.revision,
          press: takeWritePress(),
          hostOwner,
        };
        return;
      }
      // Editing a previous message with reversible edits below it - or a history
      // this side cannot see the bottom of - prompts for a revert first;
      // otherwise submit straight through. See `editSubmitNeedsRevertPrompt`.
      //
      // Null only when there is no active edit, which the guard above already
      // returned on - the memo is keyed by the same value.
      if (revertScope === null) return;
      if (editSubmitNeedsRevertPrompt(revertScope)) {
        dispatchUi({ type: "setRevertOnEditOpen", open: true });
        return;
      }
      performEditSubmit(false, true, hostOwner);
    },
    [
      activeInlineEdit,
      canSaveEdit,
      currentLiveInlineEdit,
      dispatchUi,
      performEditSubmit,
      profile,
      revertScope,
      revertScopeLoading,
      takeWritePress,
    ],
  );
  const submitInlineEdit = useCallback(
    () => submitInlineEditFor(hostOwnerAtPress(tabHostId)),
    [submitInlineEditFor, tabHostId],
  );
  // Finishes a Send that waited: for the edit it was pressed on, while that is
  // still open with the same text, as the account that pressed it, and for the
  // computer's owner at the press. The
  // editor takes text meanwhile, and a half-written one must not go out by
  // itself. It waits on while sending does. Once the chat's messages can no
  // longer be changed it is given up: sent after the turn that began, it would
  // clear that turn's answer.
  useEffect(() => {
    const awaiting = awaitingScopeRef.current;
    if (awaiting === null) return;
    if (!canModifyMessages) {
      awaitingScopeRef.current = null;
      return;
    }
    if (revertScopeLoading || sendWaits) return;
    awaitingScopeRef.current = null;
    if (activeInlineEdit?.sessionId !== awaiting.sessionId) return;
    if (currentLiveInlineEdit()?.revision !== awaiting.revision) return;
    if (writePressEnded(awaiting.press)) return;
    if (stoppedForNewOwner(awaiting.hostOwner, tabHostId)) return;
    submitInlineEditFor(awaiting.hostOwner);
  }, [
    activeInlineEdit,
    canModifyMessages,
    currentLiveInlineEdit,
    revertScopeLoading,
    sendWaits,
    submitInlineEditFor,
    tabHostId,
  ]);

  const deleteMessageSuffix = useCallback(
    (messageId: string) => {
      // An older host does not refuse a cut holding another person's message,
      // so a confirm that outlived the gate sends nothing.
      if (!editableMessageIds.has(messageId)) return;
      if (chatActions.deleteMessageSuffix(messageId) !== null) {
        dispatchUi({
          type: "setConfirmingDeleteMessageId",
          confirmingDeleteMessageId: null,
        });
      }
    },
    [chatActions, dispatchUi, editableMessageIds],
  );

  const { forkAtAssistantMessage, cloneChat, continueOnTeamHosts } =
    useChatForkActions({
      tabHostId,
      currentEpicId,
      node,
      chatTitle,
      forkParent,
      currentComposerSettings,
      worktreeBinding,
      setForkTarget,
    });

  const messageActionsFor = useCallback(
    (message: ChatMessageModel): ChatMessageActions | null => {
      const interviewDeliveryRetry =
        canAct && interviewDeliveryRetryProtocolSupported
          ? {
              isPending: (identity: InterviewDeliveryRetryIdentity): boolean =>
                [
                  ...Object.values(pendingActions),
                  ...Object.values(acceptedActions),
                ].some((action) => {
                  const pendingIdentity = action.interviewDeliveryRetry;
                  return (
                    pendingIdentity !== null &&
                    pendingIdentity.blockId === identity.blockId &&
                    pendingIdentity.settlementId === identity.settlementId &&
                    pendingIdentity.deliveryId === identity.deliveryId &&
                    pendingIdentity.generation === identity.generation
                  );
                }),
              onRetry: (identity: InterviewDeliveryRetryIdentity): void => {
                chatActions.interviewDeliveryRetry(identity);
              },
            }
          : null;
      const assistantMessageId = forkableAssistantMessageId(message);
      if (assistantMessageId !== null) {
        if (!canAct) return null;
        return {
          type: "assistant",
          fork:
            forkParent.kind === "none"
              ? null
              : {
                  enabled: forkParent.kind === "known",
                  pending: forkParent.kind === "awaiting-bot",
                  onFork: () =>
                    forkAtAssistantMessage(
                      assistantMessageId,
                      FORK_ON_SOURCE_HOST,
                    ),
                },
          interviewDeliveryRetry,
        };
      }
      if (message.role === "assistant" && interviewDeliveryRetry !== null) {
        return {
          type: "assistant",
          fork: null,
          interviewDeliveryRetry,
        };
      }
      if (isUnstoredLocalSend(message))
        return DELIVERING_USER_MESSAGE_ACTIONS.pending;
      const persistentMessageId = editablePersistentMessageId(message);
      if (persistentMessageId === null) return null;
      // Ahead of every gate below: the status shows whatever else is going on,
      // and nothing below may offer this row an action while it lasts.
      const deliveryPhase = unstartedDeliveryPhase(
        messageDelivery,
        persistentMessageId,
      );
      if (deliveryPhase !== null) {
        return deliveringUserMessageActionsFor(
          deliveryPhase,
          setupCardShown,
          workingRowShown,
        );
      }
      if (
        inlineEditLocksMessageActions(activeInlineEdit, persistentMessageId)
      ) {
        return null;
      }

      const editing = inlineEditForPersistentMessage(
        activeInlineEdit,
        persistentMessageId,
      );
      if (!canModifyMessages && editing === null) return null;
      const pending = inlineEditIsPending(editing);

      return {
        type: "user",
        enabled: canModifyMessages && !pending,
        deliveryPhase: null,
        confirmingDelete: confirmingDeleteMessageId === persistentMessageId,
        editing: chatMessageEditingForInlineEdit({
          editing,
          isActive,
          canModifyMessages: canSaveEdit,
          editSettings,
          mentionRoots,
          fallbackToGlobalMentionRoots,
          currentEpicId,
          currentChatId: chatId,
          clearsLaterMessages: editClearsLater,
          onSnapshot: updateInlineEdit,
          onCommentsChange: updateInlineEditComments,
          onSubmit: submitInlineEdit,
          onCancel: () => {
            if (pending) return;
            liveInlineEditRef.current = null;
            dispatchUi({ type: "clearInlineEdit" });
          },
        }),
        ...historyRewritesFor(
          editableMessageIds.has(persistentMessageId),
          () => beginInlineEdit(message),
          () => {
            liveInlineEditRef.current = null;
            dispatchUi({ type: "clearInlineEdit" });
            dispatchUi({
              type: "setConfirmingDeleteMessageId",
              confirmingDeleteMessageId: persistentMessageId,
            });
          },
        ),
        onDeleteConfirm: () => {
          deleteMessageSuffix(persistentMessageId);
        },
        onDeleteCancel: () => {
          dispatchUi({
            type: "setConfirmingDeleteMessageId",
            confirmingDeleteMessageId: null,
          });
        },
      };
    },
    [
      activeInlineEdit,
      beginInlineEdit,
      canAct,
      canModifyMessages,
      canSaveEdit,
      confirmingDeleteMessageId,
      currentEpicId,
      chatId,
      deleteMessageSuffix,
      dispatchUi,
      editClearsLater,
      editSettings,
      editableMessageIds,
      fallbackToGlobalMentionRoots,
      forkAtAssistantMessage,
      forkParent.kind,
      isActive,
      interviewDeliveryRetryProtocolSupported,
      mentionRoots,
      messageDelivery,
      setupCardShown,
      workingRowShown,
      pendingActions,
      acceptedActions,
      chatActions,
      submitInlineEdit,
      updateInlineEdit,
      updateInlineEditComments,
    ],
  );

  const handleRevertOnEditOpenChange = useCallback(
    (open: boolean): void => {
      dispatchUi({ type: "setRevertOnEditOpen", open });
    },
    [dispatchUi],
  );
  const handleRevertArtifactsChange = useCallback(
    (revertArtifacts: boolean): void => {
      dispatchUi({ type: "setRevertOnEditRevertArtifacts", revertArtifacts });
    },
    [dispatchUi],
  );

  const revertOnEditArtifactCount = revertPromptArtifactCount(revertScope);

  // A clone on another host is another bot, which the assistant task never gets.
  const assistantTask = useIsAssistantTask(currentEpicId);
  useEffect(() => {
    if (assistantTask || forkParent.kind !== "known") return;
    return registerChatCloneOpener(node.id, () => {
      forkAtAssistantMessage(null, CLONE_CARRYING_DRAFT);
    });
  }, [assistantTask, forkAtAssistantMessage, forkParent.kind, node.id]);

  useEffect(() => {
    if (assistantTask || forkParent.kind !== "known") return;
    return registerChatCloneOpener(
      {
        epicId: currentEpicId,
        chatId: node.id,
        sourceHostId: input.ownerHostId ?? tabHostId,
        sourceTileInstanceId: node.instanceId,
      },
      cloneChat,
    );
  }, [
    assistantTask,
    currentEpicId,
    cloneChat,
    forkParent.kind,
    input.ownerHostId,
    node.id,
    node.instanceId,
    tabHostId,
  ]);

  return {
    messageActionsFor,
    cloneChat,
    continueOnTeamHosts,
    revertOnEdit: {
      targetMessageId: activeInlineEdit?.targetMessageId ?? null,
      open: input.revertOnEditOpen,
      onOpenChange: handleRevertOnEditOpenChange,
      revertArtifacts: input.revertOnEditRevertArtifacts,
      onRevertArtifactsChange: handleRevertArtifactsChange,
      onRevert: (revertArtifacts: boolean) =>
        performEditSubmit(true, revertArtifacts, hostOwnerAtPress(tabHostId)),
      onDontRevert: () =>
        performEditSubmit(false, true, hostOwnerAtPress(tabHostId)),
      artifactCount: revertOnEditArtifactCount,
      queuedCount: input.queuedCount,
    },
  };
}
