import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import { MAX_ARTIFACT_IMAGE_BYTES } from "@traycer/protocol/host/epic/unary-schemas";
import * as Y from "yjs";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { toastIndeterminateHostWrite } from "@/lib/owner-host-write-error-toast";
import { useComposerPasteEvents } from "@/hooks/composer/use-composer-paste";
import type {
  ComposerImageConversionResult,
  ComposerImageIngest,
  ComposerImageInsertion,
  UseComposerPasteResult,
} from "@/hooks/composer/use-composer-paste";
import {
  isUnsyncedExitFenceHeld,
  rollbackAdmittedBodyWrite,
  runEpicWrite,
} from "@/lib/windows/unsynced-exit-fence";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  ArtifactImageOperationUnknownError,
  commitArtifactImageWithRetry,
} from "./commit-artifact-image-with-retry";
import {
  useArtifactImageOperations,
  type ArtifactImageClient,
  type ArtifactImageOperations,
  type ArtifactImagePreparation,
} from "./use-artifact-image-operations";
import { beginArtifactImageSettlement } from "./artifact-image-settlement-barrier";
import { editorYjsBinding } from "@/editor-core/yjs-editor-positions";
import {
  artifactImageElements,
  attachmentHeldBy,
  finishOwedArtifactImage,
  removeArtifactImagesAt,
  reportArtifactImageFailure,
  type OwedArtifactImage,
} from "@/lib/artifacts/owed-artifact-images";

export interface PreparedArtifactImage {
  /** Replaced when the server that holds the task now prepares the bytes. */
  operationId: string;
  /** The session client `operationId` was prepared on. */
  client: ArtifactImageClient;
  /** The account that pasted it. */
  readonly userId: string | null;
  readonly src: string;
  readonly alt: string;
  readonly attachmentHash: string;
  readonly mediaType: string;
  /** Kept until committed, so the next server can prepare the same image. */
  readonly bytes: Uint8Array;
  abortPending: boolean;
}

export interface ArtifactImagePasteResult {
  readonly supported: boolean;
  readonly paste: UseComposerPasteResult;
}

/** What an image step reads when it runs, not when the paste was made. */
interface LiveImageState {
  readonly editor: Editor | null;
  readonly client: ArtifactImageClient;
  readonly hostId: string | null;
  readonly canInsert: () => boolean;
  readonly operations: ArtifactImageOperations;
}

/**
 * One first commit, on the server the tile prepared on. `moved`: the bytes
 * are still owed and go to the owner, which commits them on whichever server
 * holds the task next.
 */
type ImageCommitOutcome =
  | { readonly kind: "committed" }
  | { readonly kind: "moved" }
  | { readonly kind: "refused"; readonly error: Error };

const COMMITTED: ImageCommitOutcome = { kind: "committed" };
const MOVED: ImageCommitOutcome = { kind: "moved" };

interface InsertedArtifactImage {
  readonly position: Y.RelativePosition;
  readonly doc: Y.Doc;
  /** The body it entered, for a rollback after that editor is gone. */
  readonly fragment: Y.XmlFragment;
  readonly undo: Y.UndoManager | null;
}

const insertedArtifactImages = new WeakMap<
  PreparedArtifactImage,
  InsertedArtifactImage
>();
const pendingImageSettlements = new WeakMap<
  PreparedArtifactImage,
  () => void
>();
const bodyUndoManagers = new WeakMap<Y.Doc, Set<Y.UndoManager>>();
const pendingBodyImages = new WeakMap<Y.Doc, Set<PreparedArtifactImage>>();

function beginBodyImageSettlement(
  editor: Editor,
  images: ReadonlyArray<PreparedArtifactImage>,
): () => void {
  const releaseEditor = beginArtifactImageSettlement(editor);
  const doc = collaborationFragment(editor)?.doc;
  if (doc === null || doc === undefined) return releaseEditor;
  let pending = pendingBodyImages.get(doc);
  if (pending === undefined) {
    pending = new Set();
    pendingBodyImages.set(doc, pending);
  }
  for (const image of images) pending.add(image);
  return () => {
    for (const image of images) pending.delete(image);
    if (pending.size === 0) pendingBodyImages.delete(doc);
    releaseEditor();
  };
}

function preventPendingImageDrag(editor: Editor): () => void {
  const dom = editor.view.dom;
  const prevent = (event: DragEvent): void => {
    const binding = editorYjsBinding(editor);
    if (binding === null) return;
    const pending = pendingBodyImages.get(binding.doc);
    if (pending === undefined) return;
    const nodes = new Set<unknown>();
    for (const image of pending) {
      const inserted = insertedArtifactImages.get(image);
      if (inserted === undefined) continue;
      const current: unknown = Y.createAbsolutePositionFromRelativePosition(
        inserted.position,
        inserted.doc,
      )?.type;
      if (current instanceof Y.XmlElement)
        nodes.add(binding.mapping.get(current));
    }
    const { from, to } = editor.state.selection;
    const result = { blocked: false };
    editor.state.doc.descendants((node, pos) => {
      if (!nodes.has(node)) return true;
      const nodeDom = editor.view.nodeDOM(pos);
      const target = event.target;
      if (
        (from < pos + node.nodeSize && pos < to) ||
        (nodeDom !== null && target instanceof Node && nodeDom.contains(target))
      )
        result.blocked = true;
      return !result.blocked;
    });
    if (result.blocked) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  dom.addEventListener("dragstart", prevent, true);
  return () => {
    dom.removeEventListener("dragstart", prevent, true);
  };
}

function editorUndoManager(editor: Editor): Y.UndoManager | null {
  return (
    (
      yUndoPluginKey.getState(editor.state) as
        | { undoManager: Y.UndoManager }
        | undefined
    )?.undoManager ?? null
  );
}

function registerBodyUndoManager(editor: Editor): () => void {
  const doc = collaborationFragment(editor)?.doc;
  const undo = editorUndoManager(editor);
  if (doc === null || doc === undefined || undo === null) return () => {};
  let managers = bodyUndoManagers.get(doc);
  if (managers === undefined) {
    managers = new Set();
    bodyUndoManagers.set(doc, managers);
  }
  managers.add(undo);
  return () => {
    managers.delete(undo);
    if (managers.size === 0) bodyUndoManagers.delete(doc);
  };
}

function releaseImageSettlement(image: PreparedArtifactImage): void {
  const release = pendingImageSettlements.get(image);
  if (release === undefined) return;
  pendingImageSettlements.delete(image);
  release();
}

function insertWithImageSettlement(
  editor: Editor,
  images: ReadonlyArray<PreparedArtifactImage>,
  insert: () => boolean,
): boolean {
  const image = images[0];
  pendingImageSettlements.set(image, beginBodyImageSettlement(editor, images));
  let inserted = false;
  try {
    inserted = insert();
    return inserted;
  } finally {
    if (!inserted) releaseImageSettlement(image);
  }
}

function collaborationFragment(editor: Editor): Y.XmlFragment | null {
  const fragment: unknown = editorYjsBinding(editor)?.type;
  return fragment instanceof Y.XmlFragment ? fragment : null;
}

// A refused image must not be restored by undo or redo. Remove only its Yjs
// item from restoration ranges, preserving other edits in those same history
// entries.
function forgetImageRestoration(
  undo: Y.UndoManager | null,
  image: Y.XmlElement,
): void {
  const id = image._item?.id;
  if (undo === null || id === undefined) return;
  for (const entry of [...undo.undoStack, ...undo.redoStack]) {
    const ranges = entry.deletions.clients.get(id.client);
    if (ranges === undefined) continue;
    const remaining = ranges.flatMap((range) => {
      const end = range.clock + range.len;
      if (id.clock < range.clock || id.clock >= end) return [range];
      const parts = [];
      if (range.clock < id.clock)
        parts.push({ clock: range.clock, len: id.clock - range.clock });
      if (id.clock + 1 < end)
        parts.push({ clock: id.clock + 1, len: end - id.clock - 1 });
      return parts;
    });
    if (remaining.length === 0) entry.deletions.clients.delete(id.client);
    else entry.deletions.clients.set(id.client, remaining);
  }
}

/**
 * Rolls back a refused image by the refusal rule: when the server may hold
 * its bytes, every image at its `src` renders and nothing goes; otherwise
 * every image at its `src` is removed from the body the editor shows now,
 * whichever document or element holds them, or from the body it entered
 * when that editor is gone.
 */
async function removeArtifactImage(
  editor: Editor | null,
  image: PreparedArtifactImage,
  attachmentHeld: () => Promise<boolean>,
): Promise<void> {
  const inserted = insertedArtifactImages.get(image);
  insertedArtifactImages.delete(image);
  if (await attachmentHeld()) return;
  const shown = editor === null || editor.isDestroyed ? null : editor;
  // The body the editor shows now; with no editor, the one it entered.
  const fragment =
    (shown === null ? null : collaborationFragment(shown)) ??
    inserted?.fragment ??
    null;
  if (fragment === null) {
    if (shown !== null) removeFromEditor(shown, image.src);
    return;
  }
  let removed: Y.XmlElement[] = [];
  rollbackAdmittedBodyWrite(() => {
    removed = removeArtifactImagesAt(fragment, image.src);
  });
  forgetRefusedImages(fragment.doc, inserted, removed);
}

/**
 * Keeps undo and redo from restoring the images a refusal removed, or the
 * refused image as inserted, wherever undo or redo has taken it since: an
 * insert the person undid is absent now, and redo would bring it back.
 */
function forgetRefusedImages(
  doc: Y.Doc | null,
  inserted: InsertedArtifactImage | undefined,
  removed: readonly Y.XmlElement[],
): void {
  const own: unknown =
    inserted === undefined
      ? null
      : Y.createAbsolutePositionFromRelativePosition(
          inserted.position,
          inserted.doc,
        )?.type;
  const nodes =
    own instanceof Y.XmlElement
      ? [...removed, own as Y.XmlElement]
      : [...removed];
  const managers = new Set<Y.UndoManager>();
  for (const source of [doc, inserted?.doc ?? null])
    for (const undo of source === null
      ? []
      : (bodyUndoManagers.get(source) ?? []))
      managers.add(undo);
  if (inserted !== undefined && inserted.undo !== null)
    managers.add(inserted.undo);
  for (const undo of managers)
    for (const node of nodes) forgetImageRestoration(undo, node);
}

/** Removes every image at `src` from an editor with no collaborative body. */
function removeFromEditor(editor: Editor, src: string): void {
  const positions: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "image" && node.attrs.src === src)
      positions.push(pos);
    return true;
  });
  if (positions.length === 0) return;
  rollbackAdmittedBodyWrite(() => {
    const { tr } = editor.state;
    for (const position of positions.reverse())
      tr.delete(position, position + 1);
    editor.view.dispatch(tr);
  });
}

/**
 * Whether a failed commit is the server refusing the image. An answer that
 * may have been lost, an operation the server lost, a send that never left,
 * and a server that does not let this account write the task all leave the
 * bytes owed instead.
 */
function isRefusal(cause: unknown, hostId: string | null): boolean {
  if (cause instanceof ArtifactImageOperationUnknownError) return false;
  if (!(cause instanceof HostRpcError)) return true;
  return (
    cause.code !== "E_EPIC_READ_ONLY" &&
    hostWriteFailureOutcome(cause, hostId) === "refused"
  );
}

/** Images whose first commit their tile gave up to the owner when it closed. */
const handedOverImages = new WeakSet<PreparedArtifactImage>();

function owedImage(
  epicId: string,
  artifactId: string,
  image: PreparedArtifactImage,
): OwedArtifactImage {
  return {
    epicId,
    artifactId,
    userId: image.userId,
    bytes: image.bytes,
    src: image.src,
    attachmentHash: image.attachmentHash,
  };
}

/** The editor an image may enter now, or null while it may not. */
function admittedBody(state: LiveImageState): Editor | null {
  const { editor } = state;
  if (
    isUnsyncedExitFenceHeld() ||
    !state.canInsert() ||
    editor === null ||
    editor.isDestroyed ||
    !editor.isEditable
  )
    return null;
  return editor;
}

function insertImages(
  editor: Editor,
  images: ReadonlyArray<PreparedArtifactImage>,
): number {
  const fragment = collaborationFragment(editor);
  const existingImages =
    fragment === null
      ? new Set<Y.XmlElement>()
      : new Set(artifactImageElements(fragment));
  const imageContent = images.map((image) => ({
    type: "image",
    attrs: {
      src: image.src,
      alt: image.alt,
      attachmentHash: image.attachmentHash,
      mediaType: image.mediaType,
    },
  }));
  const selectionParent = editor.state.selection.$from.parent;
  const replacesEmptyTextblock =
    editor.state.selection.empty &&
    selectionParent.isTextblock &&
    selectionParent.content.size === 0;
  const inserted = insertWithImageSettlement(editor, images, () =>
    editor
      .chain()
      .focus()
      .insertContent(
        replacesEmptyTextblock
          ? [...imageContent, { type: "paragraph" }]
          : imageContent,
      )
      .run(),
  );
  if (inserted && fragment !== null) {
    artifactImageElements(fragment)
      .filter((image) => !existingImages.has(image))
      .slice(0, images.length)
      .forEach((image, index) => {
        const prepared = images[index];
        if (image.doc !== null)
          insertedArtifactImages.set(prepared, {
            doc: image.doc,
            fragment,
            position: Y.createRelativePositionFromTypeIndex(image, 0),
            undo: editorUndoManager(editor),
          });
      });
  }
  return inserted ? images.length : 0;
}

export function useArtifactImagePaste(
  editor: Editor | null,
  epicId: string,
  artifactId: string,
  readiness: {
    readonly canInsert: () => boolean;
    readonly subscribe: (listener: () => void) => () => void;
  },
): ArtifactImagePasteResult {
  const { canInsert, subscribe: subscribeReadiness } = readiness;
  useLayoutEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    const unregister = registerBodyUndoManager(editor);
    const removeDragGuard = preventPendingImageDrag(editor);
    return () => {
      unregister();
      removeDragGuard();
    };
  });
  const runnerHost = useRunnerHost();
  const operations = useArtifactImageOperations(epicId);
  const client = useEpicSessionHostClient();
  const hostId = useEpicSessionHostId();
  // An image can wait for a move, and the task can reach another server and
  // the editor be rebuilt meanwhile, so each step reads these when it runs.
  const live = useRef<LiveImageState>({
    editor,
    client,
    hostId,
    canInsert,
    operations,
  });
  useLayoutEffect(() => {
    live.current = { editor, client, hostId, canInsert, operations };
  });
  const inFlight = useRef(new Set<PreparedArtifactImage>());
  // A tile that closes while an image's first commit runs here hands the
  // image to the owner, so neither the commit nor the rollback it may need is
  // left to an editor that is gone. The owner commits it again: one commit
  // serves every copy, and a refusal removes nothing a commit put there.
  useEffect(() => {
    const images = inFlight.current;
    return () => {
      for (const image of images) {
        handedOverImages.add(image);
        void finishOwedArtifactImage(owedImage(epicId, artifactId, image));
      }
      images.clear();
    };
  }, [artifactId, epicId]);
  const admission = useRef({ ready: false, epoch: 0 });
  const readinessWaiters = useRef(new Set<() => void>());
  const updateAdmission = useCallback(() => {
    const ready = canInsert();
    if (admission.current.ready && !ready) admission.current.epoch += 1;
    admission.current.ready = ready;
    for (const wake of Array.from(readinessWaiters.current)) wake();
  }, [canInsert]);
  useLayoutEffect(() => {
    updateAdmission();
  });
  useLayoutEffect(
    () => subscribeReadiness(updateAdmission),
    [subscribeReadiness, updateAdmission],
  );

  const imageIngest =
    useMemo((): ComposerImageIngest<PreparedArtifactImage> => {
      const insertable = (): boolean =>
        live.current.client !== null && live.current.canInsert();
      // Settles on the readiness edge, never on a timer; rejects when `signal`
      // ends, which is the tile closing.
      const untilInsertable = async (signal: AbortSignal): Promise<void> => {
        signal.throwIfAborted();
        if (insertable()) return;
        await new Promise<void>((resolve) => {
          const stop = (): void => {
            readinessWaiters.current.delete(wake);
            signal.removeEventListener("abort", stop);
            resolve();
          };
          const wake = (): void => {
            if (insertable()) stop();
          };
          readinessWaiters.current.add(wake);
          signal.addEventListener("abort", stop, { once: true });
        });
        signal.throwIfAborted();
      };
      const readinessDroppedSince = (epoch: number): boolean =>
        admission.current.epoch !== epoch || !live.current.canInsert();
      // A failure belongs to the move, not to the image, when the task has left
      // the server that answered, or its transport failed while it moved.
      const movedFrom = (
        sent: ArtifactImageClient,
        epoch: number,
        cause: unknown,
      ): boolean =>
        live.current.client !== sent ||
        (cause instanceof HostRpcError &&
          hostWriteFailureOutcome(cause, sent?.getActiveHostId() ?? null) !==
            "refused" &&
          readinessDroppedSince(epoch));
      const abortImage = async (
        image: PreparedArtifactImage,
      ): Promise<void> => {
        await live.current.operations.abort(
          image.client,
          artifactId,
          image.operationId,
        );
        image.abortPending = false;
      };
      const rollBack = (image: PreparedArtifactImage): Promise<void> =>
        removeArtifactImage(live.current.editor, image, () =>
          attachmentHeldBy(image.client, {
            epicId,
            artifactId,
            attachmentHash: image.attachmentHash,
          }),
        );
      const verifyPoolAttachment = async (
        sent: ArtifactImageClient,
        hash: string,
        userId: string | null,
      ): Promise<boolean> => {
        if (
          userId === null ||
          !authorizesCloudCapability(useAuthStore.getState().status) ||
          sent?.getActiveHostId() !== POOL_HOST_ID ||
          sent.getRequestContextUserId() !== userId
        )
          return false;
        return sent
          .request("epic.fetchArtifactAttachment", {
            epicId,
            artifactId,
            hash,
          })
          .then(
            (response) => response.ok,
            () => false,
          );
      };
      const prepareOn = (
        sent: ArtifactImageClient,
        bytes: Uint8Array,
      ): Promise<ArtifactImagePreparation> =>
        live.current.operations.prepareBytes(sent, bytes);
      // A move during preparation leaves that operation to its old server and
      // prepares the same bytes on the next one.
      const prepareWhenInsertable = async (
        bytes: Uint8Array,
        alt: string,
        signal: AbortSignal,
      ): Promise<PreparedArtifactImage> => {
        for (;;) {
          await untilInsertable(signal);
          const epoch = admission.current.epoch;
          const sent = live.current.client;
          let response: ArtifactImagePreparation;
          try {
            response = await prepareOn(sent, bytes);
          } catch (cause) {
            if (movedFrom(sent, epoch, cause)) continue;
            throw cause;
          }
          const image: PreparedArtifactImage = {
            operationId: response.operationId,
            client: sent,
            userId: useAuthStore.getState().profile?.userId ?? null,
            src: response.src,
            alt,
            attachmentHash: response.attachmentHash,
            mediaType: response.mediaType,
            bytes,
            abortPending: true,
          };
          if (live.current.client === sent && !readinessDroppedSince(epoch))
            return image;
          void abortImage(image).catch(() => {});
        }
      };
      const commitImage = async (
        image: PreparedArtifactImage,
      ): Promise<ImageCommitOutcome> => {
        const sent = image.client;
        if (live.current.client !== sent) {
          void abortImage(image).catch(() => {});
          return MOVED;
        }
        const epoch = admission.current.epoch;
        const sentHostId = sent?.getActiveHostId() ?? null;
        const userId = sent?.getRequestContextUserId() ?? null;
        const { operations } = live.current;
        try {
          await commitArtifactImageWithRetry((attempt) =>
            operations.commit(sent, artifactId, image.operationId, attempt),
          );
          image.abortPending = false;
          return COMMITTED;
        } catch (cause) {
          image.abortPending = false;
          if (movedFrom(sent, epoch, cause)) return MOVED;
          if (!isRefusal(cause, sentHostId)) {
            // The answer was lost, or the server lost the operation: the
            // bytes may be there. Verify through the requester that sent
            // Finish; otherwise the owner commits them, which is harmless if
            // they landed.
            const unknownOnPool =
              sentHostId === POOL_HOST_ID &&
              cause instanceof HostRpcError &&
              hostWriteFailureOutcome(cause, sentHostId) === "unknown";
            return unknownOnPool &&
              (await verifyPoolAttachment(sent, image.attachmentHash, userId))
              ? COMMITTED
              : MOVED;
          }
          void abortImage(image).catch(() => {});
          return {
            kind: "refused",
            error:
              cause instanceof Error
                ? cause
                : new Error("The artifact image could not be committed."),
          };
        }
      };
      return {
        convert: async (
          files,
          signal,
        ): Promise<ComposerImageConversionResult<PreparedArtifactImage>> => {
          const prepared: PreparedArtifactImage[] = [];
          try {
            for (const file of files) {
              if (!file.type.startsWith("image/")) continue;
              if (file.size > MAX_ARTIFACT_IMAGE_BYTES) {
                throw new Error(
                  `${file.name || "Image"} exceeds the 30 MB artifact image limit.`,
                );
              }
              signal.throwIfAborted();
              const bytes = new Uint8Array(await file.arrayBuffer());
              signal.throwIfAborted();
              prepared.push(
                await prepareWhenInsertable(
                  bytes,
                  file.name || "Image",
                  signal,
                ),
              );
              signal.throwIfAborted();
            }
            return {
              attrs: prepared,
              release: () => {
                prepared
                  .filter((image) => image.abortPending)
                  .forEach((image) => {
                    void abortImage(image).catch(() => {});
                  });
              },
            };
          } catch (error) {
            await Promise.allSettled(prepared.map(abortImage));
            throw error;
          }
        },
        onSettled: async (accepted, converted) => {
          const inserted = new Set(accepted);
          const abortUninserted = Promise.allSettled(
            converted.filter((image) => !inserted.has(image)).map(abortImage),
          );
          if (accepted.length === 0) {
            await abortUninserted;
            return;
          }
          // While their first commit runs here, closing the tile hands these
          // to the owner, which then settles them instead of this tile.
          for (const image of accepted) inFlight.current.add(image);
          const ownedHere = (image: PreparedArtifactImage): boolean =>
            !handedOverImages.has(image);
          // Insertion and settlement start in the same turn. Register the
          // dependent commit and any rollback before a seal can be requested.
          const outcomes = await runEpicWrite(async () => {
            await abortUninserted;
            const settled = await Promise.all(accepted.map(commitImage));
            for (const [index, outcome] of settled.entries()) {
              const image = accepted[index];
              if (ownedHere(image) && outcome.kind === "refused")
                await rollBack(image);
            }
            return settled;
          }).finally(() => {
            for (const image of accepted) inFlight.current.delete(image);
            releaseImageSettlement(accepted[0]);
          });
          // The settlement is released first: a move waits for it before it
          // carries the body, and these images wait for the move.
          outcomes.forEach((outcome, index) => {
            const image = accepted[index];
            if (ownedHere(image) && outcome.kind === "moved")
              void finishOwedArtifactImage(
                owedImage(epicId, artifactId, image),
              );
          });
          const failure = outcomes.find(
            (
              outcome,
              index,
            ): outcome is Extract<ImageCommitOutcome, { kind: "refused" }> =>
              outcome.kind === "refused" && ownedHere(accepted[index]),
          );
          if (failure !== undefined) throw failure.error;
        },
        onRejected: (error, aborted) => {
          const currentHostId = live.current.hostId;
          if (
            currentHostId === POOL_HOST_ID &&
            error instanceof HostRpcError &&
            hostWriteFailureOutcome(error, currentHostId) === "unknown"
          ) {
            toastIndeterminateHostWrite();
            return;
          }
          if (
            aborted ||
            (error instanceof DOMException && error.name === "AbortError")
          )
            return;
          reportArtifactImageFailure(error);
        },
      };
    }, [artifactId, epicId]);

  const insertAttrs = useCallback(
    (images: ReadonlyArray<PreparedArtifactImage>): number => {
      const body = admittedBody(live.current);
      return body === null ? 0 : insertImages(body, images);
    },
    [],
  );
  // The paste position is kept while the image waits for a move: the
  // bookmark is mapped through every transaction, including the one that
  // moves the body to the next server's document.
  const captureImageInsertion =
    useCallback((): ComposerImageInsertion<PreparedArtifactImage> => {
      const origin = live.current.editor;
      if (origin === null || origin.isDestroyed || !origin.isEditable) {
        return { insert: () => 0, release: () => undefined };
      }
      const bookmark = origin.state.selection.getBookmark();
      let mapping = new Mapping();
      let released = false;
      const onTransaction = ({
        transaction,
      }: {
        transaction: Transaction;
      }): void => {
        mapping.appendMapping(transaction.mapping);
      };
      origin.on("transaction", onTransaction);
      const release = (): void => {
        if (released) return;
        released = true;
        origin.off("transaction", onTransaction);
      };
      return {
        insert: (images) => {
          const body = admittedBody(live.current);
          if (body === null) {
            release();
            return 0;
          }
          // An install fault rebuilds the editor, and the rebuilt one
          // restores the person's selection: the image goes there.
          if (body !== origin) {
            release();
            return insertImages(body, images);
          }
          const selection = bookmark.map(mapping).resolve(body.state.doc);
          mapping = new Mapping();
          const activeBookmark = body.state.selection.getBookmark();
          body.commands.setTextSelection({
            from: selection.from,
            to: selection.to,
          });
          const inserted = insertImages(body, images);
          const activeSelection = activeBookmark
            .map(mapping)
            .resolve(body.state.doc);
          body.commands.setTextSelection({
            from: activeSelection.from,
            to: activeSelection.to,
          });
          release();
          return inserted;
        },
        release,
      };
    }, []);
  const beginPathInsertion = useCallback((): null => null, []);
  const filePaths = useMemo(
    () => ({
      fileDrops: runnerHost.fileDrops,
      mentionRoots: [],
      beginPathInsertion,
      // A path is never inserted here (`beginPathInsertion` declines), so
      // there is no host it could fail to reach.
      pathsReachTarget: true,
    }),
    [beginPathInsertion, runnerHost.fileDrops],
  );
  const paste = useComposerPasteEvents({
    imageIngest,
    insertAttrs,
    filePaths,
    captureImageInsertion,
    fileAttach: null,
  });
  return { supported: operations.supported, paste };
}
