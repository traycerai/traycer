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
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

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

type ServingVerdict = ServingSession | "gone" | null;

function servingVerdict(
  handle: OpenEpicStoreHandle | null,
  image: OwedArtifactImage,
): ServingVerdict {
  if (handle === null || handle.userId !== image.userId) return null;
  const state = handle.store.getState();
  if (
    state.epicDeleted !== null ||
    Object.hasOwn(state.deletedArtifacts.byId, image.artifactId)
  )
    return "gone";
  const kind = Object.hasOwn(state.artifacts.byId, image.artifactId)
    ? state.artifacts.byId[image.artifactId].kind
    : null;
  const client = getEpicSessionHandleHostClient(handle);
  if (
    kind === null ||
    client === null ||
    serverBodyStatus(handle, state, image.artifactId, kind) !== "ready" ||
    !isEditableRole(state.permissionRole) ||
    state.artifactRooms.readOnlyByArtifactId?.[image.artifactId] === true
  )
    return null;
  return { handle, client };
}

/** Settles on the next change to the registry, the controller or `handle`. */
function nextSessionChange(handle: OpenEpicStoreHandle): Promise<void> {
  return new Promise((resolve) => {
    const stops: Array<() => void> = [];
    const changed = (): void => {
      for (const stop of stops) stop();
      resolve();
    };
    stops.push(
      getOpenEpicRegistry().subscribe(changed),
      getEpicSessionController().subscribe(changed),
      handle.store.subscribe(changed),
    );
  });
}

/**
 * Settles on the edge where a session of this account can write the body,
 * reading the registry, the session controller and that session's store. No
 * timer: the image waits for as long as no server holds the task.
 */
function untilServing(
  image: OwedArtifactImage,
): Promise<ServingSession | "gone"> {
  return new Promise((resolve) => {
    const registry = getOpenEpicRegistry();
    let watched: OpenEpicStoreHandle | null = null;
    let stopStore = (): void => undefined;
    let stopRegistry = (): void => undefined;
    let stopController = (): void => undefined;
    let settled = false;
    const check = (): void => {
      if (settled) return;
      const handle = registry.peek(image.epicId);
      if (handle !== watched) {
        stopStore();
        watched = handle;
        stopStore =
          handle === null ? () => undefined : handle.store.subscribe(check);
      }
      const verdict = servingVerdict(handle, image);
      if (verdict === null) return;
      settled = true;
      stopStore();
      stopRegistry();
      stopController();
      resolve(verdict);
    };
    stopRegistry = registry.subscribe(check);
    stopController = getEpicSessionController().subscribe(check);
    check();
  });
}

type RoundOutcome = OwedArtifactImageOutcome | "moved" | "lost";

async function commitRound(
  image: OwedArtifactImage,
  serving: ServingSession,
  fragment: Y.XmlFragment,
): Promise<{ readonly outcome: RoundOutcome; readonly error: unknown }> {
  const { client } = serving;
  const request = { epicId: image.epicId, artifactId: image.artifactId };
  const moved = (): boolean =>
    getOpenEpicRegistry().peek(image.epicId) !== serving.handle ||
    getEpicSessionHandleHostClient(serving.handle) !== client;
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
    return { outcome: "committed", error: null };
  } catch (cause) {
    if (moved()) return { outcome: "moved", error: cause };
    if (cause instanceof ArtifactImageOperationUnknownError)
      return { outcome: "lost", error: cause };
    if (movedFrom(cause)) {
      if (
        client.getActiveHostId() === POOL_HOST_ID &&
        cause instanceof HostRpcError &&
        hostWriteFailureOutcome(cause, POOL_HOST_ID) === "unknown" &&
        image.userId !== null &&
        client.getRequestContextUserId() === image.userId &&
        authorizesCloudCapability(useAuthStore.getState().status)
      ) {
        // The answer was lost; the bytes are there if that server applied it.
        const verified = await client
          .request("epic.fetchArtifactAttachment", {
            ...request,
            hash: image.attachmentHash,
          })
          .then(
            (response) => response.ok,
            () => false,
          );
        if (verified) return { outcome: "committed", error: null };
      }
      return { outcome: "moved", error: cause };
    }
    void operations
      .abort(client, request, preparation.operationId)
      .catch(() => {});
    // Retries ran out because the node is gone, not because it was refused.
    if (findArtifactImageByPasteId(fragment, image.pasteId) === null)
      return { outcome: "removed", error: null };
    return { outcome: "refused", error: cause };
  }
}

/**
 * Commits an image that is already in the body on whichever server holds the
 * task once one can take it, independent of any tile: closing or evicting the
 * tile that pasted it neither aborts nor removes it.
 *
 * Each round holds the body, prepares the kept bytes on the serving client and
 * commits them. `src` depends only on the bytes, so the commit changes no
 * document. A move restarts the round on the next server. Only a refusal by
 * the server that holds the task removes the node, by its `pasteId`, and shows
 * today's message.
 */
export async function finishOwedArtifactImage(
  image: OwedArtifactImage,
): Promise<OwedArtifactImageOutcome> {
  for (const observer of observers) observer.owed(image);
  const outcome = await settleOwedArtifactImage(image);
  for (const observer of observers) observer.settled(image, outcome);
  return outcome;
}

async function settleOwedArtifactImage(
  image: OwedArtifactImage,
): Promise<OwedArtifactImageOutcome> {
  let mayRetryLost = true;
  for (;;) {
    const serving = await untilServing(image);
    if (serving === "gone") return "removed";
    let hold: ArtifactBodyHold;
    try {
      hold = await holdArtifactBody(serving.handle, image.artifactId, "linger");
    } catch {
      await nextSessionChange(serving.handle);
      continue;
    }
    try {
      if (findArtifactImageByPasteId(hold.fragment, image.pasteId) === null)
        return "removed";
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
      switch (round.outcome) {
        case "committed":
        case "removed":
          return round.outcome;
        case "refused":
          reportArtifactImageFailure(round.error);
          return "refused";
        case "lost":
          if (!mayRetryLost) {
            reportArtifactImageFailure(round.error);
            return "refused";
          }
          mayRetryLost = false;
          continue;
        case "moved":
          mayRetryLost = true;
          break;
      }
    } finally {
      hold.release();
    }
    // A failure with the same session still serving waits for something to
    // change rather than sending again at once.
    if (
      getOpenEpicRegistry().peek(image.epicId) === serving.handle &&
      getEpicSessionHandleHostClient(serving.handle) === serving.client
    )
      await nextSessionChange(serving.handle);
  }
}
