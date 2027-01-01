import { isRecord } from "@traycer-clients/shared/auth/refresh-request";
import {
  chatRunSettingsSchema,
  type ChatRunSettings,
} from "@traycer/protocol/persistence/epic/foundation";
import { appLogger, describeLogErrorSummary } from "@/lib/logger";
import { isWebApp } from "@/lib/mobile-app";

/** What the message boxes of the last chats ran on. Removed at sign-out. */
export const RETURNING_BOX_KEY = "traycer-web-message-boxes";

const KEPT_CHATS = 12;

/** A chat whose message box the person could write in when they last saw it. */
export interface ReturningChat {
  readonly userId: string;
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
}

interface KeptBox extends ReturningChat {
  readonly settings: unknown;
}

/**
 * What a chat's message box ran on when this browser last showed it, so that
 * the next page can draw the box before the chat arrives. `null` when the box
 * took no message then, and outside the website: only there does every visit
 * start from nothing.
 */
export function readReturningBox(chat: ReturningChat): ChatRunSettings | null {
  if (!isWebApp()) return null;
  const kept = readBoxes().find((box) => sameChat(box, chat));
  const settings = chatRunSettingsSchema.safeParse(kept?.settings);
  return settings.success ? settings.data : null;
}

/** `settings` is `null` once the chat takes no message from this person. */
export function keepReturningBox(
  chat: ReturningChat,
  settings: ChatRunSettings | null,
): void {
  if (!isWebApp()) return;
  const others = readBoxes().filter((box) => !sameChat(box, chat));
  const { userId, hostId, epicId, chatId } = chat;
  const boxes =
    settings === null
      ? others
      : [{ userId, hostId, epicId, chatId, settings }, ...others];
  try {
    localStorage.setItem(
      RETURNING_BOX_KEY,
      JSON.stringify(boxes.slice(0, KEPT_CHATS)),
    );
  } catch (error) {
    // A full store: what it holds may no longer be true of this chat.
    localStorage.removeItem(RETURNING_BOX_KEY);
    appLogger.warn("[composer] could not keep a message box", {
      error: describeLogErrorSummary(error),
    });
  }
}

function sameChat(box: ReturningChat, chat: ReturningChat): boolean {
  return (
    box.chatId === chat.chatId &&
    box.epicId === chat.epicId &&
    box.hostId === chat.hostId &&
    box.userId === chat.userId
  );
}

function readBoxes(): readonly KeptBox[] {
  const raw = localStorage.getItem(RETURNING_BOX_KEY);
  if (raw === null) return [];
  try {
    const boxes: unknown = JSON.parse(raw);
    return Array.isArray(boxes) ? boxes.filter(isKeptBox) : [];
  } catch {
    return [];
  }
}

function isKeptBox(value: unknown): value is KeptBox {
  return (
    isRecord(value) &&
    typeof value.userId === "string" &&
    typeof value.hostId === "string" &&
    typeof value.epicId === "string" &&
    typeof value.chatId === "string"
  );
}
