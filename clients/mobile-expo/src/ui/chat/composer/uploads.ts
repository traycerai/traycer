import type { FileAttachmentAttrs } from "@traycer/protocol/common/file-attachment";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  DRAFT_BLOB_MAX_BYTES,
  type DraftsPutBlobRequestV12,
} from "@traycer/protocol/host/drafts/schemas";
import {
  hashOnlyImageHashes,
  inlineHashOnlyImageBytes,
} from "@/lib/composer/image-atoms";
import { isPendingFileAttachmentAttrs } from "@/lib/composer/file-attachments";
import { File } from "expo-file-system";
import type { ComputerClient } from "../../../client";
import { chatPictureFile } from "../images";
import type { PictureHome } from "./draft-port";
import { settleAttachment } from "./field";
import { keepLocalBytes, localFile } from "./local-files";

type Remote = NonNullable<ComputerClient["remote"]>;

export const FILE_PUT_FLOOR = {
  method: "drafts.putBlob",
  version: { major: 1, minor: 2 },
} as const;

const PUT_BUDGET_MS = 240_000;
const KEY_MAX_LENGTH = 512;
const RETRY_FIRST_MS = 30_000;
const RETRY_LONGEST_MS = 300_000;

/** The files being uploaded, by attachment id. */
const running = new Map<
  string,
  { readonly controller: AbortController; readonly hostId: string }
>();
/**
 * What each computer confirmed it holds: a picture as `hostId/hash`, a file as
 * `hostId/attachment id`.
 */
const confirmed = new Set<string>();

/** Starts the one upload of an attachment, in place of any other of it. */
function begin(id: string, remote: Remote) {
  running.get(id)?.controller.abort();
  const controller = new AbortController();
  running.set(id, { controller, hostId: remote.hostId });
  const end = () => {
    if (running.get(id)?.controller === controller) running.delete(id);
  };
  return { signal: controller.signal, end };
}

let tail: Promise<unknown> = Promise.resolve();
/** One body at a time: each is held in memory whole, as base64. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const next = tail.then(run, run);
  tail = next.catch(() => undefined);
  return next;
}

async function put(
  remote: Remote,
  request: DraftsPutBlobRequestV12,
  signal: AbortSignal,
) {
  const file = request.kind === "file";
  const key = file
    ? JSON.stringify([
        "file",
        request.sha256,
        request.mediaType,
        request.fileName,
      ])
    : request.sha256;
  const result = await remote.session.sendUnary(
    "drafts.putBlob",
    request,
    key.length <= KEY_MAX_LENGTH ? key : null,
    AbortSignal.any([remote.signal, signal]),
    null,
    PUT_BUDGET_MS,
    false,
    file ? FILE_PUT_FLOOR : null,
  );
  if (!result.ok) throw new Error("The computer did not store the file");
}

/** Whether this computer can take files. Null before it has said. */
export function takesFiles(remote: Remote): boolean | null {
  const version = remote.unaryVersion("drafts.putBlob");
  if (version === null) return null;
  return version.major === 1 && version.minor >= FILE_PUT_FLOOR.version.minor;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

interface FileUpload {
  readonly draftKey: string;
  readonly attrs: FileAttachmentAttrs;
  readonly remote: Remote;
}

/**
 * Gives a computer this phone's own copy of a file. Throws when there is none,
 * or when it was not stored.
 */
export async function giveFile(
  remote: Remote,
  attrs: FileAttachmentAttrs,
  signal: AbortSignal,
): Promise<void> {
  if (holdsFile(remote, attrs.id)) return;
  await inTurn(async () => {
    signal.throwIfAborted();
    await put(
      remote,
      {
        kind: "file",
        sha256: attrs.hash,
        bytesBase64: await localFile(attrs.hash).base64(),
        fileName: attrs.fileName,
        mediaType: attrs.mediaType,
      },
      signal,
    );
    confirmed.add(remote.hostId + "/" + attrs.id);
  });
}

/** Whether this computer took the file in this run of the app. */
export function holdsFile(remote: Remote, id: string): boolean {
  return confirmed.has(remote.hostId + "/" + id);
}

/**
 * Uploads a file the person just attached. It goes on when the chat closes;
 * `onFailed` runs after the file was taken out of the draft.
 */
export function uploadFile(input: FileUpload, onFailed: () => void) {
  const { attrs, draftKey, remote } = input;
  const { signal, end } = begin(attrs.id, remote);
  void giveFile(remote, attrs, signal)
    .then(
      () => {
        if (!signal.aborted)
          settleAttachment(draftKey, attrs.id, { kind: "stored" });
      },
      () => {
        if (signal.aborted) return;
        settleAttachment(draftKey, attrs.id, { kind: "remove" });
        onFailed();
      },
    )
    .finally(end);
}

/**
 * Uploads a file from this device's own copy: the app's last run did not
 * finish it, or the draft moved to another computer. It waits and tries again
 * until the computer has the file. False when this device no longer has a copy
 * to send.
 */
export function resumeFile(input: FileUpload): boolean {
  const { attrs, draftKey, remote } = input;
  if (running.get(attrs.id)?.hostId === remote.hostId) return true;
  if (!localFile(attrs.hash).exists) return false;
  const { signal, end } = begin(attrs.id, remote);
  const stopped = () => signal.aborted || remote.signal.aborted;
  void (async () => {
    let wait = RETRY_FIRST_MS;
    while (!stopped()) {
      try {
        await giveFile(remote, attrs, signal);
        if (!stopped())
          settleAttachment(draftKey, attrs.id, { kind: "stored" });
        return;
      } catch {
        await pause(wait, AbortSignal.any([signal, remote.signal]));
        wait = Math.min(wait * 2, RETRY_LONGEST_MS);
      }
    }
  })().finally(end);
  return true;
}

/** Stops the upload of an attachment the person removed. */
export function cancelUpload(id: string) {
  running.get(id)?.controller.abort();
  running.delete(id);
}

/**
 * Gives the computer a picture ahead of the send, so the message can name it
 * by hash. A failure costs nothing: the message then carries the picture.
 */
export function offerImage(remote: Remote, hash: string) {
  const id = remote.hostId + "/" + hash;
  if (confirmed.has(id)) return;
  void inTurn(async () => {
    const file = localFile(hash);
    if (confirmed.has(id) || !file.exists || file.size > DRAFT_BLOB_MAX_BYTES)
      return;
    await put(
      remote,
      { sha256: hash, bytesBase64: await file.base64() },
      remote.signal,
    );
    confirmed.add(id);
  }).catch(() => undefined);
}

async function imageBase64(
  remote: Remote | null,
  hash: string,
  home: PictureHome | null,
) {
  const file = localFile(hash);
  if (file.exists) return file.base64();
  if (remote === null) return null;
  if (home !== null) {
    // A message being edited brings pictures the chat already has.
    const uri = await chatPictureFile({ remote, hash, ...home }).catch(
      () => null,
    );
    if (uri !== null) return new File(uri).base64();
  }
  const result = await remote.session.sendUnary(
    "drafts.readBlob",
    { sha256: hash },
    null,
    remote.signal,
    null,
    undefined,
    false,
    null,
  );
  return result.ok ? result.bytesBase64 : null;
}

/** Where a drafted picture can be drawn from, or null when it is gone. */
export async function imageUri(
  remote: Remote | null,
  hash: string,
  home: PictureHome | null,
): Promise<string | null> {
  const file = localFile(hash);
  if (file.exists) return file.uri;
  const base64 = await imageBase64(remote, hash, home);
  return base64 === null ? null : (await keepLocalBytes(hash, base64)).uri;
}

/** Sends these pictures whole next time: the computer no longer has them. */
export function forgetImages(remote: Remote, content: JsonContent) {
  for (const hash of hashOnlyImageHashes(content))
    confirmed.delete(remote.hostId + "/" + hash);
}

export class ImageMissing extends Error {
  constructor() {
    super(
      "An image in this message could not be loaded. Remove it and attach it again.",
    );
  }
}

/**
 * The document with every picture the receiver cannot resolve by hash written
 * into it. `byHash` says whether it resolves the ones this computer confirmed.
 */
export const withImageBytes = (
  content: JsonContent,
  remote: Remote | null,
  byHash: boolean,
): Promise<JsonContent> =>
  withChatImages(content, remote, byHash, new Set(), null);

/** Its files as the receiver gets them, whether or not they went ahead of it. */
function withFilesSettled(node: JsonContent): JsonContent {
  if (isPendingFileAttachmentAttrs(node.attrs))
    return { ...node, attrs: { ...node.attrs, uploadState: null } };
  return node.content === undefined
    ? node
    : { ...node, content: node.content.map(withFilesSettled) };
}

/** The same for a message to a chat, which has the pictures in `kept`. */
export async function withChatImages(
  content: JsonContent,
  remote: Remote | null,
  byHash: boolean,
  kept: ReadonlySet<string>,
  home: PictureHome | null,
): Promise<JsonContent> {
  const missing = hashOnlyImageHashes(content).filter(
    (hash) =>
      !kept.has(hash) &&
      (!byHash ||
        remote === null ||
        !confirmed.has(remote.hostId + "/" + hash)),
  );
  if (!missing.length) return withFilesSettled(content);
  const bytes = new Map<string, string>();
  for (const hash of missing) {
    const value = await imageBase64(remote, hash, home).catch(() => null);
    if (value === null) throw new ImageMissing();
    bytes.set(hash, value);
  }
  return withFilesSettled(inlineHashOnlyImageBytes(content, bytes));
}
