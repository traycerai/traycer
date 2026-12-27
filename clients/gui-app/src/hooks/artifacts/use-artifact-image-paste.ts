import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { Fragment, type Node as EditorNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import { MAX_ARTIFACT_IMAGE_BYTES } from "@traycer/protocol/host/epic/unary-schemas";
import * as Y from "yjs";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { useComposerPasteEvents } from "@/hooks/composer/use-composer-paste";
import type {
  ComposerImageConversionResult,
  ComposerImageIngest,
  ComposerImageInsertion,
  UseComposerPasteResult,
} from "@/hooks/composer/use-composer-paste";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { commitArtifactImageWithRetry } from "./commit-artifact-image-with-retry";
import {
  useArtifactImageOperations,
  type ArtifactImageClient,
  ArtifactImagePrepareRefusal,
} from "./use-artifact-image-operations";
import { beginArtifactImageSettlement } from "./artifact-image-settlement-barrier";
import { editorYjsBinding } from "@/editor-core/yjs-editor-positions";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { holdRegisteredArtifactPin } from "@/lib/registries/registered-artifact-pin";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  getOpenEpicRegistry,
  getEpicSessionHandleHostClient,
} from "@/lib/registries/epic-session-registry";
import {
  holdArtifactBody,
  type ArtifactBodyHold,
} from "@/lib/epic-replica-reads";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { useWritePress, writePressEnded } from "@/hooks/use-write-press";

type PasteSignIn = (client: ArtifactImageClient) => boolean;

interface PreparedArtifactImage {
  /** Replaced when the server that holds the task now prepares the bytes. */
  operationId: string;
  /** The session client `operationId` was prepared on. */
  client: ArtifactImageClient;
  /** The account that pasted it. */
  readonly signedIn: PasteSignIn;
  readonly src: string;
  readonly alt: string;
  readonly attachmentHash: string;
  readonly mediaType: string;
  /** Kept until committed, so the next server can prepare the same image. */
  readonly bytes: Uint8Array;
  abortPending: boolean;
  inserted?: InsertedArtifactImage;
  standaloneNode?: EditorNode;
  releaseSettlement?: () => void;
}

export interface ArtifactImagePasteResult {
  readonly supported: boolean;
  readonly paste: UseComposerPasteResult;
}

/** What an image step reads when it runs, not when the paste was made. */
interface LiveImageState {
  readonly editor: Editor | null;
  readonly client: ArtifactImageClient;
  readonly canInsert: () => boolean;
}

function artifactImageElements(
  parent: Y.XmlFragment | Y.XmlElement,
): Y.XmlElement[] {
  const images: Y.XmlElement[] = [];
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === "image") images.push(child);
    images.push(...artifactImageElements(child));
  }
  return images;
}

/**
 * Removes matching images from this fragment. A supplied Yjs position
 * restricts rollback to the insertion it identifies.
 */
function removeArtifactImagesAt(
  fragment: Y.XmlFragment,
  src: string,
  insertedOnly: Y.RelativePosition | undefined,
): Y.XmlElement[] {
  const removed: Y.XmlElement[] = [];
  const own =
    insertedOnly &&
    fragment.doc &&
    Y.createAbsolutePositionFromRelativePosition(insertedOnly, fragment.doc)
      ?.type;
  for (const image of artifactImageElements(fragment)) {
    if (insertedOnly && image !== own) continue;
    if (image.getAttribute("src") !== src) continue;
    const parent = image.parent;
    if (!(parent instanceof Y.XmlFragment || parent instanceof Y.XmlElement))
      continue;
    const index = parent.toArray().indexOf(image);
    if (index < 0) continue;
    parent.delete(index, 1);
    removed.push(image);
  }
  return removed;
}

/** Whether a server holds an image's bytes for its artifact. */
type AttachmentPresence = "present" | "missing" | "forbidden" | "unknown";

/**
 * Asks `client`'s server for the bytes at the image's hash in its artifact. A
 * read that failed says nothing either way. It reads the bytes themselves, as
 * no call answers existence alone, which is why only a refusal or a lost
 * answer asks.
 */
async function attachmentPresence(
  client: NonNullable<ArtifactImageClient>,
  epicId: string,
  artifactId: string,
  hash: string,
): Promise<AttachmentPresence> {
  try {
    const response = await client.request("epic.fetchArtifactAttachment", {
      epicId,
      artifactId,
      hash,
    });
    return response.ok || response.reason === "downloading"
      ? "present"
      : "missing";
  } catch (error) {
    if (error instanceof HostRpcError && error.code === "FORBIDDEN")
      return "forbidden";
    return "unknown";
  }
}

function refusesPicture(error: unknown): error is Error {
  if (error instanceof ArtifactImagePrepareRefusal)
    return error.state !== "budget-exceeded" && error.state !== "io-error";
  return (
    error instanceof HostRpcError &&
    (error.code === "FORBIDDEN" || error.code === "E_INVALID_ARGUMENT")
  );
}

/** The host could not store the picture. It is asked again while the artifact
 * is open. The pool's own words tell the person to try again, so they are left out. */
function reportArtifactImageDelay(
  error: ArtifactImagePrepareRefusal,
  hostId: string | null,
): void {
  reportableErrorToast(
    "The image isn't in this artifact yet. Keep the artifact open while Traycer tries again.",
    hostId === POOL_HOST_ID ? {} : { description: error.message },
    {
      title: "Could not store artifact image",
      message: error.message,
      code: null,
      source: "Artifact editor",
    },
  );
}

function reportArtifactImageFailure(
  error: unknown,
  id: string | undefined,
): void {
  reportableErrorToast(
    "Couldn't add the image to this artifact.",
    {
      id,
      description: error instanceof Error ? error.message : "Please try again.",
    },
    {
      title: "Could not add artifact image",
      message: error instanceof Error ? error.message : null,
      code: null,
      source: "Artifact editor",
    },
  );
}

interface InsertedArtifactImage {
  readonly position: Y.RelativePosition;
  readonly doc: Y.Doc;
  /** The body it entered, for a rollback after that editor is gone. */
  readonly fragment: Y.XmlFragment;
  readonly undo: Y.UndoManager | null;
}

const bodyUndoManagers = new WeakMap<Y.Doc, Set<Y.UndoManager>>();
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
  image.releaseSettlement?.();
  delete image.releaseSettlement;
}

function insertWithImageSettlement(
  editor: Editor,
  images: ReadonlyArray<PreparedArtifactImage>,
  insert: () => boolean,
): boolean {
  for (const image of images)
    image.releaseSettlement = beginArtifactImageSettlement(editor);
  let inserted = false;
  try {
    inserted = insert();
    return inserted;
  } finally {
    if (!inserted) images.forEach(releaseImageSettlement);
  }
}

function collaborationFragment(editor: Editor): Y.XmlFragment | null {
  const fragment: unknown = editorYjsBinding(editor)?.type;
  return fragment instanceof Y.XmlFragment ? fragment : null;
}

// A refused image must not be restored by undo or redo. Remove only its Yjs
// item from restoration ranges, preserving other edits in those same history
// entries.
function forgetImageRestoration(undo: Y.UndoManager, id: Y.ID): void {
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
 * A definite missing attachment affects every node at its hash. When the
 * read itself was forbidden, only the node this paste inserted can go.
 */
function removeArtifactImage(
  editor: Editor | null,
  image: PreparedArtifactImage,
  heldFragment: Y.XmlFragment | null,
  presence: "forbidden" | "missing",
): void {
  const inserted = image.inserted;

  const shown = editor === null || editor.isDestroyed ? null : editor;
  // The body the editor shows now; with no editor, the one it entered.
  const fragment =
    heldFragment ??
    (shown === null ? null : collaborationFragment(shown)) ??
    inserted?.fragment ??
    null;
  if (fragment === null) {
    if (shown !== null) removeFromEditor(shown, image, presence);
    return;
  }
  let removed: Y.XmlElement[] = [];
  if (presence === "missing" || inserted)
    removed = removeArtifactImagesAt(
      fragment,
      image.src,
      presence === "forbidden" ? inserted?.position : undefined,
    );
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
  const own =
    inserted === undefined
      ? undefined
      : Y.createAbsolutePositionFromRelativePosition(
          inserted.position,
          inserted.doc,
        )?.type._item?.id;
  const ids: Y.ID[] = [];
  for (const id of [...removed.map((node) => node._item?.id), own])
    if (id !== undefined) ids.push(id);
  const managers = new Set<Y.UndoManager>();
  for (const source of [doc, inserted?.doc ?? null])
    for (const undo of source === null
      ? []
      : (bodyUndoManagers.get(source) ?? []))
      managers.add(undo);
  if (inserted !== undefined && inserted.undo !== null)
    managers.add(inserted.undo);
  for (const undo of managers)
    for (const id of ids) forgetImageRestoration(undo, id);
}

/** The same rollback for an editor with no collaborative body. */
function removeFromEditor(
  editor: Editor,
  image: PreparedArtifactImage,
  presence: "missing" | "forbidden",
): void {
  const positions: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (
      node.type.name === "image" &&
      node.attrs.src === image.src &&
      (presence === "missing" || node === image.standaloneNode)
    )
      positions.push(pos);
    return true;
  });
  if (positions.length === 0) return;
  const { tr } = editor.state;
  for (const position of positions.reverse()) tr.delete(position, position + 1);
  editor.view.dispatch(tr);
}

/** The editor an image may enter now, or null while it may not. */
function admittedBody(
  state: LiveImageState,
  images: readonly PreparedArtifactImage[],
): Editor | null {
  const { editor } = state;
  if (
    !state.canInsert() ||
    images.some((image) => !image.signedIn(state.client)) ||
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
  const imageContent = images.map((image) => {
    const node = editor.schema.nodes.image.create({
      src: image.src,
      alt: image.alt,
      attachmentHash: image.attachmentHash,
      mediaType: image.mediaType,
    });
    if (fragment === null) image.standaloneNode = node;
    return node;
  });
  const selectionParent = editor.state.selection.$from.parent;
  const replacesEmptyTextblock =
    editor.state.selection.empty &&
    selectionParent.isTextblock &&
    selectionParent.content.size === 0;
  if (replacesEmptyTextblock)
    imageContent.push(editor.schema.nodes.paragraph.create());
  const inserted = insertWithImageSettlement(editor, images, () =>
    editor
      .chain()
      .focus()
      .insertContent(Fragment.fromArray(imageContent))
      .run(),
  );
  if (inserted && fragment !== null) {
    artifactImageElements(fragment)
      .filter((image) => !existingImages.has(image))
      .slice(0, images.length)
      .forEach((image, index) => {
        const prepared = images[index];
        if (image.doc !== null)
          prepared.inserted = {
            doc: image.doc,
            fragment,
            position: Y.createRelativePositionFromTypeIndex(image, 0),
            undo: editorUndoManager(editor),
          };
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
    return registerBodyUndoManager(editor);
  });
  const runnerHost = useRunnerHost();
  const capturePress = useWritePress();
  const operations = useArtifactImageOperations(epicId);
  const client = useEpicSessionHostClient();
  // An image can wait for a move, and the task can reach another server and
  // the editor be rebuilt meanwhile, so each step reads these when it runs.
  const live = useRef<LiveImageState>({
    editor,
    client,
    canInsert,
  });
  useLayoutEffect(() => {
    live.current = { editor, client, canInsert };
  });
  const mounted = useRef(true);
  const admission = useRef({ ready: false, epoch: 0 });
  const readinessWaiters = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    mounted.current = true;
    const waiters = readinessWaiters.current;
    return () => {
      mounted.current = false;
      for (const wake of Array.from(waiters)) wake();
    };
  }, []);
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
      const { prepareBytes } = operations;
      const controller = getEpicSessionController();
      const registry = getOpenEpicRegistry();
      const currentClient = (): ArtifactImageClient => {
        if (mounted.current) return live.current.client;
        const handle = registry.peek(epicId);
        return handle === null ? null : getEpicSessionHandleHostClient(handle);
      };
      const abortImage = async (
        image: PreparedArtifactImage,
      ): Promise<void> => {
        if (!image.abortPending || !image.signedIn(image.client)) return;
        image.abortPending = false;
        await operations.abort(image.client, artifactId, image.operationId);
      };
      // Prepare and Finish follow the same serving changes. The former stops
      // with the tile; after insertion only the paste's original sign-in matters.
      const ready = () =>
        currentClient() !== null &&
        (!mounted.current || live.current.canInsert());
      /** A deletion the index confirmed under its present standing. */
      const pinnedDeletion = (): boolean | null => {
        const indexSession = controller.readArtifactIndexSession(epicId);
        return indexSession === null
          ? null
          : indexSession.pinAnswerConfirmed(artifactId) &&
              readArtifactPin(indexSession, artifactId, "row").state ===
                "deleted";
      };
      const accessRefusal = (): Error | null => {
        const state = registry.peek(epicId)?.store.getState();
        if (!state) return null;
        if (state.accessLost)
          return new Error("You no longer have access to this task.");
        const artifactDeleted =
          pinnedDeletion() ??
          Object.hasOwn(state.deletedArtifacts.byId, artifactId);
        if (state.epicDeleted !== null || artifactDeleted)
          return new Error("The artifact was deleted.");
        return null;
      };
      const retry = <Item, T>(
        items: readonly Item[],
        signal: AbortSignal | null,
        attempt: (
          client: NonNullable<ArtifactImageClient>,
          item: Item,
        ) => Promise<T>,
        {
          signedIn,
          beforeWait,
          onRefusal,
        }: {
          signedIn: PasteSignIn;
          beforeWait: (pending: ReadonlySet<Item>) => void;
          onRefusal: (
            error: Error,
            client: ArtifactImageClient,
            refused: readonly Item[],
          ) => Promise<void>;
        },
      ): Promise<T[]> => {
        const pending = new Set(items);
        const answers: T[] = [];
        let unsubscribe: (() => void) | undefined;
        let wake: (() => void) | undefined;
        let delay = 2_000;
        const ended = () =>
          !signedIn(currentClient()) || accessRefusal() !== null;
        const run = async () => {
          while (pending.size) {
            signal?.throwIfAborted();
            const client = currentClient();
            if (!signedIn(client))
              throw new DOMException("Sign-in ended", "AbortError");
            const refusal = accessRefusal();
            if (refusal !== null) {
              await onRefusal(refusal, client, [...pending]);
              break;
            }
            let mayRetry = () => ready() || ended();
            let backoff: number | undefined;
            if (client !== null && ready()) {
              const epoch = admission.current.epoch;
              const handle = registry.peek(epicId);
              const moved = () =>
                client !== currentClient() ||
                handle !== registry.peek(epicId) ||
                (mounted.current &&
                  (epoch !== admission.current.epoch ||
                    !live.current.canInsert()));
              await Promise.all(
                [...pending].map(async (item) => {
                  try {
                    const answer = await attempt(client, item);
                    if (moved()) return;
                    answers.push(answer);
                  } catch (error) {
                    if (moved() || !refusesPicture(error) || accessRefusal())
                      return;
                    await onRefusal(error, client, [item]);
                    if (moved()) return;
                  }
                  pending.delete(item);
                }),
              );
              if (!pending.size) break;
              if (!moved()) {
                mayRetry = () => moved() || ended();
                backoff = delay;
                delay = Math.min(delay * 2, 300_000);
              }
            }
            beforeWait(pending);
            // A mounted tile forwards readiness changes. After it closes,
            // the controller publishes the requester installed on the successor.
            await new Promise<void>((resolve) => {
              let timer: number | undefined;
              const done = () => {
                readinessWaiters.current.delete(check);
                wake = undefined;
                window.clearTimeout(timer);
                signal?.removeEventListener("abort", done);
                resolve();
              };
              const check = () => {
                if (mayRetry() || signal?.aborted) done();
                else if (signal === null && !mounted.current && !unsubscribe)
                  unsubscribe = controller.subscribe(() => wake?.());
              };
              wake = check;
              readinessWaiters.current.add(check);
              signal?.addEventListener("abort", done);
              if (backoff !== undefined)
                timer = window.setTimeout(done, backoff);
              check();
            });
          }
          return answers;
        };
        return run().finally(() => unsubscribe?.());
      };

      const prepareWhenInsertable = async (
        bytes: Uint8Array,
        alt: string,
        signal: AbortSignal,
        signedIn: PasteSignIn,
      ) => {
        let prepared: PreparedArtifactImage | null = null;
        let delayReported = false;
        const [result] = await retry(
          [bytes],
          signal,
          async (client) => {
            const response = await prepareBytes(client, bytes).catch(
              (error: unknown) => {
                // Nothing in the document shows that the image still waits.
                if (
                  !delayReported &&
                  error instanceof ArtifactImagePrepareRefusal &&
                  error.state === "io-error"
                ) {
                  delayReported = true;
                  reportArtifactImageDelay(error, client.getActiveHostId());
                }
                throw error;
              },
            );
            prepared = {
              ...response,
              bytes,
              client,
              alt,
              signedIn,
              abortPending: true,
            };
            return prepared;
          },
          {
            signedIn,
            beforeWait: () => {
              if (prepared !== null) void abortImage(prepared).catch(() => {});
              prepared = null;
            },
            onRefusal: (error) => Promise.reject(error),
          },
        );
        return result;
      };

      const settle = async (images: readonly PreparedArtifactImage[]) => {
        if (images.length === 0) return;
        const releaseTask = controller.holdOwedWrite(epicId);
        // Settling can outlive every tile that holds the artifact's pin, which
        // is what says it was deleted where the task has an index session.
        // Its answer wakes a wait between attempts and ends a wait for the
        // body inside one.
        const refusalChecks = new Set<() => void>();
        const releasePin = holdRegisteredArtifactPin(epicId, artifactId, () => {
          for (const wake of Array.from(readinessWaiters.current)) wake();
          for (const check of Array.from(refusalChecks)) check();
        });
        /**
         * Where the task is read through the index lane, a refusal that ends
         * an attempt already under way: once the last tile holding the pin
         * closes, nothing else would. On the projection the next attempt
         * checks the refusal, as it always has.
         */
        const refusalInFlight = (): boolean =>
          controller.readArtifactIndexSession(epicId) !== null &&
          accessRefusal() !== null;
        /**
         * The body, held unless `stops` holds first, checked now and at each
         * answer of the artifact's pin: the wait ends then, and its lease is
         * released with it.
         */
        const holdBodyUntil = async (
          handle: OpenEpicStoreHandle,
          stops: () => boolean,
        ): Promise<ArtifactBodyHold> => {
          const stopped = new AbortController();
          const check = (): void => {
            if (stops())
              stopped.abort(
                new DOMException("Paste interrupted", "AbortError"),
              );
          };
          refusalChecks.add(check);
          try {
            check();
            return await holdArtifactBody(
              handle,
              artifactId,
              "linger",
              stopped.signal,
            );
          } finally {
            refusalChecks.delete(check);
          }
        };
        const finishWait = (image: PreparedArtifactImage) => {
          releaseImageSettlement(image);
          void abortImage(image).catch(() => {});
        };
        const presence = (
          client: NonNullable<ArtifactImageClient>,
          image: PreparedArtifactImage,
        ) =>
          attachmentPresence(client, epicId, artifactId, image.attachmentHash);
        const refuse = async (
          error: Error,
          client: ArtifactImageClient,
          refused: readonly PreparedArtifactImage[],
        ) => {
          const handle = registry.peek(epicId);
          // A deletion the index confirmed is final, whatever the pin answers
          // after: a subscription that ends during the probe below leaves it
          // waiting with no answer, not undeleted.
          const deletionConfirmed = pinnedDeletion() === true;
          const stillHere = () =>
            client === currentClient() &&
            handle === registry.peek(epicId) &&
            images[0].signedIn(client);
          if (!stillHere()) return;
          await Promise.all(
            refused.map(async (image) => {
              const bytes = client && (await presence(client, image));
              if (
                (bytes !== "forbidden" && bytes !== "missing") ||
                !stillHere()
              )
                return;
              // A body the index confirms deleted is not waited for, before
              // or during the wait: nothing is left to take the picture out of.
              const body =
                handle === null || deletionConfirmed
                  ? null
                  : await holdBodyUntil(
                      handle,
                      () => pinnedDeletion() === true,
                    ).catch(() => null);
              try {
                if (stillHere())
                  removeArtifactImage(
                    mounted.current ? live.current.editor : null,
                    image,
                    body?.fragment ?? null,
                    bytes,
                  );
              } finally {
                body?.release();
              }
            }),
          );
          if (stillHere())
            reportArtifactImageFailure(
              error,
              refused.length === 1
                ? JSON.stringify([
                    "artifact-image",
                    epicId,
                    artifactId,
                    refused[0].attachmentHash,
                  ])
                : undefined,
            );
        };
        await retry(
          images,
          null,
          async (client, image) => {
            if (client !== image.client || !image.abortPending) {
              const next = await prepareBytes(client, image.bytes);
              image.client = client;
              image.operationId = next.operationId;
              image.abortPending = true;
            }
            const handle = registry.peek(epicId);
            const body =
              handle && (await holdBodyUntil(handle, refusalInFlight));
            try {
              await commitArtifactImageWithRetry((attempt) => {
                if (
                  !image.signedIn(client) ||
                  client !== currentClient() ||
                  handle !== registry.peek(epicId) ||
                  refusalInFlight()
                )
                  throw new DOMException("Paste interrupted", "AbortError");
                return operations.commit(
                  client,
                  artifactId,
                  image.operationId,
                  attempt,
                );
              }).finally(() => body?.release());
              image.abortPending = false;
            } catch (error) {
              if (
                error instanceof HostRpcError &&
                hostWriteFailureOutcome(error, client.getActiveHostId()) ===
                  "unknown"
              ) {
                // This Finish may have committed. Leave its operation alone.
                image.abortPending = false;
                if (
                  client.getActiveHostId() === POOL_HOST_ID &&
                  image.signedIn(client) &&
                  client.getRequestContextUserId() !== null &&
                  authorizesCloudCapability(useAuthStore.getState().status) &&
                  (await presence(client, image)) === "present"
                )
                  return;
              }
              throw error;
            }
          },
          {
            signedIn: images[0].signedIn,
            beforeWait: (pending) => {
              images.forEach(releaseImageSettlement);
              pending.forEach(finishWait);
            },
            onRefusal: refuse,
          },
        ).finally(() => {
          images.forEach(finishWait);
          releasePin();
          releaseTask();
        });
      };
      return {
        convert: async (
          files,
          signal,
        ): Promise<ComposerImageConversionResult<PreparedArtifactImage>> => {
          const press = capturePress();
          const owner =
            useAuthStore.getState().profile?.userId ??
            currentClient()?.getRequestContextUserId() ??
            null;
          const signedIn: PasteSignIn = (client) =>
            !writePressEnded(press) &&
            (client === null || client.getRequestContextUserId() === owner);
          const pictures = files.filter((file) =>
            file.type.startsWith("image/"),
          );
          const oversized = pictures.find(
            (file) => file.size > MAX_ARTIFACT_IMAGE_BYTES,
          );
          if (oversized)
            throw new Error(
              `${oversized.name || "Image"} exceeds the 30 MB artifact image limit.`,
            );
          const prepared: PreparedArtifactImage[] = [];
          try {
            for (const file of pictures) {
              signal.throwIfAborted();
              const bytes = new Uint8Array(await file.arrayBuffer());
              signal.throwIfAborted();
              prepared.push(
                await prepareWhenInsertable(
                  bytes,
                  file.name || "Image",
                  signal,
                  signedIn,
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
          await Promise.allSettled([
            settle(accepted),
            ...converted
              .filter((image) => !inserted.has(image))
              .map(abortImage),
          ]);
        },
        onRejected: (error, aborted) => {
          if (
            aborted ||
            (error instanceof DOMException && error.name === "AbortError")
          )
            return;
          reportArtifactImageFailure(error, undefined);
        },
      };
    }, [artifactId, epicId, capturePress, operations]);

  const insertAttrs = useCallback(
    (images: ReadonlyArray<PreparedArtifactImage>): number => {
      const body = admittedBody(live.current, images);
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
          const body = admittedBody(live.current, images);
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
    hostStarting: false,
  });
  return { supported: operations.supported, paste };
}
