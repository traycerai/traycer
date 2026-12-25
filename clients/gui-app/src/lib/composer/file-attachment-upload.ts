import {
  sendOnPress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  anyAbortSignal,
  untilAborted,
} from "@traycer-clients/shared/auth/request-abort";
import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  draftMirrorWriteIsCurrent,
  draftMirrorWriteSignal,
} from "@/lib/drafts/draft-mirror-write-lifetime";
import { v4 as uuidv4 } from "uuid";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { subscribeAnyHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { MAX_FILE_ATTACHMENTS_PER_MESSAGE } from "@traycer/protocol/common/file-attachment";
import {
  FILE_ATTACHMENT_MAX_BYTES,
  type DraftsPutBlobRequestV12,
  type DraftsPutBlobResponseV12,
} from "@traycer/protocol/host/drafts/schemas";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

import type { HostRpcRegistry } from "@/lib/host";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { isDraftsCapabilityMissing } from "@/lib/drafts/draft-capability";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  ensureMeasuredImageSizes,
  getImageBytes,
  hasLandingImageBytes,
  sha256Hex,
  startDraftFileWrite,
} from "@/lib/composer/landing-image-store";
import { bytesToBase64Async } from "@/lib/composer/image-base64";
import { formatByteSize } from "@/lib/format-byte-size";
import { appLogger, describeLogError } from "@/lib/logger";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { toast } from "sonner";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";

import {
  FILE_ATTACHMENT_FALLBACK_MEDIA_TYPE,
  type ComposerFileAttachmentAttrs,
  type FileNodeSettlement,
} from "./file-attachments";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

/** The `drafts.putBlob` minor that accepts `kind: "file"`. */
const DRAFTS_PUT_BLOB_FILE_MINOR = 2;

/**
 * A host below `@1.2` strips `kind`, `fileName` and `mediaType` and would
 * store the bytes as an IMAGE blob or refuse them by the image cap. The floor
 * refuses the frame before it is sent instead, against the handshake of the
 * connection that would carry it.
 */
export const PUT_BLOB_FILE_FLOOR = {
  method: "drafts.putBlob",
  version: { major: 1, minor: DRAFTS_PUT_BLOB_FILE_MINOR },
} as const;

export type FileAttachmentUploadClient = HostRequester<HostRpcRegistry>;

/** Whether a computer that can sleep takes a file now, or never will again. */
export interface FileUploadGate {
  readonly read: () => "open" | "shut" | "gone";
  readonly subscribe: (listener: () => void) => () => void;
}

/** A host files go to, and the client that reaches it. */
export interface FileAttachmentUploadTarget {
  readonly hostId: string;
  readonly client: FileAttachmentUploadClient;
  /** An upload waits until it opens, and again when it shuts on the way. */
  readonly gate?: FileUploadGate | undefined;
}

export type FilePutRequest = Extract<DraftsPutBlobRequestV12, { kind: "file" }>;

/** Keep bytes in IndexedDB as blobs, not a base64 copy on each keystroke. */
export interface LocalDraftFile {
  readonly hash: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly file: File;
}

export function uploadDraftFile(input: {
  file: LocalDraftFile;
  target: FileAttachmentUploadTarget;
  put: PutFileBlob;
  press: WritePress;
  current: () => boolean;
}): Promise<void> {
  const { file, target, put, press, current } = input;
  const signal = guardHostDispatch(AbortSignal.any([]), current);
  return runSerially(async () => {
    const outcome = await putFile({
      target,
      put,
      press,
      signal,
      read: () => readFileBytes(file.file),
      identity: file,
    });
    if (outcome !== "stored")
      throw new Error("Couldn't send the attachment. Try again.");
  });
}

export interface PutFileBlobVariables {
  readonly target: FileAttachmentUploadTarget;
  readonly request: FilePutRequest;
  readonly signal: AbortSignal;
}

/**
 * One `drafts.putBlob` of a file, dispatched through the surface's host
 * mutation (`useDraftsPutFileBlob`), which carries the file identity key, the `@1.2`
 * floor and the four-minute budget.
 */
export type PutFileBlob = (
  variables: PutFileBlobVariables,
) => Promise<DraftsPutBlobResponseV12>;

/**
 * Whether `hostId` can store a file. `"unknown"` before its handshake has
 * settled: the dispatch floor is what decides then, so a picked file is not
 * refused on a guess.
 */
function hostFileAttachmentSupport(
  hostId: string,
): "supported" | "outdated" | "unknown" {
  const version = readNegotiatedMethodVersion(hostId, "drafts.putBlob");
  if (version === null) return "unknown";
  if (version === false) return "outdated";
  return version.major === 1 && version.minor >= DRAFTS_PUT_BLOB_FILE_MINOR
    ? "supported"
    : "outdated";
}

/**
 * Where one file node's upload stands in THIS renderer.
 *
 * - `uploading`: queued, on the wire, or waiting for its computer to wake.
 * - `stored`: the host acknowledged the bytes; the node drops its pending
 *   state.
 * - `failed`: refused or lost; the node is removed and a toast said why.
 * - `cancelled`: the person removed the node first, or the draft moved on, or
 *   an upload taken up again (`resumeFileAttachmentUpload`) cannot finish.
 *
 * Kept outside the editor because an upload outlives the composer that started
 * it: a tab switch unmounts the editor, and a large upload over a relay is
 * still running when it comes back. The outcome is written into the draft
 * (`FileNodeSettle`) and applied by the node view to whichever editor shows
 * the node, whichever happens first.
 */
export type FileAttachmentUploadStatus =
  | "uploading"
  | "stored"
  | "failed"
  | "cancelled";

interface UploadEntry {
  readonly status: FileAttachmentUploadStatus;
  readonly controller: AbortController;
  /** The computer a resumed upload is for; `null` for the attach's own. */
  readonly resumedOn: string | null;
}

const uploads = new Map<string, UploadEntry>();
const listeners = new Set<() => void>();

function setUploadEntry(id: string, entry: UploadEntry): void {
  uploads.set(id, entry);
  for (const listener of listeners) listener();
}

function endUpload(
  id: string,
  controller: AbortController,
  status: Exclude<FileAttachmentUploadStatus, "uploading">,
): void {
  setUploadEntry(id, { status, controller, resumedOn: null });
}

/** Whether `controller`'s job still runs the upload of node `id`. */
function ownsUpload(id: string, controller: AbortController): boolean {
  const entry = uploads.get(id);
  return entry?.status === "uploading" && entry.controller === controller;
}

export function readFileAttachmentUploadStatus(
  id: string,
): FileAttachmentUploadStatus | null {
  return uploads.get(id)?.status ?? null;
}

export function subscribeFileAttachmentUploads(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The person removed the node. An upload not yet started is skipped, and one
 * on the wire is abandoned; neither raises a toast.
 */
export function cancelFileAttachmentUpload(id: string): void {
  const entry = uploads.get(id);
  if (entry === undefined || entry.status !== "uploading") return;
  setUploadEntry(id, { ...entry, status: "cancelled" });
  entry.controller.abort();
}

/**
 * ONE file on the wire at a time, across every composer in this renderer. A
 * 64 MiB file is about 85 MiB of base64; two at once on a phone is the
 * memory spike this exists to prevent.
 */
let uploadQueue: Promise<unknown> = Promise.resolve();

function runSerially<T>(job: () => Promise<T>): Promise<T> {
  const run = uploadQueue.then(job);
  uploadQueue = run.catch((error: unknown) => {
    appLogger.warn("[file-attachments] upload job failed", {
      error: describeLogError(error),
    });
  });
  return run;
}

type PutOutcome = "stored" | "host-outdated" | "failed" | "cancelled";

/** Uploads that have not settled, by computer and digest. */
const unsettledUploads = new Map<string, Promise<PutOutcome>>();

function uploadKey(hostId: string, hash: string): string {
  return `${hostId}\u0000${hash}`;
}

function trackUpload(key: string, run: Promise<PutOutcome>): void {
  unsettledUploads.set(key, run);
  const settled = (): void => {
    if (unsettledUploads.get(key) === run) unsettledUploads.delete(key);
  };
  run.then(settled, settled);
}

/** Whether the gate is open: waits while it is shut, `false` once it is gone. */
function gateOpens(
  gate: FileUploadGate,
  signal: AbortSignal,
): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const check = (): void => {
    const now = gate.read();
    if (now !== "shut") resolve(now === "open");
  };
  const unsubscribe = gate.subscribe(check);
  check();
  return untilAborted(promise, signal).finally(unsubscribe);
}

/** Notes every shut of `gate` from now on; the answer ends it. */
function watchForShut(gate: FileUploadGate | undefined): () => boolean {
  if (gate === undefined) return () => false;
  let shut = false;
  const note = (): void => {
    shut ||= gate.read() !== "open";
  };
  const stop = gate.subscribe(note);
  return () => {
    stop();
    note();
    return shut;
  };
}

function displayName(file: File): string {
  return file.name.length > 0 ? file.name : "file";
}

const TOAST_SOURCE = "Composer";

export function showFileTooLargeToast(file: File): void {
  reportableErrorToast(
    `${displayName(file)} is ${formatByteSize(file.size)}`,
    {
      description: `Files can be up to ${formatByteSize(FILE_ATTACHMENT_MAX_BYTES)}.`,
    },
    {
      title: "File exceeded the size limit",
      message: null,
      code: null,
      source: TOAST_SOURCE,
    },
  );
}

const TOO_MANY_FILES_DESCRIPTION = `A message can carry up to ${String(MAX_FILE_ATTACHMENTS_PER_MESSAGE)} files.`;

/** One toast for every file a pick or a paste had to leave out. */
export function showTooManyFilesToast(
  refusedNames: ReadonlyArray<string>,
): void {
  const first = refusedNames.at(0);
  if (first === undefined) return;
  reportableErrorToast(
    refusedNames.length === 1
      ? `Couldn't attach ${first.length > 0 ? first : "file"}.`
      : `Couldn't attach ${String(refusedNames.length)} files.`,
    { description: TOO_MANY_FILES_DESCRIPTION },
    {
      title: "File attachment count exceeded the limit",
      message: null,
      code: null,
      source: TOAST_SOURCE,
    },
  );
}

export function showHostOutdatedForFilesToast(): void {
  reportableErrorToast(
    "Couldn't attach the file.",
    { description: "Update this host to attach files." },
    {
      title: "Host does not accept file attachments",
      message: null,
      code: null,
      source: TOAST_SOURCE,
    },
  );
}

/**
 * What a file gesture gets on a Start page waiting for this machine's host
 * (`HostReadinessController.startPageAwaitingHost`): the waiting state's one
 * line, the hint its disabled controls carry. Nothing failed, so nothing is
 * reported.
 */
export function showHostStartingForFilesToast(): void {
  toast(HOST_PROGRESS_IDLE_HEADING);
}

export function showNoHostForFilesToast(): void {
  reportableErrorToast(
    "Couldn't attach the file.",
    { description: "Connect to a host, then try again." },
    {
      title: "No host to attach files to",
      message: null,
      code: null,
      source: TOAST_SOURCE,
    },
  );
}

function showUploadFailedToast(fileName: string): void {
  reportableErrorToast(
    `Couldn't attach ${fileName}.`,
    { description: "Please try adding it again." },
    {
      title: "Could not upload file attachment",
      message: null,
      code: null,
      source: TOAST_SOURCE,
    },
  );
}

/** The toast's line for what a gesture left out; `null` when it left out nothing. */
function couldNotAttachMessage(names: ReadonlyArray<string>): string | null {
  const first = names.at(0);
  if (first === undefined) return null;
  return names.length === 1
    ? `Couldn't attach ${first}.`
    : `Couldn't attach ${String(names.length)} items.`;
}

/**
 * What a drop or paste left out of a chat whose agent runs on another
 * computer, where a typed path would name nothing: a folder, or an entry with
 * no bytes to send.
 */
export function showRemoteAttachRefusedToast(
  names: ReadonlyArray<string>,
  chatKind: ChatTitleKind,
): void {
  const message = couldNotAttachMessage(names);
  if (message === null) return;
  reportableErrorToast(
    message,
    {
      description: `This ${chatNoun(chatKind)} runs on another computer. Use the attach button.`,
    },
    {
      title: "Could not attach to an agent on another computer",
      message: null,
      code: null,
      source: TOAST_SOURCE,
    },
  );
}

/** The same for an inline message edit on such a chat, which attaches nothing. */
export function showEditAttachRefusedToast(names: ReadonlyArray<string>): void {
  const message = couldNotAttachMessage(names);
  if (message === null) return;
  reportableErrorToast(
    message,
    {
      description:
        "Files can't be added while editing. Send them in a new message.",
    },
    {
      title: "Could not add files while editing",
      message: null,
      code: null,
      source: TOAST_SOURCE,
    },
  );
}

/**
 * Why `file` cannot go to `target` at all, decided before any byte is read.
 * `null` admits it. The per-message count is decided after hashing, by the
 * insertion, because only the hash says whether a file is a new one.
 */
export function refuseFileAttachment(
  file: File,
  target: FileAttachmentUploadTarget | null,
): "too-large" | "no-host" | "host-outdated" | null {
  if (file.size > FILE_ATTACHMENT_MAX_BYTES) return "too-large";
  if (target === null) return "no-host";
  if (hostFileAttachmentSupport(target.hostId) === "outdated") {
    return "host-outdated";
  }
  return null;
}

export async function readFileBytes(file: File): Promise<ImageBytes> {
  return new Uint8Array(await file.arrayBuffer());
}

function fileUploadIsCurrent(signal: AbortSignal, press: WritePress): boolean {
  return (
    !signal.aborted && hostDispatchIsCurrent(signal) && !writePressEnded(press)
  );
}

/** A file as a message names it. */
export interface MessageFile {
  readonly hash: string;
  readonly fileName: string;
  readonly mediaType: string;
}

/**
 * Upload a file that a message needs to the computer that is to run it. One
 * already on its way there is waited for instead of sent twice.
 */
export async function uploadMessageFile(input: {
  readonly file: MessageFile;
  readonly target: FileAttachmentUploadTarget;
  readonly read: () => Promise<ImageBytes>;
  readonly put: PutFileBlob;
  readonly press: WritePress;
  readonly signal: AbortSignal;
}): Promise<PutOutcome> {
  const { file, target, read, put, press, signal } = input;
  const key = uploadKey(target.hostId, file.hash);
  const running = unsettledUploads.get(key);
  if (
    running !== undefined &&
    (await untilAborted(running, signal)) === "stored"
  )
    return "stored";
  const run = runSerially(() =>
    putFile({ put, target, read, identity: file, signal, press }),
  );
  trackUpload(key, run);
  return run;
}

async function putFile(input: {
  readonly put: PutFileBlob;
  readonly target: FileAttachmentUploadTarget;
  readonly read: () => Promise<ImageBytes>;
  readonly identity: MessageFile;
  readonly signal: AbortSignal;
  readonly press: WritePress;
}): Promise<PutOutcome> {
  const { put, target, read, identity, signal, press } = input;
  try {
    if (!fileUploadIsCurrent(signal, press)) return "cancelled";
    const bytes = await untilAborted(read(), signal);
    if (!fileUploadIsCurrent(signal, press)) return "cancelled";
    // Re-read, so a file whose bytes changed on disk since the pick is not
    // sent under the old digest; the host would refuse it anyway.
    const hash = await untilAborted(sha256Hex(bytes), signal);
    if (!fileUploadIsCurrent(signal, press)) return "cancelled";
    if (hash !== identity.hash) return "failed";
    const bytesBase64 = await untilAborted(bytesToBase64Async(bytes), signal);
    if (!fileUploadIsCurrent(signal, press)) return "cancelled";
    const response = await untilAborted(
      sendOnPress(press, "drafts.putBlob", null, () =>
        put({
          target,
          request: {
            kind: "file",
            sha256: identity.hash,
            bytesBase64,
            fileName: identity.fileName,
            mediaType: identity.mediaType,
          },
          signal,
        }),
      ),
      signal,
    );
    if (!fileUploadIsCurrent(signal, press)) return "cancelled";
    return response.ok ? "stored" : "failed";
  } catch (error: unknown) {
    if (!fileUploadIsCurrent(signal, press)) return "cancelled";
    if (
      error instanceof HostMethodVersionUnsatisfiedError ||
      isDraftsCapabilityMissing(error) ||
      (error instanceof HostRpcError && isUnservedMethodCode(error.code))
    ) {
      return "host-outdated";
    }
    appLogger.warn("[file-attachments] putBlob failed", {
      error: describeLogError(error),
    });
    return "failed";
  }
}

/**
 * What an upload's outcome does to its node, wherever the node now lives: the
 * live editor if the composer is mounted, else the persisted draft, so a
 * restart cannot leave a finished upload looking unconfirmed. Supplied by the
 * surface, which alone knows its draft store.
 */
export type FileNodeSettle = (
  nodeId: string,
  settlement: FileNodeSettlement,
) => void;

/**
 * Puts a hashed file's node into the draft, or says why not:
 *
 * - `"over-cap"`: a NEW `(hash, fileName)` and the draft already carries the
 *   most files a message may. A file already in the draft adds no line to the
 *   agent's list, so it is never over the cap.
 * - `"dropped"`: the draft this pick was made in is gone - the editor was
 *   recreated, or a send or replacement moved it on - so the file is not put
 *   into whatever draft holds the editor now.
 */
export type FileInsertion = (
  attrs: ComposerFileAttachmentAttrs,
) => "inserted" | "over-cap" | "dropped";

/** Finishes a pending node's upload that nothing in this renderer is running. */
export type ResumeFileUpload = (attrs: ComposerFileAttachmentAttrs) => void;

interface FileUpload {
  readonly attrs: ComposerFileAttachmentAttrs;
  readonly controller: AbortController;
  readonly read: () => Promise<ImageBytes>;
  readonly target: FileAttachmentUploadTarget;
  readonly put: PutFileBlob;
  readonly settle: FileNodeSettle;
  readonly press: WritePress;
  readonly lifetime: AbortSignal;
  readonly uploadAdmission: Promise<boolean> | undefined;
  /** What becomes of the node when its computer did not take the file. */
  readonly onRefused: (outcome: "host-outdated" | "failed" | "gone") => void;
}

/** Queue the upload of a node whose registry entry `controller` holds. */
function queueFileUpload(input: FileUpload): void {
  const { attrs, controller, lifetime, press } = input;
  const { gate } = input.target;
  const signal = guardHostDispatch(
    anyAbortSignal([controller.signal, lifetime]),
    () => draftMirrorWriteIsCurrent(lifetime),
  );
  const upload = async (): Promise<PutOutcome> => {
    if (!ownsUpload(attrs.id, controller)) return "cancelled";
    if (gate !== undefined && gate.read() !== "open") {
      start();
      return "cancelled";
    }
    const stopWatching = watchForShut(gate);
    const outcome = await putFile({
      put: input.put,
      target: input.target,
      read: input.read,
      identity: attrs,
      signal,
      press,
    });
    const shut = stopWatching();
    if (!ownsUpload(attrs.id, controller)) return outcome;
    if (outcome === "cancelled" || !fileUploadIsCurrent(signal, press)) {
      endUpload(attrs.id, controller, "cancelled");
      return "cancelled";
    }
    if (outcome === "stored") {
      endUpload(attrs.id, controller, "stored");
      input.settle(attrs.id, { kind: "stored" });
      return outcome;
    }
    if (outcome === "failed" && shut) start();
    else input.onRefused(outcome);
    return outcome;
  };
  const cancel = (): void => {
    if (ownsUpload(attrs.id, controller)) cancelFileAttachmentUpload(attrs.id);
  };
  const queue = (): void =>
    trackUpload(
      uploadKey(input.target.hostId, attrs.hash),
      runSerially(upload),
    );
  // A wait leaves the serial queue free for other composers.
  const start = (): void => {
    if (gate === undefined) {
      queue();
      return;
    }
    void gateOpens(gate, signal).then((opened) => {
      if (opened) queue();
      else if (ownsUpload(attrs.id, controller)) input.onRefused("gone");
    }, cancel);
  };
  if (input.uploadAdmission === undefined) {
    start();
  } else {
    void untilAborted(input.uploadAdmission, signal).then((admitted) => {
      if (admitted) start();
      else cancel();
    }, cancel);
  }
}

const RESUME_RETRY_FIRST_MS = 30_000;
const RESUME_RETRY_LONGEST_MS = 300_000;

/**
 * Resolves when a failed upload is worth another try: the computer can be
 * reached again, or it was reachable all along and `delayMs` has passed.
 */
function worthAnotherTry(
  client: FileAttachmentUploadClient,
  delayMs: number,
  signal: AbortSignal,
): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const reachable = (): boolean =>
    client.getActiveHost()?.transportDialability === "dialable";
  let due = !reachable();
  const check = (): void => {
    if (!reachable()) due = true;
    else if (due) resolve();
  };
  const unsubscribe = subscribeAnyHostRowChanged(check);
  const timer = setTimeout(() => {
    due = true;
    check();
  }, delayMs);
  return untilAborted(promise, signal).finally(() => {
    unsubscribe();
    clearTimeout(timer);
  });
}

/**
 * Upload a pending node's file from this device's own copy: a restart ended the
 * upload that was running, or the person brought a removed node back. Does
 * nothing where the file is not on this device. A failure leaves the node
 * pending and is tried again until the computer has the file.
 */
export async function resumeFileAttachmentUpload(input: {
  readonly attrs: ComposerFileAttachmentAttrs;
  readonly target: FileAttachmentUploadTarget;
  readonly put: PutFileBlob;
  readonly settle: FileNodeSettle;
  readonly press: WritePress;
  readonly uploadAdmission: Promise<boolean> | undefined;
}): Promise<void> {
  const { attrs, press, target } = input;
  const running = uploads.get(attrs.id);
  if (running !== undefined && running.status !== "cancelled") {
    // The draft moved to another computer while its last one was being retried.
    const moved =
      running.status === "uploading" &&
      running.resumedOn !== null &&
      running.resumedOn !== target.hostId;
    if (!moved) return;
    running.controller.abort();
  }
  const lifetime = draftMirrorWriteSignal();
  // Registered before the wait below, so a removal meanwhile cancels it.
  const controller = new AbortController();
  setUploadEntry(attrs.id, {
    status: "uploading",
    controller,
    resumedOn: target.hostId,
  });
  await ensureMeasuredImageSizes();
  if (!ownsUpload(attrs.id, controller)) return;
  const cancelled = (): void => endUpload(attrs.id, controller, "cancelled");
  if (
    !hasLandingImageBytes(attrs.hash) ||
    !fileUploadIsCurrent(lifetime, press)
  ) {
    cancelled();
    return;
  }
  let delayMs = RESUME_RETRY_FIRST_MS;
  const queue = (): void =>
    queueFileUpload({
      ...input,
      controller,
      lifetime,
      read: async () => {
        const bytes = await getImageBytes(attrs.hash);
        if (bytes === undefined)
          throw new Error("The file is no longer on this device");
        return bytes;
      },
      onRefused: (outcome) => {
        if (outcome === "gone" || !hasLandingImageBytes(attrs.hash)) {
          cancelled();
          return;
        }
        const wait = worthAnotherTry(
          target.client,
          delayMs,
          anyAbortSignal([controller.signal, lifetime]),
        );
        delayMs = Math.min(delayMs * 2, RESUME_RETRY_LONGEST_MS);
        void wait.then(queue, () => {
          if (ownsUpload(attrs.id, controller)) cancelled();
        });
      },
    });
  queue();
}

/** Keeps an attached file on this device. The attach goes on without it. */
function keepFile(hash: string, bytes: ImageBytes): void {
  const kept = startDraftFileWrite();
  void kept
    .put(hash, bytes)
    .catch((error: unknown) => {
      appLogger.warn("[file-attachments] keeping the file failed", {
        error: describeLogError(error),
      });
    })
    .finally(() => kept.end());
}

/**
 * Attach one already-admitted file: hash it, insert its pending node, queue the
 * upload, and keep the file on this device beside it. Resolves with the insertion's answer once
 * the node is in the draft (or is not going to be); the upload's outcome
 * reaches the draft through `settle` and the status registry above.
 */
export async function attachFileAttachment(input: {
  readonly saveLocal?: ((file: LocalDraftFile) => Promise<void>) | undefined;
  readonly file: File;
  readonly target: FileAttachmentUploadTarget;
  readonly put: PutFileBlob;
  readonly insert: FileInsertion;
  readonly settle: FileNodeSettle;
  readonly press: WritePress;
  readonly writeSignal?: AbortSignal;
  readonly uploadAdmission?: Promise<boolean> | undefined;
}): Promise<"inserted" | "over-cap" | "dropped"> {
  const { file, target, put, insert, settle } = input;
  // `crypto.subtle` digests off the JS thread; the buffer is dropped once this
  // device keeps the file and re-read for the upload, so a queued file does not
  // hold its bytes while it waits its turn.
  const lifetime = input.writeSignal ?? draftMirrorWriteSignal();
  if (!draftMirrorWriteIsCurrent(lifetime) || writePressEnded(input.press))
    return "dropped";
  let hash: string;
  let bytes: ArrayBuffer;
  try {
    bytes = await untilAborted(file.arrayBuffer(), lifetime);
    if (!draftMirrorWriteIsCurrent(lifetime) || writePressEnded(input.press))
      return "dropped";
    hash = await untilAborted(sha256Hex(new Uint8Array(bytes)), lifetime);
  } catch (error: unknown) {
    if (!draftMirrorWriteIsCurrent(lifetime) || writePressEnded(input.press))
      return "dropped";
    throw error;
  }
  if (!draftMirrorWriteIsCurrent(lifetime) || writePressEnded(input.press))
    return "dropped";
  const attrs: ComposerFileAttachmentAttrs = {
    id: uuidv4(),
    hash,
    fileName: displayName(file),
    mediaType:
      file.type.length > 0 ? file.type : FILE_ATTACHMENT_FALLBACK_MEDIA_TYPE,
    size: file.size,
    uploadState: "pending",
  };
  if (input.saveLocal) {
    await input.saveLocal({
      hash,
      fileName: attrs.fileName,
      mediaType: attrs.mediaType,
      file: new File([bytes], attrs.fileName, { type: attrs.mediaType }),
    });
    if (!fileUploadIsCurrent(lifetime, input.press)) return "dropped";
    return insert({ ...attrs, uploadState: null });
  }
  const controller = new AbortController();
  setUploadEntry(attrs.id, {
    status: "uploading",
    controller,
    resumedOn: null,
  });
  const placed = insert(attrs);
  if (placed !== "inserted") {
    endUpload(attrs.id, controller, "cancelled");
    return placed;
  }
  keepFile(hash, new Uint8Array(bytes));
  queueFileUpload({
    attrs,
    controller,
    read: () => readFileBytes(file),
    target,
    put,
    settle,
    press: input.press,
    lifetime,
    uploadAdmission: input.uploadAdmission,
    onRefused: (outcome) => {
      // Taken off the draft: a node left pending would hold Send.
      endUpload(attrs.id, controller, "failed");
      settle(attrs.id, { kind: "remove" });
      if (outcome === "host-outdated") showHostOutdatedForFilesToast();
      else showUploadFailedToast(attrs.fileName);
    },
  });
  return "inserted";
}
