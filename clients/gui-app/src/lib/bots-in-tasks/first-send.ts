import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { WorktreeBindingWorkspaceMode } from "@traycer/protocol/host/worktree-schemas";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
  isTransientHostRpcFailure,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import {
  changeChatDraft,
  pendingChatDraftSettlements,
  recordChatDraftReceipt,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  composerAccountIdOf,
  composerSubmittedDraftDeleteIsPending,
  currentComposerAccountId,
  finishComposerOpeningSend,
  markComposerOpeningSend,
  noteComposerDraftRouteHost,
  readComposerDraftSnapshot,
  recordPendingSubmittedDraftDelete,
  retainUnsentOpening,
  retireOpeningComposerDraft,
  useComposerDraftStore,
  pendingComposerDraftRecord,
  type DraftState,
  type OpeningSendTombstone,
} from "@/stores/composer/composer-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  captureDraftMirrorApplyLifetime,
  retrySubmittedDraftDelete,
  submitComposerDraftOnHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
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
import { startImageRestore } from "@/lib/composer/landing-image-store";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  appendImageAttachmentAtoms,
  stripInlineImageHashes,
} from "@/lib/composer/image-atoms";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { prefixedThreadTitle } from "./thread-title";

export class FirstSendValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FirstSendValidationError";
  }
}

export interface RecoverChatDraftOptions {
  readonly uploadFiles: ((files: ChatDraft["files"]) => Promise<void>) | null;
}

export interface FirstSendBodySnapshot {
  readonly draftId: string | null;
  readonly content: JsonContent;
  readonly rawContent: JsonContent;
  readonly revision: number;
}

interface FirstSend {
  settings: ChatRunSettings | null;
  workspaceMode: WorktreeBindingWorkspaceMode | null;
  content?: JsonContent;
  body?: FirstSendBodySnapshot;
  dispatch: (
    request: CreateChatRequestV18,
    files: ChatDraft["files"],
  ) => Promise<CreateChatResponseV18>;
}

function openingSettings(
  draft: ChatDraft,
  input: FirstSend,
): Pick<CreateChatRequestV18, "settings"> {
  if (!draft.thread) {
    if (input.settings === null || input.workspaceMode === null)
      throw new FirstSendValidationError(
        "Check the bot's settings and task folders before sending.",
      );
    return { settings: input.settings };
  }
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
    if (!input.settings?.model || input.settings.harnessId !== picks.harnessId)
      throw new FirstSendValidationError("Choose a model before sending.");
    picks.model = input.settings.model;
  }
  return Object.keys(picks).length > 0 ? { settings: picks } : {};
}

function draftTitle(draft: ChatDraft, content: JsonContent): string {
  const prefix = draft.fork?.titlePrefix ?? null;
  if (prefix === null) return "";
  return prefixedThreadTitle(
    prefix,
    extractPlainTextFromComposerJSONContent(content),
  );
}

function freeze(
  draft: ChatDraft,
  input: FirstSend,
  frozenBody: FirstSendBodySnapshot | null,
): NonNullable<ChatDraft["submission"]> {
  const {
    thread,
    overrideMask,
    epicId,
    hostId,
    chatId,
    messageId,
    clientActionId,
    userId,
    browserAnnotations,
  } = draft;
  const opening = openingSettings(draft, input);
  const baseContent =
    frozenBody !== null ? frozenBody.content : (input.content ?? draft.content);
  const content = stripInlineImageHashes(
    appendImageAttachmentAtoms(baseContent, draft.crops),
  );
  return {
    revision: draft.revision,
    bodyRevision: frozenBody !== null ? frozenBody.revision : null,
    ...(frozenBody === null
      ? {}
      : {
          bodyDraftId: frozenBody.draftId,
          bodyContent: frozenBody.rawContent,
        }),
    files: attachedFiles(draft, content),
    request: {
      epicId,
      hostId,
      chatId,
      title: draftTitle(draft, content),
      parentId: thread?.botChatId ?? null,
      ...opening,
      ...(thread === null
        ? { workspaceMode: input.workspaceMode ?? undefined }
        : { thread, overrideMask }),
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
        content,
        sentFromHostId: readLocalHostIdSnapshot(),
        accountContext: useAccountContextStore.getState().accountContext,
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

function bodyAddress(draft: ChatDraft): ChatDraftAddress {
  return { epicId: draft.epicId, chatId: draft.chatId };
}

/**
 * Whether the synced composer row holds this draft's text. A draft claimed
 * before the text moved there has no `bodyRevision` and keeps its text here.
 */
function bodyInComposer(draft: ChatDraft): boolean {
  // A submission frozen before this field existed has none at all.
  return typeof draft.submission?.bodyRevision === "number";
}

function claimedDraftContent(draft: ChatDraft): JsonContent {
  return (
    draft.submission?.bodyContent ??
    draft.submission?.request.initialMessage?.content ??
    draft.content
  );
}

/** The text a transfer moves: the composer row's, or the unsent snapshot if tombstoned. */
function draftText(draft: ChatDraft, live: DraftState): JsonContent {
  if (!bodyInComposer(draft)) return draft.content;
  if (!isEmptyLandingDraftContent(live.content) || live.draftId !== null) {
    return live.content;
  }
  return claimedTombstone(draft, live)?.content ?? claimedDraftContent(draft);
}

function claimedTombstone(draft: ChatDraft, live: DraftState) {
  const claim = live.openingSendClaim;
  return claim !== undefined && claim.draftId === draft.submission?.bodyDraftId
    ? claim.tombstone
    : null;
}

interface UnsentBodyReplacement {
  readonly content: JsonContent;
  readonly selection: ChatDraft["selection"];
  readonly annotations: DraftState["browserAnnotations"];
}

function writeOrdinaryUnsentBody(
  address: ChatDraftAddress,
  hostId: string,
  later: UnsentBodyReplacement,
): void {
  if (
    isEmptyLandingDraftContent(later.content) &&
    later.annotations.length === 0
  ) {
    return;
  }
  const store = useComposerDraftStore.getState();
  store.replaceDraft(address, later.content, later.selection);
  if (later.annotations.length > 0) {
    store.restoreBrowserAnnotations(address, later.annotations);
  }
  noteComposerDraftRouteHost(address, hostId);
}

function scheduleRetiredDraftIdDelete(
  draftId: string | null | undefined,
  hostId: string,
): void {
  if (
    draftId === null ||
    draftId === undefined ||
    composerSubmittedDraftDeleteIsPending(draftId)
  ) {
    return;
  }
  recordPendingSubmittedDraftDelete(draftId, hostId);
  void retrySubmittedDraftDelete(draftId);
}

interface ClaimedBodyIdentity {
  readonly draftId: string | null | undefined;
  readonly revision: number;
}

function retireActiveOpening(
  address: ChatDraftAddress,
  hostId: string,
  keep: UnsentBodyReplacement | null,
): void {
  retireOpeningComposerDraft(address);
  void submitComposerDraftOnHost(address, hostId);
  if (keep !== null) writeOrdinaryUnsentBody(address, hostId, keep);
}

function bodyReplacement(body: OpeningSendTombstone): UnsentBodyReplacement {
  return {
    content: body.content,
    selection: body.selection,
    annotations: body.browserAnnotations,
  };
}

/** An already retired ID must never clear a successor at the same address. */
function settleRetiredOpening(
  draft: ChatDraft,
  live: DraftState,
  expected: ClaimedBodyIdentity,
  fallbackUnsent: UnsentBodyReplacement | null,
): void {
  const address = bodyAddress(draft);
  scheduleRetiredDraftIdDelete(expected.draftId, draft.hostId);
  if (
    live.opening?.messageId === draft.messageId &&
    live.opening.clientActionId === draft.clientActionId &&
    live.draftId !== null
  ) {
    retireActiveOpening(address, draft.hostId, bodyReplacement(live));
    return;
  }
  if (live.draftId !== null) {
    if (typeof live.routeHostId !== "string")
      noteComposerDraftRouteHost(address, draft.hostId);
    return;
  }
  retireOpeningComposerDraft(address);
  const tombstone = claimedTombstone(draft, live);
  const recover =
    tombstone !== null &&
    (tombstone.revision !== expected.revision || fallbackUnsent !== null)
      ? bodyReplacement(tombstone)
      : fallbackUnsent;
  if (recover !== null) writeOrdinaryUnsentBody(address, draft.hostId, recover);
}

/** Compare the owner, ID and revision at the step that clears the composer. */
function retireSentBody(
  draft: ChatDraft,
  expected: ClaimedBodyIdentity,
  fallbackUnsent: UnsentBodyReplacement | null,
): void {
  if (!isDraftOwnerSignedIn(draft.userId)) return;
  const address = bodyAddress(draft);
  const live = readComposerDraftSnapshot(address);
  if (expected.draftId !== undefined && live.draftId !== expected.draftId) {
    settleRetiredOpening(draft, live, expected, fallbackUnsent);
    return;
  }
  const keepLive =
    (live.revision !== expected.revision || fallbackUnsent !== null) &&
    (!isEmptyLandingDraftContent(live.content) ||
      live.browserAnnotations.length > 0);
  retireActiveOpening(
    address,
    draft.hostId,
    keepLive ? bodyReplacement(live) : fallbackUnsent,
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

function isDraftOwnerSignedIn(userId: string): boolean {
  return (
    currentComposerAccountId() === userId &&
    useAuthStore.getState().profile?.userId === userId
  );
}

function captureBodyForClaim(
  draft: ChatDraft,
  input: FirstSend,
): FirstSendBodySnapshot | null {
  if (input.body !== undefined) return input.body;
  const live = readComposerDraftSnapshot(bodyAddress(draft));
  const usesComposer =
    input.content !== undefined ||
    live.draftId !== null ||
    live.revision > 0 ||
    !isEmptyLandingDraftContent(live.content) ||
    isEmptyLandingDraftContent(draft.content);
  if (!usesComposer) return null;
  return {
    draftId: live.draftId,
    content: input.content ?? live.content,
    rawContent:
      live.draftId !== null || !isEmptyLandingDraftContent(live.content)
        ? live.content
        : (input.content ?? live.content),
    revision: live.revision,
  };
}

async function claim(
  draft: ChatDraft,
  input: FirstSend,
  frozenBody: FirstSendBodySnapshot | null,
  signedIn: () => boolean,
) {
  const token = uuid();
  const pending = await changeChatDraft(draft, (current) => {
    if (
      !signedIn() ||
      current.attempt !== draft.attempt ||
      current.destination !== null ||
      current.issue?.retryable === false ||
      (current.submission === null && draft.revision !== current.revision)
    )
      return current;
    const submission = current.submission ?? freeze(current, input, frozenBody);
    markComposerOpeningSend(bodyAddress(current), submission.bodyDraftId);
    return {
      ...current,
      submission,
      attempt: current.attempt + 1,
      token,
      issue: { message: "The send was not confirmed.", retryable: true },
    };
  });
  return pending?.token === token ? pending : null;
}

/** The proposal remains the retry address, even after a claim redirects it. */
export async function sendChatDraft(
  draft: ChatDraft,
  input: FirstSend,
): Promise<void> {
  const currentLifetime = captureDraftMirrorApplyLifetime();
  const signedIn = () =>
    currentLifetime() && isDraftOwnerSignedIn(draft.userId);
  if (!signedIn()) return;
  const frozenBody = captureBodyForClaim(draft, input);
  const pending = await claim(draft, input, frozenBody, signedIn);
  if (!pending?.submission || !signedIn()) return;
  let outcome: Outcome;
  let mismatch: ChatDraftAddress | null = null;
  try {
    const result = await input.dispatch(
      pending.submission.request,
      pending.submission.files,
    );
    outcome = settle(pending, result);
    if (result.refusal?.kind === "mismatch")
      mismatch = result.refusal.destination;
  } catch (error) {
    outcome = failure(error);
  }
  const saved = await recordChatDraftReceipt(
    pending,
    (current) => {
      if (current.token !== pending.token) return current;
      const inComposer = bodyInComposer(current);
      let body: SentBodyState | null = null;
      if (inComposer)
        body = signedIn() ? sentBodyState(current) : { edited: false };
      const result = recordOutcome(current, outcome, mismatch, body);
      return inComposer && (outcome.destination !== null || mismatch !== null)
        ? { ...result, pendingBodySettlement: { mismatch } }
        : result;
    },
    signedIn,
  );
  if (saved?.token === pending.token) await finishRecordedReceipt(saved);
}

function settleComposerReceipt(
  saved: ChatDraft,
  mismatch: ChatDraftAddress | null,
): ChatDraft {
  const lateCrossChatEdit =
    mismatch === null &&
    saved.destination !== null &&
    saved.destination !== saved.chatId &&
    saved.issue === null &&
    sentBodyState(saved)?.edited === true;
  if (!lateCrossChatEdit) {
    settleSentBody(saved, mismatch);
    return saved;
  }
  return { ...saved, issue: laterEditIssue };
}

export async function finishRecordedReceipt(saved: ChatDraft): Promise<void> {
  const currentLifetime = captureDraftMirrorApplyLifetime();
  const signedIn = () =>
    currentLifetime() && isDraftOwnerSignedIn(saved.userId);
  if (!signedIn()) return;
  const settled =
    saved.pendingBodySettlement === undefined
      ? saved
      : await changeChatDraft(saved, (current) => {
          if (
            !signedIn() ||
            current.token !== saved.token ||
            current.pendingBodySettlement === undefined
          )
            return current;
          const { mismatch } = current.pendingBodySettlement;
          const next = settleComposerReceipt(current, mismatch);
          if (pendingTransferAddress(next) === null) {
            finishComposerOpeningSend(
              bodyAddress(current),
              current.submission?.bodyDraftId,
            );
          }
          return { ...next, pendingBodySettlement: undefined };
        });
  if (
    !signedIn() ||
    settled === undefined ||
    settled.pendingBodySettlement !== undefined
  )
    return;
  if (
    settled.issue?.retryable === false &&
    pendingTransferAddress(settled) === null
  ) {
    finishComposerOpeningSend(
      bodyAddress(settled),
      settled.submission?.bodyDraftId,
    );
  }
  if (canAutoRecover(settled)) await recoverChatDraft(settled, null);
}

async function resumeRecordedReceipts(userId: string): Promise<void> {
  const currentLifetime = captureDraftMirrorApplyLifetime();
  await pendingComposerDraftRecord();
  if (!currentLifetime() || !isDraftOwnerSignedIn(userId)) return;
  for (const draft of await pendingChatDraftSettlements(userId)) {
    if (!currentLifetime() || !isDraftOwnerSignedIn(userId)) return;
    // oxlint-disable-next-line react-doctor/async-await-in-loop -- Receipts can share a destination composer row. Finish one transfer before starting the next.
    await finishRecordedReceipt(draft);
  }
}

function resumeOnCurrentAccount(): void {
  const userId = useAuthStore.getState().profile?.userId;
  if (userId !== undefined && currentComposerAccountId() === userId)
    void resumeRecordedReceipts(userId).catch(() => {
      // A future account admission or tile load can retry the durable receipt.
    });
}

useAuthStore.subscribe((next, previous) => {
  if (
    composerAccountIdOf(next) !== composerAccountIdOf(previous) ||
    next.profile?.userId !== previous.profile?.userId
  ) {
    queueMicrotask(resumeOnCurrentAccount);
  }
});
queueMicrotask(resumeOnCurrentAccount);

interface SentBodyState {
  /** The row changed after the claim, on this device or another. */
  readonly edited: boolean;
}

function sentBodyState(pending: ChatDraft): SentBodyState | null {
  const submission = pending.submission;
  const claimed = submission?.bodyRevision;
  if (typeof claimed !== "number") return null;
  const row = readComposerDraftSnapshot(bodyAddress(pending));
  const claimedId = submission?.bodyDraftId;
  const tombstone = claimedTombstone(pending, row);
  if (row.draftId === null && tombstone !== null) {
    return { edited: tombstone.revision !== claimed };
  }
  const sameId = claimedId === undefined || row.draftId === claimedId;
  return {
    edited: !sameId || row.revision !== claimed,
  };
}

function sameChat(draft: ChatDraft, address: ChatDraftAddress): boolean {
  return draft.epicId === address.epicId && draft.chatId === address.chatId;
}

/**
 * Sent into this draft's own chat: the row is now that chat's message box.
 * It keeps only text that was not sent (an edit after the claim, or another
 * device's different text, even when a competing send's delete tombstone
 * arrived first). Sent into another chat with nothing later: the row goes.
 * A later edit for another chat stays until a transfer moves it.
 */
function settleSentBody(
  saved: ChatDraft,
  mismatch: ChatDraftAddress | null,
): void {
  const submission = saved.submission;
  const claimedRevision = submission?.bodyRevision;
  if (typeof claimedRevision !== "number") return;
  const expected = {
    draftId: submission?.bodyDraftId,
    revision: claimedRevision,
  };
  if (saved.destination === saved.chatId) {
    const isMismatch = mismatch !== null && sameChat(saved, mismatch);
    const fallbackUnsent: UnsentBodyReplacement | null = isMismatch
      ? {
          content: claimedDraftContent(saved),
          selection: null,
          annotations: saved.browserAnnotations,
        }
      : null;
    retireSentBody(saved, expected, fallbackUnsent);
    return;
  }
  if (saved.destination !== null && saved.issue === null) {
    retireSentBody(saved, expected, null);
  }
}

function canAutoRecover(saved: ChatDraft | undefined): saved is ChatDraft {
  return Boolean(
    saved &&
    (saved.issue?.code === "unsent" || saved.transfer !== null) &&
    !saved.files.length &&
    !saved.crops.length,
  );
}

const laterEditIssue = {
  code: "unsent",
  message: "Message sent. Your later edit is unsent.",
  retryable: false,
} as const;

function recordOutcome(
  current: ChatDraft,
  outcome: Outcome,
  mismatch: ChatDraftAddress | null,
  body: SentBodyState | null,
): ChatDraft {
  if (body !== null) {
    // The row is the new chat's own message box, so text that was not sent
    // is already where it belongs: no transfer, whoever sent first.
    if (mismatch !== null && sameChat(current, mismatch)) {
      return {
        ...current,
        destination: current.chatId,
        transfer: null,
        issue: null,
      };
    }
    if (mismatch === null && outcome.destination === current.chatId) {
      return { ...current, ...outcome };
    }
  }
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
  const edited =
    body === null
      ? current.revision !== current.submission?.revision
      : body.edited;
  if (outcome.destination && edited) {
    // The receipt is authoritative even when listChatRecords is still behind.
    return {
      ...current,
      destination: outcome.destination,
      issue: laterEditIssue,
    };
  }
  return { ...current, ...outcome };
}

export function canRecoverChatDraft(
  saved: Pick<ChatDraft, "userId" | "hostId">,
  destination: ChatDraftAddress,
): boolean {
  if (!isDraftOwnerSignedIn(saved.userId)) return false;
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
  readonly uploadedFiles: ReadonlySet<string>;
}

function commitRecoveredDraft(
  current: ChatDraft,
  context: RecoverCommitContext,
  source: DraftState,
): ChatDraft | "files-changed" {
  const { snapshotRevision, address, uploadedFiles } = context;
  const target = pendingTransferAddress(current);
  if (target?.epicId !== address.epicId || target.chatId !== address.chatId) {
    return current;
  }
  if (
    current.revision !== snapshotRevision ||
    !canRecoverChatDraft(current, address)
  )
    return current;
  const content = draftText(current, source);
  if (
    attachedFiles(current, content).some(
      (file) => !uploadedFiles.has(fileAttachmentIdentity(file)),
    )
  )
    return "files-changed";
  if (!retainUnsentOpening(address, content, current.browserAnnotations))
    return current;
  return address.epicId === current.epicId
    ? {
        ...current,
        destination: address.chatId,
        transfer: null,
        issue: null,
      }
    : { ...current, transfer: null };
}

async function settleRecoveredDraft(
  draft: ChatDraft,
  context: RecoverCommitContext,
  currentLifetime: () => boolean,
): Promise<boolean> {
  const sourceAddress = bodyAddress(draft);
  const completion: { source: DraftState | null; filesChanged: boolean } = {
    source: null,
    filesChanged: false,
  };
  const moved = await changeChatDraft(draft, (current) => {
    if (!currentLifetime()) return current;
    const source = readComposerDraftSnapshot(sourceAddress);
    const next = commitRecoveredDraft(current, context, source);
    if (next === "files-changed") {
      completion.filesChanged = true;
      return current;
    }
    if (next !== current) completion.source = source;
    return next;
  });
  if (completion.filesChanged) return true;
  if (
    currentLifetime() &&
    moved !== undefined &&
    completion.source !== null &&
    bodyInComposer(moved)
  ) {
    retireSentBody(moved, completion.source, null);
    finishComposerOpeningSend(sourceAddress, moved.submission?.bodyDraftId);
  }
  return false;
}

/** Only the draft transfer may be repeated after a receipt, never the send.
 * Keep the source intact until the destination can take all of the edit. */
export async function recoverChatDraft(
  draft: ChatDraft,
  options: RecoverChatDraftOptions | null,
): Promise<void> {
  const address = pendingTransferAddress(draft);
  if (!address || !canRecoverChatDraft(draft, address)) return;
  const currentLifetime = captureDraftMirrorApplyLifetime();
  const sourceAddress = bodyAddress(draft);
  const restore = draft.crops.length ? startImageRestore() : null;
  try {
    if (restore)
      await Promise.all(
        draft.crops.map(async (crop) => {
          const bytes = base64ToBytes(crop.b64content);
          if (!bytes || !(await restore.putAtHash(crop.hash, bytes)))
            throw new Error("Missing capture");
        }),
      );
    const uploadedFiles = new Set<string>();
    const context = {
      snapshotRevision: draft.revision,
      address,
      uploadedFiles,
    };
    // Re-check the source after uploading. A file restored by Undo can join
    // the body without changing custody. Give that change one extra upload.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!currentLifetime()) return;
      const files = attachedFiles(
        draft,
        draftText(draft, readComposerDraftSnapshot(sourceAddress)),
      ).filter((file) => !uploadedFiles.has(fileAttachmentIdentity(file)));
      if (files.length) {
        if (!options?.uploadFiles) return;
        // oxlint-disable-next-line react-doctor/async-await-in-loop -- The commit checks which files the source still references after this upload.
        await options.uploadFiles(files);
        for (const file of files)
          uploadedFiles.add(fileAttachmentIdentity(file));
      }
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- Only changed source references can trigger the bounded second attempt.
      if (!(await settleRecoveredDraft(draft, context, currentLifetime)))
        return;
    }
  } catch {
    // The durable unsent state offers another transfer, including after restart.
    return;
  } finally {
    restore?.end();
  }
}
