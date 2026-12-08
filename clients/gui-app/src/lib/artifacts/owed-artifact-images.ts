import * as Y from "yjs";
import { ARTIFACT_IMAGE_PASTE_ID_ATTR } from "@/editor-core/nodes/image/artifact-image-node";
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

export { ARTIFACT_IMAGE_PASTE_ID_ATTR } from "@/editor-core/nodes/image/artifact-image-node";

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

function removeElement(element: Y.XmlElement): boolean {
  const parent = element.parent;
  if (!(parent instanceof Y.XmlFragment || parent instanceof Y.XmlElement))
    return false;
  const index = parent.toArray().indexOf(element);
  if (index < 0) return false;
  parent.delete(index, 1);
  return true;
}

export function removeArtifactImageByPasteId(
  fragment: Y.XmlFragment,
  pasteId: string,
): boolean {
  const image = findArtifactImageByPasteId(fragment, pasteId);
  return image !== null && removeElement(image);
}

/** Where an owed image was inserted, to aim at it once its pasteId is gone. */
export interface OwedArtifactImageAnchor {
  /** Inside the image node: resolves while the body keeps that item. */
  readonly node: Y.RelativePosition;
  /** At the top-level block that held it: outlives the image's own item. */
  readonly place: Y.RelativePosition;
}

/** `image`'s anchor, captured as it enters `fragment`. */
export function anchorArtifactImage(
  fragment: Y.XmlFragment,
  image: Y.XmlElement,
): OwedArtifactImageAnchor | null {
  const index = topLevelIndexOf(fragment, image);
  return index === null
    ? null
    : {
        node: Y.createRelativePositionFromTypeIndex(image, 0),
        place: Y.createRelativePositionFromTypeIndex(fragment, index),
      };
}

function topLevelIndexOf(
  fragment: Y.XmlFragment,
  element: Y.XmlElement,
): number | null {
  let block: unknown = element;
  while (block instanceof Y.XmlElement && block.parent !== fragment)
    block = block.parent;
  if (!(block instanceof Y.XmlElement)) return null;
  const index = fragment.toArray().indexOf(block);
  return index < 0 ? null : index;
}

/** What a rollback needs to find the image it removes. */
export type RefusedArtifactImage = Pick<
  OwedArtifactImage,
  "pasteId" | "src" | "anchor"
>;

/**
 * The node to remove for a refused image that no node names any more (a
 * writer that does not keep `pasteId` dropped it): of the images showing its
 * `src` that name no paste, since one that does is another owed image, the one
 * nearest where it was inserted.
 */
function aimedUnnamedImage(
  fragment: Y.XmlFragment,
  image: RefusedArtifactImage,
): Y.XmlElement | null {
  const eligible = artifactImageElements(fragment).filter(
    (element) =>
      element.getAttribute("src") === image.src &&
      (element.getAttribute(ARTIFACT_IMAGE_PASTE_ID_ATTR) ?? null) === null,
  );
  const last = eligible.at(-1) ?? null;
  const { doc } = fragment;
  if (last === null || image.anchor === null || doc === null) return last;
  const own: unknown = Y.createAbsolutePositionFromRelativePosition(
    image.anchor.node,
    doc,
  )?.type;
  const named = eligible.find((element) => element === own);
  if (named !== undefined) return named;
  const place = Y.createAbsolutePositionFromRelativePosition(
    image.anchor.place,
    doc,
  );
  if (place === null || place.type !== fragment) return last;
  const distance = (element: Y.XmlElement): number =>
    Math.abs((topLevelIndexOf(fragment, element) ?? Infinity) - place.index);
  return eligible.reduce((nearest, element) =>
    distance(element) < distance(nearest) ? element : nearest,
  );
}

/**
 * Whether `client`'s server holds the image's bytes. Read failures answer yes,
 * so a rollback that cannot tell never removes an image that may render.
 */
export function attachmentHeldBy(
  client: ArtifactImageClient,
  image: Pick<OwedArtifactImage, "epicId" | "artifactId" | "attachmentHash">,
): Promise<boolean> {
  if (client === null) return Promise.resolve(true);
  return client
    .request("epic.fetchArtifactAttachment", {
      epicId: image.epicId,
      artifactId: image.artifactId,
      hash: image.attachmentHash,
    })
    .then(
      (response) => response.ok,
      () => true,
    );
}

/**
 * Removes the image a refusal rolls back: the node naming its paste. When no
 * node does, every image at its `src` shows the same bytes, so one is removed
 * only if the server holds none of them, which leaves no working image behind;
 * the one removed is the nearest unnamed image to where it was inserted.
 */
export async function removeRefusedArtifactImage(
  fragment: Y.XmlFragment,
  image: RefusedArtifactImage,
  attachmentHeld: () => Promise<boolean>,
): Promise<void> {
  if (findArtifactImageByPasteId(fragment, image.pasteId) !== null) {
    rollbackAdmittedBodyWrite(() => {
      removeArtifactImageByPasteId(fragment, image.pasteId);
    });
    return;
  }
  if (await attachmentHeld()) return;
  rollbackAdmittedBodyWrite(() => {
    const target = aimedUnnamedImage(fragment, image);
    if (target !== null) removeElement(target);
  });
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
  /** Where it was inserted, when known; aims a rollback that lost the paste. */
  readonly anchor: OwedArtifactImageAnchor | null;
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
    !mayWrite(state, image)
  )
    return null;
  return { handle, client };
}

/** What a session must allow before the owner holds the body it writes. */
function mayWrite(state: OpenEpicState, image: OwedArtifactImage): boolean {
  return (
    isEditableRole(state.permissionRole) &&
    state.artifactRooms.readOnlyByArtifactId?.[image.artifactId] !== true
  );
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

/**
 * Whether the held body can take this write on that session now. `released`:
 * the session no longer lets this account write it, so the hold is given back
 * rather than kept on a body nothing shows.
 */
function bodyVerdict(
  serving: ServingSession,
  image: OwedArtifactImage,
): "writable" | "moved" | "gone" | "released" | null {
  if (!stillServes(serving, image)) return "moved";
  const state = serving.handle.store.getState();
  if (artifactGone(state, image)) return "gone";
  if (
    !Object.hasOwn(state.artifacts.byId, image.artifactId) ||
    !mayWrite(state, image)
  )
    return "released";
  const kind = state.artifacts.byId[image.artifactId].kind;
  return serverBodyStatus(serving.handle, state, image.artifactId, kind) ===
    "ready"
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

/** One commit of an image's bytes on one server. */
export type ArtifactImageCommitOutcome =
  | { readonly kind: "committed" }
  /** The task moved before the commit landed. */
  | { readonly kind: "moved" }
  /** The server holds no operation under this id, and no move explains it. */
  | { readonly kind: "lost" }
  | { readonly kind: "refused"; readonly error: Error };

/** A commit a tile started and handed over still running, and its server. */
export interface ArtifactImageFirstCommit {
  readonly outcome: Promise<ArtifactImageCommitOutcome>;
  readonly client: ArtifactImageClient;
}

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
  const outcome = await settleOwedArtifactImage(image, retryLost, null);
  for (const observer of observers) observer.settled(image, outcome);
  return outcome;
}

/**
 * {@link finishOwedArtifactImage} for an image whose tile closed while its
 * first commit still ran. That commit is awaited and decides the first round
 * on the server it went to, so the bytes are not sent again beside it, and a
 * second send's refusal can never remove an image the first one committed.
 */
export async function finishOwedArtifactImageAfter(
  image: OwedArtifactImage,
  first: ArtifactImageFirstCommit,
): Promise<OwedArtifactImageOutcome> {
  for (const observer of observers) observer.owed(image);
  const answer = await first.outcome;
  const outcome = await settleOwedArtifactImage(
    image,
    answer.kind !== "lost",
    answer.kind === "committed" || answer.kind === "refused"
      ? { answer, client: first.client }
      : null,
  );
  for (const observer of observers) observer.settled(image, outcome);
  return outcome;
}

interface AnsweredFirstCommit {
  readonly answer: Extract<
    ArtifactImageCommitOutcome,
    { kind: "committed" | "refused" }
  >;
  readonly client: ArtifactImageClient;
}

/** What carries from one round to the next. */
interface RoundState {
  /** One more `unknown-operation` with no move between may prepare again. */
  mayRetryLost: boolean;
  /** A tile's first commit, answered, not yet applied to a round. */
  first: AnsweredFirstCommit | null;
}

interface RoundResult {
  readonly outcome: RoundOutcome;
  readonly error: unknown;
}

/**
 * One round on a held body, as one admitted write: the commit, or the
 * carried answer of a commit a tile made on this server, then what its
 * outcome does to the node.
 */
async function settleRound(
  image: OwedArtifactImage,
  serving: ServingSession,
  fragment: Y.XmlFragment,
  state: RoundState,
): Promise<RoundResult> {
  // An answer from the server that holds the task now settles the first
  // round; one from a server the task has since left does not.
  const carried =
    state.first?.client === serving.client ? state.first.answer : null;
  state.first = null;
  const result =
    carried === null
      ? await commitRound(image, serving, fragment)
      : {
          outcome: carried.kind,
          error: carried.kind === "refused" ? carried.error : null,
        };
  if (result.outcome === "committed")
    clearArtifactImagePasteId(fragment, image.pasteId);
  if (
    result.outcome === "refused" ||
    (result.outcome === "lost" && !state.mayRetryLost)
  )
    await removeRefusedArtifactImage(fragment, image, () =>
      attachmentHeldBy(serving.client, image),
    );
  return result;
}

/**
 * Holds the body on `serving`, waits until it can be written, and runs one
 * round there. `again`: the session moved, stopped allowing the write, or
 * could not hold the body, before any round ran.
 */
async function roundOnHeldBody(
  image: OwedArtifactImage,
  serving: ServingSession,
  state: RoundState,
): Promise<RoundResult | "again"> {
  let hold: ArtifactBodyHold;
  try {
    hold = await holdArtifactBody(serving.handle, image.artifactId, "linger");
  } catch {
    await nextSessionChange(serving.handle);
    return "again";
  }
  try {
    const body = await untilAnswer(
      () => bodyVerdict(serving, image),
      () => serving.handle,
    );
    if (body === "gone") return { outcome: "removed", error: null };
    if (body !== "writable") return "again";
    if (!holdsImage(hold.fragment, image))
      return { outcome: "removed", error: null };
    const { fragment } = hold;
    return await runEpicWrite(() =>
      settleRound(image, serving, fragment, state),
    );
  } finally {
    hold.release();
  }
}

/** The outcome a round settles the image with, or null to go on. */
function settledBy(
  round: RoundResult,
  state: RoundState,
): OwedArtifactImageOutcome | null {
  switch (round.outcome) {
    case "committed":
    case "removed":
      return round.outcome;
    case "refused":
      reportArtifactImageFailure(round.error);
      return "refused";
    case "lost":
      if (!state.mayRetryLost) {
        reportArtifactImageFailure(round.error);
        return "refused";
      }
      state.mayRetryLost = false;
      return null;
    case "moved":
      state.mayRetryLost = true;
      return null;
  }
}

async function settleOwedArtifactImage(
  image: OwedArtifactImage,
  retryLost: boolean,
  answered: AnsweredFirstCommit | null,
): Promise<OwedArtifactImageOutcome> {
  const state: RoundState = { mayRetryLost: retryLost, first: answered };
  const registry = getOpenEpicRegistry();
  for (;;) {
    const serving = await untilAnswer(
      () => sessionVerdict(registry.peek(image.epicId), image),
      () => registry.peek(image.epicId),
    );
    if (serving === "gone") return "removed";
    const round = await roundOnHeldBody(image, serving, state);
    if (round === "again") continue;
    const settled = settledBy(round, state);
    if (settled !== null) return settled;
    // A failure with the same session still serving waits for something to
    // change rather than sending again at once.
    if (round.outcome === "moved" && stillServes(serving, image))
      await nextSessionChange(serving.handle);
  }
}
