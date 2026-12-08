import * as Y from "yjs";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { serverBodyStatus } from "@/components/epic-canvas/renderers/use-artifact-server-actions";
import {
  ArtifactImageOperationUnknownError,
  commitArtifactImageWithRetry,
} from "@/hooks/artifacts/commit-artifact-image-with-retry";
import {
  artifactImageOperationsOutsideReact as operations,
  type ArtifactImageClient,
  type ArtifactImagePreparation,
} from "@/hooks/artifacts/use-artifact-image-operations";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  holdArtifactBody,
  type ArtifactBodyHold,
} from "@/lib/epic-replica-reads";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  getEpicSessionHandleHostClient,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  rollbackAdmittedBodyWrite,
  runEpicWrite,
} from "@/lib/windows/unsynced-exit-fence";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * The image node attribute naming one pasted image until its bytes are
 * committed. It is set when the image enters the document and removed when
 * the commit lands, so a node that carries it is an image whose bytes are
 * still owed, and a rollback removes that node and never another copy of the
 * same image (`src` depends only on the bytes).
 */
export const ARTIFACT_IMAGE_PASTE_ID_ATTR = "pasteId";

export function artifactImageElements(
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

export function findArtifactImageByPasteId(
  fragment: Y.XmlFragment,
  pasteId: string,
): Y.XmlElement | null {
  return (
    artifactImageElements(fragment).find(
      (image) => image.getAttribute(ARTIFACT_IMAGE_PASTE_ID_ATTR) === pasteId,
    ) ?? null
  );
}

export function removeArtifactImageByPasteId(
  fragment: Y.XmlFragment,
  pasteId: string,
): boolean {
  const image = findArtifactImageByPasteId(fragment, pasteId);
  const parent = image?.parent;
  if (
    image === null ||
    !(parent instanceof Y.XmlFragment || parent instanceof Y.XmlElement)
  )
    return false;
  const index = parent.toArray().indexOf(image);
  if (index < 0) return false;
  parent.delete(index, 1);
  return true;
}

/** The commit landed: the node is an ordinary image from now on. */
export function clearArtifactImagePasteId(
  fragment: Y.XmlFragment,
  pasteId: string,
): void {
  rollbackAdmittedBodyWrite(() => {
    findArtifactImageByPasteId(fragment, pasteId)?.removeAttribute(
      ARTIFACT_IMAGE_PASTE_ID_ATTR,
    );
  });
}

/** Today's message for an image the server refused. */
export function reportArtifactImageFailure(error: unknown): void {
  reportableErrorToast(
    "Couldn't add the image to this artifact.",
    {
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

/** An image in an artifact's body whose bytes no server has committed yet. */
export interface OwedArtifactImage {
  readonly epicId: string;
  readonly artifactId: string;
  /** The account that pasted it; only its own sessions commit it. */
  readonly userId: string | null;
  readonly pasteId: string;
  readonly bytes: Uint8Array;
  readonly src: string;
  readonly alt: string;
  readonly attachmentHash: string;
  readonly mediaType: string;
}

/**
 * `removed`: the node left the body (the person deleted it) or the artifact or
 * task was deleted, so nothing is owed.
 */
export type OwedArtifactImageOutcome = "committed" | "refused" | "removed";

export interface OwedArtifactImageObserver {
  readonly owed: (image: OwedArtifactImage) => void;
  readonly settled: (
    image: OwedArtifactImage,
    outcome: OwedArtifactImageOutcome,
  ) => void;
}

const observers = new Set<OwedArtifactImageObserver>();

export function observeOwedArtifactImages(
  observer: OwedArtifactImageObserver,
): () => void {
  observers.add(observer);
  return () => {
    observers.delete(observer);
  };
}

interface ServingSession {
  readonly handle: OpenEpicStoreHandle;
  readonly client: NonNullable<ArtifactImageClient>;
}

function artifactGone(state: OpenEpicState, image: OwedArtifactImage): boolean {
  return (
    state.epicDeleted !== null ||
    Object.hasOwn(state.deletedArtifacts.byId, image.artifactId)
  );
}

/** A session of this account on the task, with a client that can write. */
function sessionVerdict(
  handle: OpenEpicStoreHandle | null,
  image: OwedArtifactImage,
): ServingSession | "gone" | null {
  if (handle === null || handle.userId !== image.userId) return null;
  const state = handle.store.getState();
  if (artifactGone(state, image)) return "gone";
  const client = getEpicSessionHandleHostClient(handle);
  if (
    client === null ||
    state.hostTransportStatus !== "open" ||
    !Object.hasOwn(state.artifacts.byId, image.artifactId) ||
    !isEditableRole(state.permissionRole)
  )
    return null;
  return { handle, client };
}

function stillServes(
  serving: ServingSession,
  image: OwedArtifactImage,
): boolean {
  return (
    getOpenEpicRegistry().peek(image.epicId) === serving.handle &&
    getEpicSessionHandleHostClient(serving.handle) === serving.client
  );
}

/** Whether the held body can take this write on that session now. */
function bodyVerdict(
  serving: ServingSession,
  image: OwedArtifactImage,
): "writable" | "moved" | "gone" | null {
  if (!stillServes(serving, image)) return "moved";
  const state = serving.handle.store.getState();
  if (artifactGone(state, image)) return "gone";
  if (!Object.hasOwn(state.artifacts.byId, image.artifactId)) return null;
  const kind = state.artifacts.byId[image.artifactId].kind;
  return serverBodyStatus(serving.handle, state, image.artifactId, kind) ===
    "ready" &&
    isEditableRole(state.permissionRole) &&
    state.artifactRooms.readOnlyByArtifactId?.[image.artifactId] !== true
    ? "writable"
    : null;
}

/**
 * Settles with `evaluate`'s first non-null answer, read now and again on every
 * change to the registry, the session controller or the session `watched`
 * names. No timer: an image waits for as long as nothing can take it.
 */
function untilAnswer<T>(
  evaluate: () => T | null,
  watched: () => OpenEpicStoreHandle | null,
): Promise<T> {
  return new Promise((resolve) => {
    let store: OpenEpicStoreHandle | null = null;
    let stopStore = (): void => undefined;
    let stopRegistry = (): void => undefined;
    let stopController = (): void => undefined;
    let settled = false;
    const check = (): void => {
      if (settled) return;
      const handle = watched();
      if (handle !== store) {
        stopStore();
        store = handle;
        stopStore =
          handle === null ? () => undefined : handle.store.subscribe(check);
      }
      const answer = evaluate();
      if (answer === null) return;
      settled = true;
      stopStore();
      stopRegistry();
      stopController();
      resolve(answer);
    };
    stopRegistry = getOpenEpicRegistry().subscribe(check);
    stopController = getEpicSessionController().subscribe(check);
    check();
  });
}

/** Settles on the next change to the registry, the controller or `handle`. */
function nextSessionChange(handle: OpenEpicStoreHandle): Promise<void> {
  let changed = false;
  return untilAnswer(
    () => {
      if (!changed) {
        changed = true;
        return null;
      }
      return true;
    },
    () => handle,
  ).then(() => undefined);
}

function holdsImage(
  fragment: Y.XmlFragment,
  image: OwedArtifactImage,
): boolean {
  return artifactImageElements(fragment).some(
    (element) => element.getAttribute("src") === image.src,
  );
}

type RoundOutcome = OwedArtifactImageOutcome | "moved" | "lost";

/**
 * Whether a pool Finish whose answer was lost applied: the bytes are there if
 * it did. Read through the requester that sent Finish, for its own account.
 */
async function poolHoldsBytes(
  client: NonNullable<ArtifactImageClient>,
  image: OwedArtifactImage,
  cause: unknown,
): Promise<boolean> {
  if (
    client.getActiveHostId() !== POOL_HOST_ID ||
    !(cause instanceof HostRpcError) ||
    hostWriteFailureOutcome(cause, POOL_HOST_ID) !== "unknown" ||
    image.userId === null ||
    client.getRequestContextUserId() !== image.userId ||
    !authorizesCloudCapability(useAuthStore.getState().status)
  )
    return false;
  return client
    .request("epic.fetchArtifactAttachment", {
      epicId: image.epicId,
      artifactId: image.artifactId,
      hash: image.attachmentHash,
    })
    .then(
      (response) => response.ok,
      () => false,
    );
}

async function commitRound(
  image: OwedArtifactImage,
  serving: ServingSession,
  fragment: Y.XmlFragment,
): Promise<{ readonly outcome: RoundOutcome; readonly error: unknown }> {
  const { client } = serving;
  const request = { epicId: image.epicId, artifactId: image.artifactId };
  const moved = (): boolean => !stillServes(serving, image);
  // A failure belongs to the move, not to the image, when the task has left
  // the server that answered, or its transport failed.
  const movedFrom = (cause: unknown): boolean =>
    moved() ||
    (cause instanceof HostRpcError &&
      hostWriteFailureOutcome(cause, client.getActiveHostId()) !== "refused");
  let preparation: ArtifactImagePreparation;
  try {
    preparation = await operations.prepareBytes(
      client,
      image.epicId,
      image.bytes,
    );
  } catch (cause) {
    return { outcome: movedFrom(cause) ? "moved" : "refused", error: cause };
  }
  try {
    await commitArtifactImageWithRetry((attempt) =>
      operations.commit(client, request, preparation.operationId, attempt),
    );
    // A commit that landed after the task left answers for a server that no
    // longer holds the body: the next one takes the bytes too.
    return { outcome: moved() ? "moved" : "committed", error: null };
  } catch (cause) {
    if (moved()) return { outcome: "moved", error: cause };
    if (cause instanceof ArtifactImageOperationUnknownError)
      return { outcome: "lost", error: cause };
    if (movedFrom(cause)) {
      const verified = await poolHoldsBytes(client, image, cause);
      return verified && !moved()
        ? { outcome: "committed", error: null }
        : { outcome: "moved", error: cause };
    }
    void operations
      .abort(client, request, preparation.operationId)
      .catch(() => {});
    // Retries ran out because the image is gone, not because it was refused.
    if (!holdsImage(fragment, image))
      return { outcome: "removed", error: null };
    return { outcome: "refused", error: cause };
  }
}

/**
 * Commits an image that is already in the body on whichever server holds the
 * task once one can take it, independent of any tile: closing or evicting the
 * tile that pasted it neither aborts nor removes it.
 *
 * Each round holds the body itself, waits until that session can write it,
 * prepares the kept bytes on the serving client and commits them. `src`
 * depends only on the bytes, so the commit changes no document. A move,
 * including one that starts while a commit is in flight, restarts the round
 * on the next server. Only a refusal by the server that holds the task
 * removes the node, aimed by its `pasteId`, and shows today's message. The
 * image is settled as removed only when no image with its `src` is left, since
 * a writer that does not keep `pasteId` may have dropped it.
 *
 * `retryLost`: whether one `unknown-operation` with no move between may still
 * prepare again; false when the caller's own commit already got one.
 */
export async function finishOwedArtifactImage(
  image: OwedArtifactImage,
  retryLost: boolean,
): Promise<OwedArtifactImageOutcome> {
  for (const observer of observers) observer.owed(image);
  const outcome = await settleOwedArtifactImage(image, retryLost);
  for (const observer of observers) observer.settled(image, outcome);
  return outcome;
}

async function settleOwedArtifactImage(
  image: OwedArtifactImage,
  retryLost: boolean,
): Promise<OwedArtifactImageOutcome> {
  let mayRetryLost = retryLost;
  for (;;) {
    const registry = getOpenEpicRegistry();
    const serving = await untilAnswer(
      () => sessionVerdict(registry.peek(image.epicId), image),
      () => registry.peek(image.epicId),
    );
    if (serving === "gone") return "removed";
    let hold: ArtifactBodyHold;
    try {
      hold = await holdArtifactBody(serving.handle, image.artifactId, "linger");
    } catch {
      await nextSessionChange(serving.handle);
      continue;
    }
    let outcome: RoundOutcome;
    let error: unknown = null;
    try {
      const body = await untilAnswer(
        () => bodyVerdict(serving, image),
        () => serving.handle,
      );
      if (body === "gone") return "removed";
      if (body === "moved") continue;
      if (!holdsImage(hold.fragment, image)) return "removed";
      const fragment = hold.fragment;
      const round = await runEpicWrite(async () => {
        const result = await commitRound(image, serving, fragment);
        if (result.outcome === "committed")
          clearArtifactImagePasteId(fragment, image.pasteId);
        if (
          result.outcome === "refused" ||
          (result.outcome === "lost" && !mayRetryLost)
        )
          rollbackAdmittedBodyWrite(() => {
            removeArtifactImageByPasteId(fragment, image.pasteId);
          });
        return result;
      });
      outcome = round.outcome;
      error = round.error;
    } finally {
      hold.release();
    }
    switch (outcome) {
      case "committed":
      case "removed":
        return outcome;
      case "refused":
        reportArtifactImageFailure(error);
        return "refused";
      case "lost":
        if (!mayRetryLost) {
          reportArtifactImageFailure(error);
          return "refused";
        }
        mayRetryLost = false;
        continue;
      case "moved":
        mayRetryLost = true;
        // The same session still serving waits for something to change
        // rather than sending again at once.
        if (stillServes(serving, image))
          await nextSessionChange(serving.handle);
        continue;
    }
  }
}
