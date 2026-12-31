import { decideLandingWrite } from "./landing-write-decision";
import { supportsLandingDelete } from "./checked-draft-delete";
import { deleteSentLanding } from "./sent-landing-cleanup";
import { waitForDraftWord } from "@/components/chat/composer/composer-composition";
import type { DraftTarget } from "@traycer/protocol/persistence/draft/schemas";
import { type DraftDeleteSelection } from "./checked-draft-delete";
import {
  deleteCloudDraft,
  draftPlace,
  listCloudDrafts,
  type DraftPlace,
} from "./draft-place";
import {
  supersededLandingView,
  landingSaveFor,
  landingSaveDigest,
} from "./landing-save-evidence";
import { draftPlaceKind, rememberDraftPlace } from "./draft-place-kind";
import { sameDraftNumbering, type DraftNumbering } from "./draft-numbering";
import { cloudDraftChanges } from "./cloud-draft-changes";
import { onCloudDraftListingMoments } from "./cloud-draft-listing-moments";
import {
  copyConflictingLandingDraft,
  forkLandingDraftInPlace,
} from "./landing-draft-fork";
import {
  afterPhoneDraftSave,
  pendingPhoneDraftWrite,
} from "@/lib/persist/phone-draft-commits";
import type { WritePress } from "@/hooks/use-write-press";
import { useAuthStore } from "@/stores/auth/auth-store";
import { composerDraftTakeSourceForContent } from "@/stores/composer/composer-draft-store";
import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  draftMirrorWriteIsCurrent,
  draftMirrorWriteSignal,
  endDraftMirrorWrites,
  mirroredDraftWriteSignal,
} from "./draft-mirror-write-lifetime";
import {
  landingAuthoredDigest,
  landingWriteSettings,
} from "./landing-authored-digest";
import {
  closingDraftCopyId,
  landingDraftContentFingerprint,
  type SentLanding,
  type LandingDraftDeleteTarget,
} from "@traycer-clients/shared/landing-send-operations";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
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
  claimDesktopComposerSave,
  desktopLandingDraftAdmission,
  desktopAllowedDraftIds,
  desktopLandingDraftIsDelivered,
  desktopLandingSends,
  currentDesktopLandingDelivery,
  type DesktopDraftDelivery,
  observeDesktopTakenDraftOnHost,
  resolveDeliveredLandingDraftDelete,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { appLogger, describeLogError } from "@/lib/logger";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import {
  registerContentRootSource,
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
} from "./draft-blob-transport";
import {
  blobHashesFromContent,
  blobHashesOfDocument,
} from "./draft-write-codec";
import { draftKindIsHostBound } from "./draft-portability";
import { cloudDraftIdentityKey } from "./cloud-draft-identity";
import {
  endCloudDraftReadScope,
  cancelQueuedCloudDraftHeads,
  resetCloudDraftReadAdmissionForTests,
  setCloudDraftActiveDraftReader,
} from "./cloud-draft-read-admission";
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
} from "./draft-capability";
import {
  flattenStripItemRefs,
  tabItemId,
  tabRefKey,
} from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";

import { interviewDraftBindingKey } from "./draft-ids";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  type ChatDraftAddress,
} from "./chat-draft-address";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  EMPTY_LANDING_DRAFT_CONTENT,
  sameDraftHostContent,
} from "@/stores/home/landing-draft-content";
import {
  adoptLandingDraft,
  applyLandingHostDelete,
  applyLandingHostDocument,
  applyLandingHostDocuments,
  applyLandingViewConflict,
  collectLandingDirtyWrites,
  collectUnadoptedLandingDrafts,
  deleteLandingDraftOnHost,
  dropForeignLandingMirrorsAbsent,
  draftHasWorkInFlight,
  dropLandingAbsentFromList,
  landingDocumentWorkspace,
  landingDraftHasUnsyncedEdit,
  landingDraftIsDirty,
  landingDraftRememberOwn,
  landingDraftRememberSynced,
  landingDraftsUseDesktopProjection,
  landingDraftOpenHere,
  landingRowIsForeign,
  renumberLandingDraft,
  reopenLandingDraftView,
  replacingLandingDraft,
  resolvePendingLandingDraftViews,
  restoreLandingMirrorsAfterAccountChange,
  supersededDraftHoldsLocalWork,
  useLandingDraftStore,
  installSurvivingLandingDraft,
  dropKeptLandingCopy,
  dropUntouchedLandingCopy,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import {
  applyComposerHostDelete,
  settleComposerTombstone,
  applyComposerHostDocumentsForOwner,
  pendingComposerInstall,
  collectComposerDirtyWrites,
  noteUnansweredComposerSave,
  composerDraftIsDirty,
  composerDraftRememberSynced,
  composerDraftsRememberSynced,
  composerDraftRowIsForeign,
  catchUpWithStoredComposerDraft,
  composerDraftWriteIsRetired,
  composerAuthorElsewhere,
  dispatchComposerDelete,
  dropComposerAbsentFromList,
  findComposerDraftAddressByDraftId,
  pendingSubmittedDraftDelete,
  pendingSubmittedDraftDeleteHostId,
  submittedDraftReceiptsForHost,
  admittedComposerDraftId,
  readComposerDraftSnapshot,
  composerEditGoesOnFrom,
  reconcileComposerDraft,
  renumberComposerDraft,
  useComposerDraftStore,
  useComposerDraftProjection,
} from "@/stores/composer/composer-draft-store";
import type { TabRef } from "@/stores/tabs/types";
import {
  applyInterviewHostDelete,
  applyInterviewHostDocumentForOwner,
  collectInterviewDirtyWrites,
  copyInterviewDraft,
  dropInterviewAbsentFromList,
  findInterviewByDraftId,
  heldInterviewDrafts,
  interviewDraftIsDirty,
  interviewDraftRememberSynced,
  renumberInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import {
  applyNewChatHostDelete,
  applyNewChatHostDocumentForOwner,
  collectNewChatDirtyWrites,
  copyNewChatDraft,
  dropNewChatAbsentFromList,
  useNewConversationModalStore,
  findNewChatByDraftId,
  newChatDocumentWorkspace,
  newChatDraftIsDirty,
  newChatDraftRememberSynced,
  renumberNewChatDraft,
} from "@/stores/epics/new-conversation-modal-store";
import {
  composerDraftWrite,
  interviewDraftWrite,
  landingTarget,
  newChatTarget,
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
  setDraftTargetsGoneListener,
  setLandingPlacementHostReader,
  type DraftTargetsGone,
} from "./draft-local-edits";
import {
  DraftMirrorSession,
  type DraftDeleteOutcome,
  type DraftDirtyWrite,
  type DraftMirrorSink,
  type DraftSync,
  type HeldMirroredDraft,
  type QueuedDraftUpsert,
} from "./draft-mirror-session";
import type { DraftMirrorTiming } from "./draft-mirror-timing";
import {
  completeLandingDraftDelete,
  landingDraftIsRetired,
  landingDraftMayRestore,
  listedDraftsAllowedToRestore,
  landingDraftPresentation,
  sentLandingVersion,
  pendingLandingDraftDeleteHostId,
  pendingLandingDraftDeletesForHost,
  pendingLandingDraftRetractHostId,
  retireLandingDraft,
  retireLandingDraftForRetract,
  resolveLandingDraftRetirementOwner,
  unsettledLandingDraftRetirementIds,
} from "./landing-draft-retirement";
import { supplySavedDraftFiles } from "./saved-draft-files";
import { recoveryDraftIds } from "@/lib/tab-recovery/history";

type SessionEntry = {
  readonly accountId: string | null;
  session: DraftMirrorSession;
  place: DraftPlace;
  /** Ends the listings a cloud place gets for want of a stream. */
  stopListing: () => void;
  attemptedVersion: string | null;
  refCount: number;
};

const sessions = new Map<string, SessionEntry>();
const drainingWrites = new Map<Promise<void>, string>();

function drainWhenDelivered(draftId: string, write: Promise<void>): void {
  drainingWrites.set(write, draftId);
  void write.then(() => drainingWrites.delete(write));
}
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
let sessionEpoch = 0;
export function readSessionEpoch(): number {
  return sessionEpoch;
}

/**
 * Whether this window holds a draft mirror session with `hostId` - the "All"
 * filter's live-host set. `composer-draft-store` is persisted and never
 * sweeps an unmounted chat, so without this every chat draft any host ever
 * listed would keep listing after its session is gone, with a dead Open.
 */
export function hasDraftMirrorSession(hostId: string): boolean {
  return sessions.has(hostId);
}

const saveFailingListeners = new Set<() => void>();

/** Whether `hostId` saves the draft: false too while its saves keep failing. */
export function draftMirrorTakes(hostId: string, draftId: string): boolean {
  const entry = sessions.get(hostId);
  return entry !== undefined && !entry.session.failsToSave(draftId);
}

/** Hears a computer stop taking a draft, see {@link draftMirrorTakes}. */
export function subscribeDraftSavesFailing(listener: () => void): () => void {
  saveFailingListeners.add(listener);
  stoppedSessionListeners.add(listener);
  return () => {
    saveFailingListeners.delete(listener);
    stoppedSessionListeners.delete(listener);
  };
}

export function listedDeleteWitness(
  hostId: string,
  draftId: string,
  revision: number,
): DraftDeleteSelection | null {
  return (
    sessions.get(hostId)?.session.listedDeleteWitness(draftId, revision) ?? null
  );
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
    ? readDraftMirrorAccountLifetime()
    : null;
}

export function readDraftMirrorAccountLifetime(): number {
  return draftMirrorAccountLifetime;
}

export function captureDraftMirrorApplyLifetime(): () => boolean {
  const lifetime = draftMirrorAccountLifetime;
  return () => draftMirrorAccountLifetime === lifetime;
}

setCloudDraftActiveDraftReader(
  () => useLandingDraftStore.getState().activeDraftId ?? null,
);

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
  sessionEpoch++;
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
/** The host each task's new-chat draft is bound to: its latest live bind's. */
const newChatHostByEpicId = new Map<string, string>();
/**
 * The host of every live bind per task, latest last, so a draft stays bound
 * until its last holder lets go.
 */
const newChatBindsByEpicId = new Map<string, readonly string[]>();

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
 * The open draft tabs hosts deleted here, and whether each was the active one,
 * for the successors naming them: a host sends the two together, and the
 * deletion lands while the successor still waits for its reads. Opening,
 * choosing or closing a tab ends them all.
 */
const deletedDraftTabs = new Map<string, boolean>();
/** The strip before the first of them, each successor in its draft's place. */
let stripBeforeDeletion: readonly string[] = [];

let hostMovesTabs = false;

/** Runs a host's change to the drafts: the tabs it moves are not the person's. */
function asHostChange<T>(change: () => T): T {
  hostMovesTabs = true;
  try {
    return change();
  } finally {
    hostMovesTabs = false;
  }
}

useTabsStore.subscribe((state, previous) => {
  if (deletedDraftTabs.size === 0 || hostMovesTabs) return;
  const shown = JSON.stringify([state.items, state.activeItemId]);
  if (shown !== JSON.stringify([previous.items, previous.activeItemId]))
    deletedDraftTabs.clear();
});

/**
 * Stash ids whose source row this session has already asked its host to
 * retire. An old host without `drafts.retract` answers the fall-back delete
 * `deleted: false` and keeps listing the row, so without this the same
 * retire would go out on every `drafts.list` forever; one wasted request per
 * session per zombie row is the accepted cost.
 */
const retiredStashIdsThisSession = new Set<string>();

/** The computer whose mirror the start page keeps, whatever tasks are open. */
export function readLandingAdoptionHostId(): string | null {
  return landingAdoptionHostId;
}

export function bindLandingAdoptionHost(hostId: string | null): void {
  landingAdoptionHostId = hostId;
  if (hostId !== null) resolvePendingLandingDraftViews(hostId);
}

/** A pool list can finish after the viewer who requested it has left. */
export function setPoolDraftsCloudScopeId(
  viewerUserId: string,
  scopeId: string | null,
): void {
  if (viewerUserId !== useAuthStore.getState().contextMetadata?.userId) return;
  setCloudScopeId(POOL_HOST_ID, scopeId);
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
  const { draftId } = readComposerDraftSnapshot(address);
  if (draftId !== null) sessions.get(hostId)?.session.composerOpened(draftId);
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
    const { draftId } = readComposerDraftSnapshot(address);
    if (draftId) sessions.get(hostId)?.session.composerClosed(draftId);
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
  const binds = newChatBindsByEpicId.get(epicId) ?? [];
  newChatBindsByEpicId.set(epicId, [...binds, hostId]);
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
  const binds = newChatBindsByEpicId.get(epicId) ?? [];
  const released = binds.lastIndexOf(hostId);
  if (released === -1) return;
  const live = binds.toSpliced(released, 1);
  const latest = live.at(-1);
  if (latest === undefined) {
    newChatBindsByEpicId.delete(epicId);
    newChatHostByEpicId.delete(epicId);
    return;
  }
  newChatBindsByEpicId.set(epicId, live);
  newChatHostByEpicId.set(epicId, latest);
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

// A keyboard may still be choosing the first character. The store is
// clean until it commits, but applying a frame now would erase that word.
function composingDraft(draftId: string): boolean {
  const address = findComposerDraftAddressByDraftId(draftId);
  if (!address) return false;
  return waitForDraftWord(address, () => {
    const hostId = composerBoundHostId(address);
    if (hostId && !composerDraftIsDirty(draftId))
      void sessions.get(hostId)?.session.refresh();
  });
}

const sink: DraftMirrorSink = {
  shareComposerEdits(draftId) {
    if (!desktopLandingSends()) return false;
    const address = findComposerDraftAddressByDraftId(draftId);
    return (
      address !== null &&
      readComposerDraftSnapshot(address).draftEditId !== undefined
    );
  },
  async reconcileComposer(
    draftId,
    document,
    hostId,
    { stillCurrent, settled, deletedRevision },
  ) {
    const address = findComposerDraftAddressByDraftId(draftId);
    if (!address) return "rejected";
    // Closing the chat is temporary. Rebinding asks the session to retry
    // this exact candidate, including a tombstone for a sent message.
    if (composerBoundHostId(address) !== hostId) return;
    if (
      document &&
      (document.kind !== "chat-composer" ||
        document.ownerHostId !== hostId ||
        document.origin !== "own" ||
        document.target.chatId !== address.chatId ||
        document.target.epicId !== address.epicId ||
        predatesComposerDelete(document))
    )
      return "rejected";
    const install = () => {
      if (stillCurrent() && composerBoundHostId(address) === hostId)
        reconcileComposerDraft(
          address,
          draftId,
          document ??
            (deletedRevision === undefined
              ? null
              : { deletedRevision, hostId }),
        );
    };
    const holder = document && holdDocumentBlobs(document);
    const release = () => {
      if (holder !== null) releasePendingIngestImageHashes(holder);
      // Finishing a refresh need not wait for a keyboard, but only now
      // can the session decide whether a newer revision needs another pass.
      settled();
    };
    let deferred = false;
    try {
      if (
        document &&
        (await prefetchDocumentBlobs(document, 0, stillCurrent)) !== "continue"
      )
        return;
      // Until the keyboard finishes, the draft itself does not yet own
      // these bytes. Hand the hold to the callback that installs the edit.
      deferred = waitForDraftWord(address, () => {
        try {
          install();
        } finally {
          release();
        }
      });
      if (!deferred) install();
    } finally {
      if (!deferred) release();
    }
  },
  heldDraftIds() {
    return collectHeldDraftIds();
  },
  heldDraftsForHost,
  renumber(draftId, renumbering) {
    renumberLandingDraft(draftId, renumbering);
    renumberComposerDraft(draftId, renumbering);
    renumberInterviewDraft(draftId, renumbering);
    renumberNewChatDraft(draftId, renumbering);
  },
  copySpentDraft,
  isDirty(draftId) {
    return (
      landingDraftIsDirty(draftId) ||
      composerDraftIsDirty(draftId) ||
      composingDraft(draftId) ||
      interviewDraftIsDirty(draftId) ||
      newChatDraftIsDirty(draftId)
    );
  },
  isDeletePending(draftId) {
    return (
      (desktopLandingSends()
        ? desktopLandingDraftAdmission(draftId) !== "allowed"
        : landingDraftIsRetired(draftId)) ||
      composerDraftWriteIsRetired(draftId)
    );
  },
  retryLandingSend,
  pendingDeletesForHost(hostId) {
    return [
      ...pendingLandingDraftDeletesForHost(hostId),
      ...submittedDraftReceiptsForHost(hostId),
    ];
  },
  composerReceipt(draftId) {
    return (
      useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId] ??
      null
    );
  },
  dispatchPendingDelete(draftId, hostId, current, delivery) {
    if (!current()) return Promise.resolve<DraftDeleteOutcome>("failed");
    const destination = pendingSubmittedDraftDeleteHostId(draftId);
    if (destination === null && !composerDraftWriteIsRetired(draftId))
      return delivery.send();
    if (destination !== hostId)
      return Promise.resolve<DraftDeleteOutcome>("failed");
    return dispatchComposerDelete(draftId, hostId, current, delivery);
  },
  settleDelete(hostId, draftId, outcome) {
    settleLandingDeleteOutcome(draftId, hostId, outcome);
    if (pendingSubmittedDraftDelete(draftId)?.hostId === hostId)
      useComposerDraftStore
        .getState()
        .completeSubmittedDraftDelete(
          outcome === "unsupported" ? { unsupported: draftId } : draftId,
        );
  },
  applyLandingViewConflict(document, context) {
    return applyHostDocument(document, {
      ...context,
      stashImages: null,
      queue: null,
    });
  },
  async applyUpsert(document, stillCurrent, sessionOwner, storeId) {
    if (
      !stillCurrent() ||
      sessionOwner === null ||
      currentDraftBlobOwnerId() !== sessionOwner
    )
      return false;
    if (document.kind === "chat-composer" || document.kind === "new-chat") {
      if (desktopLandingDraftAdmission(document.draftId) !== "allowed")
        observeDesktopTakenDraftOnHost(
          document.draftId,
          document.ownerHostId,
          sessionOwner,
          document.revision,
        );
    }
    const installed = await applyHostDocument(document, {
      stashImages: null,
      queue: null,
      stillCurrent,
      sessionOwner,
      storeId,
    });
    // A submitting editor can refuse the stream row. Acknowledging that
    // row would let a later save overwrite a version it never installed.
    return document.kind === "landing" || document.kind === "chat-composer"
      ? installed
      : true;
  },
  openListing({ storeId, draftIds, stillCurrent }) {
    const composerInstalls = new ComposerListingInstalls(storeId, stillCurrent);
    const admitted = listedDraftsAllowedToRestore([...draftIds]);
    return {
      queueUpsert: (document, stillHeld, sessionOwner) =>
        queueHostDocument(
          document,
          { admitted, stillHeld, stillCurrent, composerInstalls, storeId },
          sessionOwner,
        ),
      install: () => {
        composerInstalls.install();
      },
      allowedSyncs: (ids) => {
        // The dirty check that follows asks main about a landing row with an
        // unsynced edit, so that row's admission is read right before it.
        const together = ids.filter((id) => !landingDraftHasUnsyncedEdit(id));
        const allowed = desktopAllowedDraftIds(together);
        return new Map(
          allowed === null
            ? []
            : together.map((id) => [
                id,
                allowed.has(id) && !composerDraftWriteIsRetired(id),
              ]),
        );
      },
      rememberSynced: (syncs) => {
        rememberListedSyncs(syncs, composerInstalls.installedAt);
      },
    };
  },
  flushEdit(draftId) {
    draftRuntimeRegistry.flush(draftId);
  },
  protectLandingDelete,
  applyDelete(draftId, revision, hostId) {
    rememberDeletedDraftTab(draftId);
    dropKeptLandingCopy(draftId);
    // A tombstone can arrive while the first landing upsert awaits its images.
    const knownLanding = knownLandingDraftIds.has(draftId);
    if (knownLanding && !desktopLandingSends())
      retireLandingDraft(draftId, null);
    completeLandingDraftDelete(draftId);
    settleComposerTombstone(draftId, hostId);
    if (
      !desktopLandingSends() ||
      knownLanding ||
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === draftId)
    )
      asHostChange(() => applyLandingHostDelete(draftId));
    applyComposerLineDelete(draftId, revision, hostId);
    applyInterviewHostDelete(draftId);
    applyNewChatHostDelete(draftId);
  },
  catchUpWithStored: catchUpWithStoredComposerDraft,
  authorElsewhere: composerAuthorElsewhere,
  collectDirtyWrites(hostId) {
    return Promise.resolve(collectAllDirtyWrites(hostId));
  },
  rememberOwnComposer(sync) {
    if (!composerSyncPredatesDelete(sync))
      composerDraftsRememberSynced(
        [{ ...sync, confirmedOwn: true }],
        new Map(),
      );
  },
  composerEditGoesOnFrom,
  rememberOwnLanding(draftId, ownerHostId) {
    landingDraftRememberOwn(draftId, ownerHostId);
  },
  rememberSynced(draftId, hostRevision, collectedGeneration, ownerHostId) {
    rememberDraftSynced({
      draftId,
      hostRevision,
      collectedGeneration,
      ownerHostId,
    });
  },
  async prepareWrite(hostId, write, signal) {
    const place = mirroredDraftPlace(hostId);
    if (place === null) return write;
    if (place.kind === "unconfirmed-host") await place.admit();
    const ownerUserId =
      sessions.get(hostId)?.accountId ?? currentDraftBlobOwnerId();
    await putDraftBlobsForWrite(place.hostId, place.client, write, {
      ownerUserId,
      lifetime: mirroredDraftWriteSignal(signal, write.draftId, write.kind),
    });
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

/** {@link sink} for a session whose drafts are kept, and numbered, in the cloud. */
const cloudSink: DraftMirrorSink = {
  ...sink,
  openListing(input) {
    const listing = sink.openListing(input);
    return {
      ...listing,
      rememberSynced: (syncs) => {
        listing.rememberSynced(
          syncs.map((sync) => ({ ...sync, numberedBy: "cloud" })),
        );
      },
    };
  },
  rememberOwnComposer(sync) {
    sink.rememberOwnComposer?.({ ...sync, numberedBy: "cloud" });
  },
  rememberSynced(draftId, hostRevision, collectedGeneration, ownerHostId) {
    rememberDraftSynced({
      draftId,
      hostRevision,
      collectedGeneration,
      ownerHostId,
      numberedBy: "cloud",
    });
  },
};

function heldDraftsForHost(hostId: string): readonly HeldMirroredDraft[] {
  const held: HeldMirroredDraft[] = [];
  for (const draft of useLandingDraftStore.getState().drafts) {
    const replica = draft.origin === "replica";
    const heldFor = replica
      ? draft.ownerHostId
      : draft.adoption.state === "adopted" && draft.adoption.hostId;
    if (heldFor !== hostId) continue;
    held.push({ ...draft, draftId: draft.id, replica });
  }
  for (const { draft, computer } of heldTaskDrafts()) {
    if (computer === hostId) held.push(draft);
  }
  return held;
}

interface HeldTaskDraft {
  readonly draft: HeldMirroredDraft;
  readonly target: DraftTarget;
  readonly computer: string | null;
}

/** The drafts held here for a chat, a question or a new chat of a task. */
function heldTaskDrafts(): readonly HeldTaskDraft[] {
  const held: HeldTaskDraft[] = [];
  for (const [key, draft] of Object.entries(
    useComposerDraftStore.getState().drafts,
  )) {
    const address = chatDraftAddressFromKey(key);
    if (draft === undefined || draft.draftId === null || address === null)
      continue;
    held.push({
      draft: {
        ...draft,
        draftId: draft.draftId,
        replica: draft.origin === "replica",
      },
      target: { ...address, blockId: null },
      computer: draft.ownerHostId ?? composerHostByDraftKey.get(key) ?? null,
    });
  }
  for (const { address, blockId, draft } of heldInterviewDrafts()) {
    held.push({
      draft: { ...draft, replica: false },
      target: { ...address, blockId },
      computer:
        interviewHostByKey.get(interviewDraftBindingKey(address, blockId)) ??
        null,
    });
  }
  for (const [epicId, patch] of Object.entries(
    useNewConversationModalStore.getState().draftPatchesByEpicId,
  )) {
    if (patch === undefined || patch.draftId === null) continue;
    held.push({
      draft: { ...patch, draftId: patch.draftId, replica: false },
      target: { epicId, chatId: null, blockId: null },
      computer: patch.ownerHostId ?? newChatHostByEpicId.get(epicId) ?? null,
    });
  }
  return held;
}

/**
 * A person's computer deletes the drafts for a closed question, a deleted chat
 * or a deleted task itself. Those kept in the cloud are deleted here: the ones
 * held on this device, and the ones only listed because it holds another.
 */
function deleteCloudDraftsFor({
  hostId,
  includes,
  listedOnly,
}: DraftTargetsGone): void {
  const computers = new Map<string, string | null>();
  for (const { draft, target, computer } of heldTaskDrafts()) {
    if (!includes(target, computer)) continue;
    const keptFor = computer ?? hostId;
    const inCloud =
      keptFor === null
        ? draft.numberedBy === "cloud"
        : draftPlaceKind(keptFor) === "cloud";
    if (inCloud) computers.set(draft.draftId, keptFor);
  }
  for (const [computer, { session }] of sessions) {
    if (listedOnly !== true) {
      session.noteTargetsGone((target) => includes(target, computer));
    }
    const listed = session.listedDraftsFor((target) =>
      includes(target, computer),
    );
    for (const draftId of listed) computers.set(draftId, computer);
  }
  for (const [draftId, computer] of computers) {
    applyComposerHostDelete(draftId);
    applyInterviewHostDelete(draftId);
    applyNewChatHostDelete(draftId);
    const session = computer === null ? undefined : sessions.get(computer);
    if (session !== undefined) {
      void session.session.deleteOnHostOutcome(draftId, null);
      continue;
    }
    deleteCloudDraft(draftId, draftMirrorWriteSignal())?.catch(
      (error: unknown) => {
        appLogger.warn("[draft-mirror] cloud draft delete failed", {
          error: describeLogError(error),
        });
      },
    );
  }
}

/**
 * The copy a computer makes of a draft it does not own, for a draft whose id
 * can take no save any more. Its first save names the draft it replaces.
 */
function copySpentDraft(draftId: string): string | null {
  if (
    useLandingDraftStore.getState().drafts.some((draft) => draft.id === draftId)
  )
    return forkLandingDraftInPlace(draftId);
  const address = findComposerDraftAddressByDraftId(draftId);
  if (address !== null) {
    useComposerDraftStore.getState().detachDraftIdentity(address);
    return readComposerDraftSnapshot(address).draftId;
  }
  return copyInterviewDraft(draftId) ?? copyNewChatDraft(draftId);
}

function rememberDraftSynced(sync: DraftSync): void {
  rememberSyncedOutsideComposer(sync);
  if (composerSyncPredatesDelete(sync)) return;
  composerDraftRememberSynced(
    sync.draftId,
    sync.hostRevision,
    sync.collectedGeneration,
    sync,
  );
}

// Only the stores that KEY a frontier on the owner are told who owns the
// row. Interview keeps no owner; new-chat identifies its line by draft id
// alone, exactly as its own fence does.
function rememberSyncedOutsideComposer(sync: DraftSync): void {
  const { draftId, hostRevision, collectedGeneration, numberedBy } = sync;
  const saved = sync.ownerHostId
    ? landingSaveFor(draftId, sync.ownerHostId)
    : undefined;
  landingDraftRememberSynced(
    draftId,
    hostRevision,
    collectedGeneration,
    saved && !saved.outstandingDigest && saved.expectedRevision === hostRevision
      ? {
          ...sync,
          mirrorBase: saved.proof,
        }
      : sync,
  );
  if (
    saved &&
    sync.ownerHostId &&
    Number.isFinite(collectedGeneration) &&
    useLandingSendStamps
      .getState()
      .view?.deliveries.some((d) =>
        d.keptEdits?.some((k) => k.successorId === draftId),
      )
  )
    void sessions.get(sync.ownerHostId)?.session.refresh();
  interviewDraftRememberSynced(
    draftId,
    hostRevision,
    collectedGeneration,
    numberedBy,
  );
  newChatDraftRememberSynced(
    draftId,
    hostRevision,
    collectedGeneration,
    numberedBy,
  );
}

/**
 * A listing's acknowledgements, each as `rememberSynced` would record it, with
 * the chat composer's in one store write, each on the row its document was
 * installed into (`installedAt`).
 */
function rememberListedSyncs(
  syncs: ReadonlyArray<DraftSync>,
  installedAt: ReadonlyMap<string, string>,
): void {
  for (const sync of syncs) rememberSyncedOutsideComposer(sync);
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

function composerDocumentInstalled(
  key: string,
  document: DraftDocument,
): boolean {
  const row = useComposerDraftStore.getState().drafts[key];
  return (
    document.kind === "chat-composer" &&
    row?.draftId === document.draftId &&
    row.ownerHostId === document.ownerHostId &&
    row.hostRevision === document.revision &&
    sameDraftHostContent(row.content, document.portable.content)
  );
}

interface WaitingComposerRow {
  readonly document: DraftDocument;
  readonly stillHeld: () => boolean;
  readonly sessionOwner: string | null;
  readonly settle: (taken: boolean) => void;
  readonly fail: (error: unknown) => void;
}

/** What the rows of one listing share. */
interface ListingRowContext {
  readonly storeId: string | null;
  /**
   * The listed drafts main admitted when the listing opened, or `null` for
   * each row to ask. Every install asks again before it writes.
   */
  readonly admitted: ReadonlySet<string> | null;
  /** This row's part of `stillCurrent` that needs no answer from main. */
  readonly stillHeld: () => boolean;
  /** Asks main, once for the rows that install together. */
  readonly stillCurrent: () => boolean;
  /** Where a chat-composer row waits for the listing's install. */
  readonly composerInstalls: ComposerListingInstalls;
}

/** How a caller applying a listing's rows one after another hears of each. */
interface ApplyQueue extends ListingRowContext {
  /** The row has passed its reads and waits for its install. */
  readonly queued: () => void;
}

interface HostDocumentApplyContext {
  readonly keepLandingView?: (install: () => boolean) => Promise<boolean>;
  readonly storeId?: string | null;
  /**
   * Bytes for a STASH document's hashes, already fetched, or `null` when the
   * caller has none to offer (see `applyHeldHostDocument`).
   */
  readonly stashImages: ReadonlyMap<string, ImageBlob> | null;
  readonly queue: ApplyQueue | null;
  readonly stillCurrent: () => boolean;
  readonly sessionOwner: string | null;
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
  constructor(
    private readonly storeId: string | null,
    private readonly stillCurrent: () => boolean,
  ) {}
  private readonly waiting: WaitingComposerRow[] = [];

  /** By draft id, the row each document this listing installed went into. */
  readonly installedAt = new Map<string, string>();

  /** Whether the row took `document`, once `install` has run. */
  wait(
    document: DraftDocument,
    stillHeld: () => boolean,
    sessionOwner: string | null,
  ): Promise<boolean> {
    const { promise, resolve, reject } = Promise.withResolvers<boolean>();
    this.waiting.push({
      document,
      stillHeld,
      sessionOwner,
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
    const waiting = this.waiting.splice(0);
    let answer: boolean | null = null;
    const isCurrent = (row: WaitingComposerRow): boolean =>
      row.stillHeld() && (answer ??= this.stillCurrent());
    const allowed = listedDraftsAllowedToRestore(
      waiting.map((row) => row.document.draftId),
    );
    for (const row of waiting) {
      try {
        if (
          applyWasAbandoned(() => isCurrent(row), row.document) ||
          row.sessionOwner === null ||
          currentDraftBlobOwnerId() !== row.sessionOwner ||
          predatesComposerDelete(row.document) ||
          (allowed === null
            ? rejectRetiredDraftDocument(row.document, null)
            : !allowed.has(row.document.draftId) &&
              handleRejectedDraftDocument(row.document))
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
      const signal = draftMirrorWriteSignal();
      const batchOwner = live[0]?.sessionOwner ?? null;
      const takenBy = applyComposerHostDocumentsForOwner(
        live.map((row) => row.document),
        batchOwner,
        this.storeId,
      );
      live.forEach((row, index) => {
        const key = takenBy[index];
        if (key === null) return row.settle(false);
        const { draftId } = row.document;
        const installed = () => {
          // A successful grant may have reprojected a sibling's newer edit.
          if (!composerDocumentInstalled(key, row.document))
            return row.settle(false);
          this.installedAt.set(draftId, key);
          row.settle(true);
        };
        const saving = pendingComposerInstall(
          key,
          row.document,
          this.storeId,
          () => row.stillHeld() && this.stillCurrent(),
        );
        if (saving === null) return installed();
        void saving
          .then((saved) => {
            if (
              !row.stillHeld() ||
              !draftMirrorWriteIsCurrent(signal) ||
              currentDraftBlobOwnerId() !== row.sessionOwner
            )
              return row.settle(false);
            if (!saved)
              return row.fail(new Error("Could not persist composer draft"));
            installed();
          })
          .catch(row.fail);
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
    composerDraftWriteIsRetired(document.draftId) ||
    documentBlobRead(document) !== null
  );
}

/**
 * The images a document's apply reads, with the place it reads them from, or
 * `null` when it reads none.
 */
function documentBlobRead(document: DraftDocument): {
  readonly place: DraftPlace;
  readonly hashes: readonly string[];
} | null {
  const place = mirroredDraftPlace(document.ownerHostId);
  const hashes = blobHashesOfDocument(document);
  return place === null || hashes.length === 0 ? null : { place, hashes };
}

function rejectRetiredDraftDocument(
  document: DraftDocument,
  admitted: ReadonlySet<string> | null,
): boolean {
  if (admitted?.has(document.draftId) === true) return false;
  if (document.kind === "stash-entry") return false;
  if (document.kind !== "landing" && !desktopLandingSends()) return false;
  if (landingDraftMayRestore(document.draftId)) return false;
  return handleRejectedDraftDocument(document);
}

function handleRejectedDraftDocument(document: DraftDocument): boolean {
  // A delivery with version evidence belongs exclusively to checked cleanup.
  if (document.kind === "landing" && sentLandingVersion(document.draftId))
    return true;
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
    routeLandingDelete(document.draftId, null);
  }
  return true;
}

// A peer can delete the submitted version while create is unresolved.
// Only a refusal leaves a protected editor to re-key after settlement.
function protectLandingDelete(
  draftId: string,
  current: () => boolean,
): boolean {
  const local = useLandingDraftStore
    .getState()
    .drafts.find((row) => row.id === draftId);
  if (!local) return false;
  const action = decideLandingWrite({
    phase: "delete",
    local,
    submitting: draftRuntimeRegistry.isSubmitting(draftId),
  });
  if (action.kind === "hold") {
    const stop = draftRuntimeRegistry.onWorkSettled(() => {
      if (current() && draftRuntimeRegistry.isSubmitting(draftId)) return;
      stop();
      if (current()) protectLandingDelete(draftId, current);
    });
  } else if (action.kind === "separate") copyConflictingLandingDraft(draftId);
  else return false;
  return true;
}

/**
 * Records the open tab of a draft a host is about to delete. One with work on
 * its way out is not recorded, and one with an unsent edit is never deleted.
 */
function rememberDeletedDraftTab(draftId: string): void {
  const { drafts, omittedDrafts, activeDraftId } =
    useLandingDraftStore.getState();
  const draft = drafts.find((row) => row.id === draftId);
  const row = draft ?? omittedDrafts.get(draftId);
  if (
    row === undefined ||
    !landingDraftOpenHere(row) ||
    (draft !== undefined && draftHasWorkInFlight(draft))
  )
    return;
  if (deletedDraftTabs.size === 0)
    stripBeforeDeletion = useTabsStore.getState().stripOrder.map(tabRefKey);
  deletedDraftTabs.set(draftId, activeDraftId === draftId);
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
  if (ancestor === undefined || !landingDraftOpenHere(ancestor)) return false;
  let replaced: TabRef | null;
  try {
    // The successor and its ancestor are one draft, open together until the
    // ancestor is retired.
    replaced = replacingLandingDraft(() =>
      tabCommandCoordinator.replaceDraftWithDocument({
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
      }),
    );
  } catch (error: unknown) {
    // The transaction refused mid-flight (the successor could not be
    // installed, or a listener moved the ancestor underneath it): the
    // layout and the ancestor are untouched, and the caller applies the
    // document as an insert.
    appLogger.warn("[draft-mirror] landing re-key refused", {
      draftId: document.draftId,
      supersedes: document.supersedes,
      error: describeLogError(error),
    });
    return false;
  }
  return replaced !== null;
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
    read.place.hostId,
    read.place.client,
    read.hashes,
  );
  if (
    document.kind === "landing" &&
    cloudIngestSeqByDraft.get(document.draftId) !== applySeq
  ) {
    return "abandoned";
  }
  if (!stillCurrent()) return "abandoned";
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
  readonly stillHeld: () => boolean;
  /** Asks main; a listing's rows share it, and a turn asks it once. */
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
      asHostChange(() => installLandingTurn(landingTurnRows.splice(0)));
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
  context: HostDocumentApplyContext,
): Promise<boolean> {
  const { queue, stillCurrent } = context;
  if (
    !(queue === null ? stillCurrent() : queue.stillHeld()) ||
    context.sessionOwner === null ||
    currentDraftBlobOwnerId() !== context.sessionOwner
  )
    return false;
  const holderId = holdDocumentBlobs(document);
  const trackApplying = document.kind !== "stash-entry";
  if (trackApplying) {
    applyingDraftIds.set(
      document.draftId,
      (applyingDraftIds.get(document.draftId) ?? 0) + 1,
    );
  }
  try {
    return await applyHeldHostDocument(document, context);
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
  row: ListingRowContext,
  sessionOwner: string | null,
): Promise<QueuedDraftUpsert> {
  return new Promise((resolve) => {
    const queued = (): void => {
      resolve({ installed });
    };
    const installed = applyHostDocument(document, {
      stashImages: null,
      queue: { ...row, queued },
      storeId: row.storeId,
      stillCurrent: () => row.stillHeld() && row.stillCurrent(),
      sessionOwner,
    }).then((taken) =>
      document.kind === "landing" || document.kind === "chat-composer"
        ? taken
        : true,
    );
    installed.then(queued, queued);
  });
}

function dispatchAppliedHostDocument(
  document: DraftDocument,
  context: HostDocumentApplyContext,
): Promise<boolean> | boolean {
  const { stashImages, queue, stillCurrent, sessionOwner } = context;
  if (document.kind === "stash-entry") {
    return convertStashDocument(
      document,
      stashImages ?? new Map(),
      stillCurrent,
    );
  }
  if (document.kind === "interview") {
    return applyInterviewHostDocumentForOwner(document, sessionOwner);
  }
  if (document.kind === "landing") {
    // A listing can establish a different numbering line. A stream in
    // an already bound store continues that listing's line.
    const incoming =
      context.keepLandingView || queue !== null
        ? { ...document, mirrorStoreId: context.storeId }
        : document;
    if (context.keepLandingView)
      return context.keepLandingView(
        () => stillCurrent() && applyLandingViewConflict(incoming),
      );
    return installLandingHostDocument(incoming, stillCurrent, queue);
  }
  if (document.kind === "chat-composer") {
    return installComposerHostDocument(document, context);
  }
  return applyNewChatHostDocumentForOwner(document, sessionOwner);
}

/**
 * Chat-composer and landing rows of a listing ask main again when they install
 * with the rows around them. Every other document is written right after these
 * checks, so they ask main.
 */
function checksBeforeDispatch(
  document: DraftDocument,
  { queue, stillCurrent }: HostDocumentApplyContext,
): Pick<ListingRowContext, "admitted" | "stillCurrent"> {
  if (
    queue === null ||
    (document.kind !== "chat-composer" && document.kind !== "landing")
  )
    return { admitted: null, stillCurrent };
  return { admitted: queue.admitted, stillCurrent: queue.stillHeld };
}

type ListedLanding = Extract<DraftDocument, { kind: "landing" }>;

function sameLandingStore(
  document: ListedLanding,
  storeId: string | null,
  sent: SentLanding,
) {
  return (
    storeId !== null &&
    storeId === sent.landing.storeId &&
    document.ownerHostId === sent.hostId &&
    document.revision > 0
  );
}

function isSubmittedLanding(
  document: ListedLanding,
  storeId: string | null,
  sent: SentLanding,
): boolean {
  const proof = sent.landing;
  // A replica without a revision or its original folders cannot prove
  // equality, even if the displayed text and empty local workspace match.
  if (
    proof.route === "foreign" &&
    proof.expectedRevision === null &&
    proof.boundRevision === undefined &&
    !proof.baseDigest
  )
    return false;
  const sameStore = sameLandingStore(document, storeId, sent);
  // A late reply can expose either the base or our outstanding save. A
  // different write can occupy the very same revision on the other device.
  if (proof.contentDigest || proof.baseDigest) {
    const digest = landingAuthoredDigest(document);
    if (proof.contentDigest === digest) return true;
    if (
      sameStore &&
      document.revision === proof.baseRevision &&
      proof.baseDigest === digest
    )
      return true;
  }
  if (
    sameStore &&
    document.revision === proof.expectedRevision &&
    proof.outstandingDigest
  )
    return landingSaveDigest(document) === proof.outstandingDigest;
  if (proof.contentDigest || proof.baseDigest) return false;

  return matchesOlderReceipt(document, proof, sameStore);
}

function matchesOlderReceipt(
  document: ListedLanding,
  proof: SentLanding["landing"],
  sameStore: boolean,
): boolean {
  // Older receipts lack a digest of the complete authored document.
  const revision = proof.boundRevision ?? proof.expectedRevision;
  if (sameStore && revision && revision !== document.revision) return false;
  return (
    landingDraftContentFingerprint(document.portable.content) ===
    proof.contentFingerprint
  );
}

function matchingKeptEdit(
  row: ListedLanding,
  storeId: string | null,
  sent: SentLanding,
) {
  if (
    !desktopLandingSends() ||
    row.origin !== "own" ||
    !sameLandingStore(row, storeId, sent)
  )
    return;
  const delivery = currentDesktopLandingDelivery(row.draftId);
  // Only a fresh view of this removal can establish a negative match.
  if (delivery?.sentLanding?.landing.operationId !== sent.landing.operationId)
    return null;
  const digest = landingAuthoredDigest(row);
  return delivery.keptEdits?.find((edit) => edit.digest === digest);
}

async function removePublishedSiblingSource(
  row: ListedLanding,
  sent: SentLanding,
  { successorId, retired }: { successorId: string; retired: boolean },
  current: () => boolean,
): Promise<void> {
  const { accountId, hostId, landing } = sent;
  const place = mirroredDraftPlace(hostId);
  if (!place || place.kind === "cloud" || !supportsLandingDelete(hostId))
    return;
  if (!retired) {
    // A plan or an unacknowledged local edit alone cannot justify deleting D.
    const listed = await place.list([successorId]);
    if (
      listed.storeId !== landing.storeId ||
      !listed.drafts.some(
        (d) =>
          d.draftId === successorId &&
          d.kind === "landing" &&
          d.origin === "own" &&
          d.ownerHostId === hostId &&
          d.revision > 0,
      )
    )
      return;
  }
  if (
    !current() ||
    sentLandingVersion(row.draftId)?.landing.operationId !== landing.operationId
  )
    return;
  // The submitted revision's conflict is final. A different revision gets
  // a different command, stable across simultaneous windows and restarts.
  const { draftId, revision } = row;
  const { storeId, contentFingerprint } = landing;
  const operationId = closingDraftCopyId(
    accountId,
    draftId,
    landing.operationId,
    ["kept", revision],
  );
  const proof = {
    storeId,
    contentFingerprint,
    operationId,
    expectedRevision: revision,
  };
  await deleteSentLanding(
    draftId,
    { accountId, hostId, landing: proof },
    place,
  );
}

async function applySurvivingLanding(
  document: ListedLanding,
  context: HostDocumentApplyContext,
  applySeq: number,
  sent: SentLanding,
): Promise<boolean> {
  if (isSubmittedLanding(document, context.storeId ?? null, sent)) return false;
  const { stillCurrent, sessionOwner } = context;
  const { draftId } = document;
  if (
    (await prefetchDocumentBlobs(document, applySeq, stillCurrent)) !==
      "continue" ||
    cloudIngestSeqByDraft.get(draftId) !== applySeq ||
    !stillCurrent() ||
    sessionOwner !== sent.accountId ||
    currentDraftBlobOwnerId() !== sessionOwner ||
    sentLandingVersion(draftId)?.landing.operationId !==
      sent.landing.operationId
  )
    return false;
  const kept = matchingKeptEdit(document, context.storeId ?? null, sent);
  if (kept === null) {
    sessions.get(sent.hostId)?.session.retryListing();
    return false;
  }
  // The operation survives a restart. Every listing and stream event for
  // that delivery addresses the same independent local draft.
  const id = closingDraftCopyId(
    sent.accountId,
    draftId,
    sent.landing.operationId,
    "listed",
  );
  if (kept) {
    dropUntouchedLandingCopy(id, [kept]);
    // A failed read leaves both rows for the next listing. On rc.1 only
    // suppress the local duplicate, never delete the extra row by ID.
    await removePublishedSiblingSource(
      document,
      sent,
      kept,
      stillCurrent,
    ).catch(() => undefined);
    return false;
  }
  return installSurvivingLandingDraft(id, document);
}

async function applyHeldHostDocument(
  document: DraftDocument,
  context: HostDocumentApplyContext,
): Promise<boolean> {
  const { queue, stillCurrent, sessionOwner } = context;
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
  if (document.kind === "landing") {
    const sent = sentLandingVersion(document.draftId);
    if (sent) return applySurvivingLanding(document, context, applySeq, sent);
  }
  const admitted = queue === null ? null : queue.admitted;
  if (rejectRetiredDraftDocument(document, admitted)) return false;
  if (composerDraftWriteIsRetired(document.draftId)) {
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
  const last = checksBeforeDispatch(document, context);
  if (
    applyWasAbandoned(last.stillCurrent, document) ||
    sessionOwner === null ||
    currentDraftBlobOwnerId() !== sessionOwner ||
    rejectRetiredDraftDocument(document, last.admitted)
  ) {
    return false;
  }
  return dispatchAppliedHostDocument(document, context);
}

/**
 * A chat-composer document past its reads: installed now, or with its
 * listing's other queued rows.
 */
async function installComposerHostDocument(
  document: Extract<DraftDocument, { kind: "chat-composer" }>,
  { queue, stillCurrent, sessionOwner, storeId }: HostDocumentApplyContext,
): Promise<boolean> {
  if (predatesComposerDelete(document)) return false;
  if (queue === null) {
    const [key] = applyComposerHostDocumentsForOwner(
      [document],
      sessionOwner,
      storeId ?? null,
    );
    if (key === null) {
      // A sibling's edit can arrive while this document reads its images.
      // Join over that edit without acknowledging the unmodified host row.
      if (
        document.ownerHostId &&
        sink.shareComposerEdits?.(document.draftId) &&
        composerDraftIsDirty(document.draftId)
      )
        await sink.reconcileComposer?.(
          document.draftId,
          document,
          document.ownerHostId,
          {
            stillCurrent,
            settled: () => undefined,
          },
        );
      return false;
    }
    const saving = pendingComposerInstall(
      key,
      document,
      storeId ?? null,
      stillCurrent,
    );
    if (saving !== null && !(await saving)) return false;
    return (
      stillCurrent() &&
      currentDraftBlobOwnerId() === sessionOwner &&
      composerDocumentInstalled(key, document)
    );
  }
  const taken = queue.composerInstalls.wait(
    document,
    queue.stillHeld,
    sessionOwner,
  );
  queue.queued();
  return taken;
}

/** A landing document past its reads: it waits for its turn, then installs. */
function installLandingHostDocument(
  document: Extract<DraftDocument, { kind: "landing" }>,
  stillCurrent: () => boolean,
  queue: ApplyQueue | null,
): Promise<boolean> {
  const { promise, resolve, reject } = Promise.withResolvers<boolean>();
  landingTurnRows.push({
    document,
    stillHeld: queue === null ? () => true : queue.stillHeld,
    stillCurrent: queue === null ? stillCurrent : queue.stillCurrent,
    settle: resolve,
    fail: reject,
  });
  scheduleLandingApplyTurn();
  queue?.queued();
  return promise;
}

/**
 * Installs a turn's landing documents in arrival order, the plain ones in one
 * store write (`applyLandingHostDocuments`). A successor of another draft
 * can take over that draft's tab, so it installs on its own, after the rows
 * before it. A row whose check throws fails alone; a failed write fails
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
  const answers = new Map<() => boolean, boolean>();
  const isCurrent = ({ stillHeld, stillCurrent }: WaitingLandingRow) => {
    if (!stillHeld()) return false;
    const answer = answers.get(stillCurrent) ?? stillCurrent();
    answers.set(stillCurrent, answer);
    return answer;
  };
  // Read for the plain rows alone: their write asks again, and a successor
  // follows writes of this turn.
  const admitted = listedDraftsAllowedToRestore(
    rows.flatMap(({ document }) =>
      document.supersedes === null ? [document.draftId] : [],
    ),
  );
  for (const row of rows) {
    try {
      // The owner first: the retirement check binds deletes to the current
      // account. Re-checked after the turn: a delete routed meanwhile retired it.
      if (
        applyWasAbandoned(() => isCurrent(row), row.document) ||
        rejectRetiredDraftDocument(
          row.document,
          row.document.supersedes === null ? admitted : null,
        )
      ) {
        row.settle(false);
      } else if (row.document.supersedes === null) {
        plain.push(row);
      } else {
        // The rows after these writes ask again.
        answers.clear();
        installPlain();
        row.settle(
          installLandingSuccessor(row.document, row.document.supersedes),
        );
      }
    } catch (error: unknown) {
      row.fail(error);
    }
  }
  installPlain();
}

/**
 * A successor takes over a tab only from an ancestor open here that holds no
 * unsent work, or that was open until its host deleted it just now
 * (`deletedDraftTabs`). Every other one lands in the Drafts control, with no
 * tab and no focus. It lands as a draft of its own beside an ancestor whose
 * unsent work stays, and when it already has a row here.
 */
function installLandingSuccessor(
  document: Extract<DraftDocument, { kind: "landing" }>,
  predecessorId: string,
): boolean {
  const ofItsOwn =
    supersededDraftHoldsLocalWork(document) ||
    useLandingDraftStore
      .getState()
      .drafts.some((draft) => draft.id === document.draftId);
  if (!ofItsOwn && rekeyLandingTabInPlace(document)) {
    takeDeletedPlace(predecessorId, document.draftId);
    deletedDraftTabs.delete(predecessorId);
    return true;
  }
  const wasActive = ofItsOwn ? undefined : deletedDraftTabs.get(predecessorId);
  const taken = applyLandingHostDocument(
    ofItsOwn ? { ...document, supersedes: null } : document,
    document.portable.content,
  );
  if (!taken || wasActive === undefined) return taken;
  reopenLandingDraftView(document.draftId);
  takeDeletedPlace(predecessorId, document.draftId);
  deletedDraftTabs.delete(predecessorId);
  if (wasActive)
    tabCommandCoordinator.activateTab({
      kind: "draft",
      draftId: document.draftId,
      settings: null,
      create: false,
    });
  return true;
}

/** Moves the tab of `draftId` to where its predecessor's was in the strip. */
function takeDeletedPlace(predecessorId: string, draftId: string): void {
  const place = stripBeforeDeletion.indexOf(
    tabRefKey({ kind: "draft", id: predecessorId }),
  );
  if (deletedDraftTabs.size === 0 || place === -1) return;
  const ref: TabRef = { kind: "draft", id: draftId };
  const before = new Set(stripBeforeDeletion.slice(0, place));
  stripBeforeDeletion = stripBeforeDeletion.map((key, index) =>
    index === place ? tabRefKey(ref) : key,
  );
  const { items } = useTabsStore.getState();
  tabCommandCoordinator.moveStripItem({
    itemId: tabItemId(ref),
    targetIndex: items.filter((item) =>
      flattenStripItemRefs(item).some((tab) => before.has(tabRefKey(tab))),
    ).length,
  });
}

/**
 * The revision a save for `hostId` was made on. One that the other place
 * numbered says nothing in this one, where the save is then a first one.
 */
function savedFromRevision(
  hostId: string,
  draft: DraftNumbering & { readonly hostRevision: number },
): number {
  const numberedBy =
    mirroredDraftPlace(hostId)?.kind === "cloud" ? "cloud" : undefined;
  return sameDraftNumbering(draft, { numberedBy }) ? draft.hostRevision : 0;
}

// A moved chat keeps its id. The previous computer's revision cannot
// authorize a write to the new computer, even at the same number.
function composerSaveRevision(
  hostId: string,
  draft: DraftNumbering & {
    readonly ownerHostId: string | null;
    readonly hostRevision: number;
  },
): number {
  if (
    draft.ownerHostId !== null &&
    draft.ownerHostId !== hostId &&
    mirroredDraftPlace(hostId)?.kind !== "cloud"
  )
    return 0;
  return savedFromRevision(hostId, draft);
}

function landingComposerWrite(hostId: string, draft: LandingDraftTab) {
  const pending = draft.pendingView;
  // A genuine body edit can sync before placement decides the local view.
  let closed = draft.closed;
  if (pending?.kind === "host-closed") closed = pending.closed;
  if (pending?.kind === "close-requested") closed = false;
  return composerDraftWrite({
    draftId: draft.id,
    kind: "landing",
    target: landingTarget(),
    revision: savedFromRevision(hostId, draft),
    lastTouchedAt: draft.lastTouchedAt,
    content: draft.content,
    selection: draft.selection,
    runSettings: landingWriteSettings(draft),
    workspace: landingDocumentWorkspace(draft),
    closed,
    supersedes: draft.supersedes,
  });
}

/**
 * What is still to be saved for computer `hostId`. A draft of a chat or a
 * dialog that is not open here counts for the computer it was saved for: a
 * change of place marks it unsaved, and until it is saved no other device's
 * text or delete is taken for it.
 */
function collectAllDirtyWrites(hostId: string): readonly DraftDirtyWrite[] {
  const out: DraftDirtyWrite[] = [];
  for (const { draft } of collectLandingDirtyWrites(hostId)) {
    out.push({
      generation: draft.generation,
      supersedesRevision: draft.supersedesRevision,
      write: landingComposerWrite(hostId, draft),
      landingRow: draft,
      readLanding: () =>
        useLandingDraftStore
          .getState()
          .drafts.find(
            (row) =>
              row.id === draft.id &&
              row.adoption.state === "adopted" &&
              row.adoption.hostId === hostId,
          ),
      landingSubmitting: () => draftRuntimeRegistry.isSubmitting(draft.id),
      separateLandingEdit: (deleted) => {
        draftRuntimeRegistry.flush(draft.id);
        const live = useLandingDraftStore
          .getState()
          .drafts.find((row) => row.id === draft.id);
        if (
          live?.adoption.state !== "adopted" ||
          live.adoption.hostId !== hostId ||
          live.origin === "replica" ||
          !landingDraftIsDirty(draft.id)
        )
          return null;
        if (
          decideLandingWrite({
            phase: "install",
            local: live,
            supersededView:
              deleted !== null &&
              supersededLandingView(
                live,
                hostId,
                deleted.storeId,
                deleted.revision,
              ),
          }).kind === "take" &&
          !draftHasWorkInFlight(live)
        )
          return {
            dropMissingMirror: () =>
              useLandingDraftStore.getState().dropLocalMirror(live.id),
          };
        return copyConflictingLandingDraft(draft.id);
      },
    });
  }
  for (const { address, draft } of collectComposerDirtyWrites()) {
    const boundTo = composerHostByDraftKey.get(chatDraftKey(address));
    if ((boundTo ?? draft.ownerHostId) !== hostId) continue;
    if (draft.draftId === null) continue;
    out.push({
      generation: draft.generation,
      supersedesRevision: draft.supersedesRevision,
      notOpenHere: boundTo === undefined,
      composerEditId: draft.draftEditId,
      claimComposerSave: (revision, cloud) => {
        if (!desktopLandingSends() || !draft.draftId) return undefined;
        const owner = currentDraftBlobOwnerId();
        if (owner === null) return "stale";
        try {
          return claimDesktopComposerSave(
            owner,
            chatDraftKey(address),
            { draftId: draft.draftId, editId: draft.draftEditId ?? null },
            { hostId, revision, cloud },
          );
        } catch (error) {
          noteUnansweredComposerSave(draft);
          throw error;
        }
      },
      composerGeneration: () => {
        const live = readComposerDraftSnapshot(address);
        return live.draftId === draft.draftId &&
          live.draftEditId === draft.draftEditId &&
          live.generation > live.syncedGeneration
          ? live.generation
          : null;
      },
      write: composerDraftWrite({
        draftId: draft.draftId,
        kind: "chat-composer",
        target: requiredChatTarget({
          epicId: address.epicId,
          chatId: address.chatId,
          blockId: null,
        }),
        revision: composerSaveRevision(hostId, draft),
        lastTouchedAt: draft.lastTouchedAt,
        content: draft.content,
        selection: draft.selection,
        runSettings: null,
        workspace: null,
        closed: false,
        supersedes: draft.supersedes,
      }),
    });
  }
  for (const { address, blockId, draft } of collectInterviewDirtyWrites()) {
    if (
      interviewHostByKey.get(interviewDraftBindingKey(address, blockId)) !==
      hostId
    ) {
      continue;
    }
    out.push({
      generation: draft.generation,
      supersedesRevision: draft.supersedesRevision,
      write: interviewDraftWrite({
        draftId: draft.draftId,
        target: requiredChatTarget({
          epicId: address.epicId,
          chatId: address.chatId,
          blockId,
        }),
        revision: savedFromRevision(hostId, draft),
        lastTouchedAt: draft.lastTouchedAt,
        draft,
      }),
    });
  }
  for (const { epicId, patch } of collectNewChatDirtyWrites()) {
    const boundTo = newChatHostByEpicId.get(epicId);
    if ((boundTo ?? patch.ownerHostId) !== hostId) continue;
    if (patch.draftId === null) continue;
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
      supersedesRevision: patch.supersedesRevision,
      notOpenHere: boundTo === undefined,
      write: composerDraftWrite({
        draftId: patch.draftId,
        kind: "new-chat",
        target: newChatTarget(epicId),
        revision: savedFromRevision(hostId, patch),
        lastTouchedAt: patch.lastTouchedAt,
        content: patch.content ?? EMPTY_LANDING_DRAFT_CONTENT,
        selection: patch.selection,
        runSettings: patch.settings,
        workspace: newChatDocumentWorkspace(patch),
        closed: false,
        supersedes: patch.supersedes ?? null,
      }),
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

function routeLocalEdit(draftId: string): void {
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

function routeLocalDelete(
  draftId: string,
  press: WritePress | null,
  newChatEpicId: string | null,
): void {
  if (newChatEpicId !== null)
    return deleteBoundNewChat(newChatEpicId, draftId, press);
  routeLandingDelete(draftId, press);
}
function deleteBoundNewChat(
  newChatEpicId: string,
  draftId: string,
  press: WritePress | null,
): void {
  const hostId = newChatBoundHostId(newChatEpicId);
  if (hostId === null) return;
  const session = sessions.get(hostId)?.session;
  if (session === undefined) return;
  const current = captureDraftMirrorApplyLifetime();
  afterPhoneDraftSave(draftId, () => {
    if (
      current() &&
      sessions.get(hostId)?.session === session &&
      findNewChatByDraftId(draftId) === null
    )
      void session.deleteOnHostOutcome(draftId, press);
  });
}
async function retryLandingSend(draftId: string): Promise<void> {
  const target = sentLandingVersion(draftId);
  if (
    !target ||
    desktopLandingSends() ||
    pendingLandingDraftDeleteHostId(draftId) !== target.hostId
  )
    return;
  const lifetime = draftMirrorWriteSignal();
  await sessions.get(target.hostId)?.session.drainWrites([draftId]);
  if (!draftMirrorWriteIsCurrent(lifetime)) return;
  const result = await deleteDeliveredLandingDraft(target, draftId, null);
  if (
    (result === "deleted" || result === "absent" || result === "conflict") &&
    draftMirrorWriteIsCurrent(lifetime) &&
    sentLandingVersion(draftId)?.landing.operationId ===
      target.landing.operationId
  )
    completeLandingDraftDelete(draftId);
}

function routeLandingDelete(draftId: string, press: WritePress | null): void {
  if (sentLandingVersion(draftId)) {
    void retryLandingSend(draftId);
    return;
  }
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
  // host tombstones its own row from there. The receipt records the
  // retract so the placement host's session retries it until the host
  // answers; a host without `drafts.retract` leaves the owner's row
  // (lossy, not broken).
  if (
    explicitHostId === null &&
    landing !== undefined &&
    landingRowIsForeign(landing)
  ) {
    if (landingAdoptionHostId !== null) {
      retireLandingDraftForRetract(draftId, landingAdoptionHostId);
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
  const current = captureDraftMirrorApplyLifetime();
  // Before the store drops it: only a question's cleared answers come here.
  const interview = findInterviewByDraftId(draftId);
  const removing =
    interview === null
      ? session.deleteOnHostOutcome(draftId, press)
      : session.discardOnHostOutcome(draftId, interview.draft);
  void removing.then((outcome) => {
    if (!current()) return;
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
  const current = captureDraftMirrorApplyLifetime();
  const saving = pendingPhoneDraftWrite(draftId);
  if (saving !== null) {
    if (!(await saving)) {
      afterPhoneDraftSave(draftId, () => {
        if (current() && pendingSubmittedDraftDelete(draftId)?.retract)
          void retractDraftThroughHost(hostId, draftId);
      });
      return;
    }
    if (!current()) return;
  }
  const session = sessions.get(hostId)?.session;
  if (session !== undefined) {
    const outcome = await session.retractOnHostOutcome(draftId);
    if (!current()) return;
    if (outcome !== "failed") sink.settleDelete(hostId, draftId, outcome);
    return;
  }
  const place = mirroredDraftPlace(hostId);
  if (place === null) return;
  try {
    const response = await place.retract(draftId, draftMirrorWriteSignal());
    if (!current()) return;
    sink.settleDelete(
      hostId,
      draftId,
      response.retracted ? "deleted" : "absent",
    );
  } catch (error: unknown) {
    if (!current()) return;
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
setDraftTargetsGoneListener(deleteCloudDraftsFor);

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
  target:
    | ChatDraftAddress
    | {
        readonly address: ChatDraftAddress;
        readonly submittedContent: JsonContent;
        readonly displayedDraftId?: string | null | undefined;
      },
  hostId: string | null,
): { readonly draftDeliveries?: readonly DesktopDraftDelivery[] } {
  const address = "address" in target ? target.address : target;
  const submittedContent =
    "submittedContent" in target ? target.submittedContent : undefined;
  const row = readComposerDraftSnapshot(address);
  const displayed =
    "displayedDraftId" in target ? target.displayedDraftId : undefined;
  // A send in the same turn as the edit can precede the editor's layout effect.
  const displayedDraftId =
    displayed &&
    displayed !== row.draftId &&
    hostId === composerBoundHostId(address)
      ? (admittedComposerDraftId(row, displayed, hostId, submittedContent) ??
        displayed)
      : displayed;
  const effectiveDraftId =
    displayedDraftId !== undefined && displayedDraftId !== null
      ? displayedDraftId
      : row.draftId;
  const delivery = captureMirroredDraftDelivery(
    effectiveDraftId,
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
            source: composerDraftTakeSourceForContent(
              address,
              submittedContent,
              displayedDraftId,
            ),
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
  place: DraftPlace | null,
): Promise<DraftDeleteOutcome | "conflict"> {
  if (target.landing) {
    const result = await deleteSentLanding(
      draftId,
      {
        accountId: target.accountId,
        hostId: target.hostId,
        landing: target.landing,
      },
      mirroredDraftPlace(target.hostId) ?? place,
    );
    if (result === "conflict")
      void sessions.get(target.hostId)?.session.refresh();
    return result;
  }
  const session = sessions.get(target.hostId)?.session;
  if (session !== undefined)
    return session.deleteDeliveredOnHost(
      draftId,
      target.accountId,
      target.retract === true,
    );
  if (
    place === null ||
    place.client.getRequestContextUserId() !== target.accountId
  )
    return "failed";
  try {
    const signal = draftMirrorWriteSignal();
    const removed =
      target.retract === true
        ? (await place.retract(draftId, signal)).retracted
        : (await place.delete(draftId, signal)).deleted;
    return removed ? "deleted" : "absent";
  } catch (error) {
    if (isDraftDeleteAbsent(error)) return "absent";
    if (isDraftsCapabilityMissing(error)) return "unsupported";
    return "failed";
  }
}

// A sibling may close its tab before it ever starts a save. Arm the
// ordinary debounce in every other window that still has this chat open.
useComposerDraftProjection.subscribe(() => {
  if (!desktopLandingSends()) return;
  const { drafts } = useComposerDraftStore.getState();
  for (const [key, hostId] of composerHostByDraftKey) {
    const row = drafts[key];
    if (
      row?.draftEditId &&
      row.draftId &&
      row.generation > row.syncedGeneration
    )
      sessions.get(hostId)?.session.noteDirty(row.draftId);
  }
});

useLandingSendStamps.subscribe(({ view }, previous) => {
  if (previous.view !== null || view === null) return;
  for (const { session } of sessions.values()) void session.refresh();
});

export interface AcquireDraftMirrorArgs {
  readonly hostId: string;
  /** The computer's, or the pool's while the drafts for it are kept there. */
  readonly client: VersionedHostRequester<HostRpcRegistry>;
  /** `null` where no stream says that a draft changed. */
  readonly streamClient: IHostStreamClient<HostStreamRpcRegistry> | null;
  readonly timing: Partial<DraftMirrorTiming> | undefined;
}

/** The one way to save a draft for computer `owner.hostId` in its place. */
export function upsertMirroredDraft(
  owner: {
    readonly hostId: string;
    readonly place: DraftPlace;
    readonly checkedStoreId?: string | null;
  },
  draft: DraftWrite,
  signal: AbortSignal,
  supersedesRevision: number | null,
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
  const sent = owner.place.save(
    draft,
    {
      signal,
      dispatchSignal,
      ...(owner.checkedStoreId ? { checkedStoreId: owner.checkedStoreId } : {}),
    },
    supersedesRevision,
  );
  if (dispatchSignal !== signal)
    drainWhenDelivered(
      draft.draftId,
      sent.then(
        () => undefined,
        () => undefined,
      ),
    );
  void sent.then(
    () => supplySavedDraftFiles(draft, owner.place),
    () => undefined,
  );
  return sent;
}

function requestedSessionOwner(
  client: VersionedHostRequester<HostRpcRegistry>,
): string | null {
  return typeof client.getRequestContextUserId === "function"
    ? client.getRequestContextUserId()
    : currentDraftBlobOwnerId();
}

function buildDraftMirrorSession(
  args: AcquireDraftMirrorArgs,
  sessionOwner: string | null,
  place: DraftPlace,
): DraftMirrorSession {
  const { hostId } = args;
  const inCloud = place.kind === "cloud";
  const listed = async <
    Listing extends { readonly scopeId?: string | null | undefined },
  >(
    request: Promise<Listing>,
  ): Promise<Listing> => {
    const signal = draftMirrorWriteSignal();
    const listing = await request;
    if (
      sessions.get(hostId)?.session === session &&
      draftMirrorWriteIsCurrent(signal) &&
      currentDraftBlobOwnerId() === sessionOwner
    ) {
      setCloudScopeId(hostId, listing.scopeId ?? null);
      if (place.kind !== "unconfirmed-host")
        rememberDraftPlace(hostId, place.kind);
    }
    return listing;
  };
  const session = new DraftMirrorSession({
    hostId,
    sessionOwner,
    numberedBy: inCloud ? "cloud" : undefined,
    rpc: {
      list: (draftIds) => listed(place.list(draftIds)),
      listCloud: (held) => {
        const request = listCloudDrafts(hostId, held);
        return request !== null && inCloud ? listed(request) : request;
      },
      upsert: (draft, signal, supersedesRevision, checkedStoreId) =>
        upsertMirroredDraft(
          { hostId, place, checkedStoreId },
          draft,
          signal,
          supersedesRevision,
        ),
      deleteChecked: place.deleteChecked,
      delete: place.delete,
      retract: place.retract,
    },
    streamClient: args.streamClient ?? {},
    sink: inCloud ? cloudSink : sink,
    timing: args.timing,
    now: undefined,
    onListed: notifySessionListeners,
    onStopped: () => {
      if (sessions.get(hostId)?.session === session) {
        notifyStoppedSessionListeners();
      }
    },
    onSaveFailing: () => {
      for (const listener of saveFailingListeners) listener();
    },
  });
  return session;
}

export function acquireDraftMirrorSession(
  args: AcquireDraftMirrorArgs,
): DraftMirrorSession {
  const place = draftPlace(args.hostId, args.client);
  if (place === null)
    throw new Error("The drafts for this computer can't be asked now");
  const sessionOwner = requestedSessionOwner(args.client);
  const windowOwner = currentDraftBlobOwnerId();
  if (sessionOwner !== windowOwner) {
    const closed = buildDraftMirrorSession(args, sessionOwner, place);
    closed.close();
    return closed;
  }
  const existing = sessions.get(args.hostId);
  if (existing !== undefined && existing.accountId === windowOwner) {
    existing.refCount += 1;
    if ((existing.place.kind === "cloud") !== (place.kind === "cloud")) {
      drainSessionWrites(existing.session);
      existing.session.close();
      return openDraftMirrorSession(args, existing, sessionOwner, place);
    }
    // A composer was opened. What it shows of the cloud's has to be the newest.
    if (place.kind === "cloud") {
      cloudDraftChanges.reopen();
      void existing.session.refresh();
    }
    return existing.session;
  }
  if (existing !== undefined) closeDraftMirrorSession(args.hostId, existing);
  return openDraftMirrorSession(args, undefined, sessionOwner, place);
}

/** Release the account's entry, even if another account has since used this host. */
export function holdDraftMirrorSession(
  args: AcquireDraftMirrorArgs,
): () => void {
  if (draftPlace(args.hostId, args.client) === null) return () => undefined;
  const session = acquireDraftMirrorSession(args);
  const entry = sessions.get(args.hostId);
  if (entry?.session !== session) return () => undefined;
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
  const sessionOwner = requestedSessionOwner(args.client);
  if (
    version === null ||
    entry === undefined ||
    entry.accountId !== currentDraftBlobOwnerId() ||
    sessionOwner !== entry.accountId
  )
    return;

  const place = draftPlace(args.hostId, args.client);
  if (place === null) return;
  entry.attemptedVersion = version;
  entry.session.close();
  openDraftMirrorSession(args, entry, sessionOwner, place);
}

function openDraftMirrorSession(
  args: AcquireDraftMirrorArgs,
  existing: SessionEntry | undefined,
  sessionOwner: string | null,
  place: DraftPlace,
): DraftMirrorSession {
  // New session = new host connection. Re-probe blob methods so a
  // host that upgraded while this renderer stayed up is not stuck
  // blob-less until restart.
  forgetBlobUnsupportedHost(place.hostId);
  // Same signal, same reason, for the cloud payload read this host pipes.
  forgetCloudDraftPayloadUnsupportedHost(place.hostId);
  const session = buildDraftMirrorSession(args, sessionOwner, place);
  const stopListing =
    place.kind === "cloud"
      ? onCloudDraftListingMoments(() => void session.refresh())
      : () => undefined;
  if (existing === undefined) {
    sessions.set(args.hostId, {
      accountId: sessionOwner,
      session,
      place,
      stopListing,
      attemptedVersion: readHostDirectoryEntry(args.hostId)?.version ?? null,
      refCount: 1,
    });
    notifySessionListeners();
  } else {
    // Keep existing leases on the host entry when its stopped session changes.
    existing.stopListing();
    existing.session = session;
    existing.place = place;
    existing.stopListing = stopListing;
    notifyStoppedSessionListeners();
  }
  // Every cloud address remembered for this host names the requester of the
  // mirror that ingested it, and that mirror has just been replaced. The
  // ingest hook will not re-record them - an already-applied head stays in its
  // `ingested` set - so without this the registry keeps a closed requester
  // until a new head arrives or the tree remounts.
  rebindCloudDraftImageClientForHost(place.hostId, place.client);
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
  return mirroredDraftPlace(hostId)?.client ?? null;
}

/** The place of the drafts for a computer this window mirrors, or `null`. */
function mirroredDraftPlace(hostId: string): DraftPlace | null {
  return sessions.get(hostId)?.place ?? null;
}

export function releaseDraftMirrorSession(hostId: string): void {
  const existing = sessions.get(hostId);
  if (existing === undefined) return;
  existing.refCount -= 1;
  if (existing.refCount > 0) return;
  closeDraftMirrorSession(hostId, existing);
}

/**
 * The requester of a computer mirrored here that pipes reads of the account's
 * cloud drafts. The pool reads them itself, not through a computer.
 */
function computerMirrorClient(
  hostId: string,
): VersionedHostRequester<HostRpcRegistry> | undefined {
  const place = mirroredDraftPlace(hostId);
  return place === null || place.kind === "cloud" ? undefined : place.client;
}

function drainSessionWrites(session: DraftMirrorSession): void {
  for (const [id, promise] of session.pendingWrites()) {
    const write = promise.catch(() => undefined);
    drainWhenDelivered(id, write);
  }
}

function closeDraftMirrorSession(hostId: string, entry: SessionEntry): void {
  drainSessionWrites(entry.session);
  entry.stopListing();
  entry.session.close();
  sessions.delete(hostId);
  cloudScopeIdByHost.delete(hostId);
  notifyCloudScopeListeners();
  notifySessionListeners();
}

useAuthStore.subscribe((state, previous) => {
  const accountId = state.contextMetadata?.userId ?? null;
  const previousAccountId = previous.contextMetadata?.userId ?? null;
  if (accountId === previousAccountId) return;
  draftMirrorAccountLifetime += 1;
  deletedDraftTabs.clear();
  deletedComposerLines.clear();
  if (cloudScopeIdByHost.delete(POOL_HOST_ID)) notifyCloudScopeListeners();
  endCloudDraftReadScope();
  endDraftMirrorWrites();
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
  const owner = currentDraftBlobOwnerId();
  if (landingAdoptionHostId !== hostId || owner === null) return;
  const current = captureDraftMirrorApplyLifetime();
  const place = mirroredDraftPlace(hostId);
  if (place?.kind === "unconfirmed-host") {
    const admitted = await place.admit().then(
      () => true,
      () => false,
    );
    // The first listing this computer answers adopts and sends them.
    if (!admitted) return;
  }
  if (
    !current() ||
    landingAdoptionHostId !== hostId ||
    mirroredDraftPlace(hostId) !== place
  )
    return;
  // `upsertDirty` awaits this before it collects a single write, so awaiting
  // each draft's blobs in turn put N serialized round trips in front of the
  // first upsert of every bootstrap flush. The uploads are independent.
  const uploads: Promise<ReadonlyArray<string>>[] = [];
  for (const draft of collectUnadoptedLandingDrafts()) {
    if (!current() || landingAdoptionHostId !== hostId) break;
    if (wanted !== null && !wanted.has(draft.id)) continue;
    adoptLandingDraft(draft.id, hostId);
    if (place === null || !current()) continue;
    const hashes = blobHashesFromContent(draft.content);
    uploads.push(putDraftBlobs(place.hostId, place.client, hashes, owner));
  }
  await Promise.all(uploads);
}

export function resetDraftMirrorCoordinatorForTests(): void {
  for (const entry of sessions.values()) {
    entry.stopListing();
    entry.session.close();
  }
  sessions.clear();
  drainingWrites.clear();
  knownLandingDraftIds.clear();
  applyingDraftIds.clear();
  deletedComposerLines.clear();
  cloudScopeIdByHost.clear();
  composerHostByDraftKey.clear();
  interviewHostByKey.clear();
  interviewBindingRefs.clear();
  newChatHostByEpicId.clear();
  newChatBindsByEpicId.clear();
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
  deletedDraftTabs.clear();
  retiredStashIdsThisSession.clear();
  resetDraftBlobTransportForTests();
  resetCloudDraftImageRecoveryForTests();
  resetCloudDraftReadAdmissionForTests();
  setCloudDraftActiveDraftReader(
    () => useLandingDraftStore.getState().activeDraftId ?? null,
  );
  notifyCloudScopeListeners();
  notifySessionListeners();
  // Re-bind production listeners. Tests that install their own must not
  // leave `routeLocalDelete` unbound for later files in the same worker.
  setDraftLocalEditListener(routeLocalEdit);
  setDraftLocalDeleteListener(routeLocalDelete);
  setDraftLocalFlushListener(routeLocalFlush);
  setLandingPlacementHostReader(() => landingAdoptionHostId);
  setDraftTargetsGoneListener(deleteCloudDraftsFor);
}

export function draftMirrorSessionCountForTests(): number {
  return sessions.size;
}

export async function submitComposerDraft(
  address: ChatDraftAddress,
): Promise<void> {
  const signal = draftMirrorWriteSignal();
  const before = readComposerDraftSnapshot(address);
  if (!draftMirrorWriteIsCurrent(signal)) return;
  const hostId =
    before.draftId === null ? null : hostIdForDraft(before.draftId);
  const store = useComposerDraftStore.getState();
  if (before.draftId === null || hostId === null) {
    store.clearDraft(address);
    return;
  }
  // Keep the observed text intact until the journal can detach it with the
  // receipt. An earlier empty edit could overwrite a sibling's newer text.
  const foreign = composerDraftRowIsForeign(before, hostId);
  store.fenceAndDetachSubmittedDraft(address, before.draftId, {
    clearAndRetire: foreign ? { hostId, retract: true } : hostId,
  });
  // A fork whose first write has not been acknowledged still carries
  // `supersedes`: the upsert that would make the host retract the
  // ancestor's cloud row has not landed (and after the fence above it never
  // will), while the delete of the fresh id answers `absent`. The ancestor
  // is retracted here on the user's authority instead, whatever the fresh
  // row's ownership reads; a host that already retracted it (the ack raced
  // this submit) has nothing left to pay.
  if (before.supersedes !== null) {
    await retrySubmittedDraftDelete(before.supersedes);
    if (!draftMirrorWriteIsCurrent(signal)) return;
  }
  await retrySubmittedDraftDelete(before.draftId);
}

/**
 * Send (or re-send) the pending delete/retract a submit or a drafts-list
 * delete recorded for `draftId`, through the session of the host its receipt
 * names. No session, no request - the receipt stays pending for whichever
 * session mounts next. Exported for the drafts list, whose rows belong to
 * composers that are not mounted: it fences the row exactly as submit does and
 * then needs that same receipt acted on.
 */
export async function retrySubmittedDraftDelete(
  draftId: string,
): Promise<void> {
  const signal = draftMirrorWriteSignal();
  const lifetime = captureDraftMirrorApplyLifetime();
  const selection =
    useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId];
  const current = () =>
    lifetime() &&
    draftMirrorWriteIsCurrent(signal) &&
    useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId] ===
      selection;
  // The visible receipt is quarantined until this ID's journal commit.
  // Resolve the receipt and session only after the grant (including Retry).
  const saving = pendingPhoneDraftWrite(draftId);
  if (saving !== null && !(await saving)) {
    afterPhoneDraftSave(draftId, () => {
      if (current()) void retrySubmittedDraftDelete(draftId);
    });
    return;
  }
  if (!current()) return;
  const pending = pendingSubmittedDraftDelete(draftId);
  if (pending === null) return;
  const session = sessions.get(pending.hostId)?.session;
  if (session === undefined) return;
  const outcome = pending.retract
    ? await session.retractOnHostOutcome(draftId)
    : await session.deleteOnHostOutcome(draftId, null);
  if (
    outcome !== "failed" &&
    current() &&
    pendingSubmittedDraftDelete(draftId) === pending
  ) {
    useComposerDraftStore
      .getState()
      .completeSubmittedDraftDelete(
        outcome === "unsupported" ? { unsupported: draftId } : draftId,
      );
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
  const owner = currentDraftBlobOwnerId();
  await applyHostDocument(document, {
    stashImages: null,
    queue: null,
    stillCurrent: captureDraftMirrorApplyLifetime(),
    sessionOwner: owner,
  });
}

type CloudDraftIngestInput = {
  readonly hostId: string;
  readonly poolClient?: VersionedHostRequester<HostRpcRegistry>;
  readonly summary: CloudChatSummary;
  readonly document: DraftDocument;
} & (
  | { readonly readIsCurrent: () => boolean }
  | { readonly readOwner: string | null }
);

function createCloudIngestGuards(input: CloudDraftIngestInput) {
  const summaryOwner = input.summary.identity.ownerUserId;
  const ownerMatches = (): boolean =>
    summaryOwner.length > 0 && currentDraftBlobOwnerId() === summaryOwner;
  const readLifetimeCurrent = (): boolean =>
    !("readIsCurrent" in input) || input.readIsCurrent();
  const browserOwnerIsCurrent =
    "readOwner" in input
      ? () => input.readOwner === summaryOwner && ownerMatches()
      : null;
  const browserReadMayApply = (): boolean => {
    const allowed =
      browserOwnerIsCurrent !== null ? browserOwnerIsCurrent() : ownerMatches();
    if (!allowed) releaseCloudDraftHeadRead(input.summary);
    return allowed;
  };
  const stillCurrent = (): boolean =>
    ownerMatches() &&
    readLifetimeCurrent() &&
    cloudDraftHeadClaimStands(input.summary);
  const desktopReadMaySettle = (): boolean =>
    browserOwnerIsCurrent !== null ||
    (readLifetimeCurrent() && cloudDraftHeadClaimStands(input.summary));
  return {
    summaryOwner,
    browserOwnerIsCurrent,
    browserReadMayApply,
    stillCurrent,
    desktopReadMaySettle,
  };
}

export async function ingestCloudDraftSummary(
  input: CloudDraftIngestInput,
): Promise<void> {
  const {
    summaryOwner,
    browserOwnerIsCurrent,
    browserReadMayApply,
    stillCurrent,
    desktopReadMaySettle,
  } = createCloudIngestGuards(input);
  if (!desktopReadMaySettle()) return;
  if (!browserReadMayApply()) return;
  if (input.summary.ownerHostId === input.hostId) return;
  // A computer can acquire its mirror while a pool read is in flight.
  const ownerIsLive = () =>
    input.hostId === POOL_HOST_ID &&
    hasDraftMirrorSession(input.summary.ownerHostId);
  if (ownerIsLive()) {
    releaseCloudDraftHeadRead(input.summary);
    return;
  }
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
  const fetchesStashImages = input.document.kind === "stash-entry";
  const stashImages = fetchesStashImages
    ? await recoverCloudStashImages(input)
    : null;
  const headMayApply = () => browserReadMayApply() && stillCurrent();
  if (!headMayApply()) return;
  const installed = await applyHostDocument(input.document, {
    stashImages,
    queue: null,
    stillCurrent: () =>
      !ownerIsLive() && (browserOwnerIsCurrent ?? stillCurrent)(),
    sessionOwner: summaryOwner,
  });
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
  readonly poolClient?: VersionedHostRequester<HostRpcRegistry>;
  readonly summary: CloudChatSummary;
  readonly document: DraftDocument;
}): Promise<ReadonlyMap<string, ImageBlob> | null> {
  const { document } = input;
  if (document.kind !== "stash-entry") return null;
  const hashes = blobHashesOfDocument(document);
  if (hashes.length === 0) return null;
  // The ingesting host's requester, for the reason the sibling states: the
  // cloud read is a byte pipe through whatever host this device runs.
  const client = input.poolClient ?? computerMirrorClient(input.hostId);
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
    const client = computerMirrorClient(rowHostId);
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
  readonly poolClient?: VersionedHostRequester<HostRpcRegistry>;
  readonly summary: CloudChatSummary;
  readonly document: DraftDocument;
}): void {
  const { document } = input;
  if (document.kind !== "landing" && document.kind !== "new-chat") return;
  const hashes = blobHashesOfDocument(document);
  if (hashes.length === 0) return;
  // The pool reads the directory directly and has no mirror session.
  const client = input.poolClient ?? computerMirrorClient(input.hostId);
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
  const current = captureDraftMirrorApplyLifetime();
  deleteLandingDraftOnHost(draftId, hostId);
  if (!current() || sessions.has(hostId)) return;
  const place = draftPlace(hostId, client);
  if (place === null) return;
  if (pendingLandingDraftDeleteHostId(draftId) !== hostId) return;
  void place
    .delete(draftId, draftMirrorWriteSignal())
    .then((response) => {
      if (!current()) return;
      settleLandingDeleteOutcome(
        draftId,
        hostId,
        response.deleted ? "deleted" : "absent",
      );
    })
    .catch((error: unknown) => {
      if (!current()) return;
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
  cancelQueuedCloudDraftHeads({
    identityKey: key,
    exceptHeadSha256: summary.headSha256,
  });
}

/**
 * Whether `summary` lists an older head than the row's record. A queued read
 * of that listing must not start.
 */
export function cloudDraftListingSuperseded(
  summary: CloudChatSummary,
): boolean {
  const record = cloudDraftHeads.get(cloudDraftIdentityKey(summary));
  if (record === undefined) return false;
  return listingIsOlderThanRecord(record, summary);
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
  const client = computerMirrorClient(hostId);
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
  const isAbsent = (draft: LandingDraftTab): boolean => {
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
  };
  const drop = (admit: (draft: LandingDraftTab) => boolean) => {
    const dropped = dropForeignLandingMirrorsAbsent(
      hostId,
      listed,
      (draft) => isAbsent(draft) && admit(draft),
    );
    // A dropped mirror's head is no longer settled here: the same head listed
    // again later (a row that reappears) is read and applied again.
    if (dropped.length > 0) forgetCloudDraftHeadsOfMirrors(new Set(dropped));
    return dropped;
  };
  const unproven = new Map<string, Set<string>>();
  const dropped = drop((draft) => {
    const computer = landingDraftComputer(draft);
    if (computer === null || draftPlaceKind(computer) === "host") return true;
    const ids = unproven.get(computer) ?? new Set<string>();
    unproven.set(computer, ids.add(draft.id));
    return false;
  });
  const lifetime = captureDraftMirrorApplyLifetime();
  for (const [computer, draftIds] of unproven) {
    void deletedCloudDrafts(computer, draftIds).then((deleted) => {
      if (lifetime()) drop((draft) => deleted.has(draft.id));
    });
  }
  return dropped;
}

function landingDraftComputer(draft: LandingDraftTab): string | null {
  if (draft.origin === "replica") return draft.ownerHostId;
  return draft.adoption.state === "adopted" ? draft.adoption.hostId : null;
}

/** Ids that are being asked about, so that each directory read asks once. */
const askedCloudDraftIds = new Set<string>();

/**
 * Which of `draftIds`, missing from the cloud directory, were deleted. A team's
 * computer calls nothing else a delete: the directory also leaves out a draft
 * saved since, or one it could not read. Without a pool no computer's drafts
 * are kept in the cloud alone, and then the directory's word is enough.
 */
async function deletedCloudDrafts(
  computer: string,
  draftIds: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const asked = [...draftIds].filter((id) => !askedCloudDraftIds.has(id));
  if (asked.length === 0) return new Set();
  const request = listCloudDrafts(
    computer,
    asked.map((draftId) => ({ draftId, revision: 0 })),
  );
  if (request === null) return new Set(asked);
  for (const id of asked) askedCloudDraftIds.add(id);
  try {
    const { tombstones } = await request;
    return new Set(tombstones.map(({ draftId }) => draftId));
  } catch (error: unknown) {
    appLogger.warn("[draft-mirror] missing cloud drafts could not be asked", {
      error: describeLogError(error),
    });
    return new Set();
  } finally {
    for (const id of asked) askedCloudDraftIds.delete(id);
  }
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
    const holder = sessions.get(draft.adoption.hostId);
    if (holder === undefined) continue;
    if (holder.place.kind === "cloud") void holder.session.refresh();
    else void holder.session.flush([draft.id]);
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

registerContentRootSource({ contents: mirroredComposerContents });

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

export type { DraftWrite };
