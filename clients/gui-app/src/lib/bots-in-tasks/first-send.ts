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
  chatDraftOpening,
  pendingChatDraftSettlements,
  recordChatDraftReceipt,
  type ChatDraft,
  type ChatDraftRecovery,
} from "@/stores/task-bots/chat-draft-store";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  acknowledgeComposerTransfer,
  readComposerTransferReceipt,
  confirmComposerTransferCleanup,
  composerRecoveryBody,
  composerRecoveryProjectionIsCurrent,
  pendingComposerRecoveryWrite,
  refreshComposerRecoverySource,
  composerAccountIdOf,
  composerSubmittedDraftDeleteIsPending,
  currentComposerAccountId,
  finishComposerOpeningSend,
  markComposerOpeningSend,
  noteComposerDraftRouteHost,
  readComposerDraftSnapshot,
  recordPendingSubmittedDraftDelete,
  retainTransferredOpening,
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
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { sameDraftHostContent } from "@/stores/home/landing-draft-content";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { mergeBrowserAnnotationRecords } from "@/lib/browser-view/annotation/browser-annotation-record";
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
  startImageRestore,
  type LandingImageRestore,
} from "@/lib/composer/landing-image-store";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { ChatDraftRestoreClaim } from "@traycer-clients/shared/landing-send-operations";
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

interface FirstSendBodySnapshot {
  readonly draftId: string | null;
  readonly content: JsonContent;
  readonly rawContent: JsonContent;
  readonly revision: number;
  readonly annotations: DraftState["browserAnnotations"];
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
  // A draft saved by a build before `anchorTitle` reads as untitled.
  if (prefix === null) return draft.anchorTitle ?? "";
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
          bodyAnnotations: frozenBody.annotations,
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
  readonly bodyContent?: JsonContent | undefined;
  readonly bodyAnnotations?: DraftState["browserAnnotations"] | undefined;
}

function differsFromClaim(
  body: OpeningSendTombstone,
  expected: ClaimedBodyIdentity,
): boolean {
  return (
    body.revision !== expected.revision ||
    (expected.bodyContent !== undefined &&
      !sameDraftHostContent(body.content, expected.bodyContent)) ||
    (expected.bodyAnnotations !== undefined &&
      !jsonValuesEqual(body.browserAnnotations, expected.bodyAnnotations))
  );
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
    (differsFromClaim(tombstone, expected) || fallbackUnsent !== null)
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
    (differsFromClaim(live, expected) || fallbackUnsent !== null) &&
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

function captureComposerSendLifetime(userId: string): () => boolean {
  const currentLifetime = captureDraftMirrorApplyLifetime();
  const clear = preferenceStorage.writeClearRevision();
  return () =>
    currentLifetime() &&
    clear === preferenceStorage.writeClearRevision() &&
    isDraftOwnerSignedIn(userId);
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
    annotations: live.browserAnnotations,
  };
}

function claimUsesComposer(
  draft: ChatDraft,
  frozenBody: FirstSendBodySnapshot | null,
): boolean {
  return draft.submission === null
    ? frozenBody !== null
    : typeof draft.submission.bodyRevision === "number";
}

async function claim(
  draft: ChatDraft,
  input: FirstSend,
  frozenBody: FirstSendBodySnapshot | null,
  signedIn: () => boolean,
) {
  const token = uuid();
  const claimState = { unavailable: false };
  const pending = await afterComposerWrites(signedIn, (defer) => {
    claimState.unavailable = false;
    return changeChatDraft(draft, (current) => {
      if (
        !signedIn() ||
        current.attempt !== draft.attempt ||
        current.revision !== draft.revision ||
        current.destination !== null ||
        current.issue?.retryable === false
      )
        return current;
      const address = bodyAddress(current);
      if (claimUsesComposer(current, frozenBody)) {
        const source = refreshComposerRecoverySource(address);
        if (source === null) {
          claimState.unavailable = true;
          defer(pendingComposerRecoveryWrite());
          return current;
        }
        // Typing in the same opening stays unsent after the frozen press.
        // Replacing the opening cancels a first claim. A recorded submission
        // can still retry its original request.
        if (
          current.submission === null &&
          frozenBody !== null &&
          source.draftId !== frozenBody.draftId
        )
          return current;
      }
      const submission =
        current.submission ?? freeze(current, input, frozenBody);
      markComposerOpeningSend(address, submission.bodyDraftId);
      return {
        ...current,
        submission,
        attempt: current.attempt + 1,
        token,
        issue: { message: "The send was not confirmed.", retryable: true },
      };
    });
  });
  if (claimState.unavailable && signedIn())
    throw new FirstSendValidationError(
      "Couldn't read the saved draft. Try again.",
    );
  return pending?.token === token ? pending : null;
}

/** The proposal remains the retry address, even after a claim redirects it. */
export async function sendChatDraft(
  draft: ChatDraft,
  input: FirstSend,
): Promise<void> {
  const signedIn = captureComposerSendLifetime(draft.userId);
  if (!signedIn()) return;
  const frozenBody = captureBodyForClaim(draft, input);
  if (claimUsesComposer(draft, frozenBody)) {
    const readiness = pendingComposerDraftRecord();
    if (readiness !== undefined) {
      await readiness;
      if (!signedIn()) return;
    }
  }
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
      const result = recordOutcome(current, outcome, mismatch, inComposer);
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
  source: DraftState,
): ChatDraft {
  if (
    mismatch === null &&
    saved.destination !== null &&
    saved.destination !== saved.chatId
  ) {
    if (laterComposerBody(saved, source) !== null)
      return { ...saved, issue: laterEditIssue };
    const confirmed = { ...saved, issue: null };
    settleSentBody(confirmed, mismatch);
    return confirmed;
  }
  settleSentBody(saved, mismatch);
  return saved;
}

type DeferComposerWrite = (writes: Promise<void> | undefined) => void;

/** Only an observed write drain earns another attempt. Capture it while the
 * transaction sees the block, so even a drain before its reply wakes us. */
async function afterComposerWrites<T>(
  current: () => boolean,
  attempt: (defer: DeferComposerWrite) => Promise<T>,
): Promise<T | undefined> {
  let writes = pendingComposerRecoveryWrite();
  while (current()) {
    // oxlint-disable-next-line react-doctor/async-await-in-loop -- Each retry is driven by a real write drain observed inside the previous transaction.
    if (writes !== undefined) await writes;
    if (!current()) return undefined;
    const blocked: { writes?: Promise<void> } = {};
    // oxlint-disable-next-line react-doctor/async-await-in-loop -- The transaction revalidates custody after the observed drain.
    const result = await attempt((pending) => {
      if (pending !== undefined) blocked.writes ??= pending;
    });
    writes = blocked.writes;
    if (writes === undefined) return result;
  }
  return undefined;
}

interface ReceiptSettlement {
  readonly current: () => boolean;
  readonly done: Promise<void>;
}

const receiptSettlements = new Map<string, ReceiptSettlement>();

export function finishRecordedReceipt(saved: ChatDraft): Promise<void> {
  const lifetime = captureDraftMirrorApplyLifetime();
  const clear = preferenceStorage.writeClearRevision();
  const current = () =>
    lifetime() &&
    clear === preferenceStorage.writeClearRevision() &&
    isDraftOwnerSignedIn(saved.userId);
  if (!current()) return Promise.resolve();
  const key = JSON.stringify([saved.userId, saved.id, saved.token]);
  const existing = receiptSettlements.get(key);
  if (existing?.current()) return existing.done;
  const done: Promise<void> = settleRecordedReceipt(saved, current).finally(
    () => {
      if (receiptSettlements.get(key)?.done === done)
        receiptSettlements.delete(key);
    },
  );
  receiptSettlements.set(key, { current, done });
  return done;
}

async function settleRecordedReceipt(
  saved: ChatDraft,
  signedIn: () => boolean,
): Promise<void> {
  const readiness = pendingComposerDraftRecord();
  if (readiness !== undefined) {
    await readiness;
    if (!signedIn()) return;
  }
  const settled =
    saved.pendingBodySettlement === undefined
      ? saved
      : await commitReceiptBody(saved, signedIn);
  if (
    !signedIn() ||
    settled === undefined ||
    settled.token !== saved.token ||
    settled.pendingBodySettlement !== undefined
  )
    return;
  // Keep tombstoned edits available if the custody transaction aborts.
  if (
    (settled.destination !== null || settled.issue?.retryable === false) &&
    pendingTransferAddress(settled) === null &&
    composerRecoveryProjectionIsCurrent(bodyAddress(settled))
  ) {
    finishComposerOpeningSend(
      bodyAddress(settled),
      settled.submission?.bodyDraftId,
    );
  }
  if (canAutoRecover(settled)) await recoverChatDraft(settled, null);
}

async function commitReceiptBody(saved: ChatDraft, signedIn: () => boolean) {
  const state = { unavailable: false };
  const settled = await afterComposerWrites(signedIn, (defer) => {
    state.unavailable = false;
    return changeChatDraft(saved, (current) => {
      if (
        !signedIn() ||
        current.token !== saved.token ||
        current.pendingBodySettlement === undefined
      )
        return current;
      const address = bodyAddress(current);
      const source = refreshComposerRecoverySource(address);
      if (source === null) {
        state.unavailable = true;
        defer(pendingComposerRecoveryWrite());
        return current;
      }
      const { mismatch } = current.pendingBodySettlement;
      const next = settleComposerReceipt(current, mismatch, source);
      if (pendingTransferAddress(next) !== null)
        markComposerOpeningSend(address, current.submission?.bodyDraftId);
      return { ...next, pendingBodySettlement: undefined };
    });
  });
  if (state.unavailable && signedIn())
    throw new Error("Couldn't read the saved composer draft.");
  return settled;
}

async function resumeRecordedReceipts(userId: string): Promise<void> {
  const currentLifetime = captureDraftMirrorApplyLifetime();
  await pendingComposerDraftRecord();
  if (!currentLifetime() || !isDraftOwnerSignedIn(userId)) return;
  for (const draft of await pendingChatDraftSettlements(userId)) {
    if (!currentLifetime() || !isDraftOwnerSignedIn(userId)) return;
    // oxlint-disable-next-line react-doctor/async-await-in-loop -- Receipts can share a destination composer row. Finish one transfer before starting the next.
    await finishRecordedReceipt(draft).catch(() => {
      // The receipt stays available for the tile or a later admission.
    });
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

function hasComposerBody(body: OpeningSendTombstone): boolean {
  return (
    !isEmptyLandingDraftContent(body.content) ||
    body.browserAnnotations.length > 0
  );
}

function laterComposerBody(
  draft: ChatDraft,
  live: DraftState,
): OpeningSendTombstone | null {
  const submission = draft.submission;
  if (typeof submission?.bodyRevision !== "number") return null;
  const expected = {
    draftId: submission.bodyDraftId,
    revision: submission.bodyRevision,
    bodyContent: submission.bodyContent,
    bodyAnnotations: submission.bodyAnnotations,
  };
  if (hasComposerBody(live)) {
    const changed =
      differsFromClaim(live, expected) ||
      (submission.bodyDraftId !== undefined &&
        live.draftId !== submission.bodyDraftId);
    return changed ? live : null;
  }
  const tombstone =
    live.draftId === null ? claimedTombstone(draft, live) : null;
  // A settlement that already detached the source left no unsent body.
  return tombstone !== null &&
    differsFromClaim(tombstone, expected) &&
    hasComposerBody(tombstone)
    ? tombstone
    : null;
}

/** Only a refused send may fall back to the originally submitted content. */
function transferBody(
  draft: ChatDraft,
  live: DraftState,
): Omit<UnsentBodyReplacement, "selection"> | null {
  if (!bodyInComposer(draft))
    return { content: draft.content, annotations: draft.browserAnnotations };
  if (draft.transfer !== null) {
    const content =
      !isEmptyLandingDraftContent(live.content) || live.draftId !== null
        ? live.content
        : (claimedTombstone(draft, live)?.content ??
          claimedDraftContent(draft));
    return { content, annotations: draft.browserAnnotations };
  }
  const later = laterComposerBody(draft, live);
  return later === null
    ? null
    : {
        content: later.content,
        annotations: mergeBrowserAnnotationRecords(
          draft.browserAnnotations,
          later.browserAnnotations,
        ),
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
    bodyContent: submission?.bodyContent,
    bodyAnnotations: submission?.bodyAnnotations,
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

export function confirmedLaterEditWasRemoved(
  draft: ChatDraft,
  source: DraftState | undefined,
): boolean {
  return (
    draft.destination !== null &&
    draft.transfer === null &&
    draft.issue?.code === "unsent" &&
    bodyInComposer(draft) &&
    (source === undefined || laterComposerBody(draft, source) === null)
  );
}

function canAutoRecover(saved: ChatDraft): boolean {
  return (
    saved.recovery !== undefined ||
    (saved.issue?.code === "unsent" &&
      confirmedLaterEditWasRemoved(
        saved,
        readComposerDraftSnapshot(bodyAddress(saved)),
      )) ||
    ((saved.issue?.code === "unsent" || saved.transfer !== null) &&
      !saved.files.length &&
      !saved.crops.length)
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
  inComposer: boolean,
): ChatDraft {
  // A same-chat mismatch already has its unsent text in the right composer.
  if (inComposer && mismatch !== null && sameChat(current, mismatch)) {
    return {
      ...current,
      destination: current.chatId,
      transfer: null,
      issue: null,
    };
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
  if (
    !inComposer &&
    outcome.destination &&
    current.revision !== current.submission?.revision
  ) {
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
  readonly draft: ChatDraft;
  readonly address: ChatDraftAddress;
  readonly uploadedFiles: Set<string>;
  readonly cropsReady: () => boolean;
  readonly signedIn: () => boolean;
}

function sameAddress(
  left: ChatDraftAddress | null,
  right: ChatDraftAddress,
): boolean {
  return left?.epicId === right.epicId && left.chatId === right.chatId;
}

function ownsRecovery(
  current: ChatDraft,
  context: RecoverCommitContext,
): boolean {
  return (
    context.signedIn() &&
    current.userId === context.draft.userId &&
    current.hostId === context.draft.hostId &&
    current.epicId === context.draft.epicId &&
    current.chatId === context.draft.chatId &&
    current.token === context.draft.token &&
    current.revision === context.draft.revision &&
    sameAddress(pendingTransferAddress(current), context.address)
  );
}

function recoverySource(
  draft: ChatDraft,
  source: DraftState,
): ChatDraftRecovery["source"] {
  return {
    draftId: source.draftId,
    revision: source.revision,
    editId: source.draftEditId ?? null,
    tombstoneRevision: claimedTombstone(draft, source)?.revision ?? null,
    body: composerRecoveryBody(source),
  };
}

function sameRecoverySource(
  left: ChatDraftRecovery["source"],
  right: ChatDraftRecovery["source"],
): boolean {
  return (
    left.draftId === right.draftId &&
    left.revision === right.revision &&
    left.editId === right.editId &&
    left.tombstoneRevision === right.tombstoneRevision &&
    left.body !== undefined &&
    jsonValuesEqual(left.body, right.body)
  );
}

function recoveryClaim(
  draft: ChatDraft,
  recovery: ChatDraftRecovery,
): ChatDraftRestoreClaim {
  return {
    ...recovery.address,
    kind: "first-send-transfer",
    id: recovery.id,
    hostId: draft.hostId,
    accountId: draft.userId,
  };
}

interface RecoveryAssets {
  readonly files: ChatDraft["files"];
  readonly crops: ChatDraft["crops"];
}

interface RecoveryProgress {
  prepared: boolean;
  sourceChanged: boolean;
  assets: RecoveryAssets | null;
}

function advanceRecovery(
  current: ChatDraft,
  context: RecoverCommitContext,
  progress: RecoveryProgress,
  step: { readonly canPrepare: boolean; readonly defer: DeferComposerWrite },
): ChatDraft {
  const { canPrepare, defer } = step;
  if (!ownsRecovery(current, context)) return current;
  const { address, uploadedFiles } = context;
  const recovery = current.recovery;
  if (recovery !== undefined) {
    if (
      !sameAddress(recovery.address, address) ||
      recovery.phase !== "prepared"
    )
      return current;
    const receipt = readComposerTransferReceipt(
      recoveryClaim(current, recovery),
    );
    if (receipt === "claimed")
      return { ...current, recovery: { ...recovery, phase: "installed" } };
    if (receipt === "unavailable") {
      defer(pendingComposerRecoveryWrite());
      return current;
    }
  }

  const sourceAddress = bodyAddress(current);
  const source = bodyInComposer(current)
    ? refreshComposerRecoverySource(sourceAddress)
    : readComposerDraftSnapshot(sourceAddress);
  if (source === null) {
    defer(pendingComposerRecoveryWrite());
    return current;
  }
  const identity = recoverySource(current, source);
  const body = transferBody(current, source);
  if (body === null) {
    // A confirmed Send has no transfer to make once its later edit is gone.
    return {
      ...current,
      recovery: { id: uuid(), address, phase: "removed", source: identity },
    };
  }
  if (!canRecoverChatDraft(current, address)) return current;
  const files = attachedFiles(current, body.content).filter(
    (file) => !uploadedFiles.has(fileAttachmentIdentity(file)),
  );
  const crops = context.cropsReady() ? [] : current.crops;
  if (files.length > 0 || crops.length > 0) {
    progress.assets = { files, crops };
    return current;
  }
  return prepareOrInstallRecovery(current, context, progress, {
    identity,
    body,
    canPrepare,
    defer,
  });
}

function prepareOrInstallRecovery(
  current: ChatDraft,
  { address }: RecoverCommitContext,
  progress: RecoveryProgress,
  {
    identity,
    body,
    canPrepare,
    defer,
  }: {
    readonly identity: ChatDraftRecovery["source"];
    readonly body: Omit<UnsentBodyReplacement, "selection">;
    readonly canPrepare: boolean;
    readonly defer: DeferComposerWrite;
  },
): ChatDraft {
  const recovery = current.recovery;
  if (
    recovery === undefined ||
    !sameRecoverySource(recovery.source, identity)
  ) {
    if (!canPrepare) {
      progress.sourceChanged = true;
      return current;
    }
    progress.prepared = true;
    return {
      ...current,
      recovery: { id: uuid(), address, phase: "prepared", source: identity },
    };
  }
  if (
    retainTransferredOpening(
      recoveryClaim(current, recovery),
      body.content,
      body.annotations,
    )
  )
    return { ...current, recovery: { ...recovery, phase: "installed" } };
  defer(pendingComposerRecoveryWrite());
  return current;
}

function retireRecoveredSource(
  draft: ChatDraft,
  recovery: ChatDraftRecovery,
): boolean {
  if (!bodyInComposer(draft)) return true;
  const address = bodyAddress(draft);
  const source = refreshComposerRecoverySource(address);
  if (source === null) return false;
  retireRecoveredOpening(draft, recovery, source);
  finishComposerOpeningSend(address, draft.submission?.bodyDraftId);
  return true;
}

function retireRecoveredOpening(
  draft: ChatDraft,
  recovery: ChatDraftRecovery,
  source: DraftState,
): void {
  const address = bodyAddress(draft);
  if (sameRecoverySource(recovery.source, recoverySource(draft, source))) {
    retireSentBody(draft, source, null);
  } else if (
    source.opening?.messageId === draft.messageId &&
    source.opening.clientActionId === draft.clientActionId
  ) {
    retireActiveOpening(address, draft.hostId, bodyReplacement(source));
  } else if (
    source.draftId === null &&
    claimedTombstone(draft, source) !== null
  ) {
    retireRecoveredTombstone(draft, recovery.source);
  }
}

function retireRecoveredTombstone(
  draft: ChatDraft,
  source: ChatDraftRecovery["source"],
): void {
  // A delete may have taken newer typing off the source while the move committed.
  const copied = source.body?.claim?.tombstone;
  retireSentBody(
    draft,
    {
      draftId: draft.submission?.bodyDraftId,
      revision: source.tombstoneRevision ?? source.revision,
      bodyContent: copied?.content ?? source.body?.content,
      bodyAnnotations: copied?.browserAnnotations ?? source.body?.annotations,
    },
    null,
  );
}

async function finishRecovery(
  context: RecoverCommitContext,
  recovery: ChatDraftRecovery,
): Promise<void> {
  const matches = (current: ChatDraft) =>
    ownsRecovery(current, context) && current.recovery?.id === recovery.id;
  if (recovery.phase !== "source-cleaned") {
    const durable = await afterComposerWrites(
      context.signedIn,
      async (defer) => {
        const source = { retired: false };
        const prepared = await changeChatDraft(context.draft, (current) => {
          if (matches(current) && current.recovery?.phase === recovery.phase) {
            if (
              recovery.phase === "installed" &&
              readComposerTransferReceipt(recoveryClaim(current, recovery)) !==
                "claimed"
            ) {
              defer(pendingComposerRecoveryWrite());
              return current;
            }
            source.retired = retireRecoveredSource(current, recovery);
            if (!source.retired) defer(pendingComposerRecoveryWrite());
          }
          return current;
        });
        if (!source.retired || prepared === undefined || !matches(prepared))
          return false;
        const durable = await confirmComposerTransferCleanup(
          bodyAddress(prepared),
          chatDraftOpening(prepared),
          recovery.source.draftId,
          prepared.submission?.bodyDraftId,
        );
        if (!durable) defer(pendingComposerRecoveryWrite());
        return durable;
      },
    );
    if (durable !== true || !context.signedIn()) return;
  }
  if (recovery.phase === "installed") {
    const cleaned = await changeChatDraft(context.draft, (current) =>
      matches(current) && current.recovery?.phase === "installed"
        ? { ...current, recovery: { ...recovery, phase: "source-cleaned" } }
        : current,
    );
    if (
      cleaned === undefined ||
      !matches(cleaned) ||
      cleaned.recovery?.phase !== "source-cleaned"
    )
      return;
  }
  await changeChatDraft(context.draft, (current) => {
    if (!matches(current)) return current;
    if (
      recovery.phase !== "removed" &&
      !acknowledgeComposerTransfer(recoveryClaim(current, recovery))
    )
      return current;
    return recovery.address.epicId === current.epicId
      ? {
          ...current,
          destination: recovery.address.chatId,
          transfer: null,
          issue: null,
          recovery: undefined,
        }
      : { ...current, transfer: null, recovery: undefined };
  });
}

async function settleRecoveredDraft(
  context: RecoverCommitContext,
): Promise<RecoveryAssets | null> {
  const advance = async (progress: RecoveryProgress) => {
    const transact = (canPrepare: boolean) =>
      afterComposerWrites(context.signedIn, (defer) =>
        changeChatDraft(context.draft, (current) =>
          advanceRecovery(current, context, progress, { canPrepare, defer }),
        ),
      );
    let next = await transact(true);
    if (progress.prepared && context.signedIn()) next = await transact(false);
    return next?.recovery;
  };
  let progress: RecoveryProgress = {
    prepared: false,
    sourceChanged: false,
    assets: null,
  };
  let recovery = await advance(progress);
  if (progress.sourceChanged && context.signedIn()) {
    progress = { prepared: false, sourceChanged: false, assets: null };
    recovery = await advance(progress);
  }
  if (
    context.signedIn() &&
    recovery !== undefined &&
    recovery.phase !== "prepared"
  )
    await finishRecovery(context, recovery);
  return progress.assets;
}

/** Only the draft transfer may be repeated after a receipt, never the send. */
export async function recoverChatDraft(
  draft: ChatDraft,
  options: RecoverChatDraftOptions | null,
): Promise<void> {
  const address = pendingTransferAddress(draft);
  if (!address || !isDraftOwnerSignedIn(draft.userId)) return;
  const signedIn = captureComposerSendLifetime(draft.userId);
  const readiness = pendingComposerDraftRecord();
  if (readiness !== undefined) await readiness;
  if (!signedIn()) return;

  const uploadedFiles = new Set<string>();
  const restore: { current: LandingImageRestore | null } = { current: null };
  const context = {
    draft,
    address,
    uploadedFiles,
    signedIn,
    cropsReady: () => restore.current !== null,
  };
  try {
    await transferRecoveryAssets(context, options, restore);
  } catch {
    // The prepared transfer remains retryable, including after restart.
    return;
  } finally {
    restore.current?.end();
  }
}

async function transferRecoveryAssets(
  context: RecoverCommitContext,
  options: RecoverChatDraftOptions | null,
  restore: { current: LandingImageRestore | null },
): Promise<void> {
  const { signedIn, uploadedFiles } = context;
  // A file restored during an upload gets one extra pass. Each pass asks
  // custody what is still needed, including whether the edit was removed.
  for (let uploads = 0; uploads <= 2 && signedIn(); uploads += 1) {
    // oxlint-disable-next-line react-doctor/async-await-in-loop -- Each custody read checks the live source after the previous upload.
    const assets = await settleRecoveredDraft(context);
    if (assets === null || !signedIn() || uploads === 2) return;
    const { files, crops } = assets;
    const uploadFiles =
      files.length === 0 ? null : (options?.uploadFiles ?? undefined);
    if (uploadFiles === undefined) return;
    if (crops.length > 0) {
      const session = startImageRestore();
      restore.current = session;
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- Restore captures before the destination can take the edit.
      await restoreRecoveryCrops(session, crops);
    }
    if (!signedIn()) return;
    if (uploadFiles !== null) {
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- Only the observed references should be uploaded before the next pass.
      await uploadFiles(files);
      for (const file of files) uploadedFiles.add(fileAttachmentIdentity(file));
    }
  }
}

async function restoreRecoveryCrops(
  session: LandingImageRestore,
  crops: ChatDraft["crops"],
): Promise<void> {
  await Promise.all(
    crops.map(async (crop) => {
      const bytes = base64ToBytes(crop.b64content);
      if (!bytes || !(await session.putAtHash(crop.hash, bytes)))
        throw new Error("Missing capture");
    }),
  );
}
