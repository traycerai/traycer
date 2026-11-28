import { v4 as uuidv4 } from "uuid";
import type { CreateChatRequestV16 } from "@traycer/protocol/host/epic/unary-schemas";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  beginPendingChatCreation,
  clearPendingChatCreation,
} from "@/lib/chats/pending-chat-creations";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { toastFromHostErrorWithDetail } from "@/lib/host-error-toast";
import { queryClient } from "@/lib/query-client";
import { reportEpicCreateRefusal } from "@/lib/epics/report-epic-create-refusal";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { openThread } from "./open-task-pane";

/** The bot message a thread is branched from. */
export interface BotThreadAnchor {
  /** The bubble's content-block id. */
  readonly messageId: string;
  /** When the bubble was sent, in ms, or `null` when the transcript does not say. */
  readonly at: number | null;
  /** The bubble's text, which the thread is titled from. */
  readonly text: string;
}

const TITLE_MAX_CHARS = 48;

/**
 * Whether a host's `epic.createChat` reads `thread`. A host below `@1.6`
 * strips the key and makes a plain chat, so nothing may offer a thread there.
 */
export function createsThreads(version: NegotiatedMethodVersion): boolean {
  return (
    version !== null &&
    version !== false &&
    version.major === 1 &&
    version.minor >= 6
  );
}

/** The anchor's first line without markdown marks, cut to a tab's width. */
export function threadTitleFromText(text: string): string {
  const line =
    text
      .split(/\r\n?|\n/)
      .map((candidate) =>
        candidate
          .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, "")
          .replace(/[*_`~]/g, "")
          .trim(),
      )
      .find((candidate) => candidate.length > 0) ?? "";
  if (line.length <= TITLE_MAX_CHARS) return line;
  return `${line.slice(0, TITLE_MAX_CHARS - 1).trimEnd()}…`;
}

/**
 * Create a thread of `botChatId` in `taskId` on the bot's own host and open
 * it in the task's side pane. `anchor` is the bot message it branches from,
 * or `null` for a fresh thread.
 *
 * Not a hook: it runs from a click on a bubble or a bot's row, and reads the
 * app-wide binding and query client the providers hand the rest of the app.
 * Does nothing when the task has no live session, the bot is not in it, or
 * its host cannot make threads.
 */
export function createBotThread(
  taskId: string,
  botChatId: string,
  anchor: BotThreadAnchor | null,
): void {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, botChatId)) return;
  const hostId = chats[botChatId].hostId ?? handle.hostId;
  if (!createsThreads(readNegotiatedMethodVersion(hostId, "epic.createChat")))
    return;
  const client = resolveNamedHostClient(getHostBindingSnapshot(), hostId);
  if (client === null) return;
  const chatId = uuidv4();
  const thread = {
    botChatId,
    anchorMessageId: anchor === null ? null : anchor.messageId,
    anchorAt:
      anchor === null || anchor.at === null ? null : Math.round(anchor.at),
  };
  const request: CreateChatRequestV16 = {
    epicId: taskId,
    // The host files a thread under its bot either way; naming the bot here
    // keeps a host that reads `parentId` from filing it at the top level.
    parentId: botChatId,
    hostId,
    title: anchor === null ? "" : threadTitleFromText(anchor.text),
    chatId,
    thread,
  };
  const ownerUserId = useAuthStore.getState().profile?.userId ?? null;
  client
    .request("epic.createChat", request)
    .then((response) => {
      if (response.refusal !== undefined) {
        reportEpicCreateRefusal(response.refusal, hostId);
        return;
      }
      beginPendingChatCreation(taskId, {
        chatId: response.chatId,
        hostId,
        parentChatId: botChatId,
        title: request.title,
        ownerUserId,
        thread,
      });
      invalidateEpicChatRecords(queryClient, hostId);
      openThread(taskId, response.chatId);
    })
    .catch((error: unknown) => {
      clearPendingChatCreation(taskId, chatId);
      toastFromHostErrorWithDetail(
        toHostRpcError(error, "epic.createChat"),
        "Couldn't create the thread.",
      );
    });
}

/**
 * Open a thread of `botChatId` with no anchor. A fresh thread of the same bot
 * that has not been written in yet is opened instead of making another.
 */
export function startFreshThread(taskId: string, botChatId: string): void {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const reusable = Object.values(handle.store.getState().chats.byId).find(
    (chat) => isUnwrittenFreshThread(chat, botChatId),
  );
  if (reusable !== undefined) {
    openThread(taskId, reusable.id);
    return;
  }
  createBotThread(taskId, botChatId, null);
}

/**
 * A fresh thread nobody has written in yet. A chat created without a title is
 * titled from its first message, so one still untitled has none.
 */
function isUnwrittenFreshThread(
  chat: ChatProjection,
  botChatId: string,
): boolean {
  return (
    chat.threadOf === botChatId &&
    chat.anchorMessageId === undefined &&
    chat.ownedByViewer &&
    chat.archivedAt === null &&
    chat.title.length === 0
  );
}
