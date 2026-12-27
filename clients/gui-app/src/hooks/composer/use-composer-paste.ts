import {
  ComposerImageJobs,
  type ApplyImage,
  type ImageJob,
} from "@/lib/composer/composer-image-jobs";
import {
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from "react";
import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Selection } from "@tiptap/pm/state";
import { v4 as uuidv4 } from "uuid";
import type { IFileDropHost } from "@traycer-clients/shared/platform/runner-host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";

import type { ImageAttachmentAttrs } from "@/components/chat/composer/editor/extensions/image-attachment-extension";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { isHostStorableImageMimeType } from "@/lib/composer/host-storable-image-formats";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import {
  IMAGE_READ_TIMEOUT_MS,
  PREPARED_IMAGE_SOURCE_CEILING,
} from "@/lib/composer/composer-image-preparation-session";
import {
  createComposerImagePreparationSession,
  prepareComposerImageBytesOrRefuse,
  showImageTooLargeToast,
  type ImagePreparationSession,
  type PreparedComposerImage,
} from "@/lib/composer/composer-image-preparation";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  holdPendingIngestImageHash,
  mintPendingIngestHolderId,
  releasePendingIngestImageHashes,
} from "@/lib/composer/pending-ingest-image-roots";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import {
  LANDING_IMAGE_MAX_BYTES_PER_IMAGE,
  reserveLandingImageBudget,
} from "@/lib/composer/landing-image-budget";
import {
  Analytics,
  AnalyticsEvent,
  analyticsBlockerFromError,
} from "@/lib/analytics";
import {
  classifyFileTransferDrag,
  findDroppedFolders,
  collectFileTransferEntries,
  dataTransferHasUsableClipboardData,
  hasClaimableFileTransfer,
  type FileTransferDragOverlayVariant,
} from "@/lib/files/file-transfer-paths";
import {
  getBasename,
  relativizeToWorkspaceRoot,
} from "@/lib/path/cross-platform-path";
import {
  DROPPED_PATH_ATTR,
  type DroppedPath,
} from "@traycer/protocol/common/dropped-path";
import { MAX_FILE_ATTACHMENTS_PER_MESSAGE } from "@traycer/protocol/common/file-attachment";
import {
  readHostNameSnapshot,
  readLocalHostIdSnapshot,
} from "@/lib/host/local-host-id-snapshot";
import {
  fileAttachmentIdentities,
  fileAttachmentIdentity,
  type ComposerFileAttachmentAttrs,
  type FileNodeSettlement,
} from "@/lib/composer/file-attachments";
import type { ComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import {
  attachFileAttachment,
  refuseFileAttachment,
  resumeFileAttachmentUpload,
  settleKeptFileAttachment,
  showEditAttachRefusedToast,
  showFileTooLargeToast,
  showHostOutdatedForFilesToast,
  showHostStartingForFilesToast,
  showNoHostForFilesToast,
  showRemoteAttachRefusedToast,
  showTooManyFilesToast,
  type FileAttachmentUploadClient,
  type LocalDraftFile,
  type FileAttachDestination,
  type FileInsertion,
  type FileNodeSettle,
  type FileUploadGate,
  type ResumeFileUpload,
  type PutFileBlob,
  type PutFileBlobVariables,
} from "@/lib/composer/file-attachment-upload";
import type { UseMutationResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { DraftsPutBlobResponseV12 } from "@traycer/protocol/host/drafts/schemas";
import { usePutFileBlob } from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import { useHostOwner } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  appliedClearCount,
  subscribeAppliedClear,
} from "@/lib/persist/preference-storage";

import {
  draftMirrorWriteIsCurrent,
  draftMirrorWriteSignal,
} from "@/lib/drafts/draft-mirror-write-lifetime";

export const IMAGE_MIME_PREFIX = "image/";
/**
 * The only size a paste refuses outright, and it is a SOURCE bound: anything
 * under it is resized and re-encoded to fit rather than turned away.
 *
 * This replaces the old per-image ceiling at the FILTER. That ceiling has not
 * gone away — it moved to the OUTPUT (`PREPARED_IMAGE_MAX_BYTES`), which is
 * what preparation guarantees and what the budget then charges. Keeping the
 * old bound here as well would refuse, before any decode, exactly the images
 * preparation exists to make attachable.
 */
export const MAX_IMAGE_SOURCE_BYTES = PREPARED_IMAGE_SOURCE_CEILING;
export { IMAGE_READ_TIMEOUT_MS };
/**
 * Bound on a single file/URL's `fileDrops` round trip. Without this, a
 * stalled host IPC call never settles `resolveFilePaths`'s `Promise.all`,
 * which permanently gates submit (`isResolvingFilePaths` never clears) and
 * keeps the path-insertion job pending indefinitely.
 */
export const FILE_PATH_RESOLUTION_TIMEOUT_MS = 20_000;

/**
 * Reject `promise` if it has not settled within `timeoutMs`, or as soon as
 * `signal` aborts - whichever comes first.
 *
 * The hash ingest replaced `readFileAsDataUrl`, and in doing so silently
 * dropped two guarantees that reader had: a 15-second deadline, and a rejection
 * that fires the MOMENT the signal aborts rather than whenever the underlying
 * promise gets round to settling. Without them a stalled `arrayBuffer()` or
 * `LandingImageWrite.put` leaves `isIngestingImages` true forever - Send disabled, the
 * budget reservation charged, and cancelling or unmounting unable to settle it.
 *
 * The underlying promise is NOT cancellable, so a late completion still
 * happens; it simply arrives after this has rejected and its caller has already
 * cleaned up. That is why the caller must never insert or root on a late
 * completion - see the pending-ingest root hold, which is released on the
 * rejection path and so leaves late bytes to the ordinary sweep.
 */
export function withAbortableDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
  describeTimeout: () => string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (run: () => void): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      run();
    };
    const onAbort = (): void => {
      finish(() => {
        reject(new Error("Image ingest aborted"));
      });
    };
    const timer = window.setTimeout(() => {
      finish(() => {
        reject(new Error(describeTimeout()));
      });
    }, timeoutMs);
    if (signal.aborted) {
      // Observe `promise` even though its value is now worthless. It is ALREADY
      // RUNNING - it was constructed at the call site, before this function was
      // entered - so returning without attaching a handler leaves its rejection
      // with no owner, which surfaces as an unhandled rejection the user's
      // console reports and nothing catches. Every other exit observes it
      // through the `promise.then` below; this one has to do it explicitly.
      void promise.catch(() => undefined);
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort);
    promise.then(
      (value) => {
        finish(() => {
          resolve(value);
        });
      },
      (error: unknown) => {
        finish(() => {
          reject(error instanceof Error ? error : new Error(String(error)));
        });
      },
    );
  });
}

/**
 * Races `promise` against a timer, resolving to `onTimeout()` if the timer
 * fires first. Never rejects - a stalled or failing resolution both fall
 * back to the same "not resolved" outcome the caller already handles.
 */
function withResolutionTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => T,
): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(onTimeout());
    }, timeoutMs);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(onTimeout());
      },
    );
  });
}

/**
 * A file's raw bytes, under upstream's own deadline+abort bound rather than a
 * second hand-rolled one.
 *
 * Bytes, not a data URL: preparation works on bytes, so reading base64 first
 * would make one extra full copy of the image and then throw it away. The two
 * paths that still need base64 encode it from the PREPARED bytes instead,
 * which is what the node has to carry anyway.
 */
function readFileBytes(file: File, signal: AbortSignal): Promise<ImageBytes> {
  return withAbortableDeadline(
    file.arrayBuffer().then((buffer) => new Uint8Array(buffer)),
    IMAGE_READ_TIMEOUT_MS,
    signal,
    () => `Reading ${file.name || "image"} timed out`,
  );
}

/**
 * `onOversized` lets each surface observe the rejection (which is user-visible
 * via the toast here) without the shared filter knowing surface names; it
 * receives no file details so nothing sensitive can leak into it.
 *
 * The only size refused here is the SOURCE ceiling, checked against
 * `File.size` so an enormous paste never reaches a decoder at all. Everything
 * under it is preparation's problem, and preparation is what decides whether
 * it can be made to fit.
 */
export function collectImages(
  files: ReadonlyArray<File>,
  onOversized: () => void,
): File[] {
  const accepted: File[] = [];
  for (const file of files) {
    if (!file.type.startsWith(IMAGE_MIME_PREFIX)) continue;
    if (file.size > MAX_IMAGE_SOURCE_BYTES) {
      showImageTooLargeToast(file.name);
      onOversized();
      continue;
    }
    accepted.push(file);
  }
  return accepted;
}

export interface PrepareComposerImageBytesArgs {
  readonly session: ImagePreparationSession;
  readonly bytes: ImageBytes;
  /** Names the file in the refusal toast, and rides onto the prepared image. */
  readonly fileName: string;
  readonly mimeType: string;
  /** The surface's own analytics hook; the toast is raised here. */
  readonly onRefused: () => void;
}

/**
 * Prepares one already-read image, reporting a refusal the way a paste does:
 * one toast naming the file, and `onRefused` for the surface's own analytics.
 * `null` means the image cannot be made to fit and must not be attached.
 */
export async function prepareComposerImageBytes(
  args: PrepareComposerImageBytesArgs,
): Promise<PreparedComposerImage | null> {
  const prepared = await prepareComposerImageBytesOrRefuse(
    args.session,
    args.bytes,
    args.fileName,
    args.mimeType,
  );
  if (prepared.kind === "prepared") return prepared.image;
  showImageTooLargeToast(args.fileName);
  args.onRefused();
  return null;
}

/** `prepareComposerImageBytes` for a File the surface has not read yet. */
export async function prepareComposerImageFile(
  session: ImagePreparationSession,
  file: File,
  signal: AbortSignal,
  onRefused: () => void,
): Promise<PreparedComposerImage | null> {
  const bytes = await readFileBytes(file, signal);
  return prepareComposerImageBytes({
    session,
    bytes,
    fileName: file.name || "image",
    mimeType: file.type || "image/png",
    onRefused,
  });
}

/**
 * Result of converting raw files to image attachment attrs, before insertion.
 * `release` (when supplied) is capacity a surface reserved across the
 * conversion writes above (landing's hash-only ingest) - `runImageIngest`
 * below calls it exactly once, only AFTER `insertAttrs` has run (or thrown),
 * never earlier. A surface with no such reservation simply omits it.
 */
export interface ComposerImageConversionResult<Attrs = ImageAttachmentAttrs> {
  readonly attrs: ReadonlyArray<Attrs>;
  readonly release?: () => void;
}

/**
 * Converts raw files to image attachment attrs (base64 vs hash-only differs
 * per surface) without inserting them. `onSettled` receives the attrs
 * that were actually accepted by the editor alongside every attr that was
 * successfully converted (accepted can be a strict subset, e.g. when the
 * editor isn't ready) - each surface's own bookkeeping (analytics, orphaned-
 * byte reconciliation) depends on that distinction.
 */
export interface ComposerImageIngest<Attrs = ImageAttachmentAttrs> {
  readonly convert: (
    files: ReadonlyArray<File>,
    signal: AbortSignal,
  ) => Promise<ComposerImageConversionResult<Attrs>>;
  readonly onSettled: (
    accepted: ReadonlyArray<Attrs>,
    converted: ReadonlyArray<Attrs>,
  ) => Promise<void> | void;
  readonly onRejected: (error: unknown, aborted: boolean) => void;
}

export interface ComposerImageInsertion<Attrs> {
  readonly insert: (attrs: ReadonlyArray<Attrs>) => number;
  readonly release: () => void;
}

export type ComposerImageInsertionFactory<Attrs> =
  () => ComposerImageInsertion<Attrs> | null;

async function runImageIngest<Attrs>(
  files: ReadonlyArray<File>,
  { signal, apply }: { signal: AbortSignal; apply: ApplyImage },
  imageIngest: ComposerImageIngest<Attrs>,
  insertion: ComposerImageInsertion<Attrs>,
): Promise<void> {
  let release: (() => void) | undefined;
  try {
    const result = await imageIngest.convert(files, signal);
    release = result.release;
    const converted = result.attrs;
    // An ended job places nothing it read: a clear may have emptied the
    // draft it was filling meanwhile.
    if (converted.length === 0 || signal.aborted) return;
    let acceptedCount = 0;
    apply(() => {
      acceptedCount = Math.min(
        converted.length,
        Math.max(0, insertion.insert(converted)),
      );
      return acceptedCount === files.length;
    });
    await imageIngest.onSettled(converted.slice(0, acceptedCount), converted);
  } catch (error) {
    imageIngest.onRejected(error, signal.aborted);
  } finally {
    // Fires after insertion decides the reserved bytes' fate (accepted,
    // not-inserted, or thrown) - never before, and never from inside
    // `convert` itself, so a concurrent admission check during the
    // conversion-to-insertion handoff still sees this reservation charged.
    release?.();
    insertion.release();
  }
}

export interface UseComposerPasteResult {
  onPaste: (event: ClipboardEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDragEnter: (event: DragEvent<HTMLElement>) => void;
  onDragLeave: (event: DragEvent<HTMLElement>) => void;
  attachImageFiles: (files: ReadonlyArray<File>) => void;
  /**
   * Attach non-image files through the file route: each one is hashed,
   * inserted as a pending `fileAttachment` node and uploaded to the composer's
   * host. A no-op on a surface that has no file route (`fileAttach: null`).
   */
  attachFiles: (files: ReadonlyArray<File>) => void;
  /** For the editor's file chips (`FileUploadResumeContext`). */
  resumeFileUpload: ResumeFileUpload | null;
  /**
   * Run a caller-provided async image job under the SAME pending accounting as
   * `attachImageFiles` (so it counts toward `isIngestingImages`/submit gating)
   * and abort signal (fired on unmount). Landing's in-place b64 paste uses this
   * for its per-image hash+store+rewrite jobs, which insert nothing themselves —
   * the node is already in the document.
   */
  runPendingImageJob: (job: ImageJob, nodeId: string | null) => void;
  readonly imageJobs?: ComposerImageJobs;
  isDraggingFiles: boolean;
  dragOverlayVariant: FileTransferDragOverlayVariant | null;
  isIngestingImages: boolean;
  /**
   * True while a paste/drop's non-image file(s) are still resolving to real
   * paths (async `fileDrops` round trip). Independent of `isIngestingImages`
   * - a folder/file-only paste never touches the image pipeline at all, so
   * surfaces that gate submit on attachment activity must check both.
   */
  isResolvingFilePaths: boolean;
  /**
   * True while picked files are being read and hashed, before their nodes are
   * in the document. From insertion on, the node's own pending state holds
   * send (`containsPendingFileAttachment`).
   */
  isAttachingFiles: boolean;
}

/** A drop's or a pick's entries, taken at its event and held for a surface. */
export interface HeldFileTransfer {
  readonly files: ReadonlyArray<File>;
  readonly fileUrlPaths: ReadonlyArray<string>;
}

/**
 * What a held transfer came to once its surface took it: `settled`
 * once its images were inserted or refused and the rest went the surface's
 * file route, `interrupted` where none of it was taken because the surface
 * went or no longer owned it as its images would land, so it can be taken
 * again whole.
 */
export type HeldTransferOutcome = "settled" | "interrupted";

/** Where and while a surface takes a held transfer's images. */
export interface HeldImagePlacement<Attrs> {
  /** Puts the prepared images where held ones go; how many it took. */
  readonly insert: (attrs: ReadonlyArray<Attrs>) => number;
  /** Whether the surface still owns the transfer, read as its images would land. */
  readonly stillOwned: () => boolean;
}

/** A surface's entry for a drop or a pick taken earlier and held for it. */
export interface ComposerHeldTransferIngest<Attrs = ImageAttachmentAttrs> {
  /**
   * Takes `transfer` as a drop of it would be taken, through the same
   * admission, preparation, pending accounting and refusals, its images put
   * where `placement` puts them, only while it says the surface owns them;
   * its other entries go the file route only once its images are in or
   * refused, so an interrupted transfer is taken again whole and nothing of
   * it twice.
   */
  readonly attachHeldTransfer: (
    transfer: HeldFileTransfer,
    placement: HeldImagePlacement<Attrs>,
  ) => Promise<HeldTransferOutcome>;
}

/** Where image attachments go: at the caret, or after everything the document holds. */
export type ImageAttachmentPlace = "caret" | "end";

const NO_FOLDERS: ReadonlySet<File> = new Set();

interface ComposerDragState {
  readonly depth: number;
  readonly overlayVariant: FileTransferDragOverlayVariant | null;
}

/**
 * Whether a drag event is over the zone's own DOM. A layer portalled out of
 * the zone (a dialog, a menu) bubbles to the zone's handlers through React
 * without being in it, and a drop there is not the zone's.
 */
export function dragIsInZone(
  zone: HTMLElement | null,
  target: EventTarget | null,
): boolean {
  return zone !== null && target instanceof Node && zone.contains(target);
}

const IDLE_COMPOSER_DRAG_STATE: ComposerDragState = {
  depth: 0,
  overlayVariant: null,
};

/**
 * Whether a composer surface should hold submission open while either ingest
 * pipeline can still land content.
 */
export function isAttachmentIngestPending(
  paste: Pick<
    UseComposerPasteResult,
    "isIngestingImages" | "isResolvingFilePaths" | "isAttachingFiles"
  >,
): boolean {
  return (
    paste.isIngestingImages ||
    paste.isResolvingFilePaths ||
    paste.isAttachingFiles
  );
}

/**
 * Whether a file-taking composer's attachments hold its send: an ingest still
 * running, or a file node in the draft whose bytes the host has not confirmed
 * (`containsPendingFileAttachment`). The second outlives the job that inserted
 * the node - a tab switch, a reload, another device's upload - so it is read
 * off the document rather than off this hook's counters.
 */
export function composerAttachmentsHoldSend(
  paste: Pick<
    UseComposerPasteResult,
    "isIngestingImages" | "isResolvingFilePaths" | "isAttachingFiles"
  >,
  draftHasUnconfirmedFile: boolean,
): boolean {
  return isAttachmentIngestPending(paste) || draftHasUnconfirmedFile;
}

/** A path to insert: the text shown, and the file it names. */
export interface InsertedPath {
  readonly text: string;
  readonly droppedPath: DroppedPath | null;
}

/** Commits resolved paths at the position captured when the paste began. */
export type PathInsertionCommit = (
  paths: ReadonlyArray<InsertedPath>,
) => boolean;

/**
 * Non-image paste/drop ingest: resolves every non-image file (and any
 * URI-only clipboard/drop entry) to a real path and inserts each as its own
 * inline-code span. Runner-host-dependent (`fileDrops`) and relativization-
 * dependent (`mentionRoots`) - threaded in explicitly by each surface rather
 * than read from context here, so this stays trivially testable without a
 * `<RunnerHostProvider>`.
 */
export interface ComposerFilePathIngestArgs {
  readonly fileDrops: IFileDropHost;
  readonly mentionRoots: ReadonlyArray<string>;
  /**
   * Starts a path-insertion job anchored to the caret now (called
   * synchronously from `onPaste`/`onDrop`, before any async resolution
   * begins), returning a one-shot commit to call once paths are ready - or
   * `null` if the editor isn't ready to start one at all. See
   * `ComposerPromptEditorHandle.beginPathInsertion` for the full contract.
   */
  readonly beginPathInsertion: () => PathInsertionCommit | null;
  /**
   * Whether a typed path names a file where this surface's agent reads it:
   * its host is this machine. When it is not, nothing is typed - a file is
   * attached through the surface's file route, and what has no bytes to send
   * (a folder, a URI-only entry, a native clipboard path) is refused.
   */
  readonly pathsReachTarget: boolean;
}

/**
 * A surface's file route: where its files are uploaded, and how a pending node
 * gets into its editor. Passed as `null` by a surface that sends no files (the
 * bot box, an inline message edit, an artifact); its non-image pastes keep
 * resolving to paths only.
 */
export interface ComposerFileAttachArgs extends FileAttachDestination {
  readonly saveLocal?: ComposerFileRoute["saveLocal"];
  readonly put: PutFileBlob;
  /** Settles a node wherever it now lives: the live editor, else the draft. */
  readonly settle: FileNodeSettle;
  /** Captures the restored draft’s verdict before hashing the picked files. */
  readonly uploadAdmission?: (() => Promise<boolean>) | undefined;
  /**
   * Fences a pick to the draft the editor holds now, returning the insertion
   * to commit once a file is hashed, or `null` when the editor is not ready.
   * Called at the GESTURE - the picker's change, the paste, the drop - so a
   * paste whose paths take a while to resolve is still fenced to the draft it
   * was pasted into.
   */
  readonly beginInsertion: () => FileInsertion | null;
}

/**
 * The one image/non-image split: paste, drop and the attach picker all route
 * through it, so a file never goes down a different channel depending on how
 * it arrived.
 */
export function isImageFile(file: File): boolean {
  return file.type.startsWith(IMAGE_MIME_PREFIX);
}

function isNonImageFile(file: File): boolean {
  return !isImageFile(file);
}

interface FilePathResolution {
  readonly name: string;
  readonly path: string | null;
  /** The pasted `File` behind this entry; `null` for a URI-only entry. */
  readonly file: File | null;
}

function resolutionFromPaths(
  name: string,
  resolved: readonly string[],
  file: File | null,
): FilePathResolution {
  const path = resolved.at(0);
  return {
    name,
    path: path !== undefined && path.length > 0 ? path : null,
    file,
  };
}

/**
 * Resolves one file/URL entry at a time (rather than a single batched call)
 * so a failure on one item never sinks the rest, and so the failure can be
 * attributed back to its source name for the partial-failure toast -
 * `IFileDropHost`'s batched result carries no such correlation.
 */
async function resolveFileToPath(
  file: File,
  fileDrops: IFileDropHost,
): Promise<FilePathResolution> {
  const name = fileDisplayName(file);
  try {
    const resolved = await withResolutionTimeout(
      fileDrops.resolveDroppedFilePaths([file]),
      FILE_PATH_RESOLUTION_TIMEOUT_MS,
      () => [] as readonly string[],
    );
    return resolutionFromPaths(name, resolved, file);
  } catch {
    return { name, path: null, file };
  }
}

async function resolveUrlPathToPath(
  urlPath: string,
  fileDrops: IFileDropHost,
): Promise<FilePathResolution> {
  const name = pathDisplayName(urlPath);
  try {
    const resolved = await withResolutionTimeout(
      fileDrops.copyDroppedFilePaths([urlPath]),
      FILE_PATH_RESOLUTION_TIMEOUT_MS,
      () => [] as readonly string[],
    );
    return resolutionFromPaths(name, resolved, null);
  } catch {
    return { name, path: null, file: null };
  }
}

/**
 * The paths as they are inserted: each shown relative to the chat's folder
 * where it is inside one, and keeping its full path on this computer, which
 * the agent is told. Without this computer's id only the text goes in.
 */
function pathsForInsertion(
  paths: ReadonlyArray<string>,
  mentionRoots: ReadonlyArray<string>,
): InsertedPath[] {
  const hostId = readLocalHostIdSnapshot();
  const hostName = hostId === null ? null : readHostNameSnapshot(hostId);
  return paths.map((path) => {
    const text = relativizeToWorkspaceRoot(mentionRoots, path) ?? path;
    return {
      text,
      droppedPath: hostId === null ? null : { hostId, hostName, path, text },
    };
  });
}

function showFilePathResolutionToast(
  resolvedCount: number,
  failedNames: ReadonlyArray<string>,
): void {
  if (failedNames.length === 0) return;
  if (resolvedCount === 0) {
    reportableErrorToast(
      "Couldn't resolve file path",
      {
        description: "This surface can't read a real file path from the paste.",
      },
      {
        title: "Could not resolve file path",
        message: null,
        code: null,
        source: "Composer",
      },
    );
    return;
  }
  const plural = failedNames.length === 1 ? "file" : "files";
  reportableErrorToast(
    `Couldn't add ${failedNames.length} ${plural}`,
    { description: failedNames.join(", ") },
    {
      title: "Could not resolve file path",
      message: null,
      code: null,
      source: "Composer",
    },
  );
}

interface ResolvedFilePaths {
  readonly resolvedPaths: ReadonlyArray<string>;
  readonly unresolved: ReadonlyArray<FilePathResolution>;
}

async function resolveFilePaths(
  files: ReadonlyArray<File>,
  fileUrlPaths: ReadonlyArray<string>,
  fileDrops: IFileDropHost,
): Promise<ResolvedFilePaths> {
  const [fileResults, urlResults] = await Promise.all([
    Promise.all(files.map((file) => resolveFileToPath(file, fileDrops))),
    Promise.all(
      fileUrlPaths.map((urlPath) => resolveUrlPathToPath(urlPath, fileDrops)),
    ),
  ]);
  const results = [...fileResults, ...urlResults];
  const resolvedPaths = results.flatMap((result) =>
    result.path === null ? [] : [result.path],
  );
  const unresolved = results.filter((result) => result.path === null);
  return { resolvedPaths, unresolved };
}

/**
 * Resolves pasted files to paths and inserts them as path spans. A FILE that
 * resolves to no path - every file on web and on the phone, where there is no
 * local disk the host can read - goes to `attachUnresolved` instead when the
 * surface has a file route, and is not reported as a failure.
 */
async function resolveAndInsertFilePaths(input: {
  readonly files: ReadonlyArray<File>;
  readonly fileUrlPaths: ReadonlyArray<string>;
  readonly filePaths: ComposerFilePathIngestArgs;
  readonly commit: PathInsertionCommit;
  readonly writeSignal: AbortSignal;
  readonly press: WritePress;
  readonly attachUnresolved: ((files: ReadonlyArray<File>) => void) | null;
  /** Whether the composer's target is still this machine when paths answer. */
  readonly stillReaches: () => boolean;
  /** Takes the drop as a target on another machine does, typing nothing. */
  readonly reroute: () => void;
}): Promise<void> {
  const { files, fileUrlPaths, filePaths, commit, attachUnresolved } = input;
  const { resolvedPaths, unresolved } = await resolveFilePaths(
    files,
    fileUrlPaths,
    filePaths.fileDrops,
  );
  if (
    !draftMirrorWriteIsCurrent(input.writeSignal) ||
    writePressEnded(input.press)
  ) {
    commit([]);
    return;
  }
  const uploadable =
    attachUnresolved === null
      ? []
      : unresolved.flatMap((result) =>
          result.file === null ? [] : [result.file],
        );
  const failedNames = unresolved
    .filter((result) => attachUnresolved === null || result.file === null)
    .map((result) => result.name);
  const reaches = input.stillReaches();
  const paths = reaches
    ? pathsForInsertion(resolvedPaths, filePaths.mentionRoots)
    : [];
  // `commit` returns `false` when the editor was torn down (unmounted or
  // replaced) while this resolution was in flight - skip both the insertion
  // it already skipped internally and the toast, since there's no longer a
  // composer surface for either to land on.
  if (!commit(paths)) return;
  if (!reaches) {
    input.reroute();
    return;
  }
  if (attachUnresolved !== null && uploadable.length > 0) {
    attachUnresolved(uploadable);
  }
  showFilePathResolutionToast(
    resolvedPaths.length + uploadable.length,
    failedNames,
  );
}

function readNativeClipboardFilePaths(
  fileDrops: IFileDropHost,
): Promise<readonly string[]> {
  return Promise.resolve()
    .then(() =>
      withResolutionTimeout(
        fileDrops.readNativeClipboardFilePaths(),
        FILE_PATH_RESOLUTION_TIMEOUT_MS,
        () => [] as readonly string[],
      ),
    )
    .catch(() => [] as readonly string[]);
}

/** What a refusal toast calls an entry that came with no `File`. */
function pathDisplayName(path: string): string {
  const basename = getBasename(path);
  return basename.length > 0 ? basename : path;
}

function fileDisplayName(file: File): string {
  return file.name.length > 0 ? file.name : "file";
}

/** `variant` on a surface whose files are attached rather than typed. */
function attachedOverlayVariant(
  variant: FileTransferDragOverlayVariant,
): FileTransferDragOverlayVariant {
  if (variant === "paths") return "files";
  if (variant === "mixed") return "imagesAndFiles";
  return variant;
}

async function resolveAndInsertNativeClipboardFilePaths(input: {
  readonly filePaths: ComposerFilePathIngestArgs;
  readonly commit: PathInsertionCommit;
  readonly writeSignal: AbortSignal;
  readonly press: WritePress;
  readonly isHostStarting: () => boolean;
  readonly stillReaches: () => boolean;
  readonly refuse: (names: ReadonlyArray<string>) => void;
}): Promise<void> {
  const { filePaths, commit } = input;
  const resolvedPaths = await readNativeClipboardFilePaths(filePaths.fileDrops);
  if (
    !draftMirrorWriteIsCurrent(input.writeSignal) ||
    writePressEnded(input.press)
  ) {
    commit([]);
    return;
  }
  if (resolvedPaths.length > 0 && input.isHostStarting()) {
    if (!commit([])) return;
    showHostStartingForFilesToast();
    return;
  }
  const reaches = input.stillReaches();
  const paths = reaches
    ? pathsForInsertion(resolvedPaths, filePaths.mentionRoots)
    : [];
  if (!commit(paths)) return;
  // These paths have no bytes to send to a target that moved meanwhile.
  if (!reaches) input.refuse(resolvedPaths.map(pathDisplayName));
}

/**
 * A drop zone's file-drag affordance: which overlay a file drag over the zone
 * shows, from the transfer's type names, until the drag leaves or drops. The
 * composer's paste events use it, and so does a zone that holds a drop for a
 * composer not there yet.
 */
export function useComposerDragAffordance(): {
  readonly onDragEnter: (event: DragEvent<HTMLElement>) => void;
  readonly onDragLeave: (event: DragEvent<HTMLElement>) => void;
  readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
  /** Ends the affordance: a drop does, before anything decides whose it is. */
  readonly endDrag: () => void;
  readonly isDragging: boolean;
  /** The overlay a file drag over the zone shows; `null` while none is over it. */
  readonly overlayVariant: FileTransferDragOverlayVariant | null;
} {
  const [dragState, setDragState] = useState<ComposerDragState>(
    IDLE_COMPOSER_DRAG_STATE,
  );
  // The outermost element the handlers are on, as the drag entered it or,
  // with no dragenter, first crossed it.
  const dragZoneRef = useRef<HTMLElement | null>(null);

  const onDragOver = useCallback((event: DragEvent<HTMLElement>) => {
    if (!dragIsInZone(event.currentTarget, event.target)) return;
    const overlayVariant = classifyFileTransferDrag(event.dataTransfer);
    if (overlayVariant === null) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    // The editor's own dragover, inside the zone, never takes its place.
    const zone = dragZoneRef.current;
    if (zone === null || !zone.contains(event.currentTarget)) {
      dragZoneRef.current = event.currentTarget;
    }
    setDragState((state) => {
      // A drag already over the zone when these handlers took it is sent no
      // dragenter:
      // its next dragover starts the affordance, as the drop would be taken.
      if (state.depth === 0) return { depth: 1, overlayVariant };
      if (state.overlayVariant === overlayVariant) return state;
      return { ...state, overlayVariant };
    });
  }, []);

  const draggingOverZone = dragState.depth > 0;
  // A zone that is hidden or loses its content under the pointer is sent no
  // dragleave, so the affordance also ends when the drag is next seen outside
  // the zone, and when it ends anywhere.
  useEffect(() => {
    if (!draggingOverZone) return;
    const end = (): void => setDragState(IDLE_COMPOSER_DRAG_STATE);
    const endOutsideZone = (event: Event): void => {
      if (!dragIsInZone(dragZoneRef.current, event.target)) end();
    };
    window.addEventListener("dragover", endOutsideZone, true);
    window.addEventListener("drop", end, true);
    window.addEventListener("dragend", end, true);
    return () => {
      window.removeEventListener("dragover", endOutsideZone, true);
      window.removeEventListener("drop", end, true);
      window.removeEventListener("dragend", end, true);
    };
  }, [draggingOverZone]);

  const onDragEnter = useCallback((event: DragEvent<HTMLElement>) => {
    if (!dragIsInZone(event.currentTarget, event.target)) return;
    const overlayVariant = classifyFileTransferDrag(event.dataTransfer);
    if (overlayVariant === null) return;
    event.preventDefault();
    event.stopPropagation();
    dragZoneRef.current = event.currentTarget;
    setDragState((state) => ({
      depth: state.depth + 1,
      overlayVariant,
    }));
  }, []);

  const onDragLeave = useCallback((event: DragEvent<HTMLElement>) => {
    if (!dragIsInZone(event.currentTarget, event.target)) return;
    if (classifyFileTransferDrag(event.dataTransfer) === null) return;
    event.preventDefault();
    event.stopPropagation();
    setDragState((state) => {
      const depth = Math.max(0, state.depth - 1);
      if (depth === state.depth) return state;
      return {
        depth,
        overlayVariant: depth === 0 ? null : state.overlayVariant,
      };
    });
  }, []);

  const endDrag = useCallback(() => {
    setDragState(IDLE_COMPOSER_DRAG_STATE);
  }, []);

  return {
    onDragEnter,
    onDragLeave,
    onDragOver,
    endDrag,
    isDragging: draggingOverZone,
    overlayVariant: draggingOverZone ? dragState.overlayVariant : null,
  };
}

/**
 * Drag/drop/paste plumbing shared by every composer surface. The image ingest
 * (base64 vs hash-only) is delegated to `imageIngest`/`insertAttrs`; image
 * filtering and the source ceiling belong to the ingest via `collectImages`.
 * Surfaces wrap this with their own ingest: `useComposerHashPasteAdapter`
 * (hash-only) for the chat surfaces, `useLandingComposerPaste` (hash-only) for
 * landing and `useArtifactImagePaste` for artifacts.
 * Non-image file/URL entries resolve through `filePaths`, while images keep
 * their existing independent ingest behavior.
 */
export function useComposerPasteEvents<Attrs>(args: {
  readonly imageIngest: ComposerImageIngest<Attrs>;
  readonly insertAttrs: (attrs: ReadonlyArray<Attrs>) => number;
  readonly filePaths: ComposerFilePathIngestArgs;
  readonly captureImageInsertion:
    | ComposerImageInsertionFactory<Attrs>
    | undefined;
  readonly fileAttach: ComposerFileAttachArgs | null;
  readonly hostStarting: boolean;
}): UseComposerPasteResult & ComposerHeldTransferIngest<Attrs> {
  const takeWritePress = useWritePress();
  const {
    imageIngest,
    insertAttrs,
    filePaths,
    captureImageInsertion,
    fileAttach,
    hostStarting,
  } = args;
  const chatKind = useTileChatTitleKind();
  const drag = useComposerDragAffordance();
  const { endDrag } = drag;
  const [imageJobs] = useState(() => new ComposerImageJobs());
  const [isIngestingImages, setIngestingImages] = useState(false);
  const [pendingPathCount, setPendingPathCount] = useState(0);
  const [pendingFileCount, setPendingFileCount] = useState(0);
  const activeRef = useRef(true);
  const controllersRef = useRef(new Set<AbortController>());
  // Read when a path resolution answers: the placement or a staged sandbox may
  // have moved the target to another machine meanwhile, and a drop re-routed
  // then uploads to the host the composer has at that point. Written in the
  // commit, so no answer lands between a render and the write.
  const pathsReachRef = useRef(filePaths.pathsReachTarget);
  const fileAttachRef = useRef(fileAttach);
  const hostStartingRef = useRef(hostStarting);
  useLayoutEffect(() => {
    pathsReachRef.current = filePaths.pathsReachTarget;
    fileAttachRef.current = fileAttach;
    hostStartingRef.current = hostStarting;
  }, [fileAttach, filePaths.pathsReachTarget, hostStarting]);

  useEffect(() => {
    activeRef.current = true;
    const controllers = controllersRef.current;
    return () => {
      activeRef.current = false;
      controllers.forEach((controller) => controller.abort());
      controllers.clear();
    };
  }, []);

  // A clear in any window removed the draft every image job here was
  // filling: each ends at once, so none places what it read into the draft
  // that replaced it. The window's preferences opening is no clear, and
  // leaves them.
  const clearsRef = useRef(appliedClearCount());
  useEffect(
    () =>
      subscribeAppliedClear(() => {
        const clears = appliedClearCount();
        if (clears === clearsRef.current) return;
        clearsRef.current = clears;
        controllersRef.current.forEach((controller) => controller.abort());
      }),
    [],
  );

  const trackPendingImageJob = useCallback(
    (job: ImageJob, nodeId: string | null) => {
      const controller = new AbortController();
      const release =
        nodeId === null ? null : imageJobs.trackNode(nodeId, controller);
      controllersRef.current.add(controller);
      setIngestingImages(true);
      void imageJobs.run(controller.signal, job).finally(() => {
        release?.();
        controllersRef.current.delete(controller);
        if (!activeRef.current) return;
        setIngestingImages(imageJobs.pending);
      });
    },
    [imageJobs],
  );

  const attachImageFiles = useCallback(
    (files: ReadonlyArray<File>) => {
      if (files.length === 0) return;
      const insertion =
        captureImageInsertion?.() ??
        ({
          insert: insertAttrs,
          release: () => undefined,
        } satisfies ComposerImageInsertion<Attrs>);
      trackPendingImageJob(
        (signal, apply) =>
          runImageIngest(files, { signal, apply }, imageIngest, insertion),
        null,
      );
    },
    [captureImageInsertion, imageIngest, insertAttrs, trackPendingImageJob],
  );

  const attachHeldImages = useCallback(
    (
      files: ReadonlyArray<File>,
      placement: HeldImagePlacement<Attrs>,
    ): Promise<HeldTransferOutcome> =>
      new Promise((resolve) => {
        let inserted = false;
        let withheld = false;
        const insertion: ComposerImageInsertion<Attrs> = {
          insert: (attrs) => {
            // Checked as the prepared batch would land, so a hold taken
            // elsewhere meanwhile is never inserted twice.
            if (!placement.stillOwned()) {
              withheld = true;
              return 0;
            }
            inserted = true;
            return placement.insert(attrs);
          },
          release: () => undefined,
        };
        trackPendingImageJob(async (signal, apply) => {
          try {
            await runImageIngest(
              files,
              { signal, apply },
              imageIngest,
              insertion,
            );
          } finally {
            resolve(
              !inserted && (withheld || signal.aborted)
                ? "interrupted"
                : "settled",
            );
          }
        }, null);
      }),
    [imageIngest, trackPendingImageJob],
  );

  // Admits `files` and attaches them through `insert`, the fence the gesture
  // captured, uploading through `route`.
  const attachFencedFiles = useCallback(
    (
      files: ReadonlyArray<File>,
      insert: FileInsertion,
      route: ComposerFileAttachArgs,
      operation: {
        readonly writeSignal: AbortSignal;
        readonly press: WritePress;
      },
    ) => {
      const { writeSignal, press } = operation;
      if (
        files.length === 0 ||
        !draftMirrorWriteIsCurrent(writeSignal) ||
        writePressEnded(press)
      )
        return;
      const admitted: File[] = [];
      let hostRefusal: "no-host" | "host-outdated" | null = null;
      for (const file of files) {
        const refusal = refuseFileAttachment(file, route);
        if (refusal === "too-large") showFileTooLargeToast(file);
        else if (refusal !== null) hostRefusal = refusal;
        else admitted.push(file);
      }
      // Once per pick: every file in it was refused for the same reason.
      if (hostRefusal === "no-host") showNoHostForFilesToast();
      if (hostRefusal === "host-outdated") showHostOutdatedForFilesToast();
      if (admitted.length === 0) return;
      const uploadAdmission = route.uploadAdmission?.();
      setPendingFileCount((count) => count + 1);
      void (async () => {
        const overCap: string[] = [];
        // In pick order, so the chips land in the order the files were
        // chosen, and so only one file's bytes are read for hashing at once.
        for (const file of admitted) {
          if (!draftMirrorWriteIsCurrent(writeSignal) || writePressEnded(press))
            return;
          try {
            const placed = await attachFileAttachment({
              saveLocal: route.saveLocal,
              file,
              destination: route,
              put: route.put,
              insert,
              settle: route.settle,
              press,
              writeSignal,
              uploadAdmission,
            });
            if (placed === "over-cap") overCap.push(file.name);
            // The device kept a file that no draft names.
            if (placed !== "inserted") scheduleLandingImageReconcile();
          } catch {
            if (
              !draftMirrorWriteIsCurrent(writeSignal) ||
              writePressEnded(press)
            )
              return;
            reportableErrorToast(
              "Couldn't attach the file.",
              { description: "Please try adding it again." },
              {
                title: "Could not read file attachment",
                message: null,
                code: null,
                source: "Composer",
              },
            );
          }
        }
        if (draftMirrorWriteIsCurrent(writeSignal) && !writePressEnded(press))
          showTooManyFilesToast(overCap);
      })().finally(() => {
        if (!activeRef.current) return;
        setPendingFileCount((count) => Math.max(0, count - 1));
      });
    },
    [],
  );

  const attachFiles = useCallback(
    (files: ReadonlyArray<File>) => {
      if (fileAttach === null) return;
      if (hostStarting && fileAttach.awaitsUpload) {
        showHostStartingForFilesToast();
        return;
      }
      // Fenced NOW, before any byte is read: the pick belongs to the draft the
      // editor holds at this moment, and a file hashed after a send or a
      // switch must not land in whatever draft holds the editor then.
      const insert = fileAttach.beginInsertion();
      if (insert === null) return;
      attachFencedFiles(files, insert, fileAttach, {
        writeSignal: draftMirrorWriteSignal(),
        press: takeWritePress(),
      });
    },
    [attachFencedFiles, fileAttach, hostStarting, takeWritePress],
  );

  // What a surface whose paths would name nothing cannot take. An inline edit
  // attaches nothing at all, so it says so in its own words.
  const refuseUntypedEntries = useCallback(
    (names: ReadonlyArray<string>) => {
      if (fileAttach === null) showEditAttachRefusedToast(names);
      else showRemoteAttachRefusedToast(names, chatKind);
    },
    [chatKind, fileAttach],
  );

  // A surface whose typed paths would name nothing: its files go through
  // `upload.route`, as a pick does, into the draft `upload.fence` names; a
  // folder and a URI-only entry have no bytes to send and are refused. Nothing
  // is typed.
  const attachWithoutPaths = useCallback(
    (
      files: ReadonlyArray<File>,
      fileUrlPaths: ReadonlyArray<string>,
      folders: ReadonlySet<File>,
      upload: {
        readonly route: ComposerFileAttachArgs | null;
        readonly fence: () => FileInsertion | null;
        readonly writeSignal: AbortSignal;
        readonly press: WritePress;
      },
    ) => {
      if (files.length === 0 && fileUrlPaths.length === 0) return;
      const { route, writeSignal } = upload;
      if (
        !draftMirrorWriteIsCurrent(writeSignal) ||
        writePressEnded(upload.press)
      )
        return;
      const sendable =
        route === null ? [] : files.filter((file) => !folders.has(file));
      if (route !== null && sendable.length > 0) {
        const insert = upload.fence();
        if (insert !== null)
          attachFencedFiles(sendable, insert, route, {
            writeSignal,
            press: upload.press,
          });
      }
      refuseUntypedEntries([
        ...files
          .filter((file) => !sendable.includes(file))
          .map(fileDisplayName),
        ...fileUrlPaths.map(pathDisplayName),
      ]);
    },
    [attachFencedFiles, refuseUntypedEntries],
  );

  const attachFilePaths = useCallback(
    (
      files: ReadonlyArray<File>,
      fileUrlPaths: ReadonlyArray<string>,
      folders: ReadonlySet<File>,
    ) => {
      if (files.length === 0 && fileUrlPaths.length === 0) return;
      const commit = filePaths.beginPathInsertion();
      if (commit === null) return;
      // Both fences at the gesture, before the paths resolve: a file that
      // resolves to no path is attached to the draft it was pasted into, not
      // to whatever draft the editor holds once resolution answers.
      const route = fileAttach;
      const fileInsert = route?.beginInsertion() ?? null;
      const writeSignal = draftMirrorWriteSignal();
      const press = takeWritePress();
      setPendingPathCount((count) => count + 1);
      void resolveAndInsertFilePaths({
        files,
        fileUrlPaths,
        filePaths,
        commit,
        writeSignal,
        press,
        attachUnresolved:
          route === null || fileInsert === null
            ? null
            : (unresolved) => {
                attachFencedFiles(unresolved, fileInsert, route, {
                  writeSignal,
                  press,
                });
              },
        stillReaches: () => pathsReachRef.current,
        // The target moved to another machine while the paths resolved: the
        // drop is taken as the composer takes it now, uploading to the host
        // it has now, into the draft the drop was made in.
        reroute: () => {
          attachWithoutPaths(files, fileUrlPaths, folders, {
            route: fileAttachRef.current,
            fence: () => fileInsert,
            writeSignal,
            press,
          });
        },
      }).finally(() => {
        if (!activeRef.current) return;
        setPendingPathCount((count) => Math.max(0, count - 1));
      });
    },
    [
      attachFencedFiles,
      attachWithoutPaths,
      fileAttach,
      filePaths,
      takeWritePress,
    ],
  );

  const attachNativeClipboardFilePaths = useCallback(() => {
    const commit = filePaths.beginPathInsertion();
    if (commit === null) return;
    setPendingPathCount((count) => count + 1);
    void resolveAndInsertNativeClipboardFilePaths({
      filePaths,
      commit,
      writeSignal: draftMirrorWriteSignal(),
      press: takeWritePress(),
      isHostStarting: () => hostStartingRef.current,
      stillReaches: () => pathsReachRef.current,
      refuse: refuseUntypedEntries,
    }).finally(() => {
      if (!activeRef.current) return;
      setPendingPathCount((count) => Math.max(0, count - 1));
    });
  }, [filePaths, refuseUntypedEntries, takeWritePress]);

  const attachNonImages = useCallback(
    (
      nonImageFiles: ReadonlyArray<File>,
      fileUrlPaths: ReadonlyArray<string>,
      folders: ReadonlySet<File>,
    ) => {
      if (
        nonImageFiles.length === 0 &&
        fileUrlPaths.length === 0 &&
        folders.size === 0
      ) {
        return;
      }
      if (hostStarting) {
        showHostStartingForFilesToast();
        return;
      }
      if (filePaths.pathsReachTarget) {
        attachFilePaths(nonImageFiles, fileUrlPaths, folders);
      } else {
        attachWithoutPaths(nonImageFiles, fileUrlPaths, folders, {
          route: fileAttach,
          fence: () => fileAttach?.beginInsertion() ?? null,
          writeSignal: draftMirrorWriteSignal(),
          press: takeWritePress(),
        });
      }
    },
    [
      attachFilePaths,
      attachWithoutPaths,
      fileAttach,
      filePaths.pathsReachTarget,
      hostStarting,
      takeWritePress,
    ],
  );

  const dispatchFileTransfer = useCallback(
    (
      files: ReadonlyArray<File>,
      fileUrlPaths: ReadonlyArray<string>,
      folders: ReadonlySet<File>,
    ) => {
      const imageFiles = files.filter(isImageFile);
      if (imageFiles.length > 0) attachImageFiles(imageFiles);
      attachNonImages(files.filter(isNonImageFile), fileUrlPaths, folders);
    },
    [attachImageFiles, attachNonImages],
  );

  const attachHeldTransfer = useCallback(
    async (
      transfer: HeldFileTransfer,
      placement: HeldImagePlacement<Attrs>,
    ): Promise<HeldTransferOutcome> => {
      const imageFiles = transfer.files.filter(isImageFile);
      let outcome: HeldTransferOutcome;
      if (imageFiles.length > 0) {
        outcome = await attachHeldImages(imageFiles, placement);
      } else {
        outcome = placement.stillOwned() ? "settled" : "interrupted";
      }
      if (outcome === "settled") {
        // Folders were refused or walked when the transfer was taken; none
        // is held.
        attachNonImages(
          transfer.files.filter(isNonImageFile),
          transfer.fileUrlPaths,
          NO_FOLDERS,
        );
      }
      return outcome;
    },
    [attachHeldImages, attachNonImages],
  );

  const onPaste = useCallback(
    (event: ClipboardEvent<HTMLElement>) => {
      if (hasClaimableFileTransfer(event.clipboardData)) {
        event.preventDefault();
        const { files, fileUrlPaths } = collectFileTransferEntries(
          event.clipboardData,
        );
        dispatchFileTransfer(
          files,
          fileUrlPaths,
          findDroppedFolders(event.clipboardData, files),
        );
        return;
      }
      if (dataTransferHasUsableClipboardData(event.clipboardData)) return;
      // Typed or refused once the paths answer, by where the target is then.
      attachNativeClipboardFilePaths();
    },
    [attachNativeClipboardFilePaths, dispatchFileTransfer],
  );

  const onDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (!dragIsInZone(event.currentTarget, event.target)) return;
      // Drag-enter can only inspect the transfer's type names, so an ordinary
      // HTTPS URI is intentionally shown as potentially file-like until its
      // payload is readable here. A drop does not reliably emit dragleave,
      // therefore it must always clear the affordance before deciding whether
      // this hook owns the content.
      endDrag();
      if (!hasClaimableFileTransfer(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const { files, fileUrlPaths } = collectFileTransferEntries(
        event.dataTransfer,
      );
      dispatchFileTransfer(
        files,
        fileUrlPaths,
        findDroppedFolders(event.dataTransfer, files),
      );
    },
    [dispatchFileTransfer, endDrag],
  );

  const hostReady = useReactiveHostReadiness(
    fileAttach?.target?.client ?? null,
  ).canExecute;
  const resumeFileUpload = useMemo<ResumeFileUpload | null>(() => {
    if (fileAttach === null || fileAttach.saveLocal !== undefined) return null;
    const { target, awaitsUpload, put, settle, uploadAdmission } = fileAttach;
    if (!awaitsUpload)
      return (attrs) => {
        void settleKeptFileAttachment(attrs, settle);
      };
    if (target === null || !hostReady) return null;
    return (attrs) => {
      void resumeFileAttachmentUpload({
        attrs,
        target,
        put,
        settle,
        press: takeWritePress(),
        uploadAdmission: uploadAdmission?.(),
      });
    };
  }, [fileAttach, hostReady, takeWritePress]);

  const overlayVariant = drag.overlayVariant;
  return {
    onPaste,
    onDrop,
    onDragOver: drag.onDragOver,
    onDragEnter: drag.onDragEnter,
    onDragLeave: drag.onDragLeave,
    attachImageFiles,
    attachHeldTransfer,
    attachFiles,
    resumeFileUpload,
    runPendingImageJob: trackPendingImageJob,
    isDraggingFiles: drag.isDragging,
    dragOverlayVariant:
      overlayVariant === null || filePaths.pathsReachTarget
        ? overlayVariant
        : attachedOverlayVariant(overlayVariant),
    imageJobs,
    isIngestingImages,
    isResolvingFilePaths: pendingPathCount > 0,
    isAttachingFiles: pendingFileCount > 0,
  };
}

function hostStorableImage(file: File): boolean {
  return isHostStorableImageMimeType(file.type);
}

/**
 * The hash-only ingest for the CHAT surfaces: chat composer, new-conversation
 * modal and the inline message editor.
 *
 * `landingImageAttrsFromFiles`' job minus the landing-draft budget accounting -
 * capacity is still reserved against the shared partition cap (these bytes land
 * in the same store), but with no `draftId`, since these surfaces have no
 * landing draft to name in the budget toast.
 *
 * Order is preserved across the mixed case: a paste of [PNG, BMP] yields a
 * hash-only attr and an inline attr at their original positions, because every
 * accepted file maps to exactly one attr.
 *
 * A budget refusal drops only the files that needed storing. The inline ones
 * never wanted capacity - they are not going into the store - so failing them
 * for a sibling's rejection would be a refusal with no cause.
 */
async function hashImageAttrsFromFiles(
  files: ReadonlyArray<File>,
  signal: AbortSignal,
  session: ImagePreparationSession,
  memoryOnly: boolean,
): Promise<ComposerImageConversionResult> {
  const trackRejected = (): void => {
    Analytics.getInstance().track(AnalyticsEvent.AttachmentRejected, {
      kind: "image",
      surface: "chat",
      blocker: "invalid_input",
    });
  };
  const accepted = collectImages(files, trackRejected);
  if (accepted.length === 0) return { attrs: [] };
  const write = memoryOnly ? null : startImageWrite();
  const storable = memoryOnly ? [] : accepted.filter(hostStorableImage);
  // Reserved BEFORE any bytes are written, against this partition's live roots
  // plus every other outstanding reservation, exactly as landing does. The hash
  // is unknown until `LandingImageWrite.put` hashes the bytes, so each candidate reserves
  // anonymously.
  //
  // The charge is the SOURCE size capped at the per-image ceiling, because the
  // bytes this path can actually store are bounded by that ceiling and not by
  // the file: preparation runs below and every arm that reaches `LandingImageWrite.put` -
  // the re-encode and the fallback alike - has already refused anything over
  // `PREPARED_IMAGE_MAX_BYTES`. Uncapped, a 30 MB photo reserved 30 MB of a
  // 64 MiB budget to store at most 3.75 MiB, and two of them refused the batch
  // outright as `rate_limit`. That was a live over-charge rather than a
  // conservative one: `MAX_IMAGE_SOURCE_BYTES` admits files far above the
  // ceiling, so source size stopped being an upper bound on what lands.
  //
  // This is the one reservation site that charges a source size at all - the
  // other three (`use-landing-composer-paste`, and both in
  // `use-composer-pending-image-ingest`) charge a prepared `byteLength`,
  // because they prepare before reserving. The order is kept here on purpose:
  // preparation is the expensive part, and reserving first is what stops N
  // concurrent batches from all decoding before any of them learns there is no
  // room. `settleStored` below replaces this estimate with the real charge the
  // moment the hash exists.
  const reservation =
    storable.length === 0
      ? null
      : reserveLandingImageBudget(
          null,
          storable.map((file) => ({
            hash: null,
            bytes: Math.min(
              file.size > 0 ? file.size : 0,
              LANDING_IMAGE_MAX_BYTES_PER_IMAGE,
            ),
          })),
        );
  if (storable.length > 0 && reservation === null) {
    Analytics.getInstance().track(AnalyticsEvent.AttachmentRejected, {
      kind: "image",
      surface: "chat",
      blocker: "rate_limit",
    });
    scheduleLandingImageReconcile();
  }
  // Which reservation slot each storable file took. The batch maps over
  // `accepted` while the reservation was built from `storable`, so the two
  // index spaces differ - and settling the wrong slot is worse than not
  // settling at all: it moves a large slot's charge onto a small item's hash.
  const reservationSlotByFile = new Map(
    storable.map((file, index) => [file, index] as const),
  );
  // One holder per BATCH: every hash this conversion produces is released
  // together, once the insertion decision has been made for all of them.
  const holderId = mintPendingIngestHolderId("composer-hash-ingest");

  const settled = await Promise.allSettled(
    accepted.map(async (file): Promise<ImageAttachmentAttrs | null> => {
      signal.throwIfAborted();
      if (write !== null && hostStorableImage(file)) {
        // The null check IS the admission check - `reservation` is null exactly
        // when the budget refused this batch - and writing it this way narrows
        // the handle for the settlement below.
        if (reservation === null) return null;
        // PREPARED before the store, so the hash addresses bytes that already
        // satisfy the output policy. Preparation runs on this mount's session,
        // so the decodes across this batch queue even though the reads and
        // writes around them stay parallel.
        //
        // The read inside it is bounded AND abort-responsive, as is the store
        // wait below. `throwIfAborted` after the fact is not enough: it only
        // runs once the promise settles, so a stall held the send gate open
        // forever and no cancellation could settle it.
        const prepared = await prepareComposerImageFile(
          session,
          file,
          signal,
          trackRejected,
        );
        // Refused outright: it cannot be made to fit, and the toast has
        // already named it. Its reservation slot is left unsettled and the
        // batch handle releases it with the rest.
        if (prepared === null) return null;
        const bytes = prepared.bytes;
        // Checked BEFORE `LandingImageWrite.put` is called, not after it settles. The
        // argument to `withAbortableDeadline` is evaluated eagerly, so a
        // cancellation landing in the gap between the read finishing and this
        // line would otherwise still start a store write - work for a batch
        // that is already abandoned, landing bytes nothing will reference.
        signal.throwIfAborted();
        // Hoisted so the WRITE can be observed independently of the WAIT. The
        // deadline below ends this batch's wait; it cannot cancel an IndexedDB
        // write already issued, so a stalled `LandingImageWrite.put` that later succeeds
        // seeds the session cache and the store with bytes no node references.
        // The timeout path schedules a reconcile, but that sweep can run
        // BEFORE the late write lands - and nothing scheduled another, so the
        // orphan sat there until an unrelated reconcile happened by.
        //
        // Scheduling on every landing rather than only the late ones: the
        // sweep is debounced and root-aware, so an on-time write (already
        // rooted by `holdPendingIngestImageHash` by the time it runs) costs a
        // coalesced no-op, and a rejection is nothing to reconcile.
        const storing = write.put(bytes);
        void storing.then(
          () => {
            scheduleLandingImageReconcile();
          },
          () => undefined,
        );
        const hash = await withAbortableDeadline(
          storing,
          IMAGE_READ_TIMEOUT_MS,
          signal,
          () => `Storing ${file.name || "image"} timed out`,
        );
        // Rooted the INSTANT the hash exists, and held until the insertion
        // decision. A slow sibling can otherwise keep this batch waiting long
        // enough for two GC sweeps to release the session entry and then delete
        // the persisted bytes - after which the batch inserts a hash whose
        // bytes are gone.
        holdPendingIngestImageHash(holderId, hash);
        // And the charge moves with it. These bytes are in the partition and
        // rooted by the hold above, so the root sum charges them from here;
        // leaving the anonymous slot standing counted them twice for as long
        // as the slowest sibling in this batch took, which refused pastes that
        // fit.
        const reservationSlot = reservationSlotByFile.get(file) ?? null;
        if (reservationSlot !== null) {
          reservation.settleStored(reservationSlot, hash);
        }
        return {
          id: uuidv4(),
          fileName: prepared.fileName,
          hash,
          mimeType: prepared.mimeType,
          size: prepared.byteLength > 0 ? prepared.byteLength : null,
          byHashEligible: prepared.byHashEligible,
        };
      }
      // Keep provisional and unsupported images inline.
      // Still PREPARED - the ceiling is about the bytes that travel, not about
      // which channel they travel on - but it stays inline, and preparation's
      // own verdict on eligibility is what says so.
      const preparedInline = await prepareComposerImageFile(
        session,
        file,
        signal,
        trackRejected,
      );
      if (preparedInline === null) return null;
      return {
        id: uuidv4(),
        fileName: preparedInline.fileName,
        b64content: bytesToBase64(preparedInline.bytes),
        mimeType: preparedInline.mimeType,
        size: preparedInline.byteLength > 0 ? preparedInline.byteLength : null,
        byHashEligible: preparedInline.byHashEligible,
      };
    }),
  );

  const rejected = settled.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (rejected !== undefined) {
    // Every started read/write has settled by now - `allSettled`, not `all` -
    // so releasing here cannot strand a slower sibling `LandingImageWrite.put` landing bytes
    // nothing will ever reference. The hash hold goes too: nothing is being
    // inserted, so those bytes are exactly what the sweep should reclaim.
    reservation?.release();
    releasePendingIngestImageHashes(holderId);
    write?.end();
    if (write !== null) scheduleLandingImageReconcile();
    throw rejected.reason;
  }

  const attrs: ImageAttachmentAttrs[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled" && result.value !== null) {
      attrs.push(result.value);
    }
  }
  // `release` runs only AFTER `runImageIngest` has decided the attrs' fate, so
  // the hash hold spans the whole conversion-to-insertion handoff and hands
  // custody to the document's own root with no gap.
  return {
    attrs,
    release: () => {
      reservation?.release();
      releasePendingIngestImageHashes(holderId);
      write?.end();
    },
  };
}

/** Shared chat image ingest, with inline previews while a restore is pending. */
export function useComposerHashPasteAdapter(
  insertAttrs: (attrs: ReadonlyArray<ImageAttachmentAttrs>) => number,
  filePaths: ComposerFilePathIngestArgs,
  fileAttach: ComposerFileAttachArgs | null,
  memoryOnly: boolean,
): UseComposerPasteResult {
  // One session per mount, for the reason the base64 adapter has one.
  const preparationSession = useMemo(
    () => createComposerImagePreparationSession(),
    [],
  );
  const imageIngest = useMemo(
    (): ComposerImageIngest => ({
      // No `disabled` gate, unlike `useLandingComposerPaste`: none of the three
      // chat surfaces suppresses ingest today, and adding a parameter that is
      // `false` at every call site would be a seam with nothing behind it. Add
      // one when a surface actually needs to refuse a mid-submit paste.
      convert: (files, signal) =>
        hashImageAttrsFromFiles(files, signal, preparationSession, memoryOnly),
      onSettled: (accepted) => {
        if (accepted.length === 0) {
          // Converted but not inserted (the editor went away): any stored bytes
          // have no live node, so let the ordinary sweep reclaim them.
          if (!memoryOnly) scheduleLandingImageReconcile();
          return;
        }
        accepted.forEach(() => {
          Analytics.getInstance().track(AnalyticsEvent.AttachmentAdded, {
            kind: "image",
            surface: "chat",
          });
        });
      },
      onRejected: (error, aborted) => {
        Analytics.getInstance().track(AnalyticsEvent.AttachmentRejected, {
          kind: "image",
          surface: "chat",
          blocker: analyticsBlockerFromError(error),
        });
        if (!aborted) {
          reportableErrorToast(
            "Couldn't attach the image.",
            {
              description: "Please try adding it again.",
            },
            {
              title: "Could not attach image",
              message: null,
              code: null,
              source: "Composer",
            },
          );
        }
        // A failed or aborted conversion can leave stored bytes with no node.
        if (!memoryOnly) scheduleLandingImageReconcile();
      },
    }),
    [memoryOnly, preparationSession],
  );
  return useComposerPasteEvents({
    imageIngest,
    insertAttrs,
    filePaths,
    captureImageInsertion: undefined,
    fileAttach,
    hostStarting: false,
  });
}

export interface ComposerPasteEditorHandle {
  readonly isReady: () => boolean;
  readonly insertImageAttachments: (
    attrs: ReadonlyArray<ImageAttachmentAttrs>,
    at: ImageAttachmentPlace,
  ) => void;
  readonly insertFileAttachment: (
    attrs: ComposerFileAttachmentAttrs,
  ) => boolean;
  readonly settleFileAttachment: (
    id: string,
    settlement: FileNodeSettlement,
  ) => boolean;
  readonly beginPathInsertion: () => PathInsertionCommit | null;
  readonly focus: () => void;
  /** Read once per hashed file, for the per-message file count. */
  readonly getJSON: () => JsonContent;
  /** With `draftGeneration`, what a file pick is fenced to. */
  readonly getEditorIncarnation: () => ComposerEditorIncarnation | null;
  readonly draftGeneration: () => number;
}

/**
 * Whether a surface takes file attachments, and where they go. `null` is a
 * surface with no file route.
 */
export interface ComposerFileRoute extends FileAttachDestination {
  readonly saveLocal?: ((file: LocalDraftFile) => Promise<void>) | undefined;
  readonly put: PutFileBlob;
  /**
   * Settles a file node in this surface's PERSISTED draft. Reached when the
   * live editor no longer holds the node - the composer unmounted while the
   * upload ran - so the stored draft says what the upload did before a
   * restart can lose the registry that knows it.
   */
  readonly settleDraft: FileNodeSettle;
  readonly uploadAdmission?: (() => Promise<boolean>) | undefined;
}

/**
 * A surface's file route to `hostId`, stable while the host and client are. A
 * team's computer gets no file of a draft, and neither does one whose owner is
 * not known: its message brings them at Send.
 */
export function useComposerFileRoute(input: {
  /** The computer that holds this surface's draft. */
  readonly hostId: string | null;
  readonly client: FileAttachmentUploadClient | null;
  /** Whether the message is to run elsewhere, as on a sandbox that was picked. */
  readonly runsElsewhere: boolean;
  readonly putFileBlob: UseMutationResult<
    DraftsPutBlobResponseV12,
    HostRpcError,
    PutFileBlobVariables
  >;
  readonly settleDraft: FileNodeSettle;
  readonly uploadAdmission?: (() => Promise<boolean>) | undefined;
  readonly gate?: FileUploadGate | undefined;
}): ComposerFileRoute {
  const { hostId, client, runsElsewhere, settleDraft, uploadAdmission, gate } =
    input;
  const put = usePutFileBlob(input.putFileBlob);
  const personal = useHostOwner(hostId)?.kind === "user";
  return useMemo(
    () => ({
      target:
        !personal || hostId === null || client === null
          ? null
          : { hostId, client, gate },
      awaitsUpload: personal && !runsElsewhere,
      put,
      settleDraft,
      uploadAdmission,
    }),
    [
      client,
      gate,
      hostId,
      personal,
      put,
      runsElsewhere,
      settleDraft,
      uploadAdmission,
    ],
  );
}

/**
 * The editor half of a surface's file route, from the same handle its images
 * are inserted through.
 */
export function useComposerFileAttachArgs(
  editorRef: {
    readonly current: ComposerPasteEditorHandle | null;
  },
  fileRoute: ComposerFileRoute | null,
): ComposerFileAttachArgs | null {
  const beginInsertion = useCallback((): FileInsertion | null => {
    const handle = editorRef.current;
    if (handle === null || !handle.isReady()) return null;
    const incarnation = handle.getEditorIncarnation();
    const generation = handle.draftGeneration();
    return (attrs) => {
      const live = editorRef.current;
      if (
        live === null ||
        !live.isReady() ||
        live.getEditorIncarnation() !== incarnation ||
        live.draftGeneration() !== generation
      ) {
        return "dropped";
      }
      // Counted on the hashed identity: a file the draft already carries adds
      // no line to the agent's list, so only a NEW one can be over the cap.
      const identities = fileAttachmentIdentities(live.getJSON());
      if (
        !identities.has(fileAttachmentIdentity(attrs)) &&
        identities.size >= MAX_FILE_ATTACHMENTS_PER_MESSAGE
      ) {
        return "over-cap";
      }
      return live.insertFileAttachment(attrs) ? "inserted" : "dropped";
    };
  }, [editorRef]);
  const settleDraft = fileRoute?.settleDraft ?? null;
  const settle = useCallback<FileNodeSettle>(
    (id, settlement) => {
      // The live editor first: while the composer is mounted its document IS
      // the draft, and writing the store underneath it would be overwritten by
      // the next keystroke. Only a node the editor does not hold - the
      // composer unmounted while the upload ran - is settled in the store.
      if (editorRef.current?.settleFileAttachment(id, settlement) === true) {
        return;
      }
      settleDraft?.(id, settlement);
    },
    [editorRef, settleDraft],
  );
  const target = fileRoute?.target ?? null;
  const awaitsUpload = fileRoute?.awaitsUpload === true;
  const put = fileRoute?.put ?? null;
  const uploadAdmission = fileRoute?.uploadAdmission;
  const saveLocal = fileRoute?.saveLocal;
  return useMemo(
    () =>
      put === null
        ? null
        : {
            target,
            awaitsUpload,
            put,
            settle,
            beginInsertion,
            uploadAdmission,
            saveLocal,
          },
    [
      awaitsUpload,
      beginInsertion,
      put,
      settle,
      target,
      uploadAdmission,
      saveLocal,
    ],
  );
}

/**
 * The paste hook of the three chat surfaces, over their editor handle: the
 * chat image ingest on the file-path ingest and events every surface
 * shares. Only the image channel differs between surfaces, which is the whole
 * point of the `ComposerImageIngest` seam.
 */
// `editorRef` stays its own argument: a ref inside an object handed to a hook
// stops the React Compiler from keeping the caller's own memoization.
export function useComposerHashPaste(
  editorRef: {
    readonly current: ComposerPasteEditorHandle | null;
  },
  options: {
    readonly fileDrops: IFileDropHost;
    readonly mentionRoots: ReadonlyArray<string>;
    readonly fileRoute: ComposerFileRoute | null;
    readonly memoryOnlyImages?: boolean;
    /** Whether this surface's agent runs on this machine, so a typed path names a file there. */
    readonly pathsReachTarget: boolean;
  },
): UseComposerPasteResult {
  const { fileDrops, mentionRoots, fileRoute, pathsReachTarget } = options;
  const insertAttrs = useCallback(
    (attrs: ReadonlyArray<ImageAttachmentAttrs>): number => {
      const handle = editorRef.current;
      if (handle === null || !handle.isReady()) return 0;
      handle.insertImageAttachments(attrs, "caret");
      handle.focus();
      return attrs.length;
    },
    [editorRef],
  );
  const beginPathInsertion = useCallback((): PathInsertionCommit | null => {
    const handle = editorRef.current;
    if (handle === null || !handle.isReady()) return null;
    return handle.beginPathInsertion();
  }, [editorRef]);
  const filePaths = useMemo(
    () => ({ fileDrops, mentionRoots, beginPathInsertion, pathsReachTarget }),
    [fileDrops, mentionRoots, beginPathInsertion, pathsReachTarget],
  );
  const fileAttach = useComposerFileAttachArgs(editorRef, fileRoute);
  return useComposerHashPasteAdapter(
    insertAttrs,
    filePaths,
    fileAttach,
    options.memoryOnlyImages === true,
  );
}

/**
 * Inserts image attachments after everything the document holds, the
 * selection mapped where it was: images held for an editor that was not there
 * yet go after what it loaded, wherever the person's caret is.
 */
export function appendImageAttachmentsCommand(
  editor: Editor,
  attrs: ReadonlyArray<ImageAttachmentAttrs>,
): void {
  if (attrs.length === 0) return;
  editor
    .chain()
    .insertContentAt(
      Selection.atEnd(editor.state.doc).from,
      attrs.map((attr) => ({ type: "imageAttachment", attrs: attr })),
      { updateSelection: false },
    )
    .run();
}

export function insertImageAttachmentsCommand(
  editor: Editor,
  attrs: ReadonlyArray<ImageAttachmentAttrs>,
  stabilizeCaretBoundary: boolean,
): void {
  if (attrs.length === 0) return;
  let chain = editor.chain();
  for (const attr of attrs) {
    chain = chain.insertImageAttachment(attr);
  }
  chain.run();
  if (stabilizeCaretBoundary) {
    stabilizeTerminalImageAttachmentCaret(editor);
  }
}

function pathSpansContent(
  paths: ReadonlyArray<InsertedPath>,
  afterCode: boolean,
): Array<{
  readonly type: string;
  readonly text: string;
  readonly marks?: ReadonlyArray<{
    readonly type: string;
    readonly attrs: Readonly<Record<string, DroppedPath | null>>;
  }>;
}> {
  const content = paths.flatMap(({ text, droppedPath }, index) => {
    const attrs = { [DROPPED_PATH_ATTR]: droppedPath };
    const span = { type: "text", text, marks: [{ type: "code", attrs }] };
    return index === 0 && !afterCode
      ? [span]
      : [{ type: "text", text: " " }, span];
  });
  content.push({ type: "text", text: " " });
  return content;
}

export interface InsertPathSpansCommandInput {
  readonly paths: ReadonlyArray<InsertedPath>;
  readonly position: number;
}

/**
 * Inserts resolved paths in one history group at a mapped caret position.
 * Each path is its own inline-code span, separated by plain spaces, followed
 * by a plain trailing space so continued typing resumes outside the code mark.
 * Right after other inline code a plain space goes first too: joined to that
 * code, the path would read as part of it.
 */
export function insertPathSpansCommand(
  editor: Editor,
  input: InsertPathSpansCommandInput,
): void {
  const { paths, position } = input;
  if (paths.length === 0) return;
  const { nodeBefore } = editor.state.doc.resolve(position);
  const afterCode = nodeBefore?.marks.some(({ type }) => type.name === "code");
  let chain = editor
    .chain()
    .command(({ tr }) => {
      closeHistory(tr);
      return true;
    })
    .setTextSelection(position);
  chain = chain
    .insertContent(pathSpansContent(paths, afterCode ?? false))
    .unsetMark("code");
  chain.run();
  editor.view.dispatch(closeHistory(editor.state.tr));
}

function stabilizeTerminalImageAttachmentCaret(editor: Editor): void {
  const { selection } = editor.state;
  if (!selection.empty) return;
  const { $from } = selection;
  if (!$from.parent.inlineContent) return;
  const nodeBefore = $from.nodeBefore;
  if (nodeBefore?.type.name !== "imageAttachment") return;
  if ($from.nodeAfter !== null) return;

  const boundaryPos = selection.from;
  editor
    .chain()
    .insertContent({ type: "text", text: " " })
    .setTextSelection(boundaryPos)
    .run();
}
