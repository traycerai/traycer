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
import { setEpicDraftHeld } from "@/lib/epics/epic-draft-guard";
import {
  holdArtifactBody,
  type ArtifactBodyHold,
} from "@/lib/epic-replica-reads";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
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

function imagesAt(fragment: Y.XmlFragment, src: string): Y.XmlElement[] {
  return artifactImageElements(fragment).filter(
    (element) => element.getAttribute("src") === src,
  );
}

/**
 * Removes every image showing `src`. `src` depends only on the bytes, so
 * these are every copy of one picture, and none of them renders unless the
 * server holds those bytes. Returns the elements removed.
 */
export function removeArtifactImagesAt(
  fragment: Y.XmlFragment,
  src: string,
): Y.XmlElement[] {
  const removed: Y.XmlElement[] = [];
  for (const image of imagesAt(fragment, src)) {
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
type AttachmentPresence = "present" | "missing" | "unknown";

/**
 * Asks `client`'s server for the bytes at the image's hash in its artifact.
 * `missing` is definite only from a server that tells it apart from bytes it
 * is still fetching (`1.1`); a `1.0` server, or a read that failed, says
 * nothing either way. It reads the bytes themselves, as no call answers
 * existence alone, which is why only a refusal or a lost answer asks.
 */
async function attachmentPresence(
  client: NonNullable<ArtifactImageClient>,
  image: Pick<OwedArtifactImage, "epicId" | "artifactId" | "attachmentHash">,
): Promise<AttachmentPresence> {
  const hostId = client.getActiveHostId();
  try {
    const response = await client.request("epic.fetchArtifactAttachment", {
      epicId: image.epicId,
      artifactId: image.artifactId,
      hash: image.attachmentHash,
    });
    if (response.ok || response.reason === "downloading") return "present";
    const version =
      hostId === null
        ? null
        : readNegotiatedMethodVersion(hostId, "epic.fetchArtifactAttachment");
    return version !== null &&
      version !== false &&
      (version.major > 1 || version.minor >= 1)
      ? "missing"
      : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Whether a refused image's bytes may be on `client`'s server: anything but
 * a definite `missing` says they may, so a refusal never removes a picture
 * that renders.
 */
export async function attachmentHeldBy(
  client: ArtifactImageClient,
  image: Pick<OwedArtifactImage, "epicId" | "artifactId" | "attachmentHash">,
): Promise<boolean> {
  if (client === null) return true;
  return (await attachmentPresence(client, image)) !== "missing";
}

/**
 * The refusal rule, for the tile's refusal and the owner's alike: when the
 * server may hold the bytes, every image at `src` renders, so nothing is
 * removed; otherwise every image at `src` is removed, since none of them can.
 * Returns the elements removed.
 */
async function removeRefusedArtifactImages(
  fragment: Y.XmlFragment,
  src: string,
  attachmentHeld: () => Promise<boolean>,
): Promise<Y.XmlElement[]> {
  if (await attachmentHeld()) return [];
  let removed: Y.XmlElement[] = [];
  rollbackAdmittedBodyWrite(() => {
    removed = removeArtifactImagesAt(fragment, src);
  });
  return removed;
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

/**
 * Bytes this app owes an artifact's body: an image showing them is in the
 * body, and no server has committed them yet. One per picture: two pastes of
 * the same bytes into one artifact are one owed image.
 */
export interface OwedArtifactImage {
  readonly epicId: string;
  readonly artifactId: string;
  /** The account that pasted it; only its own sessions commit it. */
  readonly userId: string | null;
  readonly bytes: Uint8Array;
  readonly src: string;
  readonly attachmentHash: string;
}

/**
 * `removed`: no image at its `src` is left in the body (the person deleted
 * it), so nothing is owed.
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

/**
 * Why a session settles an owed image refused without trying it: this
 * account lost the task, the task or artifact was deleted, or the artifact's
 * body was refused for good.
 */
function terminalRefusal(
  state: OpenEpicState,
  image: OwedArtifactImage,
): Error | null {
  if (state.accessLost)
    return new Error("You no longer have access to this task.");
  if (
    state.epicDeleted !== null ||
    Object.hasOwn(state.deletedArtifacts.byId, image.artifactId)
  )
    return new Error("The artifact was deleted.");
  if (
    state.artifactRooms.terminalRefusalByArtifactId?.[image.artifactId] === true
  )
    return new Error("The artifact can't be edited.");
  return null;
}

/** A server whose body this account may not write, so a later one must. */
interface ReadOnlyServer {
  readonly handle: OpenEpicStoreHandle;
  readonly client: NonNullable<ArtifactImageClient>;
}

/**
 * A session of this account on the task, with a client, other than the one
 * last found read-only; a terminal refusal; or `null` to keep waiting.
 */
function sessionVerdict(
  handle: OpenEpicStoreHandle | null,
  image: OwedArtifactImage,
  readOnly: ReadOnlyServer | null,
): ServingSession | Error | null {
  if (handle === null || handle.userId !== image.userId) return null;
  const state = handle.store.getState();
  const refusal = terminalRefusal(state, image);
  if (refusal !== null) return refusal;
  const client = getEpicSessionHandleHostClient(handle);
  if (
    client === null ||
    state.hostTransportStatus !== "open" ||
    !Object.hasOwn(state.artifacts.byId, image.artifactId) ||
    (readOnly?.handle === handle && readOnly.client === client)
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

/**
 * Whether the held body is served on that session now. A read-only body is
 * served too: the server's own answer decides whether it takes the bytes.
 */
function bodyVerdict(
  serving: ServingSession,
  image: OwedArtifactImage,
): "ready" | "moved" | Error | null {
  if (!stillServes(serving, image)) return "moved";
  const state = serving.handle.store.getState();
  const refusal = terminalRefusal(state, image);
  if (refusal !== null) return refusal;
  if (!Object.hasOwn(state.artifacts.byId, image.artifactId)) return "moved";
  const kind = state.artifacts.byId[image.artifactId].kind;
  return serverBodyStatus(serving.handle, state, image.artifactId, kind) ===
    "ready"
    ? "ready"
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
  return imagesAt(fragment, image.src).length > 0;
}

/**
 * How one round ended. `moved`: the task left the server, or its transport
 * failed, before the bytes landed. `lost`: the server holds no operation
 * under the id it prepared, and no move explains it. `read-only`: this server
 * does not let this account write the task.
 */
type RoundOutcome = OwedArtifactImageOutcome | "moved" | "lost" | "read-only";

interface RoundResult {
  readonly outcome: RoundOutcome;
  readonly error: unknown;
}

function isReadOnlyAnswer(cause: unknown): boolean {
  return cause instanceof HostRpcError && cause.code === "E_EPIC_READ_ONLY";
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
  return (await attachmentPresence(client, image)) === "present";
}

/** Prepares and commits the bytes on the serving client. */
async function commitRound(
  image: OwedArtifactImage,
  serving: ServingSession,
  fragment: Y.XmlFragment,
): Promise<RoundResult> {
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
    if (movedFrom(cause)) return { outcome: "moved", error: cause };
    if (isReadOnlyAnswer(cause)) return { outcome: "read-only", error: cause };
    return { outcome: "refused", error: cause };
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
    if (isReadOnlyAnswer(cause)) return { outcome: "read-only", error: cause };
    // Retries ran out because the image is gone, not because it was refused.
    if (!holdsImage(fragment, image))
      return { outcome: "removed", error: null };
    return { outcome: "refused", error: cause };
  }
}

/**
 * One round on a held body, as one admitted write: the commit, then what a
 * refusal does to the body. A body this account may not write keeps every
 * image, since none can be removed from it.
 */
async function settleRound(
  image: OwedArtifactImage,
  serving: ServingSession,
  fragment: Y.XmlFragment,
): Promise<RoundResult> {
  const result = await commitRound(image, serving, fragment);
  const readOnlyBody =
    serving.handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
      image.artifactId
    ] === true;
  if (result.outcome === "refused" && !readOnlyBody)
    await removeRefusedArtifactImages(fragment, image.src, () =>
      attachmentHeldBy(serving.client, image),
    );
  return result;
}

/**
 * Holds the body on `serving`, waits until it is served, and runs one round
 * there. `again`: the session moved, or could not hold the body, before any
 * round ran.
 */
async function roundOnHeldBody(
  image: OwedArtifactImage,
  serving: ServingSession,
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
    if (body instanceof Error) return { outcome: "refused", error: body };
    if (body === "moved") return "again";
    if (!holdsImage(hold.fragment, image))
      return { outcome: "removed", error: null };
    const { fragment } = hold;
    return await runEpicWrite(() => settleRound(image, serving, fragment));
  } finally {
    hold.release();
  }
}

/**
 * Residency while a session that can write serves: the session controller
 * keeps it built, and parking leaves it, so the image is committed without
 * the person reopening the task. Released while waiting for another server.
 */
function owedImageDemand(key: string, epicId: string): () => void {
  const release = getEpicSessionController().holdOwedWrite(epicId);
  setEpicDraftHeld(epicId, key, true);
  return () => {
    setEpicDraftHeld(epicId, key, false);
    release();
  };
}

function owedImageKey(image: OwedArtifactImage): string {
  return [
    "owed-artifact-image",
    image.epicId,
    image.artifactId,
    image.userId ?? "",
    image.attachmentHash,
  ].join("\u0000");
}

const owing = new Map<string, Promise<OwedArtifactImageOutcome>>();

/**
 * Commits an image that is already in the body on whichever server holds the
 * task once one can take it, independent of any tile: closing or evicting the
 * tile that pasted it neither aborts nor removes it. An image whose bytes are
 * already owed joins that one, since one commit serves every copy.
 *
 * Each round waits for a session of this account, holds the body, prepares
 * the kept bytes on the serving client and commits them; a commit changes no
 * document. A move, an operation the server lost, or a server that does not
 * let this account write the task, sends the next round to the next session.
 * Only a refusal settles it refused, with today's message once: a refusal of
 * the bytes or the body, which covers every copy, removes every image at its
 * `src` unless the server may hold those bytes.
 */
export function finishOwedArtifactImage(
  image: OwedArtifactImage,
): Promise<OwedArtifactImageOutcome> {
  const key = owedImageKey(image);
  const joined = owing.get(key);
  if (joined !== undefined) return joined;
  for (const observer of observers) observer.owed(image);
  const outcome = settleOwedArtifactImage(key, image).then((settled) => {
    owing.delete(key);
    for (const observer of observers) observer.settled(image, settled);
    return settled;
  });
  owing.set(key, outcome);
  return outcome;
}

/** The outcome a round settles the image with, or null to go on. */
function settledBy(round: RoundResult): OwedArtifactImageOutcome | null {
  switch (round.outcome) {
    case "committed":
    case "removed":
      return round.outcome;
    case "refused":
      reportArtifactImageFailure(round.error);
      return "refused";
    case "lost":
    case "moved":
    case "read-only":
      return null;
  }
}

async function settleOwedArtifactImage(
  key: string,
  image: OwedArtifactImage,
): Promise<OwedArtifactImageOutcome> {
  const registry = getOpenEpicRegistry();
  let readOnly: ReadOnlyServer | null = null;
  let demand: (() => void) | null = null;
  let lostHere = false;
  const releaseDemand = (): void => {
    demand?.();
    demand = null;
  };
  try {
    for (;;) {
      const serving = await untilAnswer(
        () => sessionVerdict(registry.peek(image.epicId), image, readOnly),
        () => registry.peek(image.epicId),
      );
      if (serving instanceof Error) {
        reportArtifactImageFailure(serving);
        return "refused";
      }
      demand ??= owedImageDemand(key, image.epicId);
      const round = await roundOnHeldBody(image, serving);
      if (round === "again") continue;
      const settled = settledBy(round);
      if (settled !== null) return settled;
      if (round.outcome === "read-only") {
        // Waits for a different server, without keeping this one resident
        // for bytes it does not take.
        readOnly = serving;
        releaseDemand();
        continue;
      }
      // A lost operation prepares again at once, then waits for the session
      // to change before each further try.
      const waits =
        stillServes(serving, image) && (round.outcome === "moved" || lostHere);
      lostHere = round.outcome === "lost";
      if (waits) await nextSessionChange(serving.handle);
    }
  } finally {
    releaseDemand();
  }
}
