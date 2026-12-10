import * as Y from "yjs";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { serverBodyStatus } from "@/components/epic-canvas/renderers/use-artifact-server-actions";
import {
  ArtifactImageOperationUnknownError,
  commitArtifactImageWithRetry,
} from "@/hooks/artifacts/commit-artifact-image-with-retry";
import {
  ArtifactImagePrepareRefusal,
  artifactImageOperationsOutsideReact as operations,
  type ArtifactImageClient,
  type ArtifactImagePreparation,
} from "@/hooks/artifacts/use-artifact-image-operations";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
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
import type { RestoredRendererEdit } from "@/stores/epics/open-epic/runtime/worker/named-body-obligations";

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

interface ServingSession {
  readonly handle: OpenEpicStoreHandle;
  readonly client: NonNullable<ArtifactImageClient>;
}

/**
 * The body's last lane on this server refused it for good: a fact about that
 * server's lane, not a deletion, so the image waits for a serving change.
 */
function laneRefused(state: OpenEpicState, artifactId: string): boolean {
  return state.artifactRooms.terminalRefusalByArtifactId?.[artifactId] === true;
}

/** A server whose answer to a tile's first commit was read-only. */
interface ReadOnlyServer {
  readonly handle: OpenEpicStoreHandle;
  readonly client: NonNullable<ArtifactImageClient>;
}

/**
 * A session of this account on the task, with a client; a terminal refusal;
 * or `null` to keep waiting.
 */
function sessionVerdict(
  handle: OpenEpicStoreHandle | null,
  image: OwedArtifactImage,
): ServingSession | Error | null {
  if (handle === null || handle.userId !== image.userId) return null;
  const state = handle.store.getState();
  const refusal = artifactImageRefusal({
    state,
    artifactId: image.artifactId,
  });
  if (refusal !== null) return refusal;
  const client = getEpicSessionHandleHostClient(handle);
  if (
    client === null ||
    state.hostTransportStatus !== "open" ||
    !Object.hasOwn(state.artifacts.byId, image.artifactId) ||
    laneRefused(state, image.artifactId)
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
  const refusal = artifactImageRefusal({
    state,
    artifactId: image.artifactId,
  });
  if (refusal !== null) return refusal;
  // A lane refused for good lets the body go: the image waits for a serving
  // change at the session check.
  if (
    !Object.hasOwn(state.artifacts.byId, image.artifactId) ||
    laneRefused(state, image.artifactId)
  )
    return "moved";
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

/**
 * Settles `"changed"` when the serving pair changes - the registry holds
 * another session, the session has another client, or its transport left
 * "open" and came back - or `"elapsed"` after `delayMs`. Any other change to
 * the task (a chat delta, an artifact update) is not one: sending the bytes
 * again on the same healthy session waits for the delay.
 */
function nextServingChange(
  serving: ServingSession,
  image: OwedArtifactImage,
  delayMs: number | null,
): Promise<"changed" | "elapsed"> {
  return new Promise((resolve) => {
    let transportLeft = false;
    let settled = false;
    const stops: (() => void)[] = [];
    const settle = (why: "changed" | "elapsed"): void => {
      if (settled) return;
      settled = true;
      for (const stop of stops) stop();
      resolve(why);
    };
    const check = (): void => {
      if (!stillServes(serving, image)) {
        settle("changed");
        return;
      }
      const open =
        serving.handle.store.getState().hostTransportStatus === "open";
      if (!open) transportLeft = true;
      else if (transportLeft) settle("changed");
    };
    if (delayMs !== null) {
      const timer = setTimeout(() => settle("elapsed"), delayMs);
      stops.push(() => clearTimeout(timer));
    }
    stops.push(
      getOpenEpicRegistry().subscribe(check),
      getEpicSessionController().subscribe(check),
      serving.handle.store.subscribe(check),
    );
    check();
  });
}

/** The wait before sending again on the same session: 2 s, doubling to 5 min. */
const RETRY_FIRST_DELAY_MS = 2_000;
const RETRY_MAX_DELAY_MS = 5 * 60_000;

function holdsImage(
  fragment: Y.XmlFragment,
  image: OwedArtifactImage,
): boolean {
  return imagesAt(fragment, image.src).length > 0;
}

/**
 * How one round ended. `moved`: the task left the server, or its transport
 * failed, before the bytes landed. `lost`: the server holds no operation
 * under the id it prepared, and no move explains it. `read-only`: this
 * server's copy of the task cannot take a write now, which is a fact about
 * that server, not about the account. `unavailable`: this server cannot take
 * the bytes now (it is out of memory for them, its storage failed, it failed,
 * or the commit did not converge in time), which says nothing about the
 * picture.
 */
type RoundOutcome =
  | OwedArtifactImageOutcome
  | "moved"
  | "lost"
  | "read-only"
  | "unavailable";

interface RoundResult {
  readonly outcome: RoundOutcome;
  readonly error: unknown;
}

/** This server's copy of the task cannot take a write now. */
export function isReadOnlyAnswer(cause: unknown): boolean {
  return cause instanceof HostRpcError && cause.code === "E_EPIC_READ_ONLY";
}

/**
 * A Prepare refusal about the server, not the picture: it is out of memory
 * for the bytes now, or its storage failed. Only a picture it cannot read,
 * or one too large, is refused.
 */
function isServerUnavailableAnswer(cause: unknown): boolean {
  return (
    cause instanceof ArtifactImagePrepareRefusal &&
    (cause.state === "budget-exceeded" || cause.state === "io-error")
  );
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

/**
 * A failure belongs to the move, not to the image, when the task has left the
 * server that answered, or its transport failed.
 */
function movedFrom(
  serving: ServingSession,
  image: OwedArtifactImage,
  cause: unknown,
): boolean {
  return (
    !stillServes(serving, image) ||
    (cause instanceof HostRpcError &&
      hostWriteFailureOutcome(cause, serving.client.getActiveHostId()) !==
        "refused")
  );
}

/** Answers that refuse a picture whichever server gives them. */
const PICTURE_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "E_INVALID_ARGUMENT",
]);

/**
 * An answer about an owed picture: a server's failure to Prepare or commit it,
 * or the task as a session of this account holds it.
 */
type ArtifactImageAnswer =
  | { readonly error: unknown }
  | { readonly state: OpenEpicState; readonly artifactId: string };

/**
 * The one place that decides between refusing an owed picture and waiting:
 * the refusal to report, or `null` to wait. Terminal: a refusal of the
 * picture itself (any Prepare refusal but the server being out of room or
 * failing), `FORBIDDEN` (this account can no longer edit the task),
 * `E_INVALID_ARGUMENT`, the task lost to this account, or the task or artifact
 * deleted. Every other answer waits and the image stays owed: a read-only
 * copy, a lane refused for good, a server failure or a commit that did not
 * converge.
 */
export function artifactImageRefusal(
  answer: ArtifactImageAnswer,
): Error | null {
  if ("error" in answer) {
    const { error } = answer;
    const terminal =
      error instanceof ArtifactImagePrepareRefusal
        ? !isServerUnavailableAnswer(error)
        : error instanceof HostRpcError &&
          PICTURE_REFUSAL_CODES.has(error.code);
    return terminal && error instanceof Error ? error : null;
  }
  const { state, artifactId } = answer;
  if (state.accessLost)
    return new Error("You no longer have access to this task.");
  if (
    state.epicDeleted !== null ||
    Object.hasOwn(state.deletedArtifacts.byId, artifactId)
  )
    return new Error("The artifact was deleted.");
  return null;
}

/** Sends the kept bytes to the serving client, or says why it took none. */
async function prepareRound(
  image: OwedArtifactImage,
  serving: ServingSession,
): Promise<ArtifactImagePreparation | RoundResult> {
  try {
    return await operations.prepareBytes(
      { client: serving.client, owner: image.userId },
      image.epicId,
      image.bytes,
    );
  } catch (cause) {
    if (movedFrom(serving, image, cause))
      return { outcome: "moved", error: cause };
    if (isReadOnlyAnswer(cause)) return { outcome: "read-only", error: cause };
    return {
      outcome:
        artifactImageRefusal({ error: cause }) === null
          ? "unavailable"
          : "refused",
      error: cause,
    };
  }
}

/** Commits a prepared operation on the serving client. */
async function commitPrepared(
  image: OwedArtifactImage,
  serving: ServingSession,
  fragment: Y.XmlFragment,
  preparation: ArtifactImagePreparation,
): Promise<RoundResult> {
  const { client } = serving;
  const sender = { client, owner: image.userId };
  const request = { epicId: image.epicId, artifactId: image.artifactId };
  const moved = (): boolean => !stillServes(serving, image);
  try {
    await commitArtifactImageWithRetry((attempt) =>
      operations.commit(sender, request, preparation.operationId, attempt),
    );
    // A commit that landed after the task left answers for a server that no
    // longer holds the body: the next one takes the bytes too.
    return { outcome: moved() ? "moved" : "committed", error: null };
  } catch (cause) {
    if (moved()) return { outcome: "moved", error: cause };
    if (cause instanceof ArtifactImageOperationUnknownError)
      return { outcome: "lost", error: cause };
    if (movedFrom(serving, image, cause)) {
      const verified = await poolHoldsBytes(client, image, cause);
      return verified && !moved()
        ? { outcome: "committed", error: null }
        : { outcome: "moved", error: cause };
    }
    void operations
      .abort(sender, request, preparation.operationId)
      .catch(() => {});
    if (isReadOnlyAnswer(cause)) return { outcome: "read-only", error: cause };
    // Retries ran out because the image is gone, not because it was refused.
    if (!holdsImage(fragment, image))
      return { outcome: "removed", error: null };
    return {
      outcome:
        artifactImageRefusal({ error: cause }) === null
          ? "unavailable"
          : "refused",
      error: cause,
    };
  }
}

/**
 * One round on a held body. Prepare sends the bytes and can take minutes, but
 * changes no document, so it runs outside any admitted write and an exit
 * never waits for it: an exit that cuts it off leaves an operation the server
 * expires, and the image owed. Only the commit, and a refusal's removal from
 * the body, are admitted writes. A body this account may not write keeps
 * every image, since none can be removed from it.
 */
async function settleRound(
  image: OwedArtifactImage,
  serving: ServingSession,
  fragment: Y.XmlFragment,
): Promise<RoundResult> {
  const prepared = await prepareRound(image, serving);
  const result =
    "outcome" in prepared
      ? prepared
      : await runEpicWrite(() =>
          commitPrepared(image, serving, fragment, prepared),
        );
  const readOnlyBody =
    serving.handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
      image.artifactId
    ] === true;
  if (result.outcome !== "refused" || readOnlyBody) return result;
  // The presence read is a read: only the removal waits on an exit. It can
  // wait on a held exit, so it removes nothing from a body the task has left
  // meanwhile: the next server takes the next round.
  if (await attachmentHeldBy(serving.client, image)) return result;
  return runEpicWrite(() => {
    if (!stillServes(serving, image))
      return Promise.resolve<RoundResult>({ outcome: "moved", error: null });
    rollbackAdmittedBodyWrite(() => {
      removeArtifactImagesAt(fragment, image.src);
    });
    return Promise.resolve(result);
  });
}

/**
 * Holds the body on `serving`, waits until it is served, and runs one round
 * there. `again`: the session moved before any round ran. `unheld`: the body
 * could not be held on it.
 */
async function roundOnHeldBody(
  image: OwedArtifactImage,
  serving: ServingSession,
): Promise<RoundResult | "again" | "unheld"> {
  let hold: ArtifactBodyHold;
  try {
    hold = await holdArtifactBody(serving.handle, image.artifactId, "linger");
  } catch {
    return "unheld";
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
    return await settleRound(image, serving, fragment);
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
 * document. A move goes to the next session at once. An operation the server
 * lost, a server that cannot take the bytes now, or a failure on a session
 * that still serves, sends again on that session after a wait that doubles
 * from 2 s to 5 min, or at once when the serving session changes. A server
 * whose copy of the task is read-only, or whose lane for the body refused it
 * for good, is asked again only once the serving session changes or its
 * transport reconnects, with no timer: one that stays read-only gets one
 * Prepare per serving change or launch, and the image stays owed. Only a
 * refusal (`artifactImageRefusal`) settles it refused, with today's message
 * once: a refusal of the picture or the body, which covers every copy,
 * removes every image at its `src` unless the server may hold those bytes.
 */
export function finishOwedArtifactImage(
  image: OwedArtifactImage,
): Promise<OwedArtifactImageOutcome> {
  return startOwedArtifactImage(image, null);
}

/**
 * {@link finishOwedArtifactImage} for an image whose first commit `client`
 * already answered read-only: that session is asked again only once the
 * serving session changes or its transport reconnects.
 */
export function finishOwedArtifactImageAfterReadOnly(
  image: OwedArtifactImage,
  client: ArtifactImageClient,
): Promise<OwedArtifactImageOutcome> {
  const handle = getOpenEpicRegistry().peek(image.epicId);
  const readOnly =
    handle !== null &&
    client !== null &&
    getEpicSessionHandleHostClient(handle) === client
      ? { handle, client }
      : null;
  return startOwedArtifactImage(image, readOnly);
}

function startOwedArtifactImage(
  image: OwedArtifactImage,
  readOnly: ReadOnlyServer | null,
): Promise<OwedArtifactImageOutcome> {
  const key = owedImageKey(image);
  const joined = owing.get(key);
  if (joined !== undefined) return joined;
  const outcome = settleOwedArtifactImage(key, image, readOnly).then(
    (settled) => {
      owing.delete(key);
      return settled;
    },
  );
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
    case "unavailable":
      return null;
  }
}

/** Whether the round sends again on the same session only after a wait. */
function waitsBeforeRetry(
  round: RoundResult | "unheld",
  lostBefore: boolean,
): boolean {
  if (round === "unheld") return true;
  switch (round.outcome) {
    case "moved":
    case "unavailable":
      return true;
    case "lost":
      return lostBefore;
    default:
      return false;
  }
}

function signedInUserId(): string | null {
  return useAuthStore.getState().profile?.userId ?? null;
}

async function settleOwedArtifactImage(
  key: string,
  image: OwedArtifactImage,
  readOnly: ReadOnlyServer | null,
): Promise<OwedArtifactImageOutcome> {
  const registry = getOpenEpicRegistry();
  let demand: (() => void) | null = null;
  let lostBefore = false;
  let delayMs = RETRY_FIRST_DELAY_MS;
  const releaseDemand = (): void => {
    demand?.();
    demand = null;
  };
  // A tile's own read-only answer: that server is asked again only once the
  // serving session changes or its transport reconnects.
  if (readOnly !== null && stillServes(readOnly, image))
    await nextServingChange(readOnly, image, null);
  try {
    for (;;) {
      const serving = await untilAnswer(
        () => {
          // Another account holds none of this image's residency.
          if (signedInUserId() !== image.userId) releaseDemand();
          return sessionVerdict(registry.peek(image.epicId), image);
        },
        () => registry.peek(image.epicId),
      );
      if (serving instanceof Error) {
        reportArtifactImageFailure(serving);
        return "refused";
      }
      demand ??= owedImageDemand(key, image.epicId);
      const round = await roundOnHeldBody(image, serving);
      if (round === "again") continue;
      if (round !== "unheld") {
        const settled = settledBy(round);
        if (settled !== null) return settled;
        if (round.outcome === "read-only") {
          // That server's copy cannot take the write: wait, with no timer and
          // without keeping it resident, for the serving session to change or
          // its transport to reconnect, then try whichever server serves.
          releaseDemand();
          await nextServingChange(serving, image, null);
          continue;
        }
      }
      const waits = waitsBeforeRetry(round, lostBefore);
      lostBefore = round !== "unheld" && round.outcome === "lost";
      if (!waits || !stillServes(serving, image)) continue;
      const why = await nextServingChange(serving, image, delayMs);
      delayMs =
        why === "changed"
          ? RETRY_FIRST_DELAY_MS
          : Math.min(delayMs * 2, RETRY_MAX_DELAY_MS);
    }
  } finally {
    releaseDemand();
  }
}

/** The `attachmentHash` of each image node `edits` insert. */
function insertedImageHashes(
  edits: readonly RestoredRendererEdit[],
): Set<string> {
  const hashes = new Set<string>();
  for (const { update } of edits) {
    for (const struct of Y.decodeUpdate(update).structs) {
      if (!(struct instanceof Y.Item) || struct.parentSub !== "attachmentHash")
        continue;
      const content: readonly unknown[] = struct.content.getContent();
      if (typeof content[0] === "string") hashes.add(content[0]);
    }
  }
  return hashes;
}

/** Whether this app owes `hash`'s bytes to the artifact, for any account. */
function owedHere(epicId: string, artifactId: string, hash: string): boolean {
  for (const key of owing.keys()) {
    const [, owedEpicId, owedArtifactId, , owedHash] = key.split("\u0000");
    if (
      owedEpicId === epicId &&
      owedArtifactId === artifactId &&
      owedHash === hash
    )
      return true;
  }
  return false;
}

/** Drops restored images whose bytes the serving server definitely lacks. */
export async function dropRestoredImagesWithoutBytes(
  handle: OpenEpicStoreHandle,
  artifactId: string,
  edits: readonly RestoredRendererEdit[],
): Promise<void> {
  const { epicId } = handle;
  const unowed = (hash: string): boolean => !owedHere(epicId, artifactId, hash);
  const hashes = [...insertedImageHashes(edits)].filter(unowed);
  const client = getEpicSessionHandleHostClient(handle);
  if (
    hashes.length === 0 ||
    client === null ||
    !sendsAsQueueOwner(client, handle.userId)
  )
    return;
  let hold: ArtifactBodyHold;
  try {
    hold = await holdArtifactBody(handle, artifactId, "linger");
  } catch {
    return;
  }
  try {
    const missing = new Set<string>();
    for (const attachmentHash of hashes) {
      const image = { epicId, artifactId, attachmentHash };
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- fetch returns the entire image, so only one byte response is held at a time.
      if (!(await attachmentHeldBy(client, image))) missing.add(attachmentHash);
    }
    if (missing.size === 0) return;
    const removed = await runEpicWrite(() => {
      const state = handle.store.getState();
      if (
        getOpenEpicRegistry().peek(epicId) !== handle ||
        getEpicSessionHandleHostClient(handle) !== client ||
        !sendsAsQueueOwner(client, handle.userId) ||
        state.getArtifactFragment(artifactId) !== hold.fragment ||
        state.artifactRooms.readOnlyByArtifactId?.[artifactId] === true
      )
        return Promise.resolve(0);
      const fragment = hold.fragment;
      const doc = fragment.doc;
      if (doc === null) return Promise.resolve(0);
      let count = 0;
      rollbackAdmittedBodyWrite(() =>
        doc.transact(() => {
          for (const image of artifactImageElements(fragment)) {
            const hash: unknown = image.getAttribute("attachmentHash");
            const src: unknown = image.getAttribute("src");
            if (
              typeof hash === "string" &&
              typeof src === "string" &&
              missing.has(hash) &&
              unowed(hash)
            )
              count += removeArtifactImagesAt(fragment, src).length;
          }
        }),
      );
      return Promise.resolve(count);
    });
    if (removed > 0) reportArtifactImageFailure(null);
  } finally {
    hold.release();
  }
}
