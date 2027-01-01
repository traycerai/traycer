import { imageBlobCache } from "@/lib/attachments/image-blob-cache";
import { rememberSentPictures } from "@/lib/attachments/sent-chat-pictures";
import {
  confirmDraftDestination,
  releaseDraftStop,
  closeSentDraft,
} from "@/stores/epics/initial-chat-handoff-store";
import { bindDraftFollowUps, returnDraftFollowUps } from "./draft-follow-ups";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatRunSettingsOverrideValues,
  ChatSettingsOverrideMask,
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import type {
  WorktreeBindingWorkspaceMode,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
  isTransientHostRpcFailure,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { isWebApp } from "@/lib/mobile-app";
import { pendingPhoneDraftWrite } from "@/lib/persist/phone-draft-commits";
import { isTraycerAccountRefusal } from "@/lib/traycer-accounts/traycer-account-hint";
import { readMessageAccount } from "@/lib/traycer-accounts/traycer-accounts";
import { useAuthStore } from "@/stores/auth/auth-store";
import { keepThreadStartMessage } from "@/stores/courier/thread-start-message-store";
import {
  changeChatDraft,
  useChatDrafts,
  knownUnsentDraft,
  noteDraftRefusal,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  addUnsentText,
  readComposerDraftSnapshot,
} from "@/stores/composer/composer-draft-store";
import { readChatPowers } from "./use-chat-powers";
import {
  fileAttachmentIdentities,
  fileAttachmentIdentity,
} from "@/lib/composer/file-attachments";
import { CHAT_SETTINGS_OVERRIDE_MASK_KEYS } from "@traycer/protocol/host/epic/unary-schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { v4 as uuid } from "uuid";
import { OlderComputerError } from "./older-computer";
import { base64ToBytes } from "@/lib/composer/image-base64";
import {
  startDraftFileWrite,
  startImageRestore,
} from "@/lib/composer/landing-image-store";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  appendImageAttachmentAtoms,
  stripInlineImageHashes,
} from "@/lib/composer/image-atoms";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import {
  recordModelStandIn,
  type SentRun,
} from "@/stores/composer/model-stand-in-store";

/** The most of an anchor message a thread away from its bot quotes. */
const ANCHOR_QUOTE_MAX_CHARS = 4096;

export class FirstSendValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FirstSendValidationError";
  }
}

export interface PendingLocalDraftEdit {
  readonly content: JsonContent;
  readonly selection: ChatDraft["selection"];
  /** Called with the draft that now holds the edit. */
  readonly markSaved: (saved: ChatDraft) => void;
}

export interface RecoverChatDraftOptions {
  readonly flushLocalDraft: (() => Promise<void> | void) | null;
  readonly readPendingEdit: (() => PendingLocalDraftEdit | null) | null;
}

/** Every setting of the thread is the one sent, none is its bot's. */
const OVERRIDES_EVERY_SETTING: ChatSettingsOverrideMask = {
  harnessId: true,
  model: true,
  permissionMode: true,
  reasoningEffort: true,
  serviceTier: true,
  agentMode: true,
  profileId: true,
  ultracode: true,
};

interface FirstSend {
  settings: ChatRunSettings | null;
  /**
   * Whether `settings` name an agent or model shown because the draft's own
   * cannot run on this computer. The chat starts on the one shown. The draft
   * keeps its picks, and a thread's bot its settings.
   */
  showsAnotherPick: boolean;
  /** Absent while the agent shown is a default's, not yet the thread's own. */
  run?: SentRun;
  /**
   * The account shown to pay where neither the draft nor its thread's bot names
   * one. It is sent as a pick: the computer fills in nothing for it.
   */
  shownPayer: string | null;
  /**
   * Whether this is a thread on another computer than its bot's, which can read
   * neither the bot's settings and folders nor the message the thread is from.
   */
  threadIsAway: boolean;
  /** The chat's own folders, or both `null` for a thread that takes its bot's. */
  workspaceMode: WorktreeBindingWorkspaceMode | null;
  worktreeIntent?: WorktreeIntent | null;
  deferWorktreeProvisioning?: boolean;
  content?: JsonContent;
  flushLocalDraft: (() => Promise<void> | void) | null;
  /**
   * The edit to save with the outcome in `current`: `destination` is the chat
   * the message reached, or `null` when it reached none.
   */
  readPendingEdit:
    | ((
        current: ChatDraft,
        destination: string | null,
      ) => PendingLocalDraftEdit | null)
    | null;
  /**
   * What was typed since the press, from a sender that hands it to the chat
   * this draft creates. It is saved as the draft's `later` until then, and the
   * draft owes that chat only an edit made elsewhere, such as in another window.
   */
  readLaterText?: () => JsonContent | null;
  onFlushError: (() => void) | null;
  /**
   * Whether the computer holds this chat, asked before a draft whose earlier
   * attempt was not confirmed is changed. Rejects when that cannot be told.
   */
  chatWasMade: (chatId: string) => Promise<boolean>;
  dispatch: (request: CreateChatRequestV18) => Promise<CreateChatResponseV18>;
}

function openingSettings(
  draft: ChatDraft,
  input: FirstSend,
): {
  readonly settings: ChatRunSettingsOverrideValues | null;
  /** Which of `settings` a thread takes in place of its bot's. */
  readonly overrideMask: ChatSettingsOverrideMask | null;
} {
  const { settings } = input;
  if (!draft.thread || input.threadIsAway) {
    if (settings === null || input.workspaceMode === null)
      throw new FirstSendValidationError(
        "Check the model and folders before sending.",
      );
    return { settings, overrideMask: null };
  }
  if (input.showsAnotherPick) {
    if (!settings?.model)
      throw new FirstSendValidationError("Choose a model before sending.");
    return { settings, overrideMask: OVERRIDES_EVERY_SETTING };
  }
  const picks = threadPicks(draft, settings);
  if (input.shownPayer !== null)
    return {
      settings: { ...picks, profileId: input.shownPayer },
      overrideMask: { ...draft.overrideMask, profileId: true },
    };
  return {
    settings: Object.keys(picks).length > 0 ? picks : null,
    overrideMask: draft.overrideMask,
  };
}

/** What the person set for a thread; its bot's settings fill in the rest. */
function threadPicks(
  draft: ChatDraft,
  shown: ChatRunSettings | null,
): ChatRunSettingsOverrideValues {
  const { overrideMask } = draft;
  const picks = { ...draft.overrides };
  for (const key of CHAT_SETTINGS_OVERRIDE_MASK_KEYS) {
    if (!overrideMask[key]) delete picks[key];
    else if (picks[key] === undefined)
      throw new FirstSendValidationError(
        "Choose the missing thread setting before sending.",
      );
  }
  if (!overrideMask.profileId) delete picks.profileBinding;
  // A reload can interrupt a provider switch before that provider's model
  // list answers. Only the selected provider can complete the masked pick.
  if (picks.model === "") {
    if (!shown?.model || shown.harnessId !== picks.harnessId)
      throw new FirstSendValidationError("Choose a model before sending.");
    picks.model = shown.model;
  }
  return picks;
}

function ownWorkspace(
  input: FirstSend,
): Pick<
  CreateChatRequestV18,
  "workspaceMode" | "worktreeIntent" | "deferWorktreeProvisioning"
> {
  const { workspaceMode, worktreeIntent, deferWorktreeProvisioning } = input;
  if (workspaceMode === null) return {};
  return {
    workspaceMode,
    ...(worktreeIntent ? { worktreeIntent } : {}),
    ...(deferWorktreeProvisioning === true
      ? { deferWorktreeProvisioning: true }
      : {}),
  };
}

/** The first message `content` sends: its captures as images, under the message a thread is from. */
export function firstMessageContent(
  draft: ChatDraft,
  content: JsonContent,
  threadIsAway: boolean,
): JsonContent {
  return withAnchorQuote(draft, threadIsAway, withCaptures(draft, content));
}

function withCaptures(draft: ChatDraft, content: JsonContent): JsonContent {
  return stripInlineImageHashes(
    appendImageAttachmentAtoms(content, draft.crops),
  );
}

/** `content` under the message a thread is from, when only it can carry it. */
function withAnchorQuote(
  draft: ChatDraft,
  threadIsAway: boolean,
  content: JsonContent,
): JsonContent {
  const anchor = draft.anchorText?.trim() ?? "";
  if (!threadIsAway || anchor.length === 0) return content;
  const text =
    anchor.length <= ANCHOR_QUOTE_MAX_CHARS
      ? anchor
      : `${anchor.slice(0, ANCHOR_QUOTE_MAX_CHARS)}…`;
  return {
    ...content,
    content: [
      buildQuoteBlockquote({ text, fenceLanguage: null }),
      ...(content.content ?? []),
    ],
  };
}

function freeze(
  draft: ChatDraft,
  input: FirstSend,
): NonNullable<ChatDraft["submission"]> {
  const {
    thread,
    epicId,
    hostId,
    chatId,
    messageId,
    clientActionId,
    userId,
    browserAnnotations,
  } = draft;
  const { settings, overrideMask } = openingSettings(draft, input);
  const opening = settings === null ? {} : { settings };
  const content = withCaptures(draft, input.content ?? draft.content);
  return {
    ...(input.run === undefined ? {} : { run: input.run }),
    revision: draft.revision,
    typed: draft.content,
    files: attachedFiles(draft, content),
    pick:
      thread === null && input.workspaceMode !== null && !input.showsAnotherPick
        ? input.settings
        : null,
    request: {
      epicId,
      hostId,
      chatId,
      // A draft saved by a build before `anchorTitle` reads as untitled.
      title: draft.anchorTitle ?? "",
      parentId: thread?.botChatId ?? null,
      ...opening,
      ...ownWorkspace(input),
      ...(thread === null ? {} : { thread }),
      ...(overrideMask === null ? {} : { overrideMask }),
      ...(draft.fork === null
        ? {}
        : {
            forkSource: draft.fork.forkSource,
            worktreeIntent: draft.fork.worktreeIntent,
          }),
      initialMessage: {
        messageId,
        clientActionId,
        sender: { type: "user", userId },
        content: withAnchorQuote(draft, input.threadIsAway, content),
        sentFromHostId: readLocalHostIdSnapshot(),
        accountContext: readMessageAccount(input.settings, hostId),
        ...opening,
        ...(browserAnnotations.length === 0 ? {} : { browserAnnotations }),
      },
    },
  };
}

function attachedFiles(
  draft: ChatDraft,
  content: JsonContent,
): ChatDraft["files"] {
  const attached = fileAttachmentIdentities(content);
  return draft.files.filter((file) =>
    attached.has(fileAttachmentIdentity(file)),
  );
}

type Outcome = Pick<ChatDraft, "destination" | "issue">;

function refused(message: string, retryable: boolean, code: string): Outcome {
  return { destination: null, issue: { message, retryable, code } };
}

function settle(draft: ChatDraft, result: CreateChatResponseV18): Outcome {
  const { refusal, resolution, chatId } = result;
  if (refusal !== undefined) {
    switch (refusal.kind) {
      case "missing-attachment-bytes":
        return refused("An attachment is missing.", true, refusal.kind);
      case "local-store-unavailable":
        return refused(
          "Repair the chat storage on the selected computer, then retry.",
          true,
          refusal.kind,
        );
      case "mismatch":
        return refused(
          "This edit wasn't sent. The original message is unchanged.",
          false,
          refusal.kind,
        );
    }
  }
  if (
    resolution === "created"
      ? chatId === draft.chatId
      : (resolution === "appended" || resolution === "reopened") &&
        draft.thread !== null &&
        draft.thread.anchorMessageId !== null &&
        chatId.length > 0 &&
        chatId !== draft.chatId
  ) {
    return { destination: chatId, issue: null };
  }
  return refused(
    "The computer didn't confirm where the message went.",
    true,
    "unconfirmed",
  );
}

function failure(error: unknown): Outcome {
  if (
    error instanceof HostMethodVersionUnsatisfiedError ||
    error instanceof OlderComputerError
  ) {
    return refused(
      "Update Traycer on the selected computer, then retry.",
      true,
      error.code,
    );
  }
  if (!(error instanceof HostRpcError))
    return refused(
      "Couldn't confirm the message. Try again.",
      true,
      "unconfirmed",
    );
  const { code } = error;
  if (isTraycerAccountRefusal(error)) return refused(error.message, true, code);
  if (isTransientHostRpcFailure(error))
    return refused("Connection interrupted. Try again.", true, code);
  return hostIssue(code);
}

function hostIssue(code: HostRpcError["code"]): Outcome {
  switch (code) {
    case "TASK_UPDATING":
    case "CHAT_BEING_UPDATED":
      return refused(
        "The task is updating. Try again when it finishes.",
        true,
        code,
      );
    case "THREAD_WORKSPACE_PENDING":
      return refused("The bot's folders aren't ready yet.", true, code);
    case "UNAUTHORIZED":
      return refused("Sign in again, then retry.", true, code);
    case "ANCHOR_NOT_FOUND":
      return refused(
        "The message you started this thread from is gone.",
        false,
        code,
      );
    case "THREAD_BOT_INVALID":
      return refused(
        "The bot is no longer available for this thread.",
        false,
        code,
      );
    case "NATIVE_THREADS_UNAVAILABLE":
    case "CHAT_STORE_FEATURE_UNAVAILABLE":
      return refused("This task can't start threads yet.", false, code);
    case "E_CLOUD_UNREACHABLE":
    case "E_CLOUD_REQUEST_REFUSED":
    case "E_IDEMPOTENCY_CACHE_SATURATED":
    case "E_WRITE_NOT_STARTED":
    case "RPC_ERROR":
      return refused("Couldn't send the message. Try again.", true, code);
    default:
      return refused("Couldn't send the message.", false, code);
  }
}

async function claim(draft: ChatDraft, input: FirstSend) {
  const token = uuid();
  const pending = await changeChatDraft(draft, (current) => {
    if (
      current.attempt !== draft.attempt ||
      current.destination !== null ||
      current.issue?.retryable === false ||
      (current.submission === null && draft.revision !== current.revision)
    )
      return current;
    return {
      ...current,
      submission: current.submission ?? freeze(current, input),
      attempt: current.attempt + 1,
      token,
      issue: { message: "The send was not confirmed.", retryable: true },
    };
  });
  return pending?.token === token ? pending : null;
}

async function tryFlushLocalDraft(
  flush: (() => Promise<void> | void) | null,
): Promise<boolean> {
  if (flush === null) return false;
  try {
    await flush();
    return false;
  } catch {
    return true;
  }
}

function withFoldedEdit(
  current: ChatDraft,
  edit: PendingLocalDraftEdit | null,
): ChatDraft {
  return edit === null
    ? current
    : {
        ...current,
        content: edit.content,
        selection: edit.selection,
        later: null,
        revision: current.revision + 1,
      };
}

/** A draft nothing was made of: it can be changed, and says `issue` meanwhile. */
type Released = Pick<ChatDraft, "issue">;

/**
 * Only a refusal before anything was made proves that no message was issued.
 * A retry otherwise keeps its frozen request and IDs.
 */
async function afterFailure(
  pending: ChatDraft,
  error: unknown,
  firstAttempt: boolean,
  chatWasMade: FirstSend["chatWasMade"],
): Promise<{
  readonly outcome: Outcome;
  readonly released: Released | null;
}> {
  const outcome = failure(error);
  const kept = { outcome, released: null };
  if (firstAttempt && error instanceof FirstSendValidationError)
    return { outcome, released: { issue: null } };
  if (!isTraycerAccountRefusal(error)) return kept;
  const released = { outcome, released: { issue: outcome.issue } };
  if (firstAttempt) return released;
  // A message on another one can have joined the thread already there.
  if ((pending.thread?.anchorMessageId ?? null) !== null) return kept;
  try {
    return (await chatWasMade(pending.chatId))
      ? {
          outcome: { destination: pending.chatId, issue: null },
          released: null,
        }
      : released;
  } catch {
    return kept;
  }
}

/** A definite refusal ends the press even when Retry keeps the frozen
 * request. A lost RPC answer can still belong to a running message. */
function draftWasRefused(error: unknown, outcome: Outcome): boolean {
  if (
    error instanceof FirstSendValidationError ||
    error instanceof HostMethodVersionUnsatisfiedError ||
    error instanceof OlderComputerError ||
    isTraycerAccountRefusal(error) ||
    outcome.issue?.retryable === false
  )
    return true;
  if (!(error instanceof HostRpcError)) return false;
  switch (error.code) {
    case "THREAD_WORKSPACE_PENDING":
    case "E_WRITE_NOT_STARTED":
    case "TASK_UPDATING":
    case "CHAT_BEING_UPDATED":
    case "UNAUTHORIZED":
      return true;
    default:
      return false;
  }
}

async function acceptDestination(
  pending: ChatDraft,
  destination: string,
  imageGeneration: number,
) {
  const run = pending.submission?.run;
  if (run !== undefined) recordModelStandIn(destination, run.sent, run.picked);
  confirmDraftDestination(pending, destination);
  rememberDraftPictures(pending, destination, imageGeneration);
  if (destination !== pending.chatId)
    await bindDraftFollowUps(pending, destination);
  keepStartMessage(pending, destination);
}

async function dispatchDraft(
  pending: ChatDraft,
  firstAttempt: boolean,
  input: FirstSend,
  signedIn: () => boolean,
) {
  if (!pending.submission) return null;
  const imageGeneration = imageBlobCache.generation;
  keepStartMessage(pending, pending.chatId);
  let beforeDispatch = true;
  let refusedAttempt = false;
  let released: Released | null = null;
  let outcome: Outcome;
  let mismatch: ChatDraftAddress | null = null;
  try {
    await bindDraftFollowUps(pending, pending.chatId);
    if (!signedIn()) return null;
    beforeDispatch = false;
    const result = await input.dispatch(pending.submission.request);
    outcome = settle(pending, result);
    refusedAttempt = result.refusal !== undefined;
    if (outcome.destination !== null && signedIn())
      await acceptDestination(pending, outcome.destination, imageGeneration);
    if (result.refusal?.kind === "mismatch")
      mismatch = result.refusal.destination;
  } catch (error) {
    ({ outcome, released } = await afterFailure(
      pending,
      error,
      firstAttempt,
      input.chatWasMade,
    ));
    refusedAttempt = beforeDispatch || draftWasRefused(error, outcome);
    if (outcome.destination !== null && signedIn())
      await acceptDestination(pending, outcome.destination, imageGeneration);
  }
  const returned =
    (released !== null || outcome.issue?.retryable === false) && signedIn()
      ? await returnDraftFollowUps(pending)
      : null;
  return { outcome, mismatch, returned, released, refusedAttempt };
}

/** The proposal remains the retry address, even after a claim redirects it. */
export async function sendChatDraft(
  draft: ChatDraft,
  input: FirstSend,
): Promise<void> {
  const signedIn = () =>
    useAuthStore.getState().profile?.userId === draft.userId;
  if (!signedIn()) return;
  const previouslyUnsent = knownUnsentDraft(draft);
  const pending = await claim(draft, input);
  if (!pending?.submission || !signedIn()) return;
  const result = await dispatchDraft(
    pending,
    draft.submission === null,
    input,
    signedIn,
  );
  if (!result) return;
  if (previouslyUnsent && result.refusedAttempt) noteDraftRefusal(pending);
  try {
    await saveDraftResult(draft, pending, input, result);
  } finally {
    // A mismatch transfers an edit to the other chat's draft. Even if its
    // address matches the proposal, that is not a receipt for our message.
    if (result.mismatch) {
      releaseDraftStop(pending);
      // A pending transfer still needs the draft box to restore its text
      // before returnSentText closes the preview.
      if (useChatDrafts.getState().get(pending.id)?.destination !== null)
        closeSentDraft(pending.id);
    }
  }
}

async function saveDraftResult(
  draft: ChatDraft,
  pending: ChatDraft,
  input: FirstSend,
  result: {
    outcome: Outcome;
    mismatch: ChatDraftAddress | null;
    returned: (() => Promise<void>) | null;
    released: Released | null;
  },
) {
  const { outcome, mismatch, returned } = result;
  const flushFailed = await tryFlushLocalDraft(input.flushLocalDraft);
  const { readLaterText } = input;
  const folded: { edit: PendingLocalDraftEdit | null } = { edit: null };
  const saved = await changeChatDraft(pending, (current) => {
    if (current.token !== pending.token) {
      folded.edit = null;
      return current;
    }
    const handsOver =
      readLaterText !== undefined &&
      mismatch === null &&
      outcome.destination === current.chatId &&
      current.revision === draft.revision &&
      capturesWereSent(current);
    folded.edit =
      handsOver || input.readPendingEdit === null
        ? null
        : input.readPendingEdit(current, outcome.destination);
    if (result.released !== null)
      return withFoldedEdit(
        { ...current, ...result.released, later: null, submission: null },
        folded.edit,
      );
    return handsOver
      ? { ...current, ...outcome, later: readLaterText() }
      : recordOutcome(
          withFoldedEdit({ ...current, later: null }, folded.edit),
          outcome,
          mismatch,
        );
  });
  if (saved !== undefined && folded.edit !== null) {
    folded.edit.markSaved(saved);
  } else if (flushFailed) {
    input.onFlushError?.();
  }
  if (
    returned &&
    saved?.token === pending.token &&
    saved.content === folded.edit?.content
  )
    await returned();
  if (canAutoRecover(saved)) {
    await recoverChatDraft(saved, null);
  }
}

function keepStartMessage(draft: ChatDraft, chatId: string): void {
  if (!draft.startMessage || (draft.thread?.anchorMessageId ?? null) === null)
    return;
  keepThreadStartMessage(draft.epicId, chatId, draft.startMessage);
}

function canAutoRecover(saved: ChatDraft | undefined): saved is ChatDraft {
  return Boolean(
    saved &&
    (saved.issue?.code === "unsent" || saved.transfer !== null) &&
    !saved.files.length &&
    !saved.crops.length,
  );
}

function recordOutcome(
  current: ChatDraft,
  outcome: Outcome,
  mismatch: ChatDraftAddress | null,
): ChatDraft {
  if (mismatch) {
    if (
      mismatch.epicId === current.epicId &&
      canRecoverChatDraft(current, mismatch)
    ) {
      return {
        ...current,
        destination: mismatch.chatId,
        transfer: mismatch,
        issue: {
          code: "unsent",
          message: "This edit hasn't been sent.",
          retryable: false,
        },
      };
    }
    return { ...current, ...outcome, transfer: mismatch };
  }
  if (
    outcome.destination &&
    current.revision !== current.submission?.revision
  ) {
    // The receipt is authoritative even when listChatRecords is still behind.
    return {
      ...current,
      destination: outcome.destination,
      issue: {
        code: "unsent",
        message: "Message sent. Your later edit is unsent.",
        retryable: false,
      },
    };
  }
  return { ...current, ...outcome };
}

/** A capture attached after the press is still the draft's to move. */
function capturesWereSent(draft: ChatDraft): boolean {
  const sent = new Set(
    draft.submission?.request.initialMessage?.browserAnnotations?.map(
      (record) => record.annotationId,
    ),
  );
  return draft.browserAnnotations.every((record) =>
    sent.has(record.annotationId),
  );
}

export function canRecoverChatDraft(
  saved: Pick<ChatDraft, "userId" | "hostId">,
  destination: ChatDraftAddress,
): boolean {
  if (useAuthStore.getState().profile?.userId !== saved.userId) return false;
  const handle = getOpenEpicRegistry().peek(destination.epicId);
  const rows = handle?.store.getState().chats.byId;
  const row =
    rows && Object.hasOwn(rows, destination.chatId)
      ? rows[destination.chatId]
      : null;
  return Boolean(
    handle &&
    row?.ownedByViewer &&
    !row.pendingMove &&
    row.archivedAt === null &&
    row.hostId === saved.hostId &&
    readChatPowers(handle, destination.chatId, saved.hostId) === "full",
  );
}

function pendingTransferAddress(draft: ChatDraft): ChatDraftAddress | null {
  if (draft.transfer) return draft.transfer;
  if (draft.destination && draft.issue?.code === "unsent") {
    return { epicId: draft.epicId, chatId: draft.destination };
  }
  return null;
}

interface RecoverCommitContext {
  readonly snapshotRevision: number;
  readonly address: ChatDraftAddress;
  readonly readPendingEdit: (() => PendingLocalDraftEdit | null) | null;
  edit: PendingLocalDraftEdit | null;
  /** On the website, whether the chat's box is saved with the edit. */
  saving: Promise<boolean> | null;
}

function commitRecoveredDraft(
  current: ChatDraft,
  context: RecoverCommitContext,
): ChatDraft {
  const { snapshotRevision, address, readPendingEdit } = context;
  const target = pendingTransferAddress(current);
  if (target?.epicId !== address.epicId || target.chatId !== address.chatId) {
    context.edit = null;
    return current;
  }
  context.edit = readPendingEdit ? readPendingEdit() : null;
  if (context.edit !== null) return withFoldedEdit(current, context.edit);
  if (
    current.revision !== snapshotRevision ||
    !canRecoverChatDraft(current, address) ||
    !addUnsentText(address, current.content, current.browserAnnotations)
  )
    return current;
  if (isWebApp()) {
    // The draft has the only saved copy until then.
    const { draftId } = readComposerDraftSnapshot(address);
    context.saving =
      (draftId === null ? null : pendingPhoneDraftWrite(draftId)) ??
      Promise.resolve(true);
    return current;
  }
  return movedDraft(current, address);
}

function movedDraft(draft: ChatDraft, address: ChatDraftAddress): ChatDraft {
  return address.epicId === draft.epicId
    ? {
        ...draft,
        destination: address.chatId,
        transfer: null,
        issue: null,
      }
    : { ...draft, transfer: null };
}

/**
 * Lets go of an edit once the chat's box is saved with it. One made since stays
 * owed to the chat.
 */
async function settleMovedDraft(
  draft: ChatDraft,
  { address, saving, snapshotRevision }: RecoverCommitContext,
): Promise<void> {
  if (saving === null || !(await saving)) return;
  await changeChatDraft(draft, (current) => {
    const target = pendingTransferAddress(current);
    return current.revision === snapshotRevision &&
      target?.epicId === address.epicId &&
      target.chatId === address.chatId
      ? movedDraft(current, address)
      : current;
  });
}

/** Only the draft transfer may be repeated after a receipt, never the send.
 * Keep the source intact until the destination can take all of the edit. Its
 * files move to the device's store, which the chat's composer sends from. */
export async function recoverChatDraft(
  draft: ChatDraft,
  options: RecoverChatDraftOptions | null,
): Promise<void> {
  const address = pendingTransferAddress(draft);
  if (!address || !canRecoverChatDraft(draft, address)) return;
  const restore = draft.crops.length ? startImageRestore() : null;
  const files = attachedFiles(draft, draft.content);
  const kept = files.length ? startDraftFileWrite() : null;
  try {
    // One at a time: each can be 64 MiB.
    for (const { hash, file } of files)
      await kept?.put(hash, new Uint8Array(await file.arrayBuffer()));
    if (restore)
      await Promise.all(
        draft.crops.map(async (crop) => {
          const bytes = base64ToBytes(crop.b64content);
          if (!bytes || !(await restore.putAtHash(crop.hash, bytes)))
            throw new Error("Missing capture");
        }),
      );
    await tryFlushLocalDraft(options ? options.flushLocalDraft : null);
    const context: RecoverCommitContext = {
      snapshotRevision: draft.revision,
      address,
      readPendingEdit: options ? options.readPendingEdit : null,
      edit: null,
      saving: null,
    };
    const saved = await changeChatDraft(draft, (current) =>
      commitRecoveredDraft(current, context),
    );
    if (saved !== undefined) context.edit?.markSaved(saved);
    await settleMovedDraft(draft, context);
  } catch {
    // The durable unsent state offers another transfer, including after restart.
    return;
  } finally {
    restore?.end();
    kept?.end();
  }
}

function rememberDraftPictures(
  pending: ChatDraft,
  destination: string,
  imageGeneration: number,
): void {
  const initial = pending.submission?.request.initialMessage;
  if (initial && imageGeneration === imageBlobCache.generation)
    rememberSentPictures(
      {
        hostId: pending.hostId,
        epicId: pending.epicId,
        chatId: destination,
      },
      initial,
      initial.content,
      undefined,
    );
}
