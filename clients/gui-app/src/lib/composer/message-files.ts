import type { JsonContent } from "@traycer/protocol/common/registry";
import type { CreateEpicRequestV15 } from "@traycer/protocol/host/epic/unary-schemas";
import { MAX_FILE_ATTACHMENTS_PER_MESSAGE } from "@traycer/protocol/common/file-attachment";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { anyAbortSignal } from "@traycer-clients/shared/auth/request-abort";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { writePressEnded, type WritePress } from "@/hooks/use-write-press";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  draftMirrorWriteIsCurrent,
  draftMirrorWriteSignal,
} from "@/lib/drafts/draft-mirror-write-lifetime";
import { CHAT_FILE_READ_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/chat-file-read-response-timeout";
import {
  HOST_OWNER_CHANGED_MESSAGE,
  hostOwnerChanged,
  readHostOwner,
  type HostOwnerRead,
} from "@/lib/host/host-owner";
import { tellHostOwnerChanged } from "@/lib/host/host-owner-notice";
import { appLogger, describeLogError } from "@/lib/logger";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import {
  showHostOutdatedForFilesToast,
  uploadMessageFile,
  type FileAttachmentUploadTarget,
  type MessageFile,
  type PutFileBlob,
} from "./file-attachment-upload";
import {
  FILE_ATTACHMENT_NODE_TYPE,
  fileAttachmentAttrsOf,
  fileAttachmentIdentity,
} from "./file-attachments";
import { base64ToBytes } from "./image-base64";
import {
  ensureMeasuredImageSizes,
  getImageBytes,
  hasLandingImageBytes,
} from "./landing-image-store";

declare const sendable: unique symbol;
const FILES: unique symbol = Symbol("supplied files");

/**
 * A message that may go out: {@link supplyMessageFiles} has settled each file it
 * names. The calls that send a message take this and not plain content, so a
 * path that skips the step does not compile.
 */
export type SendableContent = JsonContent & { readonly [sendable]: true };

/** The part of a request that carries a message, for one that may go out. */
export interface SendableMessage {
  readonly content: SendableContent;
}

/** A create whose opening message, where it has one, may go out. */
export type SendableEpicCreate = CreateEpicRequestV15 & {
  readonly chat?:
    | { readonly initialMessage: SendableMessage | null }
    | null
    | undefined;
};

/** The files the step settled for one computer. Made by this module alone. */
export interface SuppliedFiles {
  readonly [FILES]: ReadonlySet<string>;
}

/** Covers a message without files, which no computer has to be asked about. */
export const NO_FILES: SuppliedFiles = { [FILES]: new Set() };

/** Each distinct file `content` names, as the message limit counts them. */
export function messageFiles(content: JsonContent): readonly MessageFile[] {
  const files = new Map<string, MessageFile>();
  const visit = (node: JsonContent): void => {
    if (node.type !== FILE_ATTACHMENT_NODE_TYPE) {
      node.content?.forEach(visit);
      return;
    }
    const attrs = fileAttachmentAttrsOf(node.attrs);
    if (attrs !== null) files.set(fileAttachmentIdentity(attrs), attrs);
  };
  visit(content);
  return [...files.values()];
}

function covers(
  files: SuppliedFiles,
  content: JsonContent,
): content is SendableContent {
  return messageFiles(content).every(({ hash }) => files[FILES].has(hash));
}

/**
 * `content` as a message that may go out, or `null` when it names a file the
 * step did not settle: one attached since, or a message built from other
 * content.
 */
export function sendableContent(
  content: JsonContent,
  files: SuppliedFiles,
): SendableContent | null {
  return covers(files, content) ? content : null;
}

/** The computer a message is about to go to, and where on it the message goes. */
export interface MessageFilesTarget extends FileAttachmentUploadTarget {
  readonly epicId: string | null;
  readonly chatId: string | null;
  /** Who owned the computer when the message was pressed. */
  readonly hostOwner: HostOwnerRead | null;
}

export type MessageFilesOutcome =
  | { readonly kind: "supplied"; readonly files: SuppliedFiles }
  /** The sign-in or the surface behind the Send is gone, so nothing is said. */
  | { readonly kind: "ended" }
  /** A team's computer can be given these files from nowhere. */
  | { readonly kind: "missing"; readonly fileNames: readonly string[] }
  /** The computer did not answer, or did not get a file. Sending can work again. */
  | { readonly kind: "failed" }
  /** The computer's version takes no files. */
  | { readonly kind: "outdated" }
  /** The computer has another owner than at the press, and gets no file. */
  | { readonly kind: "new-owner" };

/** Why a message with files was not sent. */
export type MessageFilesRefusal = Extract<
  MessageFilesOutcome,
  { readonly kind: "missing" | "failed" | "outdated" | "new-owner" }
>;

/** The files a surface keeps itself, beside those in the device's store. */
export type ReadHeldFile = (hash: string) => Promise<ImageBytes | undefined>;

/** The device's own store, which keeps every file attached to a draft. */
export const readDeviceFile: ReadHeldFile = async (hash) => {
  await ensureMeasuredImageSizes();
  return hasLandingImageBytes(hash) ? getImageBytes(hash) : undefined;
};

export interface SupplyMessageFilesInput {
  readonly content: JsonContent;
  /** `null` while the computer has no connection. */
  readonly target: MessageFilesTarget | null;
  readonly readHeld: ReadHeldFile;
  readonly put: PutFileBlob;
  readonly press: WritePress;
  /** Ends the step with the surface that sends, where one can go away. */
  readonly signal: AbortSignal | null;
}

/** The digests the computer lacks, or `null` for one that cannot be asked. */
export interface LackingFiles {
  readonly missing: ReadonlySet<string>;
  readonly unread: ReadonlySet<string>;
}

class FileNotSuppliedError extends Error {
  constructor(readonly outdated: boolean) {
    super("The computer did not take a message's file");
  }
}

/** A file still lacking after its second upload is a failed upload. */
const UPLOAD_ROUNDS = 2;

/**
 * Sees to it that the computer a message is about to go to has the message's
 * files: asks which it lacks and uploads those this device holds.
 *
 * What nobody can supply depends on whose computer it is. A person's own can
 * still fetch a file from their cloud drafts, and tells the agent when it cannot.
 * A team's cannot read those, so a message with such a file is not sent. While
 * the owner is not known the person's rule applies.
 */
export async function supplyMessageFiles(
  input: SupplyMessageFilesInput,
): Promise<MessageFilesOutcome> {
  const { content, target, press } = input;
  const files = messageFiles(content);
  const supplied = (): MessageFilesOutcome => ({
    kind: "supplied",
    files: { [FILES]: new Set(files.map(({ hash }) => hash)) },
  });
  // Over the limit the send itself is refused, with the limit's own words.
  if (files.length === 0 || files.length > MAX_FILE_ATTACHMENTS_PER_MESSAGE)
    return supplied();
  if (target === null) return { kind: "failed" };
  const moved = () => hostOwnerChanged(target.hostOwner, target.hostId);
  const lifetime = draftMirrorWriteSignal();
  const signal = guardHostDispatch(
    anyAbortSignal(
      input.signal === null ? [lifetime] : [lifetime, input.signal],
    ),
    () => draftMirrorWriteIsCurrent(lifetime) && !moved(),
  );
  const stopped = (): MessageFilesOutcome | null => {
    if (signal.aborted || writePressEnded(press)) return { kind: "ended" };
    return moved() ? { kind: "new-owner" } : null;
  };
  const refused = stopped();
  if (refused !== null) return refused;
  try {
    const lacking = await uploadLackingFiles(input, target, files, signal);
    const late = stopped();
    if (late !== null) return late;
    if (lacking === null || readHostOwner(target.hostId)?.kind !== "team")
      return supplied();
    const missing = files.filter(({ hash }) => lacking.missing.has(hash));
    if (missing.length > 0)
      return {
        kind: "missing",
        fileNames: missing.map(({ fileName }) => fileName),
      };
    return lacking.unread.size > 0 ? { kind: "failed" } : supplied();
  } catch (error: unknown) {
    const late = stopped();
    if (late !== null) return late;
    appLogger.warn("[message-files] supplying a message's files failed", {
      error: describeLogError(error),
    });
    return error instanceof FileNotSuppliedError && error.outdated
      ? { kind: "outdated" }
      : { kind: "failed" };
  }
}

/**
 * What the computer still lacks, and neither this device nor, for a computer
 * that cannot read them itself, the person's cloud drafts hold.
 */
async function uploadLackingFiles(
  input: SupplyMessageFilesInput,
  target: MessageFilesTarget,
  files: readonly MessageFile[],
  signal: AbortSignal,
): Promise<LackingFiles | null> {
  const byHash = new Map(files.map((file) => [file.hash, file]));
  let lacking = await findLackingFiles(target, files, signal);
  const uploaded = new Set<string>();
  const cloudUnread = new Set<string>();
  for (let round = 0; round < UPLOAD_ROUNDS; round += 1) {
    let sent = false;
    for (const file of byHash.values()) {
      if (!isLacking(lacking, file.hash)) continue;
      if (round > 0 && !uploaded.has(file.hash)) continue;
      const source = await uploadFoundFile(input, target, file, signal);
      if (source === "unread") cloudUnread.add(file.hash);
      if (source !== "uploaded") continue;
      uploaded.add(file.hash);
      sent = true;
    }
    if (lacking === null) return null;
    if (!sent) return withUnread(lacking, cloudUnread);
    lacking = await findLackingFiles(target, files, signal);
  }
  if ([...uploaded].some((hash) => isLacking(lacking, hash)))
    throw new FileNotSuppliedError(false);
  return lacking === null ? null : withUnread(lacking, cloudUnread);
}

/** A file whose read from the cloud failed may be there, so it is not missing. */
function withUnread(
  { missing, unread }: LackingFiles,
  cloudUnread: ReadonlySet<string>,
): LackingFiles {
  return {
    missing: new Set([...missing].filter((hash) => !cloudUnread.has(hash))),
    unread: new Set([
      ...unread,
      ...[...missing].filter((hash) => cloudUnread.has(hash)),
    ]),
  };
}

/** A computer that cannot be asked counts as lacking every file. */
export function isLacking(lacking: LackingFiles | null, hash: string): boolean {
  return (
    lacking === null || lacking.missing.has(hash) || lacking.unread.has(hash)
  );
}

/**
 * Uploads a file from this device or, unless a person is known to own the
 * computer, from their cloud drafts. `"unread"` is a cloud read that failed.
 */
async function uploadFoundFile(
  input: SupplyMessageFilesInput,
  target: MessageFilesTarget,
  file: MessageFile,
  signal: AbortSignal,
): Promise<"uploaded" | "missing" | "unread"> {
  const { readHeld, put, press } = input;
  const bytes =
    (await readHeld(file.hash)) ??
    (readHostOwner(target.hostId)?.kind === "user"
      ? "missing"
      : await readCloudDraftFile(target, file.hash, signal));
  if (typeof bytes === "string") return bytes;
  const outcome = await uploadMessageFile({
    file,
    target,
    read: () => Promise.resolve(bytes),
    put,
    press,
    signal,
    givesWay: false,
  });
  if (outcome !== "stored")
    throw new FileNotSuppliedError(outcome === "host-outdated");
  return "uploaded";
}

/**
 * A file from the person's own cloud drafts. The request goes to Traycer cloud
 * whatever computer `client` is for; in a build without it nothing serves the
 * read, and the file is missing.
 */
async function readCloudDraftFile(
  { client }: MessageFilesTarget,
  sha256: string,
  signal: AbortSignal,
): Promise<ImageBytes | "missing" | "unread"> {
  try {
    const read = await client.requestWithOptions(
      "drafts.readFile",
      { sha256 },
      {
        idempotencyKey: null,
        responseTimeoutMs: CHAT_FILE_READ_RESPONSE_TIMEOUT_MS,
        requiredHostMethodVersion: null,
        signal,
        dispatchSignal: signal,
      },
    );
    return read.ok ? (base64ToBytes(read.bytesBase64) ?? "unread") : "missing";
  } catch (error: unknown) {
    if (error instanceof HostRpcError && isUnservedMethodCode(error.code))
      return "missing";
    appLogger.warn("[message-files] reading a cloud draft's file failed", {
      error: describeLogError(error),
    });
    return "unread";
  }
}

/** Ask a computer which of `files` it lacks. */
export async function findLackingFiles(
  target: MessageFilesTarget,
  files: readonly MessageFile[],
  signal: AbortSignal,
): Promise<LackingFiles | null> {
  try {
    const { missing, unread } = await target.client.requestWithOptions(
      "drafts.findFiles",
      {
        epicId: target.epicId,
        chatId: target.chatId,
        files: files.map(({ hash, fileName }) => ({ sha256: hash, fileName })),
      },
      {
        idempotencyKey: null,
        responseTimeoutMs: CHAT_FILE_READ_RESPONSE_TIMEOUT_MS,
        requiredHostMethodVersion: {
          method: "drafts.findFiles",
          version: { major: 1, minor: 0 },
        },
        signal,
        dispatchSignal: signal,
      },
    );
    // Only files that were asked about count, and one that is in both lists
    // could not be read.
    const asked = new Set(files.map(({ hash }) => hash));
    const unreadAsked = new Set(unread.filter((hash) => asked.has(hash)));
    return {
      missing: new Set(
        missing.filter((hash) => asked.has(hash) && !unreadAsked.has(hash)),
      ),
      unread: unreadAsked,
    };
  } catch (error: unknown) {
    if (
      error instanceof HostMethodVersionUnsatisfiedError ||
      (error instanceof HostRpcError && isUnservedMethodCode(error.code))
    )
      return null;
    throw error;
  }
}

/** Why a message was not sent for its files. */
export function messageFilesRefusalText(refusal: MessageFilesRefusal): string {
  switch (refusal.kind) {
    case "outdated":
      return "Update this host to attach files.";
    case "failed":
      return "Couldn't send the attached files.";
    case "missing":
      return missingFilesText(refusal.fileNames);
    case "new-owner":
      return HOST_OWNER_CHANGED_MESSAGE;
  }
}

function missingFilesText(fileNames: readonly string[]): string {
  return fileNames.length === 1
    ? `${fileNames.join("")} isn't available.`
    : `${fileNames.slice(0, -1).join(", ")} and ${fileNames.slice(-1).join("")} aren't available.`;
}

/** What to do about it: an edit takes no new files. */
function refusalAdvice(
  refusal: Extract<
    MessageFilesRefusal,
    { readonly kind: "missing" | "failed" }
  >,
  surface: "message" | "edit",
): string {
  if (refusal.kind === "failed") return "Try again.";
  return surface === "edit"
    ? "Remove what's missing, then save again."
    : "Attach what's missing again.";
}

/** Both on one line, for a message that goes back to the composer. */
export function messageFilesReturnReason(refusal: MessageFilesRefusal): string {
  const text = messageFilesRefusalText(refusal);
  return refusal.kind === "outdated" || refusal.kind === "new-owner"
    ? text
    : `${text} ${refusalAdvice(refusal, "message")}`;
}

/** Says why a message was not sent for its files, and what to do about it. */
export function showMessageFilesRefusal(
  refusal: MessageFilesRefusal,
  surface: "message" | "edit",
): void {
  if (refusal.kind === "outdated") {
    showHostOutdatedForFilesToast();
    return;
  }
  if (refusal.kind === "new-owner") {
    tellHostOwnerChanged();
    return;
  }
  reportableErrorToast(
    messageFilesRefusalText(refusal),
    { description: `Nothing was sent. ${refusalAdvice(refusal, surface)}` },
    {
      title:
        refusal.kind === "failed"
          ? "Could not send a message's files"
          : "A message's file is not available",
      message: null,
      code: null,
      source: "Composer",
    },
  );
}

/** The files the step settled, or `null` once the person was told why not. */
export function suppliedOrTold(
  outcome: MessageFilesOutcome,
  surface: "message" | "edit",
): SuppliedFiles | null {
  if (outcome.kind === "supplied") return outcome.files;
  if (outcome.kind !== "ended") showMessageFilesRefusal(outcome, surface);
  return null;
}

/**
 * {@link sendableContent}, which says so when the message can't go: it was to
 * be held when it was sent, and no longer is.
 */
export function sendableOrTold(
  content: JsonContent,
  files: SuppliedFiles,
): SendableContent | null {
  const sendable = sendableContent(content, files);
  if (sendable === null) showMessageFilesRefusal({ kind: "failed" }, "message");
  return sendable;
}
