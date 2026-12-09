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
interface OwedArtifactImageFields {
  readonly epicId: string;
  readonly artifactId: string;
  /** The account that pasted it; only its own sessions commit it. */
  readonly userId: string | null;
  readonly src: string;
  readonly attachmentHash: string;
}

/**
 * Where the owed bytes come from: the bytes themselves, or the URL a server
 * fetched them from, for an image added from a web address.
 */
export type OwedArtifactImageSource =
  | { readonly bytes: Uint8Array }
  | { readonly remoteUrl: string };

export type OwedArtifactImage = OwedArtifactImageFields &
  OwedArtifactImageSource;

/**
 * `removed`: no image at its `src` is left in the body (the person deleted
 * it), so nothing is owed.
 */
export type OwedArtifactImageOutcome = "committed" | "refused" | "removed";

/**
 * What `finishOwedArtifactImage` answers: an outcome, or `handed-off` when this
 * instance stood down because another one took the image on.
 */
export type OwedArtifactImageResult = OwedArtifactImageOutcome | "handed-off";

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
  const refusal = terminalRefusal(state, image);
  if (refusal !== null) return refusal;
  const client = getEpicSessionHandleHostClient(handle);
  if (
    client === null ||
    state.hostTransportStatus !== "open" ||
    !Object.hasOwn(state.artifacts.byId, image.artifactId)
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
/**
 * An owed image's stand-down: set when another instance took it on, and the
 * wakes of whatever wait its entry is parked in, so it ends at once.
 */
interface StandDown {
  done: boolean;
  readonly wakes: Set<() => void>;
}

function untilAnswer<T>(
  evaluate: () => T | null,
  watched: () => OpenEpicStoreHandle | null,
  standDown: StandDown | null,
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
      standDown?.wakes.delete(check);
      resolve(answer);
    };
    stopRegistry = getOpenEpicRegistry().subscribe(check);
    stopController = getEpicSessionController().subscribe(check);
    standDown?.wakes.add(check);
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
  standDown: StandDown,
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
    const wake = (): void => {
      settle("changed");
    };
    standDown.wakes.add(wake);
    stops.push(() => standDown.wakes.delete(wake));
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
 * Whether an answer refuses the picture: a Prepare refusal of the picture
 * itself, this account no longer allowed to edit the task (`FORBIDDEN`), or a
 * request the server rejects as invalid. Every other failure says the server
 * cannot take it now, and the image stays owed. A task or artifact that is
 * gone, or a task this account lost, refuses it at the next session check.
 */
export function refusesArtifactImage(cause: unknown): boolean {
  if (cause instanceof ArtifactImagePrepareRefusal)
    return !isServerUnavailableAnswer(cause);
  return cause instanceof HostRpcError && PICTURE_REFUSAL_CODES.has(cause.code);
}

/** Sends the owed bytes to the serving client, or says why it took none. */
async function prepareRound(
  image: OwedArtifactImage,
  serving: ServingSession,
): Promise<ArtifactImagePreparation | RoundResult> {
  try {
    return await ("bytes" in image
      ? operations.prepareBytes(serving.client, image.epicId, image.bytes)
      : operations.prepareRemote(
          serving.client,
          image.epicId,
          image.remoteUrl,
        ));
  } catch (cause) {
    if (movedFrom(serving, image, cause))
      return { outcome: "moved", error: cause };
    if (isReadOnlyAnswer(cause)) return { outcome: "read-only", error: cause };
    return {
      outcome: refusesArtifactImage(cause) ? "refused" : "unavailable",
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
  const request = { epicId: image.epicId, artifactId: image.artifactId };
  const moved = (): boolean => !stillServes(serving, image);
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
    if (movedFrom(serving, image, cause)) {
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
    return {
      outcome: refusesArtifactImage(cause) ? "refused" : "unavailable",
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
      null,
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

/** What names one owed picture: one commit serves every copy of it. */
type OwedArtifactImageKey = Pick<
  OwedArtifactImage,
  "epicId" | "artifactId" | "userId" | "attachmentHash"
>;

function owedImageKey(image: OwedArtifactImageKey): string {
  return [
    "owed-artifact-image",
    image.epicId,
    image.artifactId,
    image.userId ?? "",
    image.attachmentHash,
  ].join("\u0000");
}

interface OwingEntry {
  readonly outcome: Promise<OwedArtifactImageResult>;
  /** Another instance took the image on: this one sends nothing more. */
  readonly standDown: StandDown;
}

const owing = new Map<string, OwingEntry>();

/** What a wait answers once its entry stood down. */
const STOOD_DOWN = Symbol("stood-down");

/**
 * Another instance took this image on (this window handed its record off):
 * this one sends nothing more for it, settles nothing and shows nothing. An
 * image owed here again later starts a new entry.
 */
export function standDownOwedArtifactImage(image: OwedArtifactImageKey): void {
  const key = owedImageKey(image);
  const entry = owing.get(key);
  if (entry === undefined) return;
  entry.standDown.done = true;
  owing.delete(key);
  for (const wake of [...entry.standDown.wakes]) wake();
}

/**
 * Commits an image that is already in the body on whichever server holds the
 * task once one can take it, independent of any tile: closing or evicting the
 * tile that pasted it neither aborts nor removes it. An image whose bytes are
 * already owed joins that one, since one commit serves every copy.
 *
 * Each round waits for a session of this account, holds the body, prepares
 * the owed bytes (or their source URL) on the serving client and commits
 * them; a commit changes no document. A move goes to the next session at
 * once. An operation the server lost, a server that cannot take the bytes now,
 * or any other failure on a session that still serves, sends again on that
 * session after a wait that doubles from 2 s to 5 min, or at once when the
 * serving session changes. A server whose copy of the task is read-only is
 * asked again only once the serving session changes or its transport
 * reconnects, with no timer: one that stays read-only gets one Prepare per
 * serving change or launch, and the image stays owed. Only a refusal
 * (`refusesArtifactImage`, or the task gone or lost to this account) settles
 * it refused, with today's message once: a refusal of the picture or the
 * body, which covers every copy, removes every image at its `src` unless the
 * server may hold those bytes.
 */
export function finishOwedArtifactImage(
  image: OwedArtifactImage,
): Promise<OwedArtifactImageResult> {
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
): Promise<OwedArtifactImageResult> {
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
): Promise<OwedArtifactImageResult> {
  const key = owedImageKey(image);
  const joined = owing.get(key);
  if (joined !== undefined) return joined.outcome;
  for (const observer of observers) observer.owed(image);
  const standDown: StandDown = { done: false, wakes: new Set() };
  const outcome = settleOwedArtifactImage(key, image, {
    readOnly,
    standDown,
  }).then((settled) => {
    if (owing.get(key)?.standDown === standDown) owing.delete(key);
    if (settled !== "handed-off")
      for (const observer of observers) observer.settled(image, settled);
    return settled;
  });
  owing.set(key, { outcome, standDown });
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
  {
    readOnly,
    standDown,
  }: {
    readonly readOnly: ReadOnlyServer | null;
    readonly standDown: StandDown;
  },
): Promise<OwedArtifactImageResult> {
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
    await nextServingChange(readOnly, image, null, standDown);
  try {
    for (;;) {
      if (standDown.done) return "handed-off";
      const serving = await untilAnswer(
        () => {
          if (standDown.done) return STOOD_DOWN;
          // Another account holds none of this image's residency.
          if (signedInUserId() !== image.userId) releaseDemand();
          return sessionVerdict(registry.peek(image.epicId), image);
        },
        () => registry.peek(image.epicId),
        standDown,
      );
      if (serving === STOOD_DOWN) return "handed-off";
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
          await nextServingChange(serving, image, null, standDown);
          continue;
        }
      }
      const waits = waitsBeforeRetry(round, lostBefore);
      lostBefore = round !== "unheld" && round.outcome === "lost";
      if (!waits || !stillServes(serving, image)) continue;
      const why = await nextServingChange(serving, image, delayMs, standDown);
      delayMs =
        why === "changed"
          ? RETRY_FIRST_DELAY_MS
          : Math.min(delayMs * 2, RETRY_MAX_DELAY_MS);
    }
  } finally {
    releaseDemand();
  }
}
