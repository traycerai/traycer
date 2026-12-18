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
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  changeChatDraft,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  readComposerDraftSnapshot,
  retainUnsentOpening,
  retireOpeningComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { submitComposerDraft } from "@/lib/drafts/draft-mirror-coordinator";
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

interface FirstSend {
  settings: ChatRunSettings | null;
  workspaceMode: WorktreeBindingWorkspaceMode | null;
  content?: JsonContent;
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
  const content = stripInlineImageHashes(
    appendImageAttachmentAtoms(input.content ?? draft.content, draft.crops),
  );
  return {
    revision: draft.revision,
    bodyRevision: readComposerDraftSnapshot(bodyAddress(draft)).revision,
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

/** The text a transfer moves: the composer row's, or this record's own. */
function draftText(draft: ChatDraft): JsonContent {
  return bodyInComposer(draft)
    ? readComposerDraftSnapshot(bodyAddress(draft)).content
    : draft.content;
}

/** The row's text was sent or moved: delete it everywhere, then keep `later`. */
function retireSentBody(
  draft: ChatDraft,
  later: {
    readonly content: JsonContent;
    readonly selection: ChatDraft["selection"];
  } | null,
): void {
  const address = bodyAddress(draft);
  retireOpeningComposerDraft(address);
  void submitComposerDraft(address);
  if (later !== null) {
    useComposerDraftStore
      .getState()
      .replaceDraft(address, later.content, later.selection);
  }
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

/** The proposal remains the retry address, even after a claim redirects it. */
export async function sendChatDraft(
  draft: ChatDraft,
  input: FirstSend,
): Promise<void> {
  const signedIn = () =>
    useAuthStore.getState().profile?.userId === draft.userId;
  if (!signedIn()) return;
  const pending = await claim(draft, input);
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
  const body = sentBodyState(pending);
  const saved = await changeChatDraft(pending, (current) =>
    current.token === pending.token
      ? recordOutcome(current, outcome, mismatch, body)
      : current,
  );
  if (saved !== undefined && saved.token === pending.token && body !== null) {
    settleSentBody(saved, body, mismatch);
  }
  if (canAutoRecover(saved)) {
    await recoverChatDraft(saved, null);
  }
}

interface SentBodyState {
  /** The row changed after the claim, on this device or another. */
  readonly edited: boolean;
  readonly later: {
    readonly content: JsonContent;
    readonly selection: ChatDraft["selection"];
  };
}

function sentBodyState(pending: ChatDraft): SentBodyState | null {
  const claimed = pending.submission?.bodyRevision;
  if (typeof claimed !== "number") return null;
  const row = readComposerDraftSnapshot(bodyAddress(pending));
  return {
    edited: row.revision !== claimed,
    later: { content: row.content, selection: row.selection },
  };
}

function sameChat(draft: ChatDraft, address: ChatDraftAddress): boolean {
  return draft.epicId === address.epicId && draft.chatId === address.chatId;
}

/**
 * Sent into this draft's own chat: the row is now that chat's message box.
 * It keeps only text that was not sent (an edit after the claim, or another
 * device's different text). Sent into another chat with nothing later: the
 * row goes. A later edit for another chat stays until a transfer moves it.
 */
function settleSentBody(
  saved: ChatDraft,
  body: SentBodyState,
  mismatch: ChatDraftAddress | null,
): void {
  if (saved.destination === saved.chatId) {
    const unsent =
      body.edited || (mismatch !== null && sameChat(saved, mismatch));
    retireSentBody(saved, unsent ? body.later : null);
    return;
  }
  if (saved.destination !== null && saved.issue === null) {
    retireSentBody(saved, null);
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
      issue: {
        code: "unsent",
        message: "Message sent. Your later edit is unsent.",
        retryable: false,
      },
    };
  }
  return { ...current, ...outcome };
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
}

function commitRecoveredDraft(
  current: ChatDraft,
  context: RecoverCommitContext,
): ChatDraft {
  const { snapshotRevision, address } = context;
  const target = pendingTransferAddress(current);
  if (target?.epicId !== address.epicId || target.chatId !== address.chatId) {
    return current;
  }
  if (
    current.revision !== snapshotRevision ||
    !canRecoverChatDraft(current, address) ||
    !retainUnsentOpening(
      address,
      draftText(current),
      current.browserAnnotations,
    )
  )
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

/** Only the draft transfer may be repeated after a receipt, never the send.
 * Keep the source intact until the destination can take all of the edit. */
export async function recoverChatDraft(
  draft: ChatDraft,
  options: RecoverChatDraftOptions | null,
): Promise<void> {
  const address = pendingTransferAddress(draft);
  if (!address || !canRecoverChatDraft(draft, address)) return;
  const restore = draft.crops.length ? startImageRestore() : null;
  try {
    const files = attachedFiles(draft, draftText(draft));
    if (files.length) {
      if (!options?.uploadFiles) return;
      await options.uploadFiles(files);
    }
    if (restore)
      await Promise.all(
        draft.crops.map(async (crop) => {
          const bytes = base64ToBytes(crop.b64content);
          if (!bytes || !(await restore.putAtHash(crop.hash, bytes)))
            throw new Error("Missing capture");
        }),
      );
    const context: RecoverCommitContext = {
      snapshotRevision: draft.revision,
      address,
    };
    const moved = await changeChatDraft(draft, (current) =>
      commitRecoveredDraft(current, context),
    );
    if (
      moved !== undefined &&
      bodyInComposer(moved) &&
      pendingTransferAddress(moved) === null
    ) {
      retireSentBody(moved, null);
    }
  } catch {
    // The durable unsent state offers another transfer, including after restart.
    return;
  } finally {
    restore?.end();
  }
}
