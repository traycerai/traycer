import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { WorktreeBindingWorkspaceMode } from "@traycer/protocol/host/worktree-schemas";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  changeChatDraft,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { retainUnsentOpening } from "@/stores/composer/composer-draft-store";
import { readChatPowers } from "./use-chat-powers";
import {
  fileAttachmentIdentities,
  fileAttachmentIdentity,
} from "@/lib/composer/file-attachments";
import { CHAT_SETTINGS_OVERRIDE_MASK_KEYS } from "@traycer/protocol/host/epic/unary-schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { v4 as uuid } from "uuid";
import { OlderComputerError } from "./older-computer";
import {
  appendImageAttachmentAtoms,
  stripInlineImageHashes,
} from "@/lib/composer/image-atoms";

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
      throw new Error(
        "Check the bot's settings and task folders before sending.",
      );
    return { settings: input.settings };
  }
  const { overrideMask } = draft;
  const picks = { ...draft.overrides };
  for (const key of CHAT_SETTINGS_OVERRIDE_MASK_KEYS) {
    if (!overrideMask[key]) delete picks[key];
    else if (picks[key] === undefined)
      throw new Error("Choose the missing thread setting before sending.");
  }
  if (!overrideMask.profileId) delete picks.profileBinding;
  return Object.keys(picks).length > 0 ? { settings: picks } : {};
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
  const attached = fileAttachmentIdentities(content);
  return {
    revision: draft.revision,
    files: draft.files.filter((file) =>
      attached.has(fileAttachmentIdentity(file)),
    ),
    request: {
      epicId,
      hostId,
      chatId,
      title: "",
      parentId: thread?.botChatId ?? null,
      ...opening,
      ...(thread === null
        ? { workspaceMode: input.workspaceMode ?? undefined }
        : { thread, overrideMask }),
      ...draft.fork,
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

type Outcome = Pick<ChatDraft, "destination" | "issue">;

function refused(message: string, retryable: boolean, code: string): Outcome {
  return { destination: null, issue: { message, retryable, code } };
}

function settle(draft: ChatDraft, result: CreateChatResponseV18): Outcome {
  const { refusal, resolution, chatId } = result;
  if (refusal !== undefined) {
    return refused(
      `${refusal.message} ${refusal.remedy}`,
      refusal.kind === "missing-attachment-bytes",
      refusal.kind,
    );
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
      "Update Traycer on this computer to send the message.",
      false,
      error.code,
    );
  }
  const code = error instanceof HostRpcError ? error.code : "RPC_ERROR";
  return refused(
    error instanceof Error
      ? error.message
      : "The computer didn't confirm the message.",
    code === "TASK_UPDATING" ||
      code === "THREAD_WORKSPACE_PENDING" ||
      code === "RPC_ERROR" ||
      code === "CHAT_BEING_UPDATED",
    code,
  );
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
  let mismatch: { epicId: string; chatId: string } | null = null;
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
  await changeChatDraft(pending, (current) => {
    if (current.token !== pending.token) return current;
    if (mismatch !== null) return recover(current, mismatch, outcome);
    if (
      outcome.destination !== null &&
      current.revision !== current.submission?.revision
    ) {
      return recover(
        current,
        { epicId: current.epicId, chatId: outcome.destination },
        refused(
          "Your message was sent. Your later edit is still here, unsent.",
          false,
          "unsent",
        ),
      );
    }
    return { ...current, ...outcome };
  });
}

function recover(
  saved: ChatDraft,
  destination: { epicId: string; chatId: string },
  outcome: Outcome,
): ChatDraft {
  if (useAuthStore.getState().profile?.userId !== saved.userId)
    return { ...saved, ...outcome };
  const handle = getOpenEpicRegistry().peek(destination.epicId);
  const rows = handle?.store.getState().chats.byId;
  const row =
    rows && Object.hasOwn(rows, destination.chatId)
      ? rows[destination.chatId]
      : null;
  if (
    handle &&
    row?.ownedByViewer &&
    row.archivedAt === null &&
    row.hostId === saved.hostId &&
    readChatPowers(handle, destination.chatId, saved.hostId) === "full" &&
    retainUnsentOpening(destination, saved.content, saved.browserAnnotations)
  ) {
    if (destination.epicId === saved.epicId)
      return { ...saved, ...outcome, destination: destination.chatId };
  }
  return { ...saved, ...outcome };
}
