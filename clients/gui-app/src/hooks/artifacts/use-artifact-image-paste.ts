import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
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
import { reportableErrorToast } from "@/lib/reportable-error-toast";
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
import { commitArtifactImageWithRetry } from "./commit-artifact-image-with-retry";
import { useArtifactImageOperations } from "./use-artifact-image-operations";
import { beginArtifactImageSettlement } from "./artifact-image-settlement-barrier";
import { editorYjsBinding } from "@/editor-core/yjs-editor-positions";

export interface PreparedArtifactImage {
  readonly operationId: string;
  readonly src: string;
  readonly alt: string;
  readonly attachmentHash: string;
  readonly mediaType: string;
  abortPending: boolean;
}

export interface ArtifactImagePasteResult {
  readonly supported: boolean;
  readonly paste: UseComposerPasteResult;
}

function requireImageAdmission(ready: boolean): void {
  if (!ready) throw new DOMException("Image admission closed", "AbortError");
}

const insertedArtifactImages = new WeakMap<
  PreparedArtifactImage,
  {
    readonly position: Y.RelativePosition;
    readonly doc: Y.Doc;
    readonly undo: Y.UndoManager | null;
  }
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

function imageElements(parent: Y.XmlFragment | Y.XmlElement): Y.XmlElement[] {
  const images: Y.XmlElement[] = [];
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === "image") images.push(child);
    images.push(...imageElements(child));
  }
  return images;
}

function removeYImage(image: Y.XmlElement): boolean {
  const parent = image.parent;
  if (!(parent instanceof Y.XmlFragment || parent instanceof Y.XmlElement)) {
    return false;
  }
  const index = parent.toArray().indexOf(image);
  if (index < 0) return false;
  parent.delete(index, 1);
  return true;
}

// A failed insert which is currently absent must not be restored by undo or
// redo. Remove only its Yjs item from restoration ranges, preserving other
// edits in those same history entries.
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

function removeArtifactImage(
  editor: Editor | null,
  image: PreparedArtifactImage,
): void {
  const inserted = insertedArtifactImages.get(image);
  if (inserted !== undefined) {
    insertedArtifactImages.delete(image);
    // A relative position inside the image follows its Yjs redo lineage,
    // unlike the original XmlElement object which undo/redo replaces.
    const current: unknown = Y.createAbsolutePositionFromRelativePosition(
      inserted.position,
      inserted.doc,
    )?.type;
    if (current instanceof Y.XmlElement) {
      const node = current as Y.XmlElement;
      if (!removeYImage(node)) {
        forgetImageRestoration(inserted.undo, node);
        for (const undo of bodyUndoManagers.get(inserted.doc) ?? [])
          forgetImageRestoration(undo, node);
      }
    }
    return;
  }
  if (editor === null || editor.isDestroyed) return;
  const positions: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (
      node.type.name === "image" &&
      node.attrs.src === image.src &&
      node.attrs.alt === image.alt &&
      node.attrs.attachmentHash === image.attachmentHash
    ) {
      positions.push(pos);
    }
    return true;
  });
  const position = positions.at(-1);
  if (position === undefined) return;
  editor.view.dispatch(editor.state.tr.delete(position, position + 1));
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
  const admission = useRef({ ready: false, epoch: 0 });
  const updateAdmission = useCallback(() => {
    const ready = canInsert();
    if (admission.current.ready && !ready) admission.current.epoch += 1;
    admission.current.ready = ready;
  }, [canInsert]);
  useLayoutEffect(() => {
    updateAdmission();
  });
  useLayoutEffect(
    () => subscribeReadiness(updateAdmission),
    [subscribeReadiness, updateAdmission],
  );
  const runnerHost = useRunnerHost();
  const operations = useArtifactImageOperations(epicId);
  const client = useEpicSessionHostClient();
  const hostId = useEpicSessionHostId();

  const commitOperation = useCallback(
    (operationId: string) =>
      commitArtifactImageWithRetry(operations.commit, artifactId, operationId),
    [artifactId, operations],
  );
  const abortOperation = useCallback(
    (operationId: string) => operations.abort(artifactId, operationId),
    [artifactId, operations],
  );
  const verifyPoolAttachment = useCallback(
    async (hash: string, userId: string | null): Promise<boolean> => {
      if (
        userId === null ||
        !authorizesCloudCapability(useAuthStore.getState().status) ||
        client?.getActiveHostId() !== POOL_HOST_ID ||
        client.getRequestContextUserId() !== userId
      )
        return false;
      return client
        .request("epic.fetchArtifactAttachment", {
          epicId,
          artifactId,
          hash,
        })
        .then(
          (response) => response.ok,
          () => false,
        );
    },
    [artifactId, client, epicId],
  );

  const imageIngest = useMemo(
    (): ComposerImageIngest<PreparedArtifactImage> => ({
      convert: async (
        files,
        signal,
      ): Promise<ComposerImageConversionResult<PreparedArtifactImage>> => {
        const prepared: PreparedArtifactImage[] = [];
        if (!canInsert()) return { attrs: [], release: () => undefined };
        const admissionEpoch = admission.current.epoch;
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
            requireImageAdmission(
              canInsert() && admission.current.epoch === admissionEpoch,
            );
            const response = await operations.prepareBytes(bytes);
            prepared.push({
              operationId: response.operationId,
              src: response.src,
              alt: file.name || "Image",
              attachmentHash: response.attachmentHash,
              mediaType: response.mediaType,
              abortPending: true,
            });
            signal.throwIfAborted();
          }
          return {
            attrs: prepared,
            release: () => {
              prepared
                .filter((image) => image.abortPending)
                .forEach((image) => {
                  void abortOperation(image.operationId)
                    .then(() => {
                      image.abortPending = false;
                    })
                    .catch(() => {});
                });
            },
          };
        } catch (error) {
          await Promise.allSettled(
            prepared.map(async (image) => {
              await abortOperation(image.operationId);
              image.abortPending = false;
            }),
          );
          throw error;
        }
      },
      onSettled: async (accepted, converted) => {
        const acceptedIds = new Set(accepted.map((image) => image.operationId));
        const abortUninserted = Promise.allSettled(
          converted
            .filter((image) => !acceptedIds.has(image.operationId))
            .map(async (image) => {
              await abortOperation(image.operationId);
              image.abortPending = false;
            }),
        );
        if (accepted.length === 0) {
          await abortUninserted;
          return;
        }
        // Insertion and settlement start in the same turn. Register the
        // dependent commit and any rollback before a seal can be requested.
        await runEpicWrite(async () => {
          await abortUninserted;
          const userId = client?.getRequestContextUserId() ?? null;
          const results = await Promise.allSettled(
            accepted.map((image) => commitOperation(image.operationId)),
          );
          const failures = await Promise.all(
            results.map(async (result, index): Promise<Error | null> => {
              const image = accepted[index];
              image.abortPending = false;
              if (result.status === "fulfilled") return null;

              const cause: unknown = result.reason;
              if (
                hostId === POOL_HOST_ID &&
                cause instanceof HostRpcError &&
                hostWriteFailureOutcome(cause, hostId) === "unknown"
              ) {
                // Verify the bytes through the requester that sent Finish.
                if (await verifyPoolAttachment(image.attachmentHash, userId))
                  return null;
                rollbackAdmittedBodyWrite(() =>
                  removeArtifactImage(editor, image),
                );
                return new Error("The artifact image could not be committed.");
              }

              void abortOperation(image.operationId).catch(() => {});
              rollbackAdmittedBodyWrite(() =>
                removeArtifactImage(editor, image),
              );
              return cause instanceof Error
                ? cause
                : new Error("The artifact image could not be committed.");
            }),
          );
          const failure = failures.find((error) => error !== null);
          if (failure !== undefined) throw failure;
        }).finally(() => releaseImageSettlement(accepted[0]));
      },
      onRejected: (error, aborted) => {
        if (
          hostId === POOL_HOST_ID &&
          error instanceof HostRpcError &&
          hostWriteFailureOutcome(error, hostId) === "unknown"
        ) {
          toastIndeterminateHostWrite();
          return;
        }
        if (
          aborted ||
          (error instanceof DOMException && error.name === "AbortError")
        )
          return;
        reportableErrorToast(
          "Couldn't add the image to this artifact.",
          {
            description:
              error instanceof Error ? error.message : "Please try again.",
          },
          {
            title: "Could not add artifact image",
            message: error instanceof Error ? error.message : null,
            code: null,
            source: "Artifact editor",
          },
        );
      },
    }),
    [
      abortOperation,
      canInsert,
      client,
      commitOperation,
      editor,
      hostId,
      operations,
      verifyPoolAttachment,
    ],
  );

  const insertAttrs = useCallback(
    (images: ReadonlyArray<PreparedArtifactImage>): number => {
      if (
        isUnsyncedExitFenceHeld() ||
        !canInsert() ||
        editor === null ||
        editor.isDestroyed ||
        !editor.isEditable
      )
        return 0;
      const fragment = collaborationFragment(editor);
      const existingImages =
        fragment === null
          ? new Set<Y.XmlElement>()
          : new Set(imageElements(fragment));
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
        imageElements(fragment)
          .filter((image) => !existingImages.has(image))
          .slice(0, images.length)
          .forEach((image, index) => {
            const prepared = images[index];
            if (image.doc !== null)
              insertedArtifactImages.set(prepared, {
                doc: image.doc,
                position: Y.createRelativePositionFromTypeIndex(image, 0),
                undo: editorUndoManager(editor),
              });
          });
      }
      return inserted ? images.length : 0;
    },
    [editor, canInsert],
  );
  // Prepared bytes that have not yet entered the document are aborted if a
  // move intervenes. Once inserted, their existing commit/rollback settles.
  const captureImageInsertion =
    useCallback((): ComposerImageInsertion<PreparedArtifactImage> | null => {
      if (
        editor === null ||
        editor.isDestroyed ||
        !editor.isEditable ||
        !canInsert()
      ) {
        return { insert: () => 0, release: () => undefined };
      }
      const epoch = admission.current.epoch;
      const bookmark = editor.state.selection.getBookmark();
      let mapping = new Mapping();
      let released = false;
      const onTransaction = ({
        transaction,
      }: {
        transaction: Transaction;
      }): void => {
        mapping.appendMapping(transaction.mapping);
      };
      editor.on("transaction", onTransaction);
      const release = (): void => {
        if (released) return;
        released = true;
        editor.off("transaction", onTransaction);
      };
      return {
        insert: (images) => {
          if (
            isUnsyncedExitFenceHeld() ||
            !canInsert() ||
            admission.current.epoch !== epoch ||
            editor.isDestroyed ||
            !editor.isEditable
          ) {
            release();
            return 0;
          }
          const selection = bookmark.map(mapping).resolve(editor.state.doc);
          mapping = new Mapping();
          const activeBookmark = editor.state.selection.getBookmark();
          editor.commands.setTextSelection({
            from: selection.from,
            to: selection.to,
          });
          const inserted = insertAttrs(images);
          const activeSelection = activeBookmark
            .map(mapping)
            .resolve(editor.state.doc);
          editor.commands.setTextSelection({
            from: activeSelection.from,
            to: activeSelection.to,
          });
          release();
          return inserted;
        },
        release,
      };
    }, [editor, insertAttrs, canInsert]);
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
    hostStarting: false,
  });
  return { supported: operations.supported, paste };
}
