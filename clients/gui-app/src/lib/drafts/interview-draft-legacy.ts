import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  interviewDraftKey,
  retiredInterviewDraftKeyPrefix,
} from "@/lib/persist/keys";

/**
 * Moves each retired per-(chat, block) key onto its task's key and removes
 * it. A row moves under the task it names (`targetEpicId`, dropped from the
 * value: the key holds it). A row that names no task, or does not parse, is
 * deleted: the mirror never published it and nothing listed it (Tanveer's
 * ruling, 30 Nov 2026). A row already saved under its task, chat and block
 * stays and the retired row is dropped, so a second run, or a second window
 * doing the same at once, changes nothing that moved, and a row an older build
 * wrote after a downgrade moves on the next upgrade. Retired keys are what an
 * older build reads, so it never sees, and never overwrites, the moved rows.
 */
export function adoptRetiredInterviewDrafts(storage: Storage): void {
  const prefix = retiredInterviewDraftKeyPrefix();
  for (const key of storageKeys(storage)) {
    if (key.startsWith(prefix))
      adoptRetiredInterviewDraft(storage, key, prefix);
  }
}

/** Every key `storage` holds now. */
export function storageKeys(storage: Storage): ReadonlyArray<string> {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key !== null) keys.push(key);
  }
  return keys;
}

/** A key segment decoded, `null` for a malformed percent-encoding. */
export function safeDecode(value: string): string | null {
  // Boundary: a hand-tampered key segment can be a malformed percent-encoding.
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * One retired row, on the rule at `adoptLegacyComposerDrafts`: its key is
 * removed once the row has landed under its task or is deliberately dropped.
 * A write storage refuses leaves the retired key for the next load, and the
 * load goes on to the other rows and to the saved ones. The row is read once,
 * so its task and its answers come from the same value.
 */
function adoptRetiredInterviewDraft(
  storage: Storage,
  key: string,
  prefix: string,
): void {
  const suffix = key.slice(prefix.length);
  const separatorIndex = suffix.indexOf(":");
  const chatId =
    separatorIndex <= 0 ? null : safeDecode(suffix.slice(0, separatorIndex));
  const blockId =
    separatorIndex <= 0 ? null : safeDecode(suffix.slice(separatorIndex + 1));
  try {
    const raw = storage.getItem(key);
    const epicId = retiredRowTask(raw);
    if (
      raw !== null &&
      chatId !== null &&
      blockId !== null &&
      epicId !== null
    ) {
      const target = interviewDraftKey(epicId, cloudChatIdOf(chatId), blockId);
      if (storage.getItem(target) === null) {
        storage.setItem(target, withoutTask(raw));
      }
    }
    storage.removeItem(key);
  } catch (error) {
    appLogger.warn("[interview-draft] retired draft move failed", {
      error: describeLogError(error),
    });
  }
}

function retiredRowTask(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) return null;
    return typeof value.targetEpicId === "string" &&
      value.targetEpicId.length > 0
      ? value.targetEpicId
      : null;
  } catch {
    return null;
  }
}

function withoutTask(raw: string): string {
  const value: unknown = JSON.parse(raw);
  return isRecord(value)
    ? JSON.stringify(
        Object.fromEntries(
          Object.entries(value).filter(([field]) => field !== "targetEpicId"),
        ),
      )
    : raw;
}
