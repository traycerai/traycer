import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { queueEditDraftFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  landingDraftKey,
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import type { NewConversationModalDraftPatch } from "@/stores/epics/new-conversation-modal-store";
import type { LandingDraftTab } from "@/stores/home/landing-draft-store";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";

/**
 * The website's backup in the cloud of a start-page draft, or of the text in a
 * task's "new agent" box, made while no computer takes the draft. It has an id
 * of its own, so a computer that adopts the draft never meets it. This table
 * says which draft has which copy.
 *
 * A copy is deleted for three reasons only, each written down here first
 * (`finishCloudDraftCopy`): the draft was sent in this browser and arrived, it
 * was discarded in this browser, or a computer acknowledged exactly its text. A
 * draft or a copy that is missing somewhere is never a reason.
 */
const copySchema = z.object({
  copyId: z.uuid(),
  /**
   * The draft it is a copy of. Once that draft is sent to a sandbox, the id of
   * the send, until the message arrives or comes back as a draft.
   */
  draftId: z.string().min(1),
  /**
   * The task whose "new agent" box it is for, `null` for the start page. While
   * that box holds another draft, the copy waits in the cloud for its turn.
   */
  taskId: z.string().min(1).nullable().default(null),
  /**
   * The copy another browser made that this draft was read back from, and the
   * time stamp of its head then. The cloud keeps the later of two saves and
   * asks nobody, so only the browser that made a copy saves text to it: the
   * first change here is saved under `copyId`, and `from` is let go after that.
   */
  from: z.object({ copyId: z.uuid(), savedAt: z.number() }).nullable(),
  /**
   * `cloudCopyVersion` of what the cloud holds for the draft, in this copy or
   * in `from`; `null` before the first save.
   */
  savedVersion: z.string().nullable(),
  /** The time stamp of the cloud's head. */
  savedAt: z.number().nullable(),
  /**
   * The time stamps of saves since then that have no answer yet. The page can
   * close before one comes, and the cloud's head is still this browser's own.
   */
  sentAt: z.array(z.number()),
});
export type CloudDraftCopy = z.infer<typeof copySchema>;

const copiesName = (userId: string): string =>
  `${landingDraftKey(userId)}:cloud-copies`;
// Its own row, so that no save that is still under way can write over it.
const finishedName = (userId: string): string =>
  `${copiesName(userId)}:finished`;

const listeners = new Set<() => void>();

export function subscribeCloudDraftCopies(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function changed(): void {
  for (const listener of listeners) listener();
}

export function readCloudDraftCopy(
  userId: string,
  copyId: string,
): CloudDraftCopy | null {
  const text = window.localStorage.getItem(
    recordMapStorageKey(copiesName(userId), copyId),
  );
  if (text === null) return null;
  try {
    return copySchema.parse(JSON.parse(text));
  } catch (error) {
    appLogger.warn("[cloud-draft-copies] an entry could not be read", {
      error: describeLogError(error),
    });
    return null;
  }
}

export function readCloudDraftCopies(
  userId: string,
): readonly CloudDraftCopy[] {
  const prefix = recordMapStoragePrefix(copiesName(userId));
  const copies: CloudDraftCopy[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key?.startsWith(prefix) !== true) continue;
    const copy = readCloudDraftCopy(
      userId,
      decodeURIComponent(key.slice(prefix.length)),
    );
    if (copy !== null) copies.push(copy);
  }
  return copies;
}

/** The entry whose draft holds the text of the cloud's copy `copyId`. */
export function findCloudDraftCopy(
  userId: string,
  copyId: string,
): CloudDraftCopy | null {
  return (
    readCloudDraftCopy(userId, copyId) ??
    readCloudDraftCopies(userId).find((copy) => copy.from?.copyId === copyId) ??
    null
  );
}

/** False when the entry did not stay: then nothing may be uploaded for it. */
export function writeCloudDraftCopy(
  userId: string,
  copy: CloudDraftCopy,
): boolean {
  const key = recordMapStorageKey(copiesName(userId), copy.copyId);
  const text = JSON.stringify(copy);
  try {
    window.localStorage.setItem(key, text);
  } catch (error) {
    appLogger.warn("[cloud-draft-copies] an entry was not saved", {
      error: describeLogError(error),
    });
    return false;
  }
  changed();
  return window.localStorage.getItem(key) === text;
}

export function removeCloudDraftCopy(userId: string, copyId: string): void {
  window.localStorage.removeItem(
    recordMapStorageKey(copiesName(userId), copyId),
  );
  window.localStorage.removeItem(
    recordMapStorageKey(finishedName(userId), copyId),
  );
  changed();
}

export function cloudDraftCopyIsFinished(
  userId: string,
  copyId: string,
): boolean {
  return (
    window.localStorage.getItem(
      recordMapStorageKey(finishedName(userId), copyId),
    ) !== null
  );
}

export function finishCloudDraftCopy(
  userId: string,
  copyId: string,
  reason: "finished" | "acknowledged",
): void {
  try {
    window.localStorage.setItem(
      recordMapStorageKey(finishedName(userId), copyId),
      reason === "finished" ? "true" : "acknowledged",
    );
  } catch (error) {
    // The copy stays in the cloud, which loses nothing.
    appLogger.warn("[cloud-draft-copies] a finished draft was not noted", {
      error: describeLogError(error),
    });
  }
  changed();
}

export function reopenCloudDraftCopy(userId: string, copyId: string): boolean {
  const key = recordMapStorageKey(finishedName(userId), copyId);
  if (window.localStorage.getItem(key) !== "acknowledged") return false;
  window.localStorage.removeItem(key);
  return true;
}

/** `draftId` was discarded in this browser, or its message has arrived. */
export function finishCloudDraftCopiesOf(
  userId: string,
  draftId: string,
): void {
  for (const copy of readCloudDraftCopies(userId)) {
    if (copy.draftId === draftId)
      finishCloudDraftCopy(userId, copy.copyId, "finished");
  }
}

/** The text of draft `from` goes on as `to`: another draft, or a send. */
export function moveCloudDraftCopies(
  userId: string,
  from: string,
  to: Pick<CloudDraftCopy, "draftId" | "taskId">,
): void {
  for (const copy of readCloudDraftCopies(userId)) {
    if (copy.draftId === from && !cloudDraftCopyIsFinished(userId, copy.copyId))
      writeCloudDraftCopy(userId, {
        ...copy,
        ...to,
        // The cloud's head names the box the text is for.
        savedVersion: copy.taskId === to.taskId ? copy.savedVersion : null,
      });
  }
}

/** Held to make an entry. No network call inside. */
export function withCloudDraftCopyTable<T>(
  userId: string,
  run: () => T | Promise<T>,
): Promise<T> {
  return navigator.locks.request(`traycer-cloud-draft-copies:${userId}`, () =>
    run(),
  );
}

/** Held for a copy's save or delete, so that no save lands after the delete. */
export function withCloudDraftCopy<T>(
  copyId: string,
  run: () => Promise<T>,
): Promise<T> {
  return navigator.locks.request(`traycer-cloud-draft-copy:${copyId}`, run);
}

export function newCloudDraftCopy(
  draft: Pick<CloudDraftCopy, "draftId" | "taskId">,
): CloudDraftCopy {
  return {
    copyId: uuidv4(),
    draftId: draft.draftId,
    taskId: draft.taskId,
    from: null,
    savedVersion: null,
    savedAt: null,
    sentAt: [],
  };
}

/** Gives the draft of `copy` a new copy id, and leaves the old one alone. */
export function replaceCloudDraftCopy(
  userId: string,
  copy: CloudDraftCopy,
): void {
  if (writeCloudDraftCopy(userId, newCloudDraftCopy(copy)))
    removeCloudDraftCopy(userId, copy.copyId);
}

/**
 * Something else was written over `draft`, which only another tab had shown.
 * When the cloud holds that text, it stays there as a draft of its own.
 */
export function leaveOverwrittenCloudText(
  userId: string,
  draft: LandingDraftTab,
): void {
  const version = cloudCopyVersion(draft);
  for (const copy of readCloudDraftCopies(userId)) {
    if (copy.draftId === draft.id && copy.savedVersion === version)
      replaceCloudDraftCopy(userId, copy);
  }
}

/**
 * What a save is for: the text and the agent settings. A caret move changes the
 * draft's time stamp, and must not make an old text look newer than another
 * device's.
 */
export function cloudCopyVersion(draft: {
  readonly content: JsonContent;
  readonly settings: ChatRunSettings | null;
}): string {
  return queueEditDraftFingerprint(
    JSON.stringify([draft.content, draft.settings]),
  );
}

/**
 * Whether `draft` still is what another browser backed up, text and settings.
 * That browser saves it to a computer itself: saved from here as well, it would
 * be there twice.
 */
export function isUntouchedCloudText(
  userId: string,
  draft: {
    readonly id: string;
    readonly content: JsonContent;
    readonly settings: ChatRunSettings | null;
  },
): boolean {
  const copy = readCloudDraftCopies(userId).find(
    (entry) =>
      entry.draftId === draft.id &&
      entry.from !== null &&
      entry.savedAt === null,
  );
  return copy !== undefined && copy.savedVersion === cloudCopyVersion(draft);
}

/** A computer has acknowledged exactly the text this browser holds. */
function computerHoldsDraft(draft: LandingDraftTab): boolean {
  return (
    draft.adoption.state === "adopted" &&
    draft.ownerHostId !== null &&
    draft.hostRevision > 0 &&
    draft.generation === draft.syncedGeneration
  );
}

/**
 * Whether `draft` may have a copy. A draft that is bound to one computer or to
 * a sandbox's setup stays in this browser. One a computer adopted has a copy
 * while that computer has not acknowledged the text.
 */
export function draftTakesCloudCopy(
  draft: LandingDraftTab,
  hasCopy: boolean,
): boolean {
  return (
    (draft.adoption.state === "unadopted" ||
      draft.generation !== draft.syncedGeneration ||
      (hasCopy && !computerHoldsDraft(draft))) &&
    draft.namedHostId === null &&
    draft.sandboxSetupFixFile === undefined &&
    draft.sandboxSetupOrigin === undefined &&
    draft.sandboxSetupStage === undefined &&
    (hasCopy || !isEmptyLandingDraftContent(draft.content))
  );
}

/** A saved draft of either box, as far as its copy is concerned. */
export interface CopiedDraft {
  readonly id: string;
  /** As in {@link CloudDraftCopy}. */
  readonly taskId: string | null;
  /** The computer that has the draft, `null` while none does. */
  readonly ownerHostId: string | null;
  readonly supersedes: string | null;
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
  readonly settings: ChatRunSettings | null;
  readonly closed: boolean;
  readonly lastTouchedAt: number;
  /** A computer has acknowledged exactly this text. */
  readonly held: boolean;
  /** A message that waits for its sandbox: no computer takes it as a draft. */
  readonly queued: boolean;
  readonly takesCopy: (hasCopy: boolean) => boolean;
}

export function copiedLandingDraft(draft: LandingDraftTab): CopiedDraft {
  return {
    ...draft,
    taskId: null,
    ownerHostId:
      draft.adoption.state === "adopted"
        ? draft.adoption.hostId
        : draft.ownerHostId,
    held: computerHoldsDraft(draft),
    queued: false,
    takesCopy: (hasCopy) => draftTakesCloudCopy(draft, hasCopy),
  };
}

/** The text of a "new agent" box that has some. */
export interface SavedNewChatDraft {
  readonly epicId: string;
  readonly draftId: string;
  readonly content: JsonContent;
  readonly patch: NewConversationModalDraftPatch;
}

export function copiedNewChatDraft(saved: SavedNewChatDraft): CopiedDraft {
  const { epicId, draftId, content, patch } = saved;
  const unsent = patch.generation !== patch.syncedGeneration;
  // The cloud serves such a task but keeps no text of its box.
  const owned =
    patch.ownerHostId !== null && patch.ownerHostId !== POOL_HOST_ID;
  const held = owned && patch.hostRevision > 0 && !unsent;
  return {
    ...patch,
    id: draftId,
    taskId: epicId,
    content,
    supersedes: null,
    closed: false,
    held,
    queued: false,
    takesCopy: (hasCopy) =>
      (!owned || unsent || (hasCopy && !held)) &&
      (hasCopy || !isEmptyLandingDraftContent(content)),
  };
}

/** A message that waits for its sandbox, as the person wrote it. */
export function copiedQueuedMessage(
  send: PendingSandboxSend,
  taskId: string | null,
): CopiedDraft {
  const content = send.restoreContent ?? send.content;
  return {
    id: send.id,
    taskId,
    ownerHostId: null,
    supersedes: null,
    content,
    selection: null,
    settings: send.settings,
    closed: true,
    lastTouchedAt: send.createdAt,
    held: false,
    queued: true,
    takesCopy: (hasCopy) => hasCopy && !isEmptyLandingDraftContent(content),
  };
}
