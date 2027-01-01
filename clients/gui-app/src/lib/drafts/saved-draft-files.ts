import type { DraftWrite } from "@traycer/protocol/host";
import { MAX_FILE_ATTACHMENTS_PER_MESSAGE } from "@traycer/protocol/common/file-attachment";
import { POOL_FILE_MAX_BYTES } from "@traycer/protocol/host/drafts/schemas";
import { anyAbortSignal } from "@traycer-clients/shared/auth/request-abort";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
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
  type LackingFiles,
  type MessageFilesTarget,
} from "@/lib/composer/message-files";
import {
  ensureMeasuredImageSizes,
  getImageBytes,
  hasLandingImageBytes,
  measuredLandingImageSize,
} from "@/lib/composer/landing-image-store";
import { readHostOwner } from "@/lib/host/host-owner";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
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

/** Claims the files this device can send to `hostId` that nobody has seen to there. */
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
      !holdsFileFor(hostId, file.hash)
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

/**
 * Whether a saved draft's files go where the draft was saved: to a computer
 * that a person owns, and to Traycer cloud where it can also give them back.
 */
function takesDraftFiles(hostId: string): boolean {
  if (hostId === POOL_HOST_ID) {
    const reads = readNegotiatedMethodVersion(hostId, "drafts.readFile");
    return reads !== null && reads !== false;
  }
  return (
    readHostOwner(hostId)?.kind === "user" &&
    hostFileAttachmentSupport(hostId) !== "outdated"
  );
}

/** Whether this device holds a file that `hostId` can be sent. */
function holdsFileFor(hostId: string, hash: string): boolean {
  return (
    hasLandingImageBytes(hash) &&
    (hostId !== POOL_HOST_ID ||
      (measuredLandingImageSize(hash) ?? 0) <= POOL_FILE_MAX_BYTES)
  );
}

/** Traycer cloud is not asked: a file it already has can be sent there again. */
function lackingAt(
  target: MessageFilesTarget,
  files: readonly MessageFile[],
  signal: AbortSignal,
): Promise<LackingFiles | null> {
  return target.hostId === POOL_HOST_ID
    ? Promise.resolve(null)
    : findLackingFiles(target, files, signal);
}

/** No press is behind a save. Its own signal ends it with the sign-in. */
function savePress(): WritePress {
  return {
    signIn: null,
    notice: { shows: () => false, hold: () => undefined },
    legs: new PressLegs(),
  };
}

/**
 * After `draft` was saved on a computer that a person owns: sends that computer
 * the draft's files that it lacks and this device holds. A file can be missing
 * there because the owner was not known when it was attached, a team's computer
 * was picked then, or the draft moved. A team's computer gets a file with the
 * message alone: its drafts are saved in Traycer cloud, and so are their files
 * up to {@link POOL_FILE_MAX_BYTES}, for the person's other devices.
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
    const lacking = await lackingAt(
      { ...target, epicId: null, chatId: null, hostOwner: null },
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
  if (
    target.hostId === POOL_HOST_ID &&
    measuredLandingImageSize(file.hash) === null
  ) {
    const bytes = await getImageBytes(file.hash);
    if (
      signal.aborted ||
      bytes === undefined ||
      bytes.byteLength > POOL_FILE_MAX_BYTES
    )
      return;
  }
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
    givesWay: target.hostId === POOL_HOST_ID,
  });
}
