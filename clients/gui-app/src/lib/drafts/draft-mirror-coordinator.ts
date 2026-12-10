import type { WritePress } from "@/hooks/use-write-press";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { composerDraftTakeSource } from "@/stores/composer/composer-draft-store";
import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  draftMirrorRequestLifetime,
  draftMirrorWriteIsCurrent,
  draftMirrorWriteSignal,
  mirroredDraftWriteSignal,
} from "./draft-mirror-write-lifetime";
import type { LandingDraftDeleteTarget } from "@traycer-clients/shared/landing-send-operations";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { VersionedHostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { TimerHandle } from "@traycer-clients/shared/host-transport/timer-handle";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  holdPendingIngestImageHash,
  mintPendingIngestHolderId,
  releasePendingIngestImageHashes,
} from "@/lib/composer/pending-ingest-image-roots";
import {
  admitDesktopDraftPublication,
  desktopLandingDraftAdmission,
  desktopLandingDraftIsDelivered,
  desktopLandingSends,
  type DesktopDraftDelivery,
  observeDesktopTakenDraftOnHost,
  resolveDeliveredLandingDraftDelete,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { appLogger, describeLogError } from "@/lib/logger";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import {
  registerExtraImageRootSource,
  registerExtraImageSizeSource,
} from "@/lib/composer/landing-image-budget";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { sniffImageMimeType } from "@/lib/attachments/image-mime-signature";
import {
  currentDraftBlobOwnerId,
  forgetBlobUnsupportedHost,
  putDraftBlobs,
  putDraftBlobsForWrite,
  readDraftBlobsIntoLocalStore,
  resetDraftBlobTransportForTests,
  type DraftBlobClient,
} from "./draft-blob-transport";
import {
  currentDraftEditAccount,
  draftOwnerDispatchSignal,
  owedByAnotherAccount,
  sendsAsDraftOwner,
} from "./draft-edit-account";
import {
  blobHashesFromContent,
  blobHashesOfDocument,
} from "./draft-write-codec";
import { draftKindIsHostBound } from "./draft-portability";
import { cloudDraftIdentityKey } from "./cloud-draft-identity";
import {
  forgetCloudDraftPayloadUnsupportedHost,
  rebindCloudDraftImageClientForHost,
  cloudDraftImageSourcesRecorded,
  recordCloudDraftImageSources,
  recoverCloudDraftImages,
  resetCloudDraftImageRecoveryForTests,
} from "./cloud-draft-image-recovery";
import {
  isDraftDeleteAbsent,
  isDraftsCapabilityMissing,
  DRAFT_LIST_OPTIONS,
  RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
  RELEASED_DRAFT_UPSERT_OPTIONS,
} from "./draft-capability";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";

import { interviewDraftBindingKey } from "./draft-ids";
import { chatDraftKey, type ChatDraftAddress } from "./chat-draft-address";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import {
  adoptLandingDraft,
  applyLandingHostDelete,
  applyLandingHostDocument,
  applyLandingHostDocuments,
  collectLandingDirtyWrites,
  collectUnadoptedLandingDrafts,
  deleteLandingDraftOnHost,
  dropForeignLandingMirrorsAbsent,
  dropLandingAbsentFromList,
  landingDraftIsDirty,
  landingDraftRememberSynced,
  landingDraftsUseDesktopProjection,
  landingRowIsForeign,
  rememberLandingBlobsOnHost,
  reopenLandingDraftView,
  resolvePendingLandingDraftViews,
  restoreLandingMirrorsAfterAccountChange,
  setLandingDraftEditAccount,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import {
  applyComposerHostDelete,
  applyComposerHostDocument,
  applyComposerHostDocuments,
  collectComposerDirtyWrites,
  composerDraftIsDirty,
  composerDraftRememberSynced,
  composerDraftsRememberSynced,
  composerDraftRowIsForeign,
  composerSubmittedDraftDeleteIsPending,
  dropComposerAbsentFromList,
  findComposerDraftAddressByDraftId,
  pendingSubmittedDraftDelete,
  pendingSubmittedDraftDeleteHostId,
  pendingSubmittedDraftDeletesForHost,
  readComposerDraftSnapshot,
  setComposerDraftEditAccount,
  useComposerDraftStore,
  type DraftState,
} from "@/stores/composer/composer-draft-store";
import type { TabRef } from "@/stores/tabs/types";
import {
  applyInterviewHostDelete,
  applyInterviewHostDocument,
  collectInterviewDirtyWrites,
  dropInterviewAbsentFromList,
  findInterviewByDraftId,
  interviewDraftIsDirty,
  interviewDraftRememberSynced,
  setInterviewDraftEditAccount,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import {
  applyNewChatHostDelete,
  applyNewChatHostDocument,
  collectNewChatDirtyWrites,
  dropNewChatAbsentFromList,
  useNewConversationModalStore,
  findNewChatByDraftId,
  newChatDraftIsDirty,
  newChatDraftRememberSynced,
  setNewChatDraftEditAccount,
  type NewConversationModalDraftPatch,
} from "@/stores/epics/new-conversation-modal-store";
import {
  composerDraftWrite,
  interviewDraftWrite,
  landingTarget,
  newChatTarget,
  ordinaryComposerDraftWrite,
  requiredChatTarget,
} from "./draft-write-codec";
import type { ImageBlob } from "@/lib/attachments/image-bytes";
import {
  convertStashEntry,
  landingDraftsAreReady,
  type StashConversionOutcome,
} from "./stash-migration";
import {
  setDraftLocalDeleteListener,
  setDraftLocalEditListener,
  setDraftLocalFlushListener,
  setLandingPlacementHostReader,
} from "./draft-local-edits";
import {
  DraftMirrorSession,
  currentOrdinaryDraftPeer,
  ordinaryDraftReceiptPeer,
  resetOrdinaryDraftPlacements,
  sameOrdinaryDraftPayload,
  type LocalOrdinaryDraft,
  type OrdinaryDraftSnapshot,
  type PlacedOrdinaryDraft,
  type DraftDeleteOutcome,
  type DraftDirtyWrite,
  type DraftMirrorSink,
  type DraftSync,
  type QueuedDraftUpsert,
} from "./draft-mirror-session";
import type { DraftMirrorTiming } from "./draft-mirror-timing";
import {
  completeLandingDraftDelete,
  landingDraftIsRetired,
  landingDraftMayRestore,
  landingDraftPresentation,
  pendingLandingDraftDeleteHostId,
  pendingLandingDraftEditAccount,
  pendingLandingDraftDeletesForHost,
  pendingLandingDraftRetractHostId,
  retireLandingDraft,
  retireLandingDraftForRetract,
  resolveLandingDraftRetirementOwner,
  unsettledLandingDraftRetirementIds,
} from "./landing-draft-retirement";
import { recoveryDraftIds } from "@/lib/tab-recovery/history";

type SessionEntry = {
  readonly accountId: string | null;
  session: DraftMirrorSession;
  attemptedVersion: string | null;
  refCount: number;
};

const sessions = new Map<string, SessionEntry>();
const drainingWrites = new Map<Promise<void>, string>();

function drainWhenDelivered(draftId: string, write: Promise<void>): void {
  drainingWrites.set(write, draftId);
  void write.then(() => drainingWrites.delete(write));
}
const sessionClients = new Map<
  string,
  VersionedHostRequester<HostRpcRegistry>
>();
const knownLandingDraftIds = new Set<string>();
const applyingDraftIds = new Map<string, number>();

/**
 * The draft lines host deletes took off chat-composer rows: by deleted id,
 * then by the host that delivered the delete, the revision of its latest
 * delete of the id applied here. A revision numbers one host's line, and a
 * chat-composer draft is listed only by the host that owns it, so the
 * delivering host's entry fences the documents and acknowledgements that
 * host owns. A cleared row holds no id, so this is what fences its line: a
 * document from before the delete (still reading its images when the delete
 * landed), an acknowledgement no later than it (the tombstone's own
 * included), or the same tombstone listed again reaches no chat-composer row,
 * where it would land on the cleared row or on another row holding the same
 * id. The host's later revisions of the id, a revival among them, land as on
 * any row, and another host's line of a shared legacy id is not fenced by it.
 */
const deletedComposerLines = new Map<string, Map<string, number>>();
const cloudScopeIdByHost = new Map<string, string | null>();
const cloudScopeListeners = new Set<() => void>();
const sessionListeners = new Set<() => void>();

/**
 * Whether this window holds a draft mirror session with `hostId` - the "All"
 * filter's live-host set. `composer-draft-store` is persisted and never
 * sweeps an unmounted chat, so without this every chat draft any host ever
 * listed would keep listing after its session is gone, with a dead Open.
 */
export function hasDraftMirrorSession(hostId: string): boolean {
  return sessions.has(hostId);
}

export function subscribeDraftMirrorSessions(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

const stoppedSessionListeners = new Set<() => void>();
let draftMirrorAccountLifetime = 0;

export function readDesktopDraftMirrorAccountLifetime(): number | null {
  return landingDraftsUseDesktopProjection()
    ? draftMirrorAccountLifetime
    : null;
}

export function captureDraftMirrorApplyLifetime(): () => boolean {
  const lifetime = draftMirrorAccountLifetime;
  return () => draftMirrorAccountLifetime === lifetime;
}

export function subscribeDraftMirrorStopped(listener: () => void): () => void {
  const unsubscribe = subscribeDraftMirrorSessions(listener);
  stoppedSessionListeners.add(listener);
  return () => {
    unsubscribe();
    stoppedSessionListeners.delete(listener);
  };
}

function notifyStoppedSessionListeners(): void {
  for (const listener of stoppedSessionListeners) listener();
}

function notifySessionListeners(): void {
  for (const listener of sessionListeners) listener();
}

function notifyCloudScopeListeners(): void {
  for (const listener of cloudScopeListeners) listener();
}

function setCloudScopeId(hostId: string, scopeId: string | null): void {
  const previous = cloudScopeIdByHost.get(hostId) ?? null;
  if (previous === scopeId) return;
  cloudScopeIdByHost.set(hostId, scopeId);
  notifyCloudScopeListeners();
}

export function subscribeDraftsCloudScope(listener: () => void): () => void {
  cloudScopeListeners.add(listener);
  return () => {
    cloudScopeListeners.delete(listener);
  };
}

/** Keyed by `chatDraftKey`: a chat's draft in one task. */
const composerHostByDraftKey = new Map<string, string>();
const interviewHostByKey = new Map<string, string>();
/**
 * Live binds per `(task, chat, block, host)`. Two duplicate views of the same
 * interview mount the same binding, and unmounting either one used to delete
 * the single map entry - leaving the surviving view unsynchronized until it
 * remounted. Counted, so the entry outlives every view but the last.
 */
const interviewBindingRefs = new Map<string, number>();
const newChatHostByEpicId = new Map<string, string>();

function interviewBindingRefKey(bindingKey: string, hostId: string): string {
  return `${bindingKey}\u0000${hostId}`;
}

/** Placement host that may lazily adopt landing drafts. */
let landingAdoptionHostId: string | null = null;
/**
 * Ordering fence for the cloud-directory absence sweep: every landing
 * document apply - a cloud-head ingest or a host session's live echo -
 * takes the next sequence number when it STARTS, and a directory snapshot
 * takes the next one when its request is DISPATCHED. A row applied after
 * that (by another mount, through another host) is not absent from that
 * snapshot in any sense the snapshot can attest to.
 */
let cloudIngestSeq = 0;
const cloudIngestSeqByDraft = new Map<string, number>();
/**
 * The same ordering fence, reserved for every headed row a directory LISTS,
 * whichever host owns it and whether or not the walking mount applies it
 * (another mount is reading the head, it is settled, or it is this host's
 * own row, which another host's directory lists as foreign). Stamped at the
 * listing snapshot's DISPATCH position, never at the walk: a walk of a
 * cached snapshot can run after a newer request was dispatched, and a stamp
 * taken then would outrank that newer response's absence. Kept apart from
 * `cloudIngestSeqByDraft` because that map is also the apply's supersession
 * check: an apply abandons itself when the row's sequence moved under its
 * blob reads, which is right for a newer apply or a newer head's read and
 * wrong for a mount that merely walked a directory listing the row. The
 * sweep and the flush read the later of the two.
 */
const cloudSweepFenceByRow = new Map<string, number>();
/**
 * The same listing fence under the bare id, the later of every owner's: for
 * a mirror WITHOUT an owner, which the absence predicate treats as listed
 * under any owner, so a positive listing of the id by any owner must hold
 * an older snapshot's absence off it the same way.
 */
const cloudSweepFenceByDraftId = new Map<string, number>();

/**
 * The sweep fence is keyed by the ROW (owner plus id), not the bare id: cloud
 * ids are host-minted, so two owners can list the same id, and owner A's
 * listing must not keep owner B's absent mirror from being swept. The ingest
 * fence stays keyed by id because an apply is for whichever row the mirror
 * under that id is.
 */
function cloudSweepFenceKey(draftId: string, ownerHostId: string): string {
  // Encoded, not joined: the wire accepts any non-empty string for either
  // half, so no delimiter character is one a half cannot contain.
  return JSON.stringify([ownerHostId, draftId]);
}

/**
 * The later of the row's two fences for a mirror. A mirror with no owner is
 * treated as listed under any owner by the absence predicate, so its sweep
 * fence is the id's under any owner.
 */
function cloudDraftFenceSeq(
  draftId: string,
  ownerHostId: string | null,
): number {
  return Math.max(
    cloudIngestSeqByDraft.get(draftId) ?? 0,
    ownerHostId === null
      ? (cloudSweepFenceByDraftId.get(draftId) ?? 0)
      : (cloudSweepFenceByRow.get(cloudSweepFenceKey(draftId, ownerHostId)) ??
          0),
  );
}
/**
 * What this renderer knows about one foreign cloud draft row's head: the
 * `headSha256` it is reading or has settled, and for a settled landing head
 * the id of the mirror it installed, so the guard can tell when that mirror
 * has since left the store. One entry per row (`cloudDraftIdentityKey`); a
 * new head for the row overwrites the old one. A mirror's record ends with
 * the mirror; a settled record without one stays until the row's head
 * changes, so the map is bounded by the rows this renderer has ever been
 * shown, not by the directory's current size.
 */
type CloudDraftHeadRecord = {
  readonly headSha256: string | null;
  /**
   * The listing's `publishedAt` for that head: the server's publication
   * order for the row, which is the one ordering fact a listing carries
   * (`throughRecordSeq` is not one: a fork or a rewrite renumbers). Two
   * host-scoped directory caches can list successive heads of one row at
   * once, and a mount walking the older cache must neither read the older
   * head nor replace the record of the newer one. Never an authority
   * decision: the apply still refuses by revision.
   */
  readonly publishedAt: number | null;
  /** `reading`: a mount has the head read in flight; `settled`: decided. */
  readonly state: "reading" | "settled";
  readonly mirrorId: string | null;
  /**
   * The image hashes the installed document names. A mount on another host
   * that skips this head still registers its host as a source for them
   * (`noteCloudDraftHeadHost`), as its own ingest did when every mount read
   * every head: once the ingesting host's mirror is released its requester
   * is closed, and without this the images have no live source. Which hosts
   * ARE recorded is the image-source registry's to say
   * (`cloudDraftImageSourcesRecorded`), not this record's: the registry caps
   * the sources per hash and evicts the oldest, and a list kept here would
   * go on naming an evicted host as registered.
   */
  readonly imageHashes: readonly string[];
};
/** What a decided head is remembered with. */
type CloudDraftHeadSettlement = {
  readonly mirrorId: string | null;
  readonly imageHashes: readonly string[];
};
const SETTLED_WITHOUT_MIRROR: CloudDraftHeadSettlement = {
  mirrorId: null,
  imageHashes: [],
};
const cloudDraftHeadAbandonListeners = new Set<
  (summary: CloudChatSummary, cause: CloudDraftHeadAbandonCause) => void
>();
/**
 * Process-wide on purpose. The ingest hook used to keep this guard on its own
 * instance, and it is mounted by the landing page and again by every tab, so
 * each Task open re-read every foreign draft head through the host - about
 * sixty `api/chats/resolve` on an account with two hosts, queued ahead of the
 * chat the person was opening - and N tabs restored into one Task read every
 * head N times at once. A head is read once per renderer lifetime and again
 * only when its `headSha256` changes or the same digest is republished later,
 * when the sweep drops its mirror, when the mirror is gone from the store by
 * any other road, or when the one read in flight was torn down or gave up
 * (and then by one mount: the wake a teardown sends is taken after the
 * commit, so a delivery that re-runs every mount at once hands the reads to
 * the new runs, not down the chain of old ones).
 */
const cloudDraftHeads = new Map<string, CloudDraftHeadRecord>();
/**
 * The hosts whose mounts have shown each ROW, keyed as `cloudDraftHeads` is:
 * the host that ingested a head, and every host whose mount skipped or noted
 * one. They are the row's, not a head's or a record's, and they outlive both:
 * a mount whose host-scoped directory is cached at an older head runs no
 * note again until its next delivery, so every head of the row that settles
 * with images registers these hosts as sources for its hashes then, whatever
 * records were claimed, settled, released or abandoned in between (a stash
 * entry, converted before its head settles, asks one of them for the bytes
 * its reading host missed, `recoverCloudStashImages`). Whether a
 * host IS recorded for a hash is the registry's to say
 * (`cloudDraftImageSourcesRecorded`), and a host whose session is gone is
 * skipped at registration; this map only names who to ask for. Bounded by
 * the rows ever shown times the hosts on the account.
 */
const cloudDraftRowHosts = new Map<string, Set<string>>();

/** Remember `hostId` as a host of the row `key`; true when it was not yet. */
function rememberCloudDraftRowHost(key: string, hostId: string): boolean {
  const hosts = cloudDraftRowHosts.get(key);
  if (hosts === undefined) {
    cloudDraftRowHosts.set(key, new Set([hostId]));
    return true;
  }
  if (hosts.has(hostId)) return false;
  hosts.add(hostId);
  return true;
}
/**
 * View state of landing rows a successor may inherit, keyed by the
 * superseded id: a row a host `delete` frame removed while open in this
 * window before the `upsert` naming it arrived (a host that emits the old
 * frame order, or a delete that raced ahead). The successor takes over the
 * tab - open, and active if the ancestor was - so the user keeps looking at
 * what reads as the same draft. The primary path is the in-place re-key
 * (`rekeyLandingTabInPlace`), which needs the ancestor still open here.
 * Consumed on use; bounded.
 */
const inheritableLandingTabs = new Map<string, { readonly active: boolean }>();
const INHERITABLE_LANDING_TABS_CAP = 64;

/**
 * Stash ids whose source row this session has already asked its host to
 * retire. An old host without `drafts.retract` answers the fall-back delete
 * `deleted: false` and keeps listing the row, so without this the same
 * retire would go out on every `drafts.list` forever; one wasted request per
 * session per zombie row is the accepted cost.
 */
const retiredStashIdsThisSession = new Set<string>();

export function bindLandingAdoptionHost(hostId: string | null): void {
  landingAdoptionHostId = hostId;
  if (hostId !== null) resolvePendingLandingDraftViews(hostId);
}

export function draftsCloudScopeId(hostId: string): string | null {
  return (
    cloudScopeIdByHost.get(hostId) ??
    sessions.get(hostId)?.session.cloudScopeId() ??
    null
  );
}

/**
 * A `stash-entry` row an old client wrote (the kind stays on the wire):
 * converted into a closed start-page draft exactly once - the converted map
 * is app-global and survives restarts - and the source row retired so it
 * stops being listed.
 *
 * `applyHostDocument` read verified blobs through `readDraftBlobsIntoLocalStore`
 * before calling here. A full partition may have kept them ephemeral; the
 * conversion imports from this map under its own batch reservation.
 *
 * The caller's lifetime must still own the apply when conversion installs
 * the draft and roots its images.
 */
async function convertStashDocument(
  document: DraftDocument,
  images: ReadonlyMap<string, ImageBlob>,
  stillCurrent: () => boolean,
): Promise<boolean> {
  if (document.kind !== "stash-entry") return false;
  if (!stillCurrent()) return false;
  // Not while the landing store may still be replaced wholesale: on desktop
  // the per-window projection is authoritative when it lands, so a row
  // installed before it would be dropped while the converted map recorded it
  // as done.
  //
  // WAITING rather than bailing, because nothing inside this session asks
  // again. The mirror mount can acquire its host session before the async
  // per-window projection marks landing drafts ready, and a `drafts.list`
  // replays only on reconnect; the cloud path is worse, because
  // `use-cloud-drafts-ingest` marks the head ingested BEFORE the apply and
  // only an unmount or a thrown error releases that key - an abandoned apply
  // is neither. So a stash row that arrived a moment early stayed invisible
  // until the app restarted. This is the same bounded ~10s poll the local
  // database migration already waits on.
  if (!(await landingDraftsAreReady())) return false;
  // Re-proved after that wait. It is an await like any other, and the owner
  // check above is now the stale side of it: a sign-out or a user switch
  // during the poll would otherwise convert account A's stash row into
  // account B's landing draft.
  if (!stillCurrent()) return false;
  let outcome: StashConversionOutcome;
  try {
    outcome = await convertStashEntry({
      stashId: document.draftId,
      content: document.portable.content,
      blobHashes: document.portable.blobHashes,
      lastTouchedAt: document.portable.createdAt,
      readBlob: (hash) => Promise.resolve(images.get(hash) ?? null),
      // Threaded, not asked once here. The check above is made before the
      // conversion's own awaits - the image import and, for an entry with no
      // images, the async call itself - so on its own it fences nothing that
      // happens after them.
      stillCurrent,
    });
  } catch (error: unknown) {
    appLogger.warn("[draft-mirror] stash conversion failed", {
      error: describeLogError(error),
    });
    return false;
  }
  // Nothing was installed and no receipt was written, so the source row is the
  // only remaining copy: retiring it here would destroy a prompt that no
  // account now holds. It stays listed for a later session to convert.
  if (outcome.status === "abandoned" || !stillCurrent()) return false;
  // A row converted in an EARLIER session still has to be retired, so the
  // retire below is not gated on this call having done the conversion - but
  // the fence is this session's, and an earlier session reserved its own.
  if (outcome.status === "converted") {
    reserveCloudDraftIngestFence(outcome.draftId);
  }
  await retireStashSourceRow(document);
  return true;
}

/**
 * Delete the converted row on its owner host when that host has a session
 * here; otherwise retract the cloud row on the user's authority through the
 * landing placement host, which is the only client this window is sure to
 * hold. A host too old for `drafts.retract` leaves the row (lossy, not
 * broken) - exactly what the foreign-landing-row delete does.
 */
async function retireStashSourceRow(document: DraftDocument): Promise<void> {
  if (retiredStashIdsThisSession.has(document.draftId)) return;
  retiredStashIdsThisSession.add(document.draftId);
  try {
    const owner = sessions.get(document.ownerHostId)?.session;
    if (owner !== undefined) {
      await owner.deleteOnHost(document.draftId);
      return;
    }
    if (landingAdoptionHostId === null) return;
    await retractDraftThroughHost(landingAdoptionHostId, document.draftId);
  } catch (error: unknown) {
    // The draft is converted either way; a failed retire leaves the source
    // row to be retired by a later session.
    appLogger.warn("[draft-mirror] stash source retire failed", {
      error: describeLogError(error),
    });
  }
}

export function bindComposerDraftHost(
  address: ChatDraftAddress,
  hostId: string,
): void {
  composerHostByDraftKey.set(chatDraftKey(address), hostId);
}

/**
 * Host a mounted composer bound this chat's draft to, or `null` when no
 * composer for it is mounted here. The sibling of `newChatBoundHostId`, and
 * the drafts list's test for "will an edit to this row be routed at all":
 * `routeLocalEdit` and the dirty-write collector both resolve a chat draft
 * through this map alone, so an unbound chat's restored row needs an explicit
 * upsert rather than a notice nothing acts on.
 */
export function composerBoundHostId(address: ChatDraftAddress): string | null {
  return composerHostByDraftKey.get(chatDraftKey(address)) ?? null;
}

export function unbindComposerDraftHost(
  address: ChatDraftAddress,
  hostId: string,
): void {
  const key = chatDraftKey(address);
  if (composerHostByDraftKey.get(key) === hostId) {
    composerHostByDraftKey.delete(key);
  }
}

export function bindInterviewDraftHost(
  address: ChatDraftAddress,
  blockId: string,
  hostId: string,
): void {
  const key = interviewDraftBindingKey(address, blockId);
  const refKey = interviewBindingRefKey(key, hostId);
  interviewBindingRefs.set(refKey, (interviewBindingRefs.get(refKey) ?? 0) + 1);
  interviewHostByKey.set(key, hostId);
}

export function unbindInterviewDraftHost(
  address: ChatDraftAddress,
  blockId: string,
  hostId: string,
): void {
  const key = interviewDraftBindingKey(address, blockId);
  const refKey = interviewBindingRefKey(key, hostId);
  const remaining = (interviewBindingRefs.get(refKey) ?? 0) - 1;
  if (remaining > 0) {
    interviewBindingRefs.set(refKey, remaining);
    return;
  }
  interviewBindingRefs.delete(refKey);
  if (interviewHostByKey.get(key) === hostId) interviewHostByKey.delete(key);
}

export function bindNewChatDraftHost(epicId: string, hostId: string): void {
  newChatHostByEpicId.set(epicId, hostId);
}

/**
 * Host a mounted modal bound this epic's new-chat draft to. The drafts list
 * reads it as the owner fallback for a patch no host document has echoed
 * `ownerHostId` onto yet.
 */
export function newChatBoundHostId(epicId: string): string | null {
  return newChatHostByEpicId.get(epicId) ?? null;
}

export function unbindNewChatDraftHost(epicId: string, hostId: string): void {
  if (newChatHostByEpicId.get(epicId) === hostId) {
    newChatHostByEpicId.delete(epicId);
  }
}

function addHeldStoreDraftIds(ids: Set<string>): void {
  const composer = useComposerDraftStore.getState();
  for (const draft of Object.values(composer.drafts)) {
    if (draft !== undefined && draft.draftId !== null) ids.add(draft.draftId);
  }
  for (const draftId of Object.keys(composer.pendingSubmittedDraftDeletes)) {
    ids.add(draftId);
  }
  const landing = useLandingDraftStore.getState();
  for (const draft of landing.drafts) {
    ids.add(draft.id);
  }
  for (const id of landing.omittedDrafts.keys()) ids.add(id);
  for (const chatDrafts of Object.values(
    useInterviewDraftStore.getState().draftsByAddress,
  )) {
    if (chatDrafts === undefined) continue;
    for (const draft of Object.values(chatDrafts)) {
      if (draft !== undefined) ids.add(draft.draftId);
    }
  }
  for (const patch of Object.values(
    useNewConversationModalStore.getState().draftPatchesByEpicId,
  )) {
    if (patch !== undefined && patch.draftId !== null) ids.add(patch.draftId);
  }
}

function collectHeldDraftIds(): ReadonlySet<string> {
  const ids = new Set<string>();
  addHeldStoreDraftIds(ids);
  for (const draftId of unsettledLandingDraftRetirementIds()) {
    ids.add(draftId);
  }
  if (!desktopLandingSends()) {
    for (const draftId of recoveryDraftIds()) ids.add(draftId);
  }
  for (const draftId of applyingDraftIds.keys()) {
    ids.add(draftId);
  }
  for (const draftId of knownLandingDraftIds) {
    if (ids.has(draftId)) continue;
    if (landingDraftPresentation(draftId, undefined) === "retired") {
      knownLandingDraftIds.delete(draftId);
      continue;
    }
    ids.add(draftId);
  }
  return ids;
}

function draftBlobClientForOwner(
  client: VersionedHostRequester<HostRpcRegistry>,
  editAccount: string | undefined,
): DraftBlobClient {
  if (editAccount === undefined) return client;
  return {
    request: (method, params) => client.request(method, params),
    requestWithOptions: (method, params, options) => {
      if (!sendsAsDraftOwner(client, editAccount))
        return Promise.reject(
          new DOMException("Draft owner changed", "AbortError"),
        );
      const original = options.dispatchSignal ?? options.signal;
      const signal = original ?? new AbortController().signal;
      const dispatchSignal = draftOwnerDispatchSignal(
        signal,
        client,
        editAccount,
      );
      return client.requestWithOptions(method, params, {
        ...options,
        dispatchSignal,
      });
    },
  };
}

function ownerCheckedResult<T>(
  result: Promise<T>,
  client: VersionedHostRequester<HostRpcRegistry>,
  editAccount: string | undefined,
): Promise<T> {
  return result.then((value) => {
    if (!sendsAsDraftOwner(client, editAccount))
      throw new DOMException("Draft owner changed", "AbortError");
    return value;
  });
}

const sink: DraftMirrorSink = {
  heldDraftIds() {
    return collectHeldDraftIds();
  },
  isDirty(draftId) {
    return (
      landingDraftIsDirty(draftId) ||
      composerDraftIsDirty(draftId) ||
      interviewDraftIsDirty(draftId) ||
      newChatDraftIsDirty(draftId)
    );
  },
  isDeletePending(draftId) {
    return (
      (desktopLandingSends()
        ? desktopLandingDraftAdmission(draftId) !== "allowed"
        : landingDraftIsRetired(draftId)) ||
      composerSubmittedDraftDeleteIsPending(draftId)
    );
  },
  pendingDeletesForHost(hostId) {
    return [
      ...pendingLandingDraftDeletesForHost(hostId),
      ...pendingSubmittedDraftDeletesForHost(hostId),
    ];
  },
  settleDelete(hostId, draftId, outcome) {
    const editAccount =
      pendingLandingDraftEditAccount(draftId) ??
      pendingSubmittedDraftDelete(draftId)?.editAccount;
    const client = sessionClients.get(hostId);
    if (
      editAccount !== undefined &&
      (client === undefined || !sendsAsDraftOwner(client, editAccount))
    )
      return;
    // Landing: only while the receipt still names this host. Composer: a
    // retired submitted id is done once the host has answered anything but
    // a failure.
    settleLandingDeleteOutcome(draftId, hostId, outcome);
    useComposerDraftStore.getState().completeSubmittedDraftDelete(draftId);
  },
  async applyUpsert(document, stillCurrent) {
    if (!stillCurrent()) return;
    if (document.kind === "chat-composer" || document.kind === "new-chat") {
      const accountId = currentDraftBlobOwnerId();
      if (
        accountId !== null &&
        desktopLandingDraftAdmission(document.draftId) !== "allowed"
      )
        observeDesktopTakenDraftOnHost(
          document.draftId,
          document.ownerHostId,
          accountId,
          document.revision,
        );
    }
    // The sink contract is `void`: a stream frame has nobody to report an
    // abandonment to, and `rememberIncomingSynced` already re-derives what it
    // needs from `held`. The boolean exists for the CLOUD ingest caller, which
    // writes bytes on the strength of the apply.
    await applyHostDocument(document, null, null, stillCurrent);
  },
  openListing() {
    const composerInstalls = new ComposerListingInstalls();
    return {
      queueUpsert: (document, stillCurrent) =>
        queueHostDocument(document, stillCurrent, composerInstalls),
      install: () => {
        composerInstalls.install();
      },
      rememberSynced: (syncs) => {
        rememberListedSyncs(syncs, composerInstalls.installedAt);
      },
    };
  },
  applyDelete(draftId, revision, hostId) {
    rememberInheritableLandingTab(draftId);
    // A tombstone can arrive while the first landing upsert awaits its images.
    const knownLanding = knownLandingDraftIds.has(draftId);
    if (knownLanding && !desktopLandingSends())
      retireLandingDraft(draftId, null);
    completeLandingDraftDelete(draftId);
    useComposerDraftStore.getState().completeSubmittedDraftDelete(draftId);
    if (
      !desktopLandingSends() ||
      knownLanding ||
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === draftId)
    )
      applyLandingHostDelete(draftId);
    applyComposerLineDelete(draftId, revision, hostId);
    applyInterviewHostDelete(draftId);
    applyNewChatHostDelete(draftId);
  },
  collectDirtyWrites(hostId) {
    return Promise.resolve(collectAllDirtyWrites(hostId));
  },
  rememberSynced(draftId, hostRevision, collectedGeneration, ownerHostId) {
    // Only the stores that KEY a frontier on the owner are told who owns the
    // row. Interview keeps no owner and no frontier; new-chat keeps a
    // frontier but identifies its line by draft id alone, exactly as its own
    // fence does.
    landingDraftRememberSynced(
      draftId,
      hostRevision,
      collectedGeneration,
      ownerHostId,
    );
    if (
      !composerSyncPredatesDelete({
        draftId,
        hostRevision,
        collectedGeneration,
        ownerHostId,
      })
    ) {
      composerDraftRememberSynced(
        draftId,
        hostRevision,
        collectedGeneration,
        ownerHostId,
      );
    }
    interviewDraftRememberSynced(draftId, hostRevision, collectedGeneration);
    newChatDraftRememberSynced(draftId, hostRevision, collectedGeneration);
  },
  async prepareWrite(hostId, write, signal, editAccount) {
    const client = sessionClients.get(hostId);
    if (client === undefined) return write;
    if (!sendsAsDraftOwner(client, editAccount))
      throw new DOMException("Draft owner changed", "AbortError");
    const confirmed = await putDraftBlobsForWrite(
      hostId,
      draftBlobClientForOwner(client, editAccount),
      write,
      {
        ownerUserId:
          editAccount === undefined
            ? currentDraftBlobOwnerId()
            : client.getRequestContextUserId(),
        lifetime: mirroredDraftWriteSignal(signal, write.draftId, write.kind),
      },
    );
    if (
      draftMirrorWriteIsCurrent(signal) &&
      sendsAsDraftOwner(client, editAccount)
    )
      rememberLandingBlobsOnHost(write.draftId, confirmed);
    return write;
  },
  dropAbsentFromList(hostId, listedIds) {
    dropLandingAbsentFromList(hostId, listedIds);
    dropComposerAbsentFromList(hostId, listedIds, composerHostByDraftKey);
    dropInterviewAbsentFromList(hostId, listedIds, interviewHostByKey);
    dropNewChatAbsentFromList(hostId, listedIds, newChatHostByEpicId);
  },
  adoptUnadoptedLandingDrafts(hostId, wanted) {
    return adoptUnadoptedLandingDraftsForHost(hostId, wanted);
  },
  applyCloudScope(hostId, scopeId) {
    setCloudScopeId(hostId, scopeId);
  },
};

/**
 * A listing's acknowledgements, each as `rememberSynced` would record it, with
 * the chat composer's in one store write, each on the row its document was
 * installed into (`installedAt`).
 */
function rememberListedSyncs(
  syncs: ReadonlyArray<DraftSync>,
  installedAt: ReadonlyMap<string, string>,
): void {
  for (const sync of syncs) {
    landingDraftRememberSynced(
      sync.draftId,
      sync.hostRevision,
      sync.collectedGeneration,
      sync.ownerHostId,
    );
    interviewDraftRememberSynced(
      sync.draftId,
      sync.hostRevision,
      sync.collectedGeneration,
    );
    newChatDraftRememberSynced(
      sync.draftId,
      sync.hostRevision,
      sync.collectedGeneration,
    );
  }
  composerDraftsRememberSynced(
    syncs.filter((sync) => !composerSyncPredatesDelete(sync)),
    installedAt,
  );
}

/**
 * Clear the chat-composer row holding `draftId` for the delete `hostId`
 * delivered at `revision`, once per delete. A tombstone names no owner and
 * numbers `hostId`'s line, so it is compared with `hostId`'s earlier deletes
 * of the id alone: one no later than them is that delete listed again, and
 * leaves any other row holding the id alone. A delete of an id a delete
 * already took off a row here records its revision even when it clears no
 * row, so a revival of `hostId`'s still reading its images stays out.
 */
function applyComposerLineDelete(
  draftId: string,
  revision: number,
  hostId: string,
): void {
  const lines = deletedComposerLines.get(draftId);
  const applied = lines?.get(hostId);
  if (applied !== undefined && revision <= applied) return;
  const cleared = applyComposerHostDelete(draftId);
  if (lines !== undefined) {
    lines.set(hostId, revision);
  } else if (cleared) {
    deletedComposerLines.set(draftId, new Map([[hostId, revision]]));
  }
}

/**
 * The latest recorded delete of `draftId` on `ownerHostId`'s line. A delete's
 * own acknowledgement names no owner and is not known to be on another line,
 * so it meets every host's.
 */
function composerDeleteRevision(
  draftId: string,
  ownerHostId: string | null,
): number | null {
  const lines = deletedComposerLines.get(draftId);
  if (lines === undefined) return null;
  if (ownerHostId !== null) return lines.get(ownerHostId) ?? null;
  return Math.max(...lines.values());
}

/** A chat-composer document older than the delete that cleared its row. */
function predatesComposerDelete(document: DraftDocument): boolean {
  const deleted = composerDeleteRevision(
    document.draftId,
    document.ownerHostId,
  );
  return deleted !== null && document.revision < deleted;
}

/** An acknowledgement no later than the delete that cleared its row. */
function composerSyncPredatesDelete(sync: DraftSync): boolean {
  const deleted = composerDeleteRevision(sync.draftId, sync.ownerHostId);
  return deleted !== null && sync.hostRevision <= deleted;
}

interface WaitingComposerRow {
  readonly document: DraftDocument;
  readonly stillCurrent: () => boolean;
  readonly settle: (taken: boolean) => void;
  readonly fail: (error: unknown) => void;
}

/** How a caller applying a listing's rows one after another hears of each. */
interface ApplyQueue {
  /** The row has passed its reads and waits for its install. */
  readonly queued: () => void;
  /** Where a chat-composer row waits for the listing's install. */
  readonly composerInstalls: ComposerListingInstalls;
}

/**
 * The chat-composer rows a drafts listing has read and not yet installed.
 * They land together in one store write, since every write saves the whole
 * composer store. They wait only while the listing stays within the task
 * that applies it: the rows install before a listed row's apply waits across
 * a task (`applyWaitsAcrossTask`), and when the listing ends. Nothing a
 * person or the host does can come between a row and its install. Within
 * that task an interview or new-chat row listed after them may reach its own
 * store first; each store still takes its rows in the order they were listed.
 */
class ComposerListingInstalls {
  private readonly waiting: WaitingComposerRow[] = [];

  /** By draft id, the row each document this listing installed went into. */
  readonly installedAt = new Map<string, string>();

  /** Whether the row took `document`, once `install` has run. */
  wait(document: DraftDocument, stillCurrent: () => boolean): Promise<boolean> {
    const { promise, resolve, reject } = Promise.withResolvers<boolean>();
    this.waiting.push({
      document,
      stillCurrent,
      settle: resolve,
      fail: reject,
    });
    return promise;
  }

  install(): void {
    const live: WaitingComposerRow[] = [];
    // Checked again at the install, as a landing row is after its turn: other
    // work's continuations run between a row's reads and the install. A row
    // whose check throws fails alone, and every row taken off the queue
    // settles, so each apply reaches the `finally` that releases its images.
    for (const row of this.waiting.splice(0)) {
      try {
        if (
          applyWasAbandoned(row.stillCurrent, row.document) ||
          predatesComposerDelete(row.document) ||
          rejectRetiredDraftDocument(row.document)
        ) {
          row.settle(false);
        } else {
          live.push(row);
        }
      } catch (error: unknown) {
        row.fail(error);
      }
    }
    if (live.length === 0) return;
    try {
      const takenBy = applyComposerHostDocuments(
        live.map((row) => row.document),
      );
      live.forEach((row, index) => {
        const key = takenBy[index];
        if (key !== null) this.installedAt.set(row.document.draftId, key);
        row.settle(key !== null);
      });
    } catch (error: unknown) {
      for (const row of live) row.fail(error);
    }
  }
}

/**
 * Whether a listed document's apply waits across a task before it is queued
 * or installed: a submitted delete to retry, an image to read, or a stash
 * row's conversion. Any other row is queued or installed within the task
 * that applies the listing. A landing row is queued there and installs at
 * its turn, a later task, after the listing's chat-composer rows.
 */
function applyWaitsAcrossTask(document: DraftDocument): boolean {
  return (
    document.kind === "stash-entry" ||
    composerSubmittedDraftDeleteIsPending(document.draftId) ||
    documentBlobRead(document) !== null
  );
}

/**
 * The images a document's apply reads from its owner host, with the client
 * it reads them on, or `null` when it reads none.
 */
function documentBlobRead(document: DraftDocument): {
  readonly client: VersionedHostRequester<HostRpcRegistry>;
  readonly hashes: readonly string[];
} | null {
  const client = sessionClients.get(document.ownerHostId);
  const hashes = blobHashesOfDocument(document);
  return client === undefined || hashes.length === 0
    ? null
    : { client, hashes };
}

function rejectRetiredDraftDocument(document: DraftDocument): boolean {
  if (document.kind === "stash-entry") return false;
  if (document.kind !== "landing" && !desktopLandingSends()) return false;
  if (landingDraftMayRestore(document.draftId)) return false;
  const retractHost = pendingLandingDraftRetractHostId(document.draftId);
  if (retractHost !== null) {
    void retractDraftThroughHost(retractHost, document.draftId);
    return true;
  }
  if (desktopLandingDraftIsDelivered(document.draftId)) {
    const accountId = currentDraftBlobOwnerId();
    if (accountId !== null)
      resolveDeliveredLandingDraftDelete(document.draftId, {
        hostId: document.ownerHostId,
        accountId,
      });
    return true;
  }
  // Desktop may restore content before it has recovered host adoption.
  // The first owner document supplies the missing delete destination, never
  // a replacement visible row. ACKed receipts cannot be rearmed here.
  if (document.kind !== "landing") return true;
  resolveLandingDraftRetirementOwner(document.draftId, document.ownerHostId);
  if (pendingLandingDraftDeleteHostId(document.draftId) !== null) {
    routeLocalDelete(document.draftId, null);
  }
  return true;
}

/**
 * Record the view state of an open landing row about to be removed by a
 * host tombstone, for a successor that names it (see
 * `inheritableLandingTabs`).
 */
function rememberInheritableLandingTab(draftId: string): void {
  const { drafts, omittedDrafts, activeDraftId } =
    useLandingDraftStore.getState();
  const row =
    drafts.find((draft) => draft.id === draftId) ?? omittedDrafts.get(draftId);
  if (row === undefined || row.closed) {
    inheritableLandingTabs.delete(draftId);
    return;
  }
  inheritableLandingTabs.delete(draftId);
  inheritableLandingTabs.set(draftId, { active: activeDraftId === draftId });
  for (const key of inheritableLandingTabs.keys()) {
    if (inheritableLandingTabs.size <= INHERITABLE_LANDING_TABS_CAP) break;
    inheritableLandingTabs.delete(key);
  }
}

/**
 * A landing document that names an ancestor still open in a tab here (the
 * owner's re-mint, whose `upsert` precedes the ancestor's `delete` frame;
 * or a fork echoed by another host's session, whose owner has yet to
 * tombstone it): re-key that tab onto the successor in place, keeping its
 * strip position and group, and retire the ancestor locally so the delete
 * that follows is a no-op. Zero UI: the tab simply reads the successor now.
 * False when there is nothing to re-key (no ancestor open in the strip);
 * the caller then applies the document as an insert.
 */
function rekeyLandingTabInPlace(
  document: Extract<DraftDocument, { kind: "landing" }>,
): boolean {
  if (document.supersedes === null) return false;
  const { drafts, omittedDrafts } = useLandingDraftStore.getState();
  const ancestor =
    drafts.find((draft) => draft.id === document.supersedes) ??
    omittedDrafts.get(document.supersedes);
  if (ancestor === undefined || ancestor.closed) return false;
  let replaced: TabRef | null;
  try {
    replaced = tabCommandCoordinator.replaceDraftWithDocument({
      previousDraftId: ancestor.id,
      nextDraftId: document.draftId,
      installNext: () => {
        // A document the store rejects (retired, or older than the row's
        // current revision) installs nothing, and the command must not
        // re-key the tab onto a row that never materialised.
        if (!applyLandingHostDocument(document, document.portable.content)) {
          return false;
        }
        // The strip item now names the successor, which must be open: a
        // foreign row's `closed` is this device's view (the ancestor's was
        // open), an own row on the placement follows the host's value.
        reopenLandingDraftView(document.draftId);
        return true;
      },
    });
  } catch (error: unknown) {
    // The transaction refused mid-flight (the successor could not be
    // installed, or a listener moved the ancestor underneath it): the
    // layout and the ancestor are untouched, and the document falls to
    // the plain apply + inherit path below.
    appLogger.warn("[draft-mirror] landing re-key refused", {
      draftId: document.draftId,
      supersedes: document.supersedes,
      error: describeLogError(error),
    });
    return false;
  }
  if (replaced === null) return false;
  inheritableLandingTabs.delete(document.supersedes);
  return true;
}

/**
 * The fallback for a successor whose ancestor is no longer in the store
 * (removed by a `delete` frame that came first): the successor inherits
 * the view state recorded at that delete - open, and active if the ancestor
 * was. Without a record the row lands as a plain insert.
 */
function inheritLandingTab(
  document: Extract<DraftDocument, { kind: "landing" }>,
): void {
  if (document.supersedes === null) return;
  const { drafts, omittedDrafts, activeDraftId } =
    useLandingDraftStore.getState();
  const ancestor =
    drafts.find((draft) => draft.id === document.supersedes) ??
    omittedDrafts.get(document.supersedes);
  let view: { readonly active: boolean } | undefined;
  if (ancestor === undefined) {
    view = inheritableLandingTabs.get(document.supersedes);
  } else if (!ancestor.closed) {
    // Open here but with no strip item to re-key (a surface outside the
    // strip): the successor is activated the same way.
    view = { active: activeDraftId === ancestor.id };
  }
  inheritableLandingTabs.delete(document.supersedes);
  if (view === undefined) return;
  reopenLandingDraftView(document.draftId);
  if (!view.active) return;
  tabCommandCoordinator.activateTab({
    kind: "draft",
    draftId: document.draftId,
    settings: null,
    create: false,
  });
}

/**
 * Is this apply still for the account that started it?
 *
 * A draft document is one person's private text and images. Installing one
 * after the window has moved to another account puts it in that account's
 * composer and, worse, gives its images a live root there - which is why no
 * amount of fencing at the byte layer is sufficient on its own.
 */
function applyWasAbandoned(
  stillCurrent: () => boolean,
  document: DraftDocument,
): boolean {
  if (stillCurrent()) return false;
  appLogger.warn("[draft-mirror] dropped an apply after its lifetime ended", {
    draft: document.draftId,
  });
  return true;
}

/**
 * Pull this document's blobs into the local partition before it is applied.
 *
 * Extracted from `applyHostDocument` to keep it under the complexity ceiling,
 * and the three outcomes are its whole contract: `"abandoned"` when a newer
 * apply or an identity change has made this one moot, `"ingested"` when a stash
 * document was fully handled here, and `"continue"` when the caller should go
 * on applying.
 */
async function prefetchDocumentBlobs(
  document: DraftDocument,
  applySeq: number,
  stillCurrent: () => boolean,
): Promise<"abandoned" | "ingested" | "continue"> {
  const read = documentBlobRead(document);
  if (read === null) return "continue";
  const images = await readDraftBlobsIntoLocalStore(
    document.ownerHostId,
    read.client,
    read.hashes,
  );
  if (
    document.kind === "landing" &&
    cloudIngestSeqByDraft.get(document.draftId) !== applySeq
  ) {
    return "abandoned";
  }
  if (!stillCurrent()) return "abandoned";
  rememberLandingBlobsOnHost(document.draftId, [...images.keys()]);
  if (document.kind === "stash-entry") {
    // `"abandoned"` for a conversion that installed nothing: the caller must
    // not go on to report the document as applied, and a stash row has no
    // landing/new-chat apply below to fall through to either.
    return (await convertStashDocument(document, images, stillCurrent))
      ? "ingested"
      : "abandoned";
  }
  return "continue";
}

/**
 * Root the hashes a document's apply is about to read, or `null` when it reads
 * none.
 *
 * ROOTED while the apply runs, and that is not belt and braces. A hash this
 * partition already holds is a LOCAL hit: the read answers from the store and
 * nothing about that hit roots it. The document that will root it is not
 * installed yet - it is waiting for the slowest hash in the same batch, which
 * may be a host round trip, and a landing document then waits for its turn -
 * so between the two a sweep sees an unreferenced hash, correctly calls it an
 * orphan, and takes bytes this apply is about to need. The apply then installs
 * a document naming a digest whose bytes it never re-writes.
 *
 * The id is minted per ACQUISITION and is deliberately not derived from the
 * document. Keying it by owner/draft/`applySeq` looked unique and was not:
 * `applySeq` advances only for a landing apply, so two revisions of one
 * composer row read concurrently under the SAME id, and the first to finish
 * released the second's holds along with its own. See
 * `mintPendingIngestHolderId`.
 */
function holdDocumentBlobs(document: DraftDocument): string | null {
  const read = documentBlobRead(document);
  if (read === null) return null;
  const holderId = mintPendingIngestHolderId(
    `draft-mirror-prefetch:${document.ownerHostId}:${document.draftId}`,
  );
  for (const hash of read.hashes) holdPendingIngestImageHash(holderId, hash);
  return holderId;
}

/**
 * How long a landing apply waits for others to land with it. Every row of the
 * tab strip reads the landing store, and applies that land in one task commit
 * once, so a burst - a launch ingests one draft per host answer, and a host's
 * listing applies one row after another - costs one commit per window instead
 * of one per draft. The wait is a timer, so in a hidden window, whose timers
 * the browser clamps, it stretches to the clamp.
 */
export const LANDING_APPLY_WINDOW_MS = 16;

let landingApplyTurn: {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly timer: TimerHandle;
} | null = null;

interface WaitingLandingRow {
  readonly document: Extract<DraftDocument, { kind: "landing" }>;
  readonly stillCurrent: () => boolean;
  readonly settle: (taken: boolean) => void;
  readonly fail: (error: unknown) => void;
}

/** The landing documents waiting for the current turn, in arrival order. */
const landingTurnRows: WaitingLandingRow[] = [];

/**
 * The window's turn, shared by every landing apply that reaches it before it
 * ends. They resume in the order they arrived, so an older document still
 * lands before a newer one of the same row.
 */
function scheduleLandingApplyTurn(): void {
  if (landingApplyTurn !== null) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(() => {
    landingApplyTurn = null;
    try {
      installLandingTurn(landingTurnRows.splice(0));
    } finally {
      resolve();
    }
  }, LANDING_APPLY_WINDOW_MS);
  landingApplyTurn = { promise, resolve, timer };
}

/** Resolves once every landing apply waiting on the current turn has written. */
export async function settleLandingAppliesForTests(): Promise<void> {
  await landingApplyTurn?.promise;
}

/**
 * @returns whether a row actually took this document, and therefore whether
 * its hashes are now ROOTED. Every abandonment path answers `false`: a retired
 * draft, a pending submitted delete, a newer apply, an identity change, and -
 * since the revision fences landed - an older revision the store refuses.
 *
 * Callers that write bytes on the strength of this apply need that answer.
 * `LandingImageRestore.putAtHash` seeds a session entry which is itself a GC root, so
 * recovering images for a document no row took leaves them resident with
 * nothing to release them.
 *
 * The document's hashes are held until the apply has installed it or given it
 * up, so custody passes to the document's own root with no gap.
 *
 * `queue` is for a caller that need not wait for the install: its `queued`
 * is called once a landing document has passed its reads and is waiting for
 * its turn, or a chat-composer document for its listing's install.
 */
async function applyHostDocument(
  document: DraftDocument,
  stashImages: ReadonlyMap<string, ImageBlob> | null,
  queue: ApplyQueue | null,
  stillCurrent: () => boolean,
): Promise<boolean> {
  if (!stillCurrent()) return false;
  const holderId = holdDocumentBlobs(document);
  const trackApplying = document.kind !== "stash-entry";
  if (trackApplying) {
    applyingDraftIds.set(
      document.draftId,
      (applyingDraftIds.get(document.draftId) ?? 0) + 1,
    );
  }
  try {
    return await applyHeldHostDocument(
      document,
      stashImages,
      queue,
      stillCurrent,
    );
  } finally {
    if (trackApplying) {
      const remaining = (applyingDraftIds.get(document.draftId) ?? 0) - 1;
      if (remaining > 0) {
        applyingDraftIds.set(document.draftId, remaining);
      } else {
        applyingDraftIds.delete(document.draftId);
      }
    }
    if (holderId !== null) releasePendingIngestImageHashes(holderId);
  }
}

/**
 * Apply a host document for a caller that need not wait for its install:
 * resolves once a landing document is queued for its turn, or a chat-composer
 * document for `composerInstalls`, so a caller applying rows one after
 * another does not wait per row and its rows land together; anything else
 * resolves once applied. It never rejects: `installed` settles when the apply
 * has, and carries its failure.
 */
function queueHostDocument(
  document: DraftDocument,
  stillCurrent: () => boolean,
  composerInstalls: ComposerListingInstalls,
): Promise<QueuedDraftUpsert> {
  return new Promise((resolve) => {
    const queued = (): void => {
      resolve({ installed });
    };
    const installed = applyHostDocument(
      document,
      null,
      { queued, composerInstalls },
      stillCurrent,
    ).then(() => undefined);
    installed.then(queued, queued);
  });
}

async function applyHeldHostDocument(
  document: DraftDocument,
  /**
   * Bytes for a STASH document's hashes, already fetched, or `null` when the
   * caller has none to offer.
   *
   * Non-null only on the cloud-ingest path, and the ordering is the whole
   * point: a stash row is CONVERTED into a closed start-page draft, and the
   * conversion writes its images into the landing partition as part of that
   * one operation - so bytes fetched AFTER the apply have nowhere to go. The
   * cloud caller therefore fetches first and hands them in here.
   *
   * The mirror path needs nothing: `prefetchDocumentBlobs` reads the owning
   * host's blobs and converts the row itself, answering `"ingested"` above.
   */
  stashImages: ReadonlyMap<string, ImageBlob> | null,
  queue: ApplyQueue | null,
  stillCurrent: () => boolean,
): Promise<boolean> {
  if (document.kind === "landing") {
    knownLandingDraftIds.add(document.draftId);
    // The absence-sweep fence is reserved here, synchronously at the start
    // of EVERY landing apply - a host session's live echo as much as a
    // cloud-head ingest - and before the blob reads below: a directory
    // request dispatched earlier must not sweep a row this apply installs.
    cloudIngestSeq += 1;
    cloudIngestSeqByDraft.set(document.draftId, cloudIngestSeq);
  }
  // This apply's own reservation. The blob read below can outlast a newer
  // apply of the same row (or a newer directory run's reservation before
  // its head read), and cloud heads carry revision 0 so nothing later
  // fences an older head by revision: whoever reserved last wins the row.
  const applySeq = cloudIngestSeq;
  if (queue !== null && applyWaitsAcrossTask(document))
    queue.composerInstalls.install();
  if (rejectRetiredDraftDocument(document)) return false;
  if (composerSubmittedDraftDeleteIsPending(document.draftId)) {
    await retrySubmittedDraftDelete(document.draftId);
    return false;
  }
  const prefetched = await prefetchDocumentBlobs(
    document,
    applySeq,
    stillCurrent,
  );
  if (prefetched === "abandoned") return false;
  // A stash row WAS converted into a landing draft, so its hashes are rooted.
  if (prefetched === "ingested") return true;
  if (applyWasAbandoned(stillCurrent, document)) return false;
  if (rejectRetiredDraftDocument(document)) return false;
  if (document.kind === "stash-entry") {
    return convertStashDocument(
      document,
      stashImages ?? new Map(),
      stillCurrent,
    );
  }
  if (document.kind === "interview") {
    applyInterviewHostDocument(document);
    return true;
  }
  if (document.kind === "landing") {
    return installLandingHostDocument(
      document,
      stillCurrent,
      queue === null ? null : queue.queued,
    );
  }
  if (document.kind === "chat-composer") {
    return installComposerHostDocument(document, queue, stillCurrent);
  }
  return applyNewChatHostDocument(document);
}

/**
 * A chat-composer document past its reads: installed now, or with its
 * listing's other queued rows.
 */
async function installComposerHostDocument(
  document: Extract<DraftDocument, { kind: "chat-composer" }>,
  queue: ApplyQueue | null,
  stillCurrent: () => boolean,
): Promise<boolean> {
  if (predatesComposerDelete(document)) return false;
  if (queue === null) return applyComposerHostDocument(document);
  const taken = queue.composerInstalls.wait(document, stillCurrent);
  queue.queued();
  return taken;
}

/** A landing document past its reads: it waits for its turn, then installs. */
function installLandingHostDocument(
  document: Extract<DraftDocument, { kind: "landing" }>,
  stillCurrent: () => boolean,
  onQueued: (() => void) | null,
): Promise<boolean> {
  const { promise, resolve, reject } = Promise.withResolvers<boolean>();
  landingTurnRows.push({
    document,
    stillCurrent,
    settle: resolve,
    fail: reject,
  });
  scheduleLandingApplyTurn();
  onQueued?.();
  return promise;
}

/**
 * Installs a turn's landing documents in arrival order, the plain ones in one
 * store write (`applyLandingHostDocuments`). A successor of another draft
 * re-keys or inherits that draft's tab, so it installs on its own, after the
 * rows before it. A row whose check throws fails alone; a failed write fails
 * the rows written with it.
 */
function installLandingTurn(rows: ReadonlyArray<WaitingLandingRow>): void {
  let plain: WaitingLandingRow[] = [];
  const installPlain = (): void => {
    if (plain.length === 0) return;
    const batch = plain;
    plain = [];
    const results = applyLandingHostDocuments(batch.map((row) => row.document));
    batch.forEach((row, index) => {
      const result = results[index];
      if ("error" in result) row.fail(result.error);
      else row.settle(result.taken);
    });
  };
  for (const row of rows) {
    try {
      // The owner first: the retirement check binds deletes to the current
      // account. Re-checked after the turn: a delete routed meanwhile retired it.
      if (
        applyWasAbandoned(row.stillCurrent, row.document) ||
        rejectRetiredDraftDocument(row.document)
      ) {
        row.settle(false);
      } else if (row.document.supersedes === null) {
        plain.push(row);
      } else {
        installPlain();
        row.settle(installLandingSuccessor(row.document));
      }
    } catch (error: unknown) {
      row.fail(error);
    }
  }
  installPlain();
}

function installLandingSuccessor(
  document: Extract<DraftDocument, { kind: "landing" }>,
): boolean {
  // A re-key moves the row to this document's id; the row is live and its
  // hashes are rooted under the new identity.
  if (rekeyLandingTabInPlace(document)) return true;
  if (!applyLandingHostDocument(document, document.portable.content)) {
    return false;
  }
  inheritLandingTab(document);
  return true;
}

function landingComposerWrite(draft: LandingDraftTab) {
  const pending = draft.pendingView;
  // A genuine body edit can sync before placement decides the local view.
  let closed = draft.closed;
  if (pending?.kind === "host-closed") closed = pending.closed;
  if (pending?.kind === "close-requested") closed = false;
  return composerDraftWrite({
    draftId: draft.id,
    kind: "landing",
    target: landingTarget(),
    revision: draft.hostRevision,
    lastTouchedAt: draft.lastTouchedAt,
    content: draft.content,
    selection: draft.selection,
    runSettings: draft.settings,
    workspace: draft.workspace,
    closed,
    supersedes: draft.supersedes,
  });
}

function chatComposerWrite(
  address: ChatDraftAddress,
  draftId: string,
  draft: DraftState,
) {
  return composerDraftWrite({
    draftId,
    kind: "chat-composer",
    target: requiredChatTarget({
      epicId: address.epicId,
      chatId: address.chatId,
      blockId: null,
    }),
    revision: draft.hostRevision,
    lastTouchedAt: draft.lastTouchedAt,
    content: draft.content,
    selection: draft.selection,
    runSettings: null,
    workspace: null,
    closed: false,
    supersedes: draft.supersedes,
  });
}

function newChatComposerWrite(
  epicId: string,
  draftId: string,
  patch: NewConversationModalDraftPatch,
) {
  return composerDraftWrite({
    draftId,
    kind: "new-chat",
    target: newChatTarget(epicId),
    revision: patch.hostRevision,
    lastTouchedAt: patch.lastTouchedAt,
    content: patch.content ?? EMPTY_LANDING_DRAFT_CONTENT,
    selection: patch.selection,
    runSettings: patch.settings,
    workspace: patch.workspace,
    closed: false,
    supersedes: null,
  });
}

// A rehydrated or replaced row can reuse the same counters and document.
// Protect settlement with the captured local occurrence as well.
const ordinaryDraftOccurrences = new WeakMap<object, string>();

function ordinaryDraftOccurrence(row: object): string {
  const existing = ordinaryDraftOccurrences.get(row);
  if (existing !== undefined) return existing;
  const next = crypto.randomUUID();
  ordinaryDraftOccurrences.set(row, next);
  return next;
}

export function captureOrdinaryDraftSnapshot(
  draftId: string,
): OrdinaryDraftSnapshot | null {
  const peer = currentOrdinaryDraftPeer();
  if (peer === null) return null;
  const base = peer.editingBase(draftId);
  if (base === undefined) return null;
  const draft = captureLocalOrdinaryDraft(draftId);
  return draft === null
    ? null
    : {
        ...draft,
        scopeId: peer.scopeId,
        base: base === null ? null : { ...base },
      };
}

export function settleOrdinaryDraftIfCurrent(
  snapshot: OrdinaryDraftSnapshot,
  receipt: PlacedOrdinaryDraft,
): boolean {
  const peer = ordinaryDraftReceiptPeer(receipt, snapshot);
  if (
    receipt.draftId !== snapshot.write.draftId ||
    peer?.scopeId !== snapshot.scopeId
  )
    return false;
  const current = readLocalOrdinaryDraft(receipt.draftId);
  if (
    current === null ||
    current.occurrence !== snapshot.occurrence ||
    current.localRevision !== snapshot.localRevision ||
    !sameOrdinaryDraftPayload(current.write, snapshot.write)
  )
    return false;
  return peer.settle(snapshot, receipt);
}

/** Capture the editable row before any upload, receipt, or execution starts. */
export function captureLocalOrdinaryDraft(
  draftId: string,
): LocalOrdinaryDraft | null {
  const current = readLocalOrdinaryDraft(draftId);
  return current === null ? null : structuredClone(current);
}

function readLocalOrdinaryDraft(draftId: string): LocalOrdinaryDraft | null {
  const landing = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
  if (landing !== undefined) {
    if (landing.namedHostId !== null || !landingDraftMayRestore(draftId))
      return null;
    const write = ordinaryComposerDraftWrite(
      landingComposerWrite(landing),
      [],
      landing.settings,
    );
    return write === null
      ? null
      : {
          write,
          localRevision: landing.generation,
          occurrence: ordinaryDraftOccurrence(landing),
        };
  }

  const composerAddress = findComposerDraftAddressByDraftId(draftId);
  if (composerAddress !== null) {
    const draft = readComposerDraftSnapshot(composerAddress);
    if (composerSubmittedDraftDeleteIsPending(draftId)) return null;
    const write = ordinaryComposerDraftWrite(
      chatComposerWrite(composerAddress, draftId, draft),
      draft.browserAnnotations,
      null,
    );
    // Caret changes advance the sync generation. Annotation edits and applied
    // heads advance the content revision. Both invalidate a frozen snapshot.
    return write === null
      ? null
      : {
          write,
          localRevision: draft.generation + draft.revision,
          occurrence: ordinaryDraftOccurrence(draft),
        };
  }

  const modal = findNewChatByDraftId(draftId);
  if (modal === null) return null;
  const { epicId, patch } = modal;
  const write = ordinaryComposerDraftWrite(
    newChatComposerWrite(epicId, draftId, patch),
    [],
    patch.settings,
  );
  return write === null
    ? null
    : {
        write,
        localRevision: patch.generation + patch.revision,
        occurrence: ordinaryDraftOccurrence(patch),
      };
}

/**
 * Every dirty row this host's session writes. A row whose unsent edit another
 * account made is left dirty and untouched: that account's session saves it.
 */
function collectAllDirtyWrites(hostId: string): readonly DraftDirtyWrite[] {
  const out: DraftDirtyWrite[] = [];
  for (const { draft } of collectLandingDirtyWrites(hostId)) {
    if (owedByAnotherAccount(draft.editAccount)) continue;
    out.push({
      generation: draft.generation,
      editAccount: draft.editAccount,
      write: landingComposerWrite(draft),
    });
  }
  for (const { address, draft } of collectComposerDirtyWrites()) {
    if (composerHostByDraftKey.get(chatDraftKey(address)) !== hostId) continue;
    if (draft.draftId === null) continue;
    if (owedByAnotherAccount(draft.editAccount)) continue;
    out.push({
      generation: draft.generation,
      editAccount: draft.editAccount,
      write: chatComposerWrite(address, draft.draftId, draft),
    });
  }
  for (const { address, blockId, draft } of collectInterviewDirtyWrites()) {
    if (
      interviewHostByKey.get(interviewDraftBindingKey(address, blockId)) !==
      hostId
    ) {
      continue;
    }
    if (owedByAnotherAccount(draft.editAccount)) continue;
    out.push({
      generation: draft.generation,
      editAccount: draft.editAccount,
      write: interviewDraftWrite({
        draftId: draft.draftId,
        target: requiredChatTarget({
          epicId: address.epicId,
          chatId: address.chatId,
          blockId,
        }),
        revision: draft.hostRevision,
        lastTouchedAt: draft.lastTouchedAt,
        draft,
      }),
    });
  }
  for (const { epicId, patch } of collectNewChatDirtyWrites()) {
    if (newChatHostByEpicId.get(epicId) !== hostId) continue;
    if (patch.draftId === null) continue;
    if (owedByAnotherAccount(patch.editAccount)) continue;
    // The host a write is sent to owns the row. Nothing else records it on
    // this plane - the upsert path only calls `rememberSynced`, never an
    // `applyUpsert` - so without this a modal that published normally kept
    // `ownerHostId: null`, and the drafts list lost the row the moment the
    // epic was unbound and the `newChatBoundHostId` fallback went with it.
    useNewConversationModalStore
      .getState()
      .setNewChatOwnerHostId(epicId, hostId);
    out.push({
      generation: patch.generation,
      editAccount: patch.editAccount,
      write: newChatComposerWrite(epicId, patch.draftId, patch),
    });
  }
  return out;
}

function hostIdForDraft(draftId: string): string | null {
  const landingDeleteHostId = pendingLandingDraftDeleteHostId(draftId);
  if (landingDeleteHostId !== null) return landingDeleteHostId;
  const pendingDeleteHostId = pendingSubmittedDraftDeleteHostId(draftId);
  if (pendingDeleteHostId !== null) return pendingDeleteHostId;
  const landing = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
  if (landing !== undefined) {
    return landing.adoption.state === "adopted"
      ? landing.adoption.hostId
      : null;
  }
  const composerAddress = findComposerDraftAddressByDraftId(draftId);
  if (composerAddress !== null) {
    return composerHostByDraftKey.get(chatDraftKey(composerAddress)) ?? null;
  }
  const interview = findInterviewByDraftId(draftId);
  if (interview !== null) {
    return (
      interviewHostByKey.get(
        interviewDraftBindingKey(interview.address, interview.blockId),
      ) ?? null
    );
  }
  const newChat = findNewChatByDraftId(draftId);
  if (newChat !== null) {
    return newChatHostByEpicId.get(newChat.epicId) ?? null;
  }
  return null;
}

function sessionForDraft(draftId: string): DraftMirrorSession | null {
  const hostId = hostIdForDraft(draftId);
  if (hostId === null) return null;
  return sessions.get(hostId)?.session ?? null;
}

/**
 * Record the signed-in account on the row holding `draftId`, found in the
 * order `hostIdForDraft` looks, so only that account's session saves the edit.
 * Signed out, nothing is recorded and the row keeps what it had.
 */
function recordDraftEditAccount(draftId: string): void {
  const editAccount = currentDraftEditAccount();
  if (editAccount === null) return;
  if (setLandingDraftEditAccount(draftId, editAccount)) return;
  if (setComposerDraftEditAccount(draftId, editAccount)) return;
  if (setInterviewDraftEditAccount(draftId, editAccount)) return;
  setNewChatDraftEditAccount(draftId, editAccount);
}

function routeLocalEdit(draftId: string, authored: boolean): void {
  if (authored) recordDraftEditAccount(draftId);
  const landing = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
  // A foreign row is never written through its adoption host's session:
  // that host is not the placement (a replica's owner, or a host the
  // placement auto-followed away from). Its edit forked it onto a fresh row
  // of the placement host's own before applying, and that row routes.
  if (landing !== undefined && landingRowIsForeign(landing)) return;
  if (landing !== undefined && landing.adoption.state === "unadopted") {
    if (landingAdoptionHostId === null) return;
    sessions.get(landingAdoptionHostId)?.session.noteDirty(draftId);
    return;
  }
  sessionForDraft(draftId)?.noteDirty(draftId);
}

function routeLocalDelete(draftId: string, press: WritePress | null): void {
  // A receipt that names a host is an explicit route (History deleting an
  // own row through the host that holds it, whichever host the landing
  // placement points at) and takes precedence over the placement rule.
  const explicitHostId = pendingLandingDraftDeleteHostId(draftId);
  if (
    explicitHostId !== null &&
    pendingLandingDraftRetractHostId(draftId) !== null
  ) {
    void retractDraftThroughHost(explicitHostId, draftId);
    return;
  }
  const landing = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
  // A foreign row (still in the store: the notice precedes its removal) is
  // not this placement's to `drafts.delete`. Its cloud row is retracted on
  // the user's authority through the placement host instead; the owner
  // host tombstones its own row from there. The retract is recorded for the
  // account that owes it and retried until the host answers: on the desktop
  // in main's delete record, which the delivery driver sends for that
  // account only; elsewhere on the receipt, which the placement host's
  // session retries. A host without `drafts.retract` leaves the owner's row
  // (lossy, not broken).
  if (
    explicitHostId === null &&
    landing !== undefined &&
    landingRowIsForeign(landing)
  ) {
    if (landingAdoptionHostId !== null) {
      retireLandingDraftForRetract(draftId, landingAdoptionHostId);
      if (!desktopLandingSends())
        void retractDraftThroughHost(landingAdoptionHostId, draftId);
    }
    return;
  }
  if (desktopLandingSends() && explicitHostId === null && landing !== undefined)
    return;
  const hostId = explicitHostId ?? hostIdForDraft(draftId);
  if (hostId === null) return;
  const session = sessions.get(hostId)?.session;
  if (session === undefined) return;
  void session
    .deleteOwedOnHost(draftId, pendingLandingDraftEditAccount(draftId), press)
    .then((outcome) => {
      const client = sessionClients.get(hostId);
      const editAccount = pendingLandingDraftEditAccount(draftId);
      if (
        editAccount !== undefined &&
        (client === undefined || !sendsAsDraftOwner(client, editAccount))
      )
        return;
      settleLandingDeleteOutcome(draftId, hostId, outcome);
    });
}

/**
 * Retract a draft's cloud row on the user's authority through `hostId`,
 * for a row that host does not own (it would answer a `drafts.delete` with
 * `absent` and the owner's cloud row would survive). The caller has
 * recorded the pending retract on the id's receipt; the answer settles it
 * through the sink like a delete's (`deleted` / `absent` / `unsupported`
 * are terminal, a failure leaves it pending for the host's session to
 * retry). A mounted session is preferred, as for a delete; otherwise the
 * request goes out on the bare client. Resolves once the host has answered
 * or the request has failed and been left pending.
 */
async function retractDraftThroughHost(
  hostId: string,
  draftId: string,
): Promise<void> {
  const editAccount =
    pendingLandingDraftEditAccount(draftId) ??
    pendingSubmittedDraftDelete(draftId)?.editAccount;
  const session = sessions.get(hostId)?.session;
  if (session !== undefined) {
    const outcome = await session.retractOwedOnHost(draftId, editAccount);
    if (outcome !== "failed") sink.settleDelete(hostId, draftId, outcome);
    return;
  }
  const client = sessionClients.get(hostId);
  if (client === undefined) return;
  if (!sendsAsDraftOwner(client, editAccount)) return;
  try {
    const signal = draftMirrorWriteSignal();
    const response = await client.requestAsVersion(
      "drafts.retract",
      { draftId },
      {
        ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
        ...draftMirrorRequestLifetime(signal),
        dispatchSignal: draftOwnerDispatchSignal(signal, client, editAccount),
      },
    );
    sink.settleDelete(
      hostId,
      draftId,
      response.retracted ? "deleted" : "absent",
    );
  } catch (error: unknown) {
    if (isDraftsCapabilityMissing(error)) {
      sink.settleDelete(hostId, draftId, "unsupported");
      return;
    }
    appLogger.warn("[draft-mirror] drafts.retract failed", {
      error: describeLogError(error),
    });
  }
}

/**
 * Apply a host's `drafts.delete` answer to a landing retirement receipt -
 * only while the receipt still names `hostId`. Ownership never moves, so
 * `absent` is as final as `deleted`: the row is not on the host that owns
 * it. `failed` leaves the receipt pending for retry.
 */
function settleLandingDeleteOutcome(
  draftId: string,
  hostId: string,
  outcome: DraftDeleteOutcome,
): void {
  if (pendingLandingDraftDeleteHostId(draftId) !== hostId) return;
  if (outcome === "failed") return;
  completeLandingDraftDelete(draftId);
}

function routeLocalFlush(draftId: string): void {
  const landing = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
  if (landing !== undefined && landing.adoption.state === "unadopted") {
    if (landingAdoptionHostId === null) return;
    const session = sessions.get(landingAdoptionHostId)?.session;
    if (session === undefined) return;
    void session.flush([draftId]);
    return;
  }
  void flushDraftMirrorSessions([draftId]);
}

setDraftLocalEditListener(routeLocalEdit);
setDraftLocalDeleteListener(routeLocalDelete);
setDraftLocalFlushListener(routeLocalFlush);
setLandingPlacementHostReader(() => landingAdoptionHostId);

export async function drainDeliveredDraftWrites(
  draftIds: readonly string[],
): Promise<void> {
  const delivered = new Set(draftIds);
  const outstanding = [...drainingWrites].flatMap(([write, id]) =>
    delivered.has(id) ? [write] : [],
  );
  await Promise.all([
    ...outstanding,
    ...[...sessions.values()].map(({ session }) =>
      session.drainWrites(draftIds),
    ),
  ]);
}

export function captureMirroredDraftDelivery(
  draftId: string | null,
  hostId: string | null,
): DesktopDraftDelivery | null {
  if (!desktopLandingSends() || draftId === null || hostId === null)
    return null;
  const accountId = currentDraftBlobOwnerId();
  return accountId === null ? null : { draftId, target: { hostId, accountId } };
}

export function captureComposerDraftDeliveries(
  address: ChatDraftAddress,
  hostId: string | null,
): { readonly draftDeliveries?: readonly DesktopDraftDelivery[] } {
  const row = readComposerDraftSnapshot(address);
  const delivery = captureMirroredDraftDelivery(
    row.draftId,
    row.ownerHostId ?? hostId,
  );
  const ancestor = captureMirroredDraftDelivery(row.supersedes, hostId);
  const draftDeliveries = [
    ...(row.returnedDraftDeliveries ?? []),
    ...(delivery === null
      ? []
      : [
          {
            ...delivery,
            sourceChatId: address.chatId,
            source: composerDraftTakeSource(address),
          },
        ]),
    ...(ancestor === null
      ? []
      : [
          {
            ...ancestor,
            target: { ...ancestor.target, retract: true as const },
          },
        ]),
  ];
  return draftDeliveries.length === 0 ? {} : { draftDeliveries };
}

export async function deleteDeliveredLandingDraft(
  target: LandingDraftDeleteTarget,
  draftId: string,
  client: VersionedHostRequester<HostRpcRegistry> | null,
): Promise<DraftDeleteOutcome> {
  const session = sessions.get(target.hostId)?.session;
  if (session !== undefined) {
    const requester = sessionClients.get(target.hostId);
    if (
      requester === undefined ||
      !sendsAsQueueOwner(requester, target.accountId)
    )
      return "failed";
    const outcome = await session.deleteDeliveredOnHost(
      draftId,
      target.accountId,
      target.retract === true,
    );
    return sendsAsQueueOwner(requester, target.accountId) ? outcome : "failed";
  }
  if (client === null || !sendsAsQueueOwner(client, target.accountId))
    return "failed";
  try {
    const signal = draftMirrorWriteSignal();
    const options = {
      ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
      ...draftMirrorRequestLifetime(signal),
      dispatchSignal: guardHostDispatch(
        AbortSignal.any([signal]),
        () =>
          hostDispatchIsCurrent(signal) &&
          sendsAsQueueOwner(client, target.accountId),
      ),
    };
    const removed =
      target.retract === true
        ? (
            await client.requestAsVersion(
              "drafts.retract",
              { draftId },
              options,
            )
          ).retracted
        : (await client.requestAsVersion("drafts.delete", { draftId }, options))
            .deleted;
    if (!sendsAsQueueOwner(client, target.accountId)) return "failed";
    return removed ? "deleted" : "absent";
  } catch (error) {
    if (!sendsAsQueueOwner(client, target.accountId)) return "failed";
    if (isDraftDeleteAbsent(error)) return "absent";
    if (isDraftsCapabilityMissing(error)) return "unsupported";
    return "failed";
  }
}

useLandingSendStamps.subscribe(({ view }, previous) => {
  if (previous.view !== null || view === null) return;
  for (const { session } of sessions.values()) void session.refresh();
});

export interface AcquireDraftMirrorArgs {
  readonly hostId: string;
  readonly client: VersionedHostRequester<HostRpcRegistry>;
  readonly streamClient: IHostStreamClient<HostStreamRpcRegistry>;
  readonly timing: Partial<DraftMirrorTiming> | undefined;
}

export function upsertMirroredDraft(
  owner: {
    readonly hostId: string;
    readonly client: VersionedHostRequester<HostRpcRegistry>;
  },
  draft: DraftWrite,
  signal: AbortSignal,
) {
  const accountId = currentDraftBlobOwnerId();
  let dispatchSignal = signal;
  if (
    desktopLandingSends() &&
    (draft.kind === "landing" ||
      draft.kind === "chat-composer" ||
      draft.kind === "new-chat")
  ) {
    if (
      accountId === null ||
      !hostDispatchIsCurrent(signal) ||
      !admitDesktopDraftPublication(draft.draftId, {
        accountId,
        hostId: owner.hostId,
      })
    )
      return Promise.reject(
        new DOMException("Draft publication cancelled", "AbortError"),
      );
    dispatchSignal = guardHostDispatch(
      AbortSignal.any([signal]),
      () =>
        hostDispatchIsCurrent(signal) &&
        currentDraftBlobOwnerId() === accountId &&
        desktopLandingDraftAdmission(draft.draftId) === "allowed",
    );
  }
  const sent = owner.client.requestAsVersion(
    "drafts.upsert",
    { draft },
    {
      ...RELEASED_DRAFT_UPSERT_OPTIONS,
      signal,
      dispatchSignal,
    },
  );
  if (dispatchSignal !== signal)
    drainWhenDelivered(
      draft.draftId,
      sent.then(
        () => undefined,
        () => undefined,
      ),
    );
  return sent;
}

export function acquireDraftMirrorSession(
  args: AcquireDraftMirrorArgs,
): DraftMirrorSession {
  const existing = sessions.get(args.hostId);
  if (
    existing !== undefined &&
    (!landingDraftsUseDesktopProjection() ||
      existing.accountId === currentDraftBlobOwnerId())
  ) {
    existing.refCount += 1;
    return existing.session;
  }
  if (existing !== undefined) closeDraftMirrorSession(args.hostId, existing);
  const version = readHostDirectoryEntry(args.hostId)?.version ?? null;
  return openDraftMirrorSession(args, undefined, version);
}

/** Release the account's entry, even if another account has since used this host. */
export function holdDraftMirrorSession(
  args: AcquireDraftMirrorArgs,
): () => void {
  acquireDraftMirrorSession(args);
  const entry = sessions.get(args.hostId);
  return () => {
    if (sessions.get(args.hostId) === entry)
      releaseDraftMirrorSession(args.hostId);
  };
}

export function readDraftMirrorRetryVersion(hostId: string): string | null {
  const entry = sessions.get(hostId);
  if (entry === undefined || !entry.session.hasStopped()) return null;
  const version = readHostDirectoryEntry(hostId)?.version ?? null;
  return version === entry.attemptedVersion ? null : version;
}

export function retryDraftMirrorSession(args: AcquireDraftMirrorArgs): void {
  const version = readDraftMirrorRetryVersion(args.hostId);
  const entry = sessions.get(args.hostId);
  if (
    version === null ||
    entry === undefined ||
    (landingDraftsUseDesktopProjection() &&
      entry.accountId !== currentDraftBlobOwnerId())
  )
    return;

  entry.attemptedVersion = version;
  entry.session.close();
  openDraftMirrorSession(args, entry, version);
}

function openDraftMirrorSession(
  args: AcquireDraftMirrorArgs,
  existing: SessionEntry | undefined,
  version: string | null,
): DraftMirrorSession {
  // New session = new host connection. Re-probe blob methods so a
  // host that upgraded while this renderer stayed up is not stuck
  // blob-less until restart.
  forgetBlobUnsupportedHost(args.hostId);
  // Same signal, same reason, for the cloud payload read this host pipes.
  forgetCloudDraftPayloadUnsupportedHost(args.hostId);
  const session = new DraftMirrorSession({
    hostId: args.hostId,
    rpc: {
      list: async (draftIds) => {
        const listed = await args.client.requestAsVersion(
          "drafts.list",
          draftIds === null ? {} : { draftIds: [...draftIds] },
          DRAFT_LIST_OPTIONS,
        );
        if (sessions.get(args.hostId)?.session === session) {
          setCloudScopeId(args.hostId, listed.scopeId ?? null);
        }
        return listed;
      },
      upsert: (draft, signal, editAccount) => {
        if (!sendsAsDraftOwner(args.client, editAccount))
          return Promise.reject(
            new DOMException("Draft owner changed", "AbortError"),
          );
        const guarded = draftOwnerDispatchSignal(
          signal,
          args.client,
          editAccount,
        );
        return ownerCheckedResult(
          upsertMirroredDraft(args, draft, guarded),
          args.client,
          editAccount,
        );
      },
      delete: (draftId, signal, editAccount) =>
        !sendsAsDraftOwner(args.client, editAccount)
          ? Promise.reject(
              new DOMException("Draft owner changed", "AbortError"),
            )
          : ownerCheckedResult(
              args.client.requestAsVersion(
                "drafts.delete",
                { draftId },
                {
                  ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
                  ...draftMirrorRequestLifetime(signal),
                  dispatchSignal: draftOwnerDispatchSignal(
                    signal,
                    args.client,
                    editAccount,
                  ),
                },
              ),
              args.client,
              editAccount,
            ),
      retract: (draftId, signal, editAccount) =>
        !sendsAsDraftOwner(args.client, editAccount)
          ? Promise.reject(
              new DOMException("Draft owner changed", "AbortError"),
            )
          : ownerCheckedResult(
              args.client.requestAsVersion(
                "drafts.retract",
                { draftId },
                {
                  ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
                  ...draftMirrorRequestLifetime(signal),
                  dispatchSignal: draftOwnerDispatchSignal(
                    signal,
                    args.client,
                    editAccount,
                  ),
                },
              ),
              args.client,
              editAccount,
            ),
    },
    streamClient: args.streamClient,
    sink,
    timing: args.timing,
    now: undefined,
    onStopped: () => {
      if (sessions.get(args.hostId)?.session === session) {
        notifyStoppedSessionListeners();
      }
    },
  });
  sessionClients.set(args.hostId, args.client);
  if (existing === undefined) {
    sessions.set(args.hostId, {
      accountId: currentDraftBlobOwnerId(),
      session,
      attemptedVersion: version,
      refCount: 1,
    });
    notifySessionListeners();
  } else {
    // Keep existing leases on the host entry when its stopped session changes.
    existing.session = session;
    notifyStoppedSessionListeners();
  }
  // Every cloud address remembered for this host names the requester of the
  // mirror that ingested it, and that mirror has just been replaced. The
  // ingest hook will not re-record them - an already-applied head stays in its
  // `ingested` set - so without this the registry keeps a closed requester
  // until a new head arrives or the tree remounts.
  rebindCloudDraftImageClientForHost(args.hostId, args.client);
  session.start();
  return session;
}

/**
 * The requester for a host this window currently holds a draft mirror on, or
 * `null`.
 *
 * The same map `applyHostDocument` consults before it fetches a document's
 * blobs, exposed so a READER can ask the same question. That equivalence is the
 * point: a host with no mirror session here is a host this window never
 * uploaded a draft blob to, so there is nothing for `drafts.readBlob` to find -
 * and a requester built some other way would be addressing a host whose draft
 * store this window has no relationship with.
 */
export function draftMirrorClientForHost(
  hostId: string | null,
): VersionedHostRequester<HostRpcRegistry> | null {
  if (hostId === null) return null;
  return sessionClients.get(hostId) ?? null;
}

export function releaseDraftMirrorSession(hostId: string): void {
  const existing = sessions.get(hostId);
  if (existing === undefined) return;
  existing.refCount -= 1;
  if (existing.refCount > 0) return;
  closeDraftMirrorSession(hostId, existing);
}

function closeDraftMirrorSession(hostId: string, entry: SessionEntry): void {
  for (const [id, promise] of entry.session.pendingWrites()) {
    const write = promise.catch(() => undefined);
    drainWhenDelivered(id, write);
  }
  entry.session.close();
  sessions.delete(hostId);
  sessionClients.delete(hostId);
  cloudScopeIdByHost.delete(hostId);
  notifyCloudScopeListeners();
  notifySessionListeners();
}

useAuthStore.subscribe((state, previous) => {
  const accountId = state.contextMetadata?.userId ?? null;
  const previousAccountId = previous.contextMetadata?.userId ?? null;
  if (accountId === previousAccountId) return;
  draftMirrorAccountLifetime += 1;
  if (!landingDraftsUseDesktopProjection()) return;
  // Preserve reading claims until their own effect cleans up. Expiring
  // them here would let an old cleanup abandon a fresh reader of that head.
  for (const [key, record] of cloudDraftHeads) {
    if (record.state === "settled") cloudDraftHeads.delete(key);
  }
  for (const [hostId, entry] of sessions) {
    if (entry.accountId !== accountId) closeDraftMirrorSession(hostId, entry);
  }
  restoreLandingMirrorsAfterAccountChange();
  notifySessionListeners();
});

export async function flushDraftMirrorSessions(
  draftIds: ReadonlyArray<string> | null,
): Promise<void> {
  if (draftIds === null) {
    await Promise.all(
      [...sessions.values()].map((entry) => entry.session.flush(null)),
    );
    return;
  }
  const idsByHost = new Map<string, string[]>();
  for (const draftId of draftIds) {
    const hostId = hostIdForDraft(draftId);
    if (hostId === null) continue;
    const bucket = idsByHost.get(hostId);
    if (bucket === undefined) {
      idsByHost.set(hostId, [draftId]);
      continue;
    }
    bucket.push(draftId);
  }
  await Promise.all(
    [...idsByHost.entries()].map(([hostId, ids]) => {
      const session = sessions.get(hostId)?.session;
      return session === undefined ? Promise.resolve() : session.flush(ids);
    }),
  );
}

/**
 * Adopt on the first debounced sync for the landing
 * placement host, not on mount. `wanted === null` means every dirty
 * unadopted landing draft (bootstrap / flush-all).
 */
export async function adoptUnadoptedLandingDraftsForHost(
  hostId: string,
  wanted: ReadonlySet<string> | null,
): Promise<void> {
  if (landingAdoptionHostId !== hostId) return;
  const client = sessionClients.get(hostId);
  // `upsertDirty` awaits this before it collects a single write, so awaiting
  // each draft's blobs in turn put N serialized round trips in front of the
  // first upsert of every bootstrap flush. The uploads are independent.
  const uploads: Promise<void>[] = [];
  for (const draft of collectUnadoptedLandingDrafts()) {
    if (wanted !== null && !wanted.has(draft.id)) continue;
    if (owedByAnotherAccount(draft.editAccount)) continue;
    if (client !== undefined && !sendsAsDraftOwner(client, draft.editAccount))
      continue;
    adoptLandingDraft(draft.id, hostId);
    if (client === undefined) continue;
    const hashes = blobHashesFromContent(draft.content);
    uploads.push(
      putDraftBlobs(
        hostId,
        draftBlobClientForOwner(client, draft.editAccount),
        hashes,
        draft.editAccount === undefined
          ? currentDraftBlobOwnerId()
          : client.getRequestContextUserId(),
      ).then((confirmed) => {
        if (sendsAsDraftOwner(client, draft.editAccount))
          rememberLandingBlobsOnHost(draft.id, confirmed);
      }),
    );
  }
  await Promise.all(uploads);
}

export function resetDraftMirrorCoordinatorForTests(): void {
  resetOrdinaryDraftPlacements();
  for (const entry of sessions.values()) {
    entry.session.close();
  }
  sessions.clear();
  drainingWrites.clear();
  sessionClients.clear();
  knownLandingDraftIds.clear();
  applyingDraftIds.clear();
  deletedComposerLines.clear();
  cloudScopeIdByHost.clear();
  composerHostByDraftKey.clear();
  interviewHostByKey.clear();
  interviewBindingRefs.clear();
  newChatHostByEpicId.clear();
  landingAdoptionHostId = null;
  cloudIngestSeq = 0;
  cloudIngestSeqByDraft.clear();
  if (landingApplyTurn !== null) {
    clearTimeout(landingApplyTurn.timer);
    for (const row of landingTurnRows.splice(0)) row.settle(false);
    landingApplyTurn.resolve();
    landingApplyTurn = null;
  }
  cloudSweepFenceByRow.clear();
  cloudSweepFenceByDraftId.clear();
  cloudDraftHeads.clear();
  cloudDraftRowHosts.clear();
  cloudDraftHeadAbandonListeners.clear();
  inheritableLandingTabs.clear();
  retiredStashIdsThisSession.clear();
  resetDraftBlobTransportForTests();
  resetCloudDraftImageRecoveryForTests();
  notifyCloudScopeListeners();
  notifySessionListeners();
  // Re-bind production listeners. Tests that install their own must not
  // leave `routeLocalDelete` unbound for later files in the same worker.
  setDraftLocalEditListener(routeLocalEdit);
  setDraftLocalDeleteListener(routeLocalDelete);
  setDraftLocalFlushListener(routeLocalFlush);
  setLandingPlacementHostReader(() => landingAdoptionHostId);
}

export function draftMirrorSessionCountForTests(): number {
  return sessions.size;
}

export async function submitComposerDraft(
  address: ChatDraftAddress,
): Promise<void> {
  const before = readComposerDraftSnapshot(address);
  const hostId =
    before.draftId === null ? null : hostIdForDraft(before.draftId);
  const store = useComposerDraftStore.getState();
  store.clearDraft(address);
  if (before.draftId === null || hostId === null) return;
  // A row the tab host does not own (a replica, or another host's row),
  // submitted without an edit that would have forked it: `drafts.delete`
  // there would answer `absent` and the owner's cloud row would survive.
  // The id is dropped with no pending delete, and the cloud row is
  // retracted on the user's authority through the tab host instead - the
  // same rule the landing path applies to a foreign row.
  const foreign = composerDraftRowIsForeign(before, hostId);
  // Retire the id BEFORE any host round trip below is awaited. `clearDraft`
  // keeps it, so an edit typed during an awaited retract or delete would
  // re-dirty the id, the mirror could upsert it, and the tombstone that
  // follows would remove that content and mark it synced. Fenced first,
  // the next edit mints a fresh id and a fresh host row.
  store.fenceAndDetachSubmittedDraft(
    address,
    before.draftId,
    foreign ? null : hostId,
  );
  // A fork whose first write has not been acknowledged still carries
  // `supersedes`: the upsert that would make the host retract the
  // ancestor's cloud row has not landed (and after the fence above it never
  // will), while the delete of the fresh id answers `absent`. The ancestor
  // is retracted here on the user's authority instead, whatever the fresh
  // row's ownership reads; a host that already retracted it (the ack raced
  // this submit) has nothing left to pay.
  if (before.supersedes !== null) {
    store.recordPendingSubmittedDraftRetract(before.supersedes, hostId);
    await retractDraftThroughHost(hostId, before.supersedes);
  }
  if (foreign) {
    store.recordPendingSubmittedDraftRetract(before.draftId, hostId);
    await retractDraftThroughHost(hostId, before.draftId);
    return;
  }
  await retrySubmittedDraftDelete(before.draftId);
}

/**
 * Send (or re-send) the pending delete/retract a submit or a drafts-list
 * delete recorded for `draftId`, through the session of the host its receipt
 * names. No session, no request - the receipt stays pending for whichever
 * session mounts next. A receipt another account owes is left for that
 * account's session. Exported for the drafts list, whose rows belong to
 * composers that are not mounted: it fences the row exactly as submit does and
 * then needs that same receipt acted on.
 */
export async function retrySubmittedDraftDelete(
  draftId: string,
): Promise<void> {
  const pending = pendingSubmittedDraftDelete(draftId);
  if (pending === null || owedByAnotherAccount(pending.editAccount)) return;
  const session = sessions.get(pending.hostId)?.session;
  if (session === undefined) return;
  const outcome = pending.retract
    ? await session.retractOwedOnHost(draftId, pending.editAccount)
    : await session.deleteOwedOnHost(draftId, pending.editAccount, null);
  const client = sessionClients.get(pending.hostId);
  if (
    outcome !== "failed" &&
    (pending.editAccount === undefined ||
      (client !== undefined && sendsAsDraftOwner(client, pending.editAccount)))
  ) {
    useComposerDraftStore.getState().completeSubmittedDraftDelete(draftId);
  }
}

export function collectDraftMirrorDirtyWrites(
  hostId: string,
): readonly DraftDirtyWrite[] {
  return collectAllDirtyWrites(hostId);
}

export async function applyIncomingDraftDocument(
  document: DraftDocument,
): Promise<void> {
  await applyHostDocument(
    document,
    null,
    null,
    captureDraftMirrorApplyLifetime(),
  );
}

export async function ingestCloudDraftSummary(
  input: {
    readonly hostId: string;
    readonly summary: CloudChatSummary;
    readonly document: DraftDocument;
  } & (
    | { readonly readIsCurrent: () => boolean }
    | { readonly readOwner: string | null }
  ),
): Promise<void> {
  const browserOwnerIsCurrent =
    "readOwner" in input
      ? () => currentDraftBlobOwnerId() === input.readOwner
      : null;
  const browserReadMayApply = () => {
    if (browserOwnerIsCurrent?.() !== false) return true;
    releaseCloudDraftHeadRead(input.summary);
    return false;
  };
  const stillCurrent = () =>
    (!("readIsCurrent" in input) || input.readIsCurrent()) &&
    cloudDraftHeadClaimStands(input.summary);
  const desktopReadMaySettle = () =>
    browserOwnerIsCurrent !== null || stillCurrent();
  if (!desktopReadMaySettle()) return;
  if (input.summary.ownerHostId === input.hostId) return;
  // A host-bound surface is never a replica here. `applyComposerHostDocument`
  // keys on the target's task and chat, so ingesting another host's
  // chat-composer draft
  // overwrites the row for a chat that lives on THAT host - flipping the
  // owning host's own live draft to `origin: "replica"`, which would make
  // the chat composer fork it on the next keystroke. Every tile mount
  // re-ran this. Settled for this head: the decision is about the KIND, so
  // nothing a later mount could read would change it.
  if (draftKindIsHostBound(input.document.kind)) {
    settleCloudDraftHead(input.summary, SETTLED_WITHOUT_MIRROR);
    return;
  }
  if (!browserReadMayApply()) return;
  // The absence-sweep fence is reserved by `applyHostDocument` at its
  // (synchronous) start, before the blob reads: an older directory request
  // settling in that window already sees this row as newer than its
  // snapshot. Ownership never moves, so there is nothing else to admit: a
  // dirty own row keeps its content (`applyLandingHostDocument`), and a
  // replica head is exactly what the directory is for.
  // A stash row's bytes have to arrive WITH it. `ingestRemote` is idempotent
  // by entry id and the images ride the same durable write as the row, so
  // there is no second chance after the apply - which is why this fetch is
  // here rather than beside the landing/new-chat recovery below.
  //
  // Never fatal to the apply. A stash row that lands without its images is
  // exactly the status quo and still restores its text; a row that does not
  // land at all because a blob read failed would be a regression, so the
  // fetch answers with an empty map on every failure and the apply proceeds.
  // The KIND is checked here, synchronously, rather than inside the fetch.
  // `applyHostDocument` reserves the absence-sweep fence at its synchronous
  // start, so any await between this point and that call hands a concurrent
  // directory sweep a window in which the row is not yet fenced - and awaiting
  // an async function that returns immediately still yields a microtask, which
  // is enough. A landing or new-chat document therefore reaches the apply with
  // no suspension at all, exactly as before.
  //
  // A stash document does suspend, and may: the fence is landing-only, and a
  // stash row is not swept by the directory pass.
  const fetchesStashImages = input.document.kind === "stash-entry";
  const stashImages = fetchesStashImages
    ? await recoverCloudStashImages(input)
    : null;
  // A newer head of the row claimed or installed while this read was in
  // flight (two host-scoped directory caches list successive heads at once).
  // The settle below would leave that record alone, but the apply has to be
  // refused too: a cloud document carries a synthetic revision, so the store
  // would take the older head over the newer one and the row would show it
  // for as long as the newer record stands.
  const headMayApply = () => browserReadMayApply() && stillCurrent();
  if (!headMayApply()) return;
  const installed = await applyHostDocument(
    input.document,
    stashImages,
    null,
    browserOwnerIsCurrent ?? stillCurrent,
  );
  if (!desktopReadMaySettle()) return;
  // What the guard remembers about this head. An installed landing head is
  // remembered WITH its mirror's id, so the record ends when that mirror
  // leaves the store. An installed new-chat or stash document has no mirror
  // the store can vouch for and is settled for this renderer: a patch the
  // user discards locally comes back on the next head, not the next mount
  // (stash already worked this way, `retiredStashIdsThisSession`). A landing
  // head refused because its id is RETIRED here is settled too (a landing
  // pending delete is such a retirement receipt). Every other refusal - a
  // newer apply or a dirty local row
  // - is about this moment, not this head, so the record is released and
  // the next mount asks again, as it always did.
  if (installed) {
    settleCloudDraftHead(input.summary, installedHeadSettlement(input));
  } else if (
    input.document.kind === "landing" &&
    landingDraftIsRetired(input.document.draftId)
  ) {
    settleCloudDraftHead(input.summary, SETTLED_WITHOUT_MIRROR);
  } else {
    releaseCloudDraftHeadRead(input.summary);
  }
  // An abandoned apply roots no images for recovery.
  if (!installed) return;
  if (browserOwnerIsCurrent?.() !== false)
    recoverIngestedCloudDraftImages(input);
  // The ingesting host is a host of the ROW too: a later head of the row
  // installed through another host registers it for that head's images when
  // its directory is still cached at this one. Noted AFTER its own sources
  // are recorded above, so the note's registration for this head is the
  // registry's no-op.
  noteCloudDraftHeadHost(input.summary, input.hostId);
}

/**
 * Fetch a cloud-ingested STASH document's images, for handing to the apply.
 *
 * The stash twin of {@link recoverIngestedCloudDraftImages} runs before apply:
 * a stash row is CONVERTED, and conversion needs its bytes in the handed map.
 *
 * The transfer verifies each digest. An unrooted stash hash stays ephemeral
 * until conversion admits it through the landing image budget.
 *
 * Answers an EMPTY map for every failure, including a fetch that raises: the
 * caller applies the document either way, and a stash entry whose images are
 * missing is the behaviour this replaces, not a new one.
 */
async function recoverCloudStashImages(input: {
  readonly hostId: string;
  readonly summary: CloudChatSummary;
  readonly document: DraftDocument;
}): Promise<ReadonlyMap<string, ImageBlob> | null> {
  const { document } = input;
  if (document.kind !== "stash-entry") return null;
  const hashes = blobHashesOfDocument(document);
  if (hashes.length === 0) return null;
  // The ingesting host's requester, for the reason the sibling states: the
  // cloud read is a byte pipe through whatever host this device runs.
  const client = sessionClients.get(input.hostId);
  if (client === undefined) return null;
  // One account check ahead of every record below: the registry refuses a
  // source from another account per record, with a line each, and a row of
  // an account this window no longer serves has nothing worth asking for.
  if (input.summary.identity.ownerUserId !== currentDraftBlobOwnerId()) {
    return null;
  }
  let recovered: ReadonlyMap<string, ImageBytes>;
  try {
    recovered = await recoverCloudDraftImages({
      identity: input.summary.identity,
      hostId: input.hostId,
      client,
      hashes,
    });
  } catch (error: unknown) {
    appLogger.warn("[draft-mirror] cloud stash image recovery failed", {
      error: describeLogError(error),
    });
    return null;
  }
  // A byte the reading host's pipe missed is asked of another mounted host
  // of the row. A stash entry is converted before its head settles, and its
  // settlement keeps no image hashes, so the hosts whose mounts skipped
  // this head (`noteCloudDraftHeadHost` remembers them on the row) would
  // otherwise never be a source for it - and the conversion retires the
  // source row, so the miss would be for good. One host at a time, each
  // asked only for the hashes still missing, until nothing is missing or
  // the row's hosts are exhausted. A hash NO host of the row can serve ends
  // with the row's addresses recorded over an earlier draft's for the same
  // bytes (the registry keeps three per hash): accepted, since it takes
  // three mounted hosts, a shared hash, and that earlier draft's bytes
  // still readable where this row's are not, against a conversion that
  // would otherwise lose a recoverable image. Each pass is the registry's
  // own walk over every address it holds for the hash, so a later pass may
  // ask the reading host again for a hash it already missed: bounded by the
  // walk's attempt cap, and it loses nothing (the miss may have been a
  // transient of that pipe).
  let missing = hashes.filter((hash) => !recovered.has(hash));
  // The row's hosts are re-read before every turn, and each host's
  // requester is looked up as its turn comes, never ahead of the earlier
  // hosts' awaits: a mount that starts during the pass notes its host on
  // the row then and is asked too, and a session released and re-acquired
  // meanwhile has a new requester (the old one would be recorded over the
  // rebind and fail for nothing). A remembered host without a session is
  // not counted as asked, so one that mounts later in the pass gets its
  // turn.
  const asked = new Set<string>([input.hostId]);
  while (missing.length !== 0) {
    const fallback = nextStashImageFallbackHost(input.summary, asked);
    if (fallback === null) break;
    asked.add(fallback.hostId);
    try {
      const more = await recoverCloudDraftImages({
        identity: input.summary.identity,
        hostId: fallback.hostId,
        client: fallback.client,
        hashes: missing,
      });
      recovered = new Map([...recovered, ...more]);
      missing = missing.filter((hash) => !recovered.has(hash));
    } catch (error: unknown) {
      appLogger.warn(
        "[draft-mirror] cloud stash image recovery through another host failed",
        { error: describeLogError(error) },
      );
    }
  }
  const images = new Map<string, ImageBlob>();
  for (const hash of hashes) {
    const bytes = recovered.get(hash);
    if (bytes === undefined) continue;
    // Sniffed from the BYTES, never from the document's `mimeType` attr, and
    // with NO fallback. The transport's readers answer `"image/png"` for bytes
    // that sniff to nothing, which suits the landing partition - it holds bytes,
    // not records - but the stash reads a blob back through
    // `isValidStashBlobRecord`, which requires the sniff to equal the stored
    // MIME and answers `corrupt` when it does not. A label this side cannot
    // justify is therefore a record that reads as damaged later, so it is not
    // minted at all.
    const mimeType = sniffImageMimeType(bytes);
    if (mimeType === null) continue;
    images.set(hash, { bytes, mimeType });
  }
  return images;
}

/**
 * The first host remembered on the row, in the order they were remembered,
 * that is not in `asked` and has a session mounted here, with the requester
 * it holds right now; `null` when there is none.
 */
function nextStashImageFallbackHost(
  summary: CloudChatSummary,
  asked: ReadonlySet<string>,
): { hostId: string; client: VersionedHostRequester<HostRpcRegistry> } | null {
  const key = cloudDraftIdentityKey(summary);
  for (const rowHostId of cloudDraftRowHosts.get(key) ?? []) {
    if (asked.has(rowHostId)) continue;
    const client = sessionClients.get(rowHostId);
    if (client !== undefined) return { hostId: rowHostId, client };
  }
  return null;
}

/**
 * Remember the published image addresses of a cloud-ingested draft without
 * pulling image bytes into this window during bootstrap.
 *
 * This is the ONLY path where that can be true. A document that arrives on
 * `drafts.subscribe` came from a host this window holds a mirror on, so
 * `applyHostDocument` has already read its blobs off that host; a document that
 * arrives here may be owned by a host this window is not mirroring, which is the
 * second-window and offline-owner case the replica exists for.
 *
 * Run AFTER the apply so the row already roots these hashes. Visible-draft
 * idle prefetch and render/submit resolution use these addresses later.
 *
 * Landing and new-chat only. Stash entries also reach this function, and their
 * bytes are deliberately NOT recovered here: a stash row is converted into a
 * closed start-page draft, and `convertStashEntry` writes its images into the
 * landing partition as part of that one conversion - so bytes fetched after
 * the row lands have nowhere to go. Recovering them means handing an images
 * map to `convertStashDocument` BEFORE it applies, which is custody work of
 * its own.
 */
function recoverIngestedCloudDraftImages(input: {
  readonly hostId: string;
  readonly summary: CloudChatSummary;
  readonly document: DraftDocument;
}): void {
  const { document } = input;
  if (document.kind !== "landing" && document.kind !== "new-chat") return;
  const hashes = blobHashesOfDocument(document);
  if (hashes.length === 0) return;
  // The INGESTING host's requester: the cloud read is a byte pipe through
  // whatever host this device runs, and this is the one we know is mounted -
  // every site that runs the cloud ingest acquires this mirror alongside it.
  const client = sessionClients.get(input.hostId);
  if (client === undefined) return;
  // Already recorded when this host was on the row's host set at the settle
  // just above (it ingested an earlier head of the row); one record per host
  // per head, whichever path reaches the registry first.
  if (
    cloudDraftImageSourcesRecorded(input.summary.identity, input.hostId, hashes)
  ) {
    return;
  }
  recordCloudDraftImageSources({
    identity: input.summary.identity,
    hostId: input.hostId,
    client,
    hashes,
  });
}

/**
 * Delete a landing draft through `hostId` from a surface that holds that
 * host's client but need not have a mirror session mounted: History runs on
 * the app-wide host, and only the landing placement and mounted tabs
 * acquire sessions, so with the composer pinned elsewhere the routed
 * delete (`notifyDraftLocalDelete` -> `routeLocalDelete`) has no session to
 * reach. A mounted session is preferred (it serializes the tombstone
 * behind in-flight upserts); otherwise the tombstone goes out on the
 * client directly. The receipt stays pending until the host answers, so a
 * failure is retried by whichever session for that host mounts later.
 */
export function deleteLandingDraftThroughHost(
  draftId: string,
  hostId: string,
  client: VersionedHostRequester<HostRpcRegistry> | null,
): void {
  deleteLandingDraftOnHost(draftId, hostId);
  if (sessions.has(hostId) || client === null) return;
  if (pendingLandingDraftDeleteHostId(draftId) !== hostId) return;
  const editAccount = pendingLandingDraftEditAccount(draftId);
  if (!sendsAsDraftOwner(client, editAccount)) return;
  const signal = draftMirrorWriteSignal();
  void client
    .requestAsVersion(
      "drafts.delete",
      { draftId },
      {
        ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
        ...draftMirrorRequestLifetime(signal),
        dispatchSignal: draftOwnerDispatchSignal(signal, client, editAccount),
      },
    )
    .then((response) => {
      if (!sendsAsDraftOwner(client, editAccount)) return;
      settleLandingDeleteOutcome(
        draftId,
        hostId,
        response.deleted ? "deleted" : "absent",
      );
    })
    .catch((error: unknown) => {
      if (!sendsAsDraftOwner(client, editAccount)) return;
      if (isDraftDeleteAbsent(error)) {
        settleLandingDeleteOutcome(draftId, hostId, "absent");
        return;
      }
      if (isDraftsCapabilityMissing(error)) {
        settleLandingDeleteOutcome(draftId, hostId, "unsupported");
        return;
      }
      appLogger.warn("[draft-mirror] direct drafts.delete failed", {
        error: describeLogError(error),
      });
    });
}

/**
 * A directory request's position in the ingest sequence, taken at its
 * dispatch. Fresh for every request, so two snapshots never share one: the
 * sweep fence a walk of the older snapshot reserves at that snapshot's
 * position must outrank only the requests dispatched before it.
 */
export function cloudDraftIngestSeq(): number {
  cloudIngestSeq += 1;
  return cloudIngestSeq;
}

/**
 * The row's identity plus the head it currently publishes: the key a mount
 * tracks its own in-flight reads under. `headSha256` is part of it because
 * the identity alone is stable across publishes: a newer head for the same
 * draft must be a new key, or the replica goes stale.
 */
export function cloudDraftHeadKey(summary: CloudChatSummary): string {
  return `${cloudDraftIdentityKey(summary)}:${summary.headSha256}`;
}

/**
 * Whether a mount may skip the head a directory row lists: another mount is
 * reading it now, or this renderer has settled it. A head settled with a
 * mirror id answers true only while that mirror is still in the landing
 * store; a mirror removed by any road ends the record, and the next mount
 * reads the head again. A record for a DIFFERENT head of the same row is not
 * this head's and answers false.
 */
export function cloudDraftHeadSettled(summary: CloudChatSummary): boolean {
  const key = cloudDraftIdentityKey(summary);
  const record = cloudDraftHeads.get(key);
  if (record === undefined) return false;
  if (record.headSha256 !== summary.headSha256) {
    // A listing older than the record is a stale cache, not a new head:
    // nothing to read, and the record stands.
    return listingIsOlderThanRecord(record, summary);
  }
  if (record.state === "reading") {
    advanceCloudDraftHeadStamp(key, record, summary);
    return true;
  }
  if (record.mirrorId === null) {
    // Settled WITHOUT a mirror: a terminal read refusal, a host-bound kind,
    // an installed new-chat or stash document. A later publication of the
    // same digest is a new fact about the row - the read's `unpublished` or
    // `missing` answer was a retraction the owner has since undone with the
    // same content - so the settlement does not carry over it: the head is
    // read again. An installed landing head below needs no re-read for
    // identical bytes; it only advances its stamp.
    if (listingIsLaterThanRecord(record, summary)) {
      cloudDraftHeads.delete(key);
      return false;
    }
    return true;
  }
  const mirrorId = record.mirrorId;
  const mirror = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === mirrorId);
  // Present AND this row's. Cloud ids are host-minted, so another owner's
  // row under the same id installs over this mirror's id; the record is
  // keyed per row and would otherwise keep answering "settled" for a mirror
  // that now shows the other owner's draft. An unowned mirror matches, as
  // the absence sweep's owner check has it.
  const present =
    mirror !== undefined &&
    (mirror.ownerHostId === null || mirror.ownerHostId === summary.ownerHostId);
  if (!present) {
    cloudDraftHeads.delete(key);
    return false;
  }
  advanceCloudDraftHeadStamp(key, record, summary);
  return true;
}

/**
 * The same digest listed again at a later publication time: a row that
 * published A, then B, then byte-identical A again. The content is settled,
 * but the record's order stamp must move to the republication, or a stale
 * cache delivering B afterwards reads as newer than the record and rolls
 * the mirror back to it.
 */
function advanceCloudDraftHeadStamp(
  key: string,
  record: CloudDraftHeadRecord,
  summary: CloudChatSummary,
): void {
  const publishedAt = laterPublication(record.publishedAt, summary.publishedAt);
  if (publishedAt === record.publishedAt) return;
  cloudDraftHeads.set(key, { ...record, publishedAt });
}

/**
 * Whether `summary` is a LATER publication of the same digest than the
 * record holds. Unknown on either side compares as not later.
 */
function listingIsLaterThanRecord(
  record: CloudDraftHeadRecord,
  summary: CloudChatSummary,
): boolean {
  return (
    record.headSha256 === summary.headSha256 &&
    publishedLaterThan(summary.publishedAt, record.publishedAt)
  );
}

/**
 * Whether `later` is a LATER publication time than `earlier`: the one rule
 * for "the same digest was republished since". Unknown on either side
 * compares as not later.
 */
function publishedLaterThan(
  later: number | null,
  earlier: number | null,
): boolean {
  return later !== null && earlier !== null && later > earlier;
}

/** The later of two publication times; an unknown side yields the other. */
function laterPublication(
  current: number | null,
  listed: number | null,
): number | null {
  if (current === null) return listed;
  if (listed === null) return current;
  return listed > current ? listed : current;
}

/**
 * Whether another mount of this renderer is reading the head a row lists
 * right now. A mount that skips such a head still reserves the row's SWEEP
 * fence on its walk, as every listed head is: the reader's apply must not
 * meet a replica this mount's absence sweep dropped in the meantime. The
 * ingest fence is the reader's own.
 */
export function cloudDraftHeadReading(summary: CloudChatSummary): boolean {
  const record = cloudDraftHeads.get(cloudDraftIdentityKey(summary));
  return (
    record !== undefined &&
    record.state === "reading" &&
    record.headSha256 === summary.headSha256
  );
}

/**
 * A mount is about to read this head: other mounts skip it from here on. One
 * record per row, so a read of a newer head displaces whatever the row held.
 */
export function beginCloudDraftHeadRead(summary: CloudChatSummary): void {
  const key = cloudDraftIdentityKey(summary);
  const current = cloudDraftHeads.get(key);
  // A read started from a stale listing must not displace the newer head's
  // record (the hook asks `cloudDraftHeadSettled` first and will not start
  // one; this holds for any caller).
  if (current !== undefined && listingIsOlderThanRecord(current, summary)) {
    return;
  }
  cloudDraftHeads.set(key, {
    headSha256: summary.headSha256,
    // A record of the SAME digest may already carry a later republication
    // stamp than the listing this read starts from; the stamp never moves
    // back.
    publishedAt:
      current !== undefined && current.headSha256 === summary.headSha256
        ? laterPublication(current.publishedAt, summary.publishedAt)
        : summary.publishedAt,
    state: "reading",
    mirrorId: null,
    imageHashes: [],
  });
}

/**
 * Whether `summary` lists an OLDER head of the row than `record` holds: a
 * different digest published earlier. Unknown on either side (an unpublished
 * row) compares as not older, which is the pre-existing behaviour: a
 * different digest is read.
 */
function listingIsOlderThanRecord(
  record: CloudDraftHeadRecord,
  summary: CloudChatSummary,
): boolean {
  return (
    record.headSha256 !== summary.headSha256 &&
    record.publishedAt !== null &&
    summary.publishedAt !== null &&
    summary.publishedAt < record.publishedAt
  );
}

/**
 * The mount that was reading this head is gone (its tile closed, its host or
 * scope changed) with the read undecided, or its read ran out of attempts.
 * The claim is released as {@link releaseCloudDraftHeadRead} does, and every
 * mount still listening is told, so one of them picks the head up now rather
 * than at its next directory delivery. A read that gave up wakes the others
 * because its failure is its host's: two mounts bound to different hosts read
 * through different byte pipes, and the directory has no polling interval to
 * bring the healthy one back on its own. The wake names its cause: a mount
 * that ran out of attempts on a publication ignores `exhausted` wakes for the
 * head while its run still lists that publication, until its next delivery
 * (its own wake, and a sibling's that met the same answer), so the head is
 * not traded between failing mounts at the ladder's pace, and takes a
 * `released` one (a sibling torn down with the head undecided),
 * because that sibling's leaving says nothing about whether the read would
 * succeed now. A read refused for the moment, or answered an ambiguous
 * identity, still releases silently ({@link releaseCloudDraftHeadRead}): the
 * other mount would meet the same answer.
 */
export function abandonCloudDraftHeadRead(
  summary: CloudChatSummary,
  cause: CloudDraftHeadAbandonCause,
): void {
  const key = cloudDraftIdentityKey(summary);
  const record = cloudDraftHeads.get(key);
  if (
    record === undefined ||
    record.state !== "reading" ||
    record.headSha256 !== summary.headSha256
  ) {
    return;
  }
  cloudDraftHeads.delete(key);
  notifyCloudDraftHeadAbandoned(summary, cause);
}

/**
 * Why a head's reader let it go: `exhausted` when its read ran out of
 * attempts, `released` when the mount was torn down with the read undecided
 * or its refusal answered for a publication the record had moved past
 * ({@link settleCloudDraftHeadWithoutApply}).
 */
export type CloudDraftHeadAbandonCause = "exhausted" | "released";

/**
 * Tell every listening mount a head needs a reader now, and why its last
 * reader let it go. Each one reads what its own directory lists under the
 * head's key, after asking the guard.
 */
function notifyCloudDraftHeadAbandoned(
  summary: CloudChatSummary,
  cause: CloudDraftHeadAbandonCause,
): void {
  for (const listener of [...cloudDraftHeadAbandonListeners]) {
    listener(summary, cause);
  }
}

/** Hear every {@link abandonCloudDraftHeadRead}; returns the unsubscribe. */
export function subscribeCloudDraftHeadAbandoned(
  listener: (
    summary: CloudChatSummary,
    cause: CloudDraftHeadAbandonCause,
  ) => void,
): () => void {
  cloudDraftHeadAbandonListeners.add(listener);
  return () => {
    cloudDraftHeadAbandonListeners.delete(listener);
  };
}

/**
 * A mount on `hostId` skipped this head: register that host's requester as a
 * source for the head's images, once per host, if its mirror session is
 * mounted. Before the coordinator held the record, that mount's own ingest
 * did this; a window whose only mounted session is on another host than the
 * one that ingested the head would otherwise have no live source for those
 * images once the ingesting host's session is released. A head still being
 * read keeps the host on its record and registers it when the read settles:
 * nothing calls this again for that mount until its next directory
 * delivery, and the ingesting mount can be gone by then.
 */
export function noteCloudDraftHeadHost(
  summary: CloudChatSummary,
  hostId: string,
): void {
  const key = cloudDraftIdentityKey(summary);
  // A host of the row from here on, whatever the record does: every head of
  // the row that settles with images registers it then.
  rememberCloudDraftRowHost(key, hostId);
  const record = cloudDraftHeads.get(key);
  if (record === undefined || record.state === "reading") return;
  // Registered now for the head the record holds when that is the head the
  // guard skipped: this very digest, or a STALE listing of the row (an older
  // head, from a host-scoped directory cache not yet refreshed) that the
  // guard answered as settled because the record holds a newer one. A
  // listing of a newer head than the record's is read, never noted.
  if (
    record.headSha256 !== summary.headSha256 &&
    !listingIsOlderThanRecord(record, summary)
  ) {
    return;
  }
  registerCloudDraftHeadHost(key, summary.identity, hostId);
}

/**
 * Record `hostId`'s requester as a source for the settled head's images, if
 * the head names any, the registry does not already hold this host for all
 * of them, the host's session is mounted and the account is still served. A
 * host not recorded here is recorded by a later {@link noteCloudDraftHeadHost}
 * once it can be, and one the registry evicts since (it keeps three hosts per
 * hash) is recorded again by the next walk, because the registry is asked
 * each time rather than a list kept here.
 */
function registerCloudDraftHeadHost(
  key: string,
  identity: CloudChatSummary["identity"],
  hostId: string,
): void {
  // The record is the row's (the key names it), and its images are the ones
  // this host is a source for, whichever head the caller's listing named.
  const record = cloudDraftHeads.get(key);
  if (
    record === undefined ||
    record.state !== "settled" ||
    record.imageHashes.length === 0 ||
    cloudDraftImageSourcesRecorded(identity, hostId, record.imageHashes)
  ) {
    return;
  }
  const client = sessionClients.get(hostId);
  if (client === undefined) return;
  // The registry refuses a source for an account this window no longer
  // serves (a cached directory rendered across a switch), and its refusal
  // is what the next walk's query sees, so the account's return registers
  // the host then.
  if (identity.ownerUserId !== currentDraftBlobOwnerId()) return;
  recordCloudDraftImageSources({
    identity,
    hostId,
    client,
    hashes: record.imageHashes,
  });
}

function imageHashesOfDocument(document: DraftDocument): readonly string[] {
  if (document.kind !== "landing" && document.kind !== "new-chat") return [];
  return blobHashesOfDocument(document);
}

/**
 * The read of this head ended without a decision and without a wake: an
 * apply refused for a reason about the moment, or an ambiguous identity,
 * which another mount asking now would meet too; the mounts that skipped the
 * head hold neither a record nor a key for it and ask again at their next
 * directory delivery. A reader torn down or out of attempts goes through
 * {@link abandonCloudDraftHeadRead} instead.
 * Only a record still READING this head is dropped: a decision another
 * mount reached in the meantime, or a newer head's read, stays. The claim is
 * identified by row and digest, not by the mount that made it, so a release
 * from a torn-down continuation can drop another mount's live read of the
 * same head; that mount's next attempt claims the head again when it finds
 * nobody holding it (the ingest hook's retry), and otherwise the cost is one
 * duplicate read by a third mount.
 */
export function releaseCloudDraftHeadRead(summary: CloudChatSummary): void {
  const key = cloudDraftIdentityKey(summary);
  const record = cloudDraftHeads.get(key);
  if (
    record !== undefined &&
    record.state === "reading" &&
    record.headSha256 === summary.headSha256
  ) {
    cloudDraftHeads.delete(key);
  }
}

/**
 * The read answered a settled refusal - unpublished, corrupt, needs a newer
 * app, the wrong owner - which is terminal for THIS head: a head that later
 * publishes arrives under a new `headSha256`. Without this record the row
 * was resolved again on every mount, forever, which for an app older than the
 * heads it is shown was the whole fan-out over again.
 */
export function settleCloudDraftHeadWithoutApply(
  summary: CloudChatSummary,
): void {
  const key = cloudDraftIdentityKey(summary);
  const current = cloudDraftHeads.get(key);
  // The refusal answers for the publication the read STARTED from. A record
  // advanced to a later republication of the same digest while that read was
  // in flight (A at 5 retracted and republished unchanged at 9, with a
  // directory listing 9 answered first) must not take the refusal as the
  // republication's: it is the one exception to the stamp never moving back,
  // because the later stamp was a fact about a listing nobody has read. The
  // record settles the publication it answered for, and the mounts listing
  // the republication are woken to read it now, as after an abandoned read;
  // their walk finds the same digest listed later than the record and reads
  // it, while the mount whose listing was refused finds it settled.
  if (
    current !== undefined &&
    current.state === "reading" &&
    current.headSha256 === summary.headSha256 &&
    recordIsLaterThanListing(current, summary)
  ) {
    cloudDraftHeads.set(key, {
      headSha256: summary.headSha256,
      publishedAt: summary.publishedAt,
      state: "settled",
      mirrorId: null,
      imageHashes: [],
    });
    notifyCloudDraftHeadAbandoned(summary, "released");
    return;
  }
  settleCloudDraftHead(summary, SETTLED_WITHOUT_MIRROR);
}

/**
 * Whether the record names a LATER publication of the same digest than the
 * listing a read started from. Unknown on either side compares as not later.
 */
function recordIsLaterThanListing(
  record: CloudDraftHeadRecord,
  summary: CloudChatSummary,
): boolean {
  return (
    record.headSha256 === summary.headSha256 &&
    publishedLaterThan(record.publishedAt, summary.publishedAt)
  );
}

/**
 * What an INSTALLED head is remembered with: a landing head with its mirror's
 * id (the record ends when that mirror leaves the store) and the image hashes
 * the document names. Which hosts are sources for them is the registry's
 * record: `recoverIngestedCloudDraftImages` records the ingesting host when
 * it can, and `noteCloudDraftHeadHost` asks the registry before recording
 * another.
 */
function installedHeadSettlement(input: {
  readonly summary: CloudChatSummary;
  readonly document: DraftDocument;
}): CloudDraftHeadSettlement {
  return {
    mirrorId:
      input.document.kind === "landing" ? input.summary.identity.chatId : null,
    imageHashes: imageHashesOfDocument(input.document),
  };
}

/**
 * Whether this read's head is still the one the row's record names: no
 * record (released or abandoned, and nothing newer claimed), or a record for
 * this very digest. A record for another digest means a newer head was
 * claimed or installed since this read began.
 */
function cloudDraftHeadClaimStands(summary: CloudChatSummary): boolean {
  const record = cloudDraftHeads.get(cloudDraftIdentityKey(summary));
  return record === undefined || record.headSha256 === summary.headSha256;
}

/**
 * Guarded by the head: a record for ANOTHER head of the row is left alone.
 * Two host-scoped directories can list successive heads for one row at
 * once, and a read of the older head that completes after the newer head
 * was claimed or installed must not replace that record, or the next mount
 * reads the newer head again. A row with no record is settled as asked.
 */
function settleCloudDraftHead(
  summary: CloudChatSummary,
  settlement: CloudDraftHeadSettlement,
): void {
  const key = cloudDraftIdentityKey(summary);
  const current = cloudDraftHeads.get(key);
  if (current !== undefined && current.headSha256 !== summary.headSha256) {
    return;
  }
  cloudDraftHeads.set(key, {
    headSha256: summary.headSha256,
    // The read may have started from an earlier listing of a digest whose
    // record was since advanced to a republication; keep the later stamp.
    publishedAt:
      current === undefined
        ? summary.publishedAt
        : laterPublication(current.publishedAt, summary.publishedAt),
    state: "settled",
    mirrorId: settlement.mirrorId,
    imageHashes: settlement.imageHashes,
  });
  // The row's hosts register as sources now that this head's images are
  // known (a no-op for a host the registry already holds, and for a head
  // without images).
  const hosts = cloudDraftRowHosts.get(key);
  if (hosts !== undefined) {
    for (const hostId of hosts) {
      registerCloudDraftHeadHost(key, summary.identity, hostId);
    }
  }
}

/** Forget every head whose mirror is one of `draftIds`. */
function forgetCloudDraftHeadsOfMirrors(draftIds: ReadonlySet<string>): void {
  for (const [key, record] of cloudDraftHeads) {
    if (record.mirrorId !== null && draftIds.has(record.mirrorId)) {
      cloudDraftHeads.delete(key);
    }
  }
}

/**
 * Reserve the absence-sweep fence for a draft whose cloud head is about
 * to be READ: the read (head plus parts) can take a while, and an older
 * directory snapshot settling meanwhile must not sweep the existing mirror
 * the apply is about to refresh. `applyHostDocument` reserves again at the
 * apply; a read with a terminal outcome simply leaves this reservation,
 * which protects the row until a later snapshot.
 */
export function reserveCloudDraftIngestFence(draftId: string): void {
  cloudIngestSeq += 1;
  cloudIngestSeqByDraft.set(draftId, cloudIngestSeq);
}

/**
 * Reserve the absence-sweep fence for a headed row a directory lists, at
 * that directory's dispatch position (`listedAtSeq`, the snapshot's
 * `fenceSeq`). A positive listing has to order against older snapshots (a
 * later-dispatched response that lists the row can run before an
 * earlier-dispatched one that omits it) and must NOT outrank a newer one (a
 * walk of a cached snapshot can run after a newer request was dispatched,
 * and that response's absence is the later fact), so the stamp is the
 * listing's own position, never the walk's, and never moves back. This
 * reservation must not supersede an apply of the row that another mount has
 * in flight, which {@link reserveCloudDraftIngestFence} would: it keeps its
 * own map, keyed by the row (owner plus id), so one owner's listing protects
 * only its own mirror - and, under the bare id, a mirror without an owner,
 * which the absence predicate treats as listed under any owner.
 */
export function reserveCloudDraftSweepFence(
  draftId: string,
  ownerHostId: string,
  listedAtSeq: number,
): void {
  const key = cloudSweepFenceKey(draftId, ownerHostId);
  const current = cloudSweepFenceByRow.get(key) ?? 0;
  if (listedAtSeq > current) cloudSweepFenceByRow.set(key, listedAtSeq);
  const currentById = cloudSweepFenceByDraftId.get(draftId) ?? 0;
  if (listedAtSeq > currentById) {
    cloudSweepFenceByDraftId.set(draftId, listedAtSeq);
  }
}

/**
 * Drop local mirrors of cloud rows a settled directory no longer lists.
 * `fenceSeq` is the position that directory's request took when it was
 * dispatched: a row ingested, or listed by a later-dispatched directory,
 * since then is kept. A replica qualifies once clean. An OWN row
 * adopted on another host qualifies only when it was published (an
 * unpublished own row is never listed) and that host has no mirror
 * session here (a mounted session delivers its own tombstones, and its
 * unsynced writes may not have reached the directory yet).
 */
export function sweepAbsentCloudDraftMirrors(
  hostId: string,
  listed: ReadonlyMap<string, ReadonlySet<string>>,
  fenceSeq: number,
): readonly string[] {
  const dropped = dropForeignLandingMirrorsAbsent(hostId, listed, (draft) => {
    if (cloudDraftFenceSeq(draft.id, draft.ownerHostId) > fenceSeq) {
      return false;
    }
    if (draft.origin === "replica") return true;
    // A row with no recorded publication state is treated as unpublished.
    return (
      draft.publication !== null &&
      draft.publication.status !== "unpublished" &&
      draft.adoption.state === "adopted" &&
      !sessions.has(draft.adoption.hostId)
    );
  });
  // A dropped mirror's head is no longer settled here: the same head listed
  // again later (a row that reappears) is read and applied again.
  if (dropped.length > 0) forgetCloudDraftHeadsOfMirrors(new Set(dropped));
  return dropped;
}

/**
 * Own rows whose cloud entry a settled directory no longer lists, while the
 * session of the host that holds them is mounted here: the owner host never
 * re-publishes an unchanged row, so on its own it cannot see that a fork
 * elsewhere tombstoned its cloud row. A `drafts.subscribe` `flush` for the
 * row makes that host probe the cloud and apply its tombstone rule - delete
 * the row if unchanged, re-mint it if edited since. Nothing is deleted
 * client-side. `fenceSeq` as for the sweep: a row applied after the
 * directory was dispatched is not absent in any sense it can attest to.
 * `alreadyFlushed` holds the ids nudged for this snapshot; returns the ids
 * flushed now, so the caller sends each at most once per snapshot.
 */
export function flushAbsentOwnCloudDrafts(
  listed: ReadonlyMap<string, ReadonlySet<string>>,
  fenceSeq: number,
  alreadyFlushed: ReadonlySet<string>,
): readonly string[] {
  const flushed: string[] = [];
  for (const draft of useLandingDraftStore.getState().drafts) {
    if (draft.adoption.state !== "adopted" || draft.origin !== "own") continue;
    if (alreadyFlushed.has(draft.id)) continue;
    if (
      draft.publication === null ||
      draft.publication.publishedRevision === null
    ) {
      continue;
    }
    if (cloudDraftFenceSeq(draft.id, draft.ownerHostId) > fenceSeq) continue;
    const owners = listed.get(draft.id);
    if (
      owners !== undefined &&
      (draft.ownerHostId === null || owners.has(draft.ownerHostId))
    ) {
      continue;
    }
    const session = sessions.get(draft.adoption.hostId)?.session;
    if (session === undefined) continue;
    void session.flush([draft.id]);
    flushed.push(draft.id);
  }
  return flushed;
}

/**
 * Every composer DOCUMENT this coordinator mirrors: chat-composer draft rows and
 * new-conversation modal patches.
 *
 * ONE enumeration, two projections. The budget takes its usage sum over the root
 * union, so the set that contributes digests and the set that contributes
 * declared sizes have to be the same set - `landing-image-budget.ts` records a
 * period when they were not and what it cost. Two loops over the same two stores
 * would be that mismatch waiting to happen the first time one of them grows a
 * third store; one function that both sides read cannot drift.
 *
 * The prompt stash is deliberately NOT here. It keeps blob hashes, not
 * documents, so it has no `size` to declare and stays a root-only source below.
 */
function mirroredComposerContents(): ReadonlyArray<JsonContent> {
  const contents: JsonContent[] = [];
  for (const draft of Object.values(useComposerDraftStore.getState().drafts)) {
    if (draft === undefined) continue;
    contents.push(draft.content);
  }
  for (const patch of Object.values(
    useNewConversationModalStore.getState().draftPatchesByEpicId,
  )) {
    if (patch === undefined || patch.content === null) continue;
    contents.push(patch.content);
  }
  return contents;
}

registerExtraImageRootSource({
  hashes: () => {
    const hashes: string[] = [];
    for (const content of mirroredComposerContents()) {
      hashes.push(...blobHashesFromContent(content));
    }
    return hashes;
  },
});

/**
 * What those same documents DECLARE their images weigh.
 *
 * The root source above says a digest is protected; it cannot say how much it
 * weighs. `rootByteCost` answers that in three steps, and the STORE's
 * measurement covers every root whose bytes this window has held - which is the
 * whole of the paste case, and why sequential pastes into a chat composer are
 * already charged for the images sitting in it.
 *
 * The step it does not cover is a root this partition has NEVER held: a draft
 * mirrored from the host, or restored on a second machine, naming digests whose
 * bytes the recovery legs have not fetched yet. Unmeasured, undeclared and
 * absent from the partition, such a root prices at ZERO. Both the cloud and
 * host recovery readers now reserve residency before writing those bytes;
 * this declaration lets that reservation account for a restored root.
 * The landing surface never had this hole, because `declaredSizeByHash` walks
 * landing drafts directly; this is the same reading for the two composer
 * surfaces that reach the budget only through this registration.
 *
 * `collectImageAtoms` rather than `blobHashesFromContent`, because this needs
 * the atom's `size` and not only its digest. A node declaring nothing
 * contributes 0, which `rootByteCost` treats as absent - "declares nothing" is
 * not "declares zero".
 */
registerExtraImageSizeSource({
  declaredSizes: () => {
    const sizeByHash = new Map<string, number>();
    for (const content of mirroredComposerContents()) {
      for (const atom of collectImageAtoms(content)) {
        if (atom.hash === null) continue;
        if (!sizeByHash.has(atom.hash)) {
          sizeByHash.set(atom.hash, atom.size ?? 0);
        }
      }
    }
    return sizeByHash;
  },
});

export {
  attachOrdinaryDraftPeer,
  placeOrdinaryDraft,
  type OrdinaryDraftPeer,
  type OrdinaryDraftPlacement,
  type OrdinaryDraftSnapshot,
} from "./draft-mirror-session";
export type { DraftWrite };
