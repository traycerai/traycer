import type { DraftWrite } from "@traycer/protocol/host";
import { MAX_FILE_ATTACHMENTS_PER_MESSAGE } from "@traycer/protocol/common/file-attachment";
import { anyAbortSignal } from "@traycer-clients/shared/auth/request-abort";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { filePutIdempotencyKey } from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import {
  confirmFileOnHost,
  fileSeenTo,
  hostFileAttachmentSupport,
  PUT_BLOB_FILE_FLOOR,
  uploadMessageFile,
  type FileAttachmentUploadTarget,
  type MessageFile,
  type PutFileBlob,
} from "@/lib/composer/file-attachment-upload";
import {
  findLackingFiles,
  isLacking,
  messageFiles,
} from "@/lib/composer/message-files";
import {
  ensureMeasuredImageSizes,
  getImageBytes,
  hasLandingImageBytes,
} from "@/lib/composer/landing-image-store";
import { readHostOwner } from "@/lib/host/host-owner";
import { appLogger, describeLogError } from "@/lib/logger";
import { blobEpochOf, currentDraftBlobOwnerId } from "./draft-blob-transport";
import { DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS } from "./draft-blob-transport-budget";
import {
  draftMirrorWriteIsCurrent,
  draftMirrorWriteSignal,
} from "./draft-mirror-write-lifetime";

/** Files a save is already seeing to, by computer and digest. */
const underway = new Set<string>();

function claimOf(hostId: string, hash: string): string {
  return `${hostId}\u0000${hash}`;
}

/** Claims the files this device holds that nobody has seen to on `hostId`. */
function claimOwedFiles(
  owner: string,
  hostId: string,
  files: readonly MessageFile[],
): readonly MessageFile[] {
  const owed: MessageFile[] = [];
  for (const file of files) {
    if (owed.length === MAX_FILE_ATTACHMENTS_PER_MESSAGE) break;
    const claim = claimOf(hostId, file.hash);
    if (
      underway.has(claim) ||
      fileSeenTo(owner, hostId, file.hash) ||
      !hasLandingImageBytes(file.hash)
    )
      continue;
    underway.add(claim);
    owed.push(file);
  }
  return owed;
}

const putSavedFile: PutFileBlob = ({ target, request, signal }) =>
  target.client.requestWithOptions("drafts.putBlob", request, {
    idempotencyKey: filePutIdempotencyKey(request),
    responseTimeoutMs: DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS,
    requiredHostMethodVersion: PUT_BLOB_FILE_FLOOR,
    signal,
    dispatchSignal: signal,
  });

/** No press is behind a save. Its own signal ends it with the sign-in. */
function savePress(): WritePress {
  return {
    signIn: null,
    notice: { shows: () => false, hold: () => undefined },
    legs: new PressLegs(),
  };
}

/** Whether a saved draft's files go where the draft was saved: to a computer that a person owns. */
function takesDraftFiles(hostId: string): boolean {
  return (
    readHostOwner(hostId)?.kind === "user" &&
    hostFileAttachmentSupport(hostId) !== "outdated"
  );
}

/**
 * After `draft` was saved on a computer that a person owns: sends that computer
 * the draft's files that it lacks and this device holds. A file can be missing
 * there because the owner was not known when it was attached, a team's computer
 * was picked then, or the draft moved. A team's computer gets a file with the
 * message alone.
 *
 * Runs beside the saves, which never wait for it, and never throws. What fails
 * is tried again after the next save.
 */
export async function supplySavedDraftFiles(
  draft: DraftWrite,
  target: FileAttachmentUploadTarget,
): Promise<void> {
  const owner = currentDraftBlobOwnerId();
  if (
    draft.kind === "interview" ||
    owner === null ||
    !takesDraftFiles(target.hostId)
  )
    return;
  const named = messageFiles(draft.portable.content);
  if (named.length === 0) return;
  const lifetime = draftMirrorWriteSignal();
  const signal = guardHostDispatch(
    // A signal of its own: a guard on the shared one would end every save.
    anyAbortSignal([lifetime]),
    () =>
      draftMirrorWriteIsCurrent(lifetime) &&
      currentDraftBlobOwnerId() === owner,
  );
  let owed: readonly MessageFile[] = [];
  try {
    await ensureMeasuredImageSizes();
    owed = claimOwedFiles(owner, target.hostId, named);
    if (owed.length === 0) return;
    const epoch = blobEpochOf(target.hostId);
    // Without the task and the chat: a copy of theirs is no copy of the draft's,
    // which is what the person's cloud drafts and other drafts are served from.
    const lacking = await findLackingFiles(
      { ...target, epicId: null, chatId: null },
      owed,
      signal,
    );
    for (const file of owed) {
      if (isLacking(lacking, file.hash)) await sendFile(file, target, signal);
      else confirmFileOnHost(owner, target.hostId, file.hash, epoch);
    }
  } catch (error: unknown) {
    if (!draftMirrorWriteIsCurrent(lifetime)) return;
    appLogger.warn("[draft-files] sending a saved draft's files failed", {
      error: describeLogError(error),
    });
  } finally {
    for (const { hash } of owed) underway.delete(claimOf(target.hostId, hash));
  }
}

async function sendFile(
  file: MessageFile,
  target: FileAttachmentUploadTarget,
  signal: AbortSignal,
): Promise<void> {
  await uploadMessageFile({
    file,
    target,
    read: async () => {
      const bytes = await getImageBytes(file.hash);
      if (bytes === undefined)
        throw new Error("The file is no longer on this device");
      return bytes;
    },
    put: putSavedFile,
    press: savePress(),
    signal,
  });
}
