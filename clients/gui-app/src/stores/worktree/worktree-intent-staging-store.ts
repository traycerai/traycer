import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";
import { createJSONStorage } from "zustand/middleware";
import {
  type WorktreeBindingOwnerKind,
  type WorktreeEntryScripts,
  type WorktreeFolderIntent,
  type WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import {
  accountPreferenceStorage,
  accountPreferencesServedByMainProcess,
  applyAccountWrite,
  captureAccountWriteLifetime,
  withPreferenceOperation,
  withPreferenceOperationOutcome,
  type PreferenceSendResult,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { basePersistOptions, worktreeIntentStagingKey } from "@/lib/persist";
import {
  persistRouted,
  projectRoutedStore,
} from "@/lib/persist/routed-persist";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { createWorktreeRetryIdentity } from "@/lib/worktree/worktree-retry-identity";
import {
  worktreeFolderIntentReferencesRemoved,
  type RemovedBranchRepo,
  type RemovedWorktreeRefs,
} from "@/lib/worktree/removed-worktree-refs";
import {
  applyStagingOperation,
  EMPTY_STAGING_CONTENTS,
  hostAgnosticStagingId,
  isPersistableStagingKey,
  PENDING_FORK_CHAT_OWNER_ID,
  QUEUE_EDIT_OWNER_PREFIX,
  serializedStagingKeyHostSegment,
  stagingContentsOfRecordState,
  stagingKeyHostSegment,
  withStagingHostOf,
  WORKTREE_INTENT_STAGING_VERSION,
  type StagingContents,
  type StagingOperation,
} from "./worktree-intent-staging-persisted";

/**
 * The *current, not-yet-created* worktree intent for a surface - the pending
 * layer that sits above the host binding (`stagedEntry ?? binding`), so a
 * mid-setup "create worktree" shows before it is materialized at send.
 *
 * Persisted to localStorage (bucketed by the signed-in user's account ID) so a
 * pending pick survives a mid-setup reload before send - otherwise the row would
 * revert to the binding's mode. Cleared on send (the binding then owns it). The
 * transient fork scratch slot is NOT persisted: it backs a one-shot
 * dialog that is closed on reload, so a restored stale pick there would be
 * confusing - it re-seeds fresh on reopen. Client-local only; intent carries
 * local paths and never enters the cloud-synced Chat Y.Doc.
 *
 * Every slot carries the HOST it stages for. A staged intent is a list of
 * host-local `workspacePath`s and branch names, and the surfaces that own the
 * non-owner slots switch hosts in place - the landing composer follows the
 * app-wide host its picker rebinds, and the modal / launcher / fork slots are
 * keyed by epic plus a fixed scratch id. Without the host coordinate those
 * slots are shared across machines, so a pick made on host A shows on host B
 * for any path the two happen to have in common, and one host's worktree
 * removal purges the other's staged pick.
 *
 * `null` is the unresolved-host bucket, not a wildcard: it never collides with
 * a real host's slot. It is effectively unreachable for a folder pick (with no
 * host there are no resolved folders to pick), and exists so a surface can key
 * a slot before its host settles.
 *
 * A moved chat keeps its owner id across computers. The host segment also
 * isolates fork choices while the person switches the target computer.
 */
export type WorktreeStagingKey =
  | {
      readonly surface: "landing";
      readonly hostId: string | null;
      readonly draftId: string | null;
    }
  | {
      readonly surface: "new-conversation";
      readonly hostId: string | null;
      readonly epicId: string;
      // `null` for a top-level conversation; the parent conversation id when the
      // modal is adding a CHILD. Scoping the scratch slot by parent keeps a
      // stale top-level (or other-parent) staged intent from leaking into a
      // child, where it would override the parent's inherited worktree.
      readonly parentId: string | null;
    }
  | {
      readonly surface: "owner";
      readonly hostId: string | null;
      readonly epicId: string;
      readonly ownerKind: WorktreeBindingOwnerKind;
      readonly ownerId: string;
    };

export function worktreeStagingKeyString(key: WorktreeStagingKey): string {
  const host = stagingKeyHostSegment(key.hostId);
  if (key.surface === "landing") {
    return `landing:${host}:${key.draftId ?? ""}`;
  }
  if (key.surface === "new-conversation") {
    return `new-conversation:${host}:${key.epicId}:${key.parentId ?? ""}`;
  }
  return `owner:${host}:${key.epicId}:${key.ownerKind}:${key.ownerId}`;
}

/**
 * Scratch slot for the in-epic new conversation modal. It is scoped to an epic
 * AND the parent being added to (`null` for a top-level create), and paired with
 * `useNewConversationModalStore`; it persists while the modal is being
 * configured in-session, then clears on send. Scoping by parent keeps a stale
 * top-level / other-parent staged intent from overriding a child's inherited
 * worktree when the same modal reopens in a different context.
 */
export function newConversationModalStagingKey(
  hostId: string | null,
  epicId: string,
  parentId: string | null,
): WorktreeStagingKey {
  return { surface: "new-conversation", hostId, epicId, parentId };
}

/**
 * Scratch slot for the fork-chat dialog, which configures a worktree for a chat
 * that does not exist yet (its id is minted on submit). Scoped by the epic the
 * fork lands in, so folders staged for one epic never show in another.
 */
export function pendingForkChatStagingKey(
  hostId: string | null,
  epicId: string,
): WorktreeStagingKey {
  return {
    surface: "owner",
    hostId,
    epicId,
    ownerKind: "chat",
    ownerId: PENDING_FORK_CHAT_OWNER_ID,
  };
}

/**
 * Every fork-chat scratch slot in this epic, whatever host each was staged
 * against — what a caller needs to start (or finish) a fork dialog clean
 * without knowing which hosts the last one visited.
 *
 * Because the dialog can retarget, "clear the fork scratch state" is not a
 * single key a caller can name: an opener that cleared only its own tab's host
 * would leave a previous dialog's other-machine folders staged for the next
 * open.
 *
 * `extraSerializedKeyIds` folds in the key space of a SIBLING store keyed by the
 * same `WorktreeStagingKey` (the seeded-workspace snapshot store), so a slot
 * holding a snapshot but no staged intent is still found. Key serialization
 * stays here rather than leaking to those callers.
 */
export function forkChatStagingKeysForEpic(
  epicId: string,
  extraSerializedKeyIds: readonly string[],
): readonly WorktreeStagingKey[] {
  const state = useWorktreeIntentStagingStore.getState();
  const serializedKeys = new Set([
    ...Object.keys(state.intentByKey),
    ...Object.keys(state.suspendedWorkspacePathsByKey),
    ...extraSerializedKeyIds,
  ]);
  const hostIds = new Set<string | null>();
  for (const serializedKey of serializedKeys) {
    // Parsed against `owner:<host>:<epic>:<ownerKind>:<ownerId>` - the same
    // segment layout the persistability filter and the purge count from, so a
    // new segment moves all three together.
    const parts = serializedKey.split(":");
    if (parts.length !== 5) continue;
    if (parts[0] !== "owner" || parts[2] !== epicId) continue;
    if (parts[3] !== "chat" || parts[4] !== PENDING_FORK_CHAT_OWNER_ID)
      continue;
    const hostSegment = parts[1] ?? "";
    if (hostSegment.length === 0) {
      hostIds.add(null);
      continue;
    }
    // The only decode in this file. Everywhere else compares in ENCODED form to
    // stay safe against a malformed escape in a hand-edited payload; here the
    // hostId has to come back out to rebuild a typed key. These slots are
    // transient and never persisted, so the only writer is
    // `worktreeStagingKeyString` itself and the round trip is lossless - but a
    // malformed segment is skipped rather than thrown, since a caller clearing
    // scratch state must not be taken down by one unparseable key.
    try {
      hostIds.add(decodeURIComponent(hostSegment));
    } catch {
      continue;
    }
  }
  return [...hostIds].map((hostId) =>
    pendingForkChatStagingKey(hostId, epicId),
  );
}

/**
 * Scratch slot for the folders picked while a chat's queued message is being
 * edited. Its own slot, not the chat's `owner` one: a pick made during the edit
 * belongs to that queued message alone, so it must never ride the chat's next
 * send, and cancelling the edit must leave whatever the chat had staged before
 * it untouched. Saving the edit takes it; ending the edit any other way clears
 * it. Transient like the fork slot: an edit does not survive a reload.
 *
 * One slot per editing SESSION, not per row: two panes editing the same row
 * each pick for their own edit, and one pane ending its edit leaves the other's
 * picks alone. The slot takes picks only while its session is open, between
 * {@link openQueueEditStaging} and {@link closeQueueEditStaging}.
 */
export function queueEditStagingKey(
  hostId: string | null,
  epicId: string,
  chatId: string,
  edit: { readonly queueItemId: string; readonly sessionId: string },
): WorktreeStagingKey {
  return {
    surface: "owner",
    hostId,
    epicId,
    ownerKind: "chat",
    ownerId: `${queueEditOwnerPrefix(chatId)}${edit.queueItemId}:${edit.sessionId}`,
  };
}

// The chat's segment is encoded, so it ends at the first ":" after it and one
// chat's prefix never matches another chat's slots.
function queueEditOwnerPrefix(chatId: string): string {
  return `${QUEUE_EDIT_OWNER_PREFIX}${encodeURIComponent(chatId)}:`;
}

// The queue-edit slots whose edit session is open, by serialized key. An entry
// lives exactly as long as its edit, so nothing is kept once the edit ends.
const liveQueueEditSlots = new Map<string, WorktreeStagingKey>();

/**
 * Open one edit session's slot for picks. React's development re-run of an
 * effect closes a session and opens it again; a real edit is opened once.
 */
export function openQueueEditStaging(key: WorktreeStagingKey): void {
  liveQueueEditSlots.set(worktreeStagingKeyString(key), key);
}

/**
 * Whether a queued message of this chat is being edited, in any pane. The
 * composer draft is the chat's, not a pane's, so a draft handed back must not
 * land in it while any pane's edit holds it.
 */
export function queueEditOpenForChat(
  hostId: string | null,
  epicId: string,
  chatId: string,
): boolean {
  const prefix = queueEditOwnerPrefix(chatId);
  for (const key of liveQueueEditSlots.values()) {
    if (
      key.surface === "owner" &&
      key.hostId === hostId &&
      key.epicId === epicId &&
      key.ownerId.startsWith(prefix)
    ) {
      return true;
    }
  }
  return false;
}

/** Whether this queued message's edit session is open: begun and not ended. */
export function queueEditStagingIsOpen(key: WorktreeStagingKey): boolean {
  return liveQueueEditSlots.has(worktreeStagingKeyString(key));
}

// Window metadata has no persistent effect. Writing its partialized state
// would overwrite a sibling's staging changes with this window's older copy.
function projectWindowStaging(write: () => void): void {
  const name = boundStagingName();
  if (!name || accountPreferencesServedByMainProcess()) write();
  else projectRoutedStore(name, write);
}

function setWindowStaging(
  update: (
    state: WorktreeIntentStagingStore,
  ) => Partial<WorktreeIntentStagingStore>,
): void {
  projectWindowStaging(() => useWorktreeIntentStagingStore.setState(update));
}

/**
 * End one edit session: its picks are dropped, and any pick that arrives for
 * it afterwards is refused. A pick can trail the edit - an autosave flushed
 * when the closing picker unmounts - and would otherwise stage folders for an
 * edit nobody is making any more.
 */
export function closeQueueEditStaging(key: WorktreeStagingKey): void {
  const id = worktreeStagingKeyString(key);
  liveQueueEditSlots.delete(id);
  setWindowStaging((state) => ({
    intentByKey: withoutKey(state.intentByKey, id),
    consumeIdBySlot: withoutKey(state.consumeIdBySlot, id),
    suspendedWorkspacePathsByKey: withoutKey(
      state.suspendedWorkspacePathsByKey,
      id,
    ),
    revisionByKey: withoutKey(state.revisionByKey, id),
    consumedForDispatchByKey: withoutKey(state.consumedForDispatchByKey, id),
    sweptRefsByKey: withoutKey(state.sweptRefsByKey, id),
  }));
}

function withoutKey<T>(
  record: Readonly<Record<string, T | undefined>>,
  id: string,
): Readonly<Record<string, T | undefined>> {
  if (!Object.hasOwn(record, id)) return record;
  const next = { ...record };
  delete next[id];
  return next;
}

/**
 * A pick for a queued message's edit session that is not open: it has ended,
 * or never began. Suspended paths are not picks and stay writable: the picker
 * records them for its key before the session's own effect runs, and closing
 * the session drops them.
 */
function refusesQueueEditWrite(key: WorktreeStagingKey): boolean {
  return (
    key.surface === "owner" &&
    key.ownerId.startsWith(QUEUE_EDIT_OWNER_PREFIX) &&
    !queueEditStagingIsOpen(key)
  );
}

interface WorktreeIntentStagingStore {
  readonly openingActionBySlot: StagingConsumeIds;
  // Values are possibly-undefined: most keys have nothing staged, and indexing
  // a missing key must narrow to `undefined` at the call sites.
  readonly intentByKey: Readonly<Record<string, WorktreeIntent | undefined>>;
  /** The durable consume token is separate from this window’s dispatch mark. */
  readonly consumeIdBySlot: StagingConsumeIds;
  readonly suspendedWorkspacePathsByKey: Readonly<
    Record<string, readonly string[] | undefined>
  >;
  /**
   * Monotonic local edit sequence for each staging slot. It is deliberately
   * not persisted: it only distinguishes edits made while an action is in
   * flight in this renderer session.
   */
  readonly revisionByKey: Readonly<Record<string, number | undefined>>;
  /**
   * Whether this slot is empty *because a dispatch consumed it*, with nothing
   * touching it since.
   *
   * A send takes the staged pick at dispatch and may need to hand it back
   * (rejected ack, or a restored prompt after a reconnect). "Can I hand it
   * back?" is not answerable from the revision counter: a SECOND send staging
   * and consuming its own pick advances the counter twice and leaves the slot
   * empty, which is indistinguishable from the user deliberately clearing it -
   * yet the first case has nothing to protect and the second is a choice that
   * must be respected. Every user mutation below clears this flag; only
   * {@link WorktreeIntentStagingState.consumeForDispatch} sets it.
   */
  readonly consumedForDispatchByKey: Readonly<
    Record<string, DispatchConsumptionMark | undefined>
  >;
  /**
   * Worktree refs swept while a consumption was outstanding, accumulated per
   * slot.
   *
   * The sweep cannot test the right entries by itself: a hand-back stages the
   * ACTION'S OWN pick, and several dispatches can have taken different picks
   * from this slot over time, so the mark's entries describe only the latest.
   * Testing those would clear a mark whose survivor is irrelevant, or spare
   * one whose own worktree is gone. So the sweep records WHAT was removed and
   * each hand-back tests its own intent against it - the restore is the moment
   * the correct entries are in hand, the same move the mark itself uses one
   * level down.
   *
   * LIFETIME: dropped exactly when the mark is, by every mutation that
   * resolves the slot. No outstanding consumption means nothing left to refuse,
   * so a key cannot accrete sweep history.
   */
  readonly sweptRefsByKey: Readonly<
    Record<string, RemovedWorktreeRefs | undefined>
  >;
  /**
   * Everything this session has seen swept, per HOST.
   *
   * `sweptRefsByKey` above cannot answer for a reader whose question outlives
   * a slot. It is recorded only against slots with a live dispatch mark, and
   * dropped by every mutation that resolves one - so three ordinary sequences
   * lose the evidence entirely: a sweep AFTER the dispatch's ack has restored
   * staging (no mark left to record against); a partial sweep whose survivors
   * are restaged (the restage drops it); and any reader holding a captured
   * copy when a later sweep replaces the record.
   *
   * A hand-back that has to state "the worktree you staged is gone" asks a
   * question about a FROZEN ref, minutes after the fact. Bounded by the
   * number of worktrees actually removed while the app is open, which is
   * small - and it is session state, not persisted.
   */
  readonly sessionSweptRefsByHost: Readonly<
    Record<string, RemovedWorktreeRefs | undefined>
  >;
  /** Take the staged intent for a dispatch, marking the slot as consumed. */
  readonly consumeForDispatch: (
    key: WorktreeStagingKey,
    clientActionId: string,
  ) => void;
  /**
   * Put this slot back exactly as a dispatch that never left the client found
   * it: its pick, and everything its consume DISPLACED.
   *
   * {@link WorktreeIntentStagingState.consumeForDispatch} marks the slot
   * whether or not it took a pick. Restoring only the pick leaves
   * the intent-free case marked for an action that never became pending, and
   * nothing can ever resolve such a mark: no ack, sweep or restoration names
   * it. It stands until some unrelated user mutation, refusing every
   * owner-matched hand-back in the meantime against a phantom owner.
   *
   * `mark` is what the consume displaced, NOT a clear. A send that never
   * reached the host supersedes nothing, so an earlier dispatch that really
   * did take this slot is still its owner. Dropping the mark instead would be
   * the opposite lie from the phantom - it reports the slot as "empty because
   * the user chose to send without a pick", which both strands that
   * dispatch's own hand-back and sends a restored prompt back UNBOUND, since
   * {@link stagedWorktreeIntentAwaitsDispatchOutcome} is the gate the
   * prompt-restore path checks.
   *
   * The SUSPENDED PATHS ride along for the same reason, and their loss fails
   * OPEN rather than merely losing a pick. `consumeForDispatch` drops them
   * too, but `stagedWorktreeIntentIsSuspended` - the gate that refuses to
   * dispatch a staged create against a workspace whose metadata never
   * resolved - only bites when the suspended set INTERSECTS the staged
   * intent. So a slot routinely carries suspended paths the gate ignores (the
   * workspace selector records every unresolved folder, staged or not), the
   * refused dispatch takes them with it, and the retry of the very draft left
   * in the composer sails past a gate that has nothing left to test.
   *
   * {@link WorktreeIntentStagingState.setIntent} cannot serve here: it drops
   * the mark only on its non-empty branch, and a `null` intent takes the
   * delete-and-bump path that leaves the mark exactly where it was.
   * On desktop the consume token guards the rollback. A refusal rebases the
   * mounted slot onto the live bucket.
   */
  readonly rollBackDispatch: (
    key: WorktreeStagingKey,
    restore: {
      readonly intent: WorktreeIntent | null;
      readonly displaced: DisplacedDispatchState;
    },
  ) => void;
  /** Merge one folder's intent into the staged intent for `key`. */
  readonly stageEntry: (
    key: WorktreeStagingKey,
    entry: WorktreeFolderIntent,
  ) => void;
  /** Merge every entry of `intent` into the staged intent for `key`. */
  readonly stageIntent: (
    key: WorktreeStagingKey,
    intent: WorktreeIntent,
  ) => void;
  /** Fill newly resolved workspace entries while preserving existing picks. */
  readonly seedIntent: (
    key: WorktreeStagingKey,
    intent: WorktreeIntent,
  ) => void;
  /**
   * Re-mark every staged entry's `isPrimary` to match `primaryPath`, on the
   * slot as it is when applied, so a sibling's newer branch survives.
   */
  readonly restampPrimary: (
    key: WorktreeStagingKey,
    primaryPath: string,
  ) => void;
  /** Replace the staged intent for `key` wholesale (`null` / empty clears it). */
  readonly setIntent: (
    key: WorktreeStagingKey,
    intent: WorktreeIntent | null,
  ) => void;
  /**
   * Take back a pick this dispatch's hand-back staged, when its prompt could
   * not reach the composer after all.
   *
   * The revision identifies a pending operation to withdraw from the replay.
   * Once it has settled, release requires that revision to still own the slot.
   */
  readonly releaseIntentForDispatch: (
    key: WorktreeStagingKey,
    expectedRevision: number,
  ) => void;
  /**
   * Stage a pick handed back by a DEAD dispatch, rather than chosen by the
   * user.
   *
   * The difference is what it may clear. {@link setIntent} drops the dispatch
   * mark and the swept-refs record with the write, because a fresh user pick
   * supersedes whatever a dispatch left behind - "one lifetime, one drop".
   * A hand-back supersedes nothing: the gate it passes
   * ({@link stagedWorktreeIntentAwaitsDispatchOutcome}) is deliberately
   * ownership-blind, so the mark it would clear routinely belongs to a
   * DIFFERENT, still-pending dispatch. Clearing that dispatch's swept-refs
   * destroys the evidence its own rejection needs, and the rejection then
   * names a deleted worktree as re-pickable or drops the warning entirely.
   *
   * So this clears the mark and swept refs only when they are `clientActionId`'s
   * own, and otherwise leaves the other dispatch's records standing.
   * Answers whether it staged the hand-back. A refused guard installs the
   * live slot with later edits replayed and ends the claim.
   */
  readonly restoreIntentForDispatch: (
    key: WorktreeStagingKey,
    intent: WorktreeIntent,
    clientActionId: string,
  ) => boolean;
  /** Merge a returned queue edit that the composer explicitly adopted. */
  readonly adoptReturnedWorktreeIntent: (
    key: WorktreeStagingKey,
    intent: WorktreeIntent,
    clientActionId: string,
  ) => void;
  /** Drop a single workspace's staged entry; clears the key once empty. */
  readonly unstageEntry: (
    key: WorktreeStagingKey,
    workspacePath: string,
  ) => void;
  /**
   * Move `fromKey`'s staged intent (and its suspended-paths metadata) onto
   * `toKey`, for a slot whose identity changes out from under it - e.g. the
   * landing composer's `draftId` flipping `null` -> a minted uuid mid-setup,
   * which changes `{surface:"landing", draftId}`'s serialized key. Without
   * this the destination key reads as freshly empty until the seed effect
   * re-derives a default for it, and anything reading `resolved.kind` off
   * that gap (the Environment dialog's `key={seedKey}`) sees a transient
   * "nothing staged" and remounts. No-op when `fromKey` has nothing staged,
   * or when `toKey` already has its own staged intent (never clobber a real
   * pick the destination slot already made).
   *
   * Moves EVERY host's copy of the slot, each onto its own host's destination.
   * What changes here is the draft id, not the host: a landing page the user
   * staged on host A and then switched away from still owns A's slot, and
   * moving only the currently-active host's copy would both lose that pick and
   * strand it under the null-draft key - where the next brand-new landing page
   * on A would inherit it.
   */
  readonly migrateKeyForAllHosts: (
    fromKey: WorktreeStagingKey,
    toKey: WorktreeStagingKey,
  ) => void;
  /**
   * Set the `scripts` override on the staged `worktree` entry for
   * `workspacePath`, preserving its branch. No-op when the folder has no staged
   * `worktree` entry (the Environment override only rides a worktree intent).
   */
  readonly stageScripts: (
    key: WorktreeStagingKey,
    workspacePath: string,
    scripts: WorktreeEntryScripts | null,
  ) => void;
  /**
   * Replaces the `name` of the staged `worktree` entry's `type: "new"`
   * branch selection for `workspacePath`, preserving everything else.
   * No-op when the folder has no staged `worktree` entry with a `"new"`
   * branch. Used by the Environment dialog's repository-defaults section to
   * offer regenerating one picker's proposed branch name after a repo
   * prefix save.
   */
  readonly stageBranchName: (
    key: WorktreeStagingKey,
    workspacePath: string,
    name: string,
  ) => void;
  /** Fail-closed metadata paths whose staged create/import cannot execute. */
  readonly setSuspendedWorkspacePaths: (
    key: WorktreeStagingKey,
    workspacePaths: readonly string[],
  ) => void;
  readonly clear: (key: WorktreeStagingKey) => void;
  /**
   * Let go of the pick a window following the app-wide host showed on the
   * host it left. Main clears the slot unless another window still shows
   * that draft on that host; `onCleared` hears that it did.
   */
  readonly releaseRepointedLandingDraft: (
    key: Extract<WorktreeStagingKey, { surface: "landing" }>,
    onCleared: () => void,
  ) => void;
  /** Consume every host's copy of a slot for an ended session. */
  readonly clearForAllHosts: (key: WorktreeStagingKey) => void;
  /**
   * Drops staged entries that reference just-removed worktrees across every
   * staging slot BELONGING TO `hostId`. Staged picks are deliberately never
   * re-validated by the seeding tiers ("a folder the user already touched is
   * never overwritten"), so without this a pick staged before a worktree was
   * swept keeps offering the deleted worktree verbatim. A slot left empty is
   * cleared like `setIntent(null)`.
   *
   * A removal happens on one machine. Another host's slot can name the same
   * path or branch and still materialize there, so it is left alone; the
   * unresolved-host bucket cannot be shown to belong elsewhere and is purged
   * with the swept host, matching `worktree-intent-memory-store`'s handling of
   * its host-unattributed legacy tier.
   */
  readonly purgeRemovedWorktreeIntents: (
    hostId: string,
    removed: RemovedWorktreeRefs,
  ) => void;
  readonly resetForTests: () => void;
}

/**
 * The one outstanding dispatch for a slot: which action took it.
 *
 * THE STATE MACHINE, in full, because three defects came from parts of it
 * living in different heads:
 *
 *  - A dispatch RECORDS a mark, whether or not it took a pick. An intent-free
 *    send is still this slot's current state, and skipping it left an earlier
 *    action's mark standing so that action could hand back a choice the user
 *    had already superseded. (Same rule as a restored prompt's terminal claim:
 *    having nothing to give back is a state, not an absence of one.)
 *  - Any USER mutation drops the mark - and the swept refs with it, one
 *    lifetime. A new pick, a clear, an unstage: all of them make whatever a
 *    dead dispatch was holding irrelevant.
 *  - A REJECTION may hand its pick back only if the mark is still ITS OWN: the
 *    pick has an owner. A RESTORATION may not match on owner - it hands back a
 *    prompt, and the action whose prompt returns is not necessarily the one
 *    that consumed last.
 *  - Whether the pick is still VALID is not the mark's business: sweeps record
 *    what they removed (`sweptRefsByKey`) and each hand-back tests its own
 *    intent, because the mark describes only the latest consumption.
 */
export interface DispatchConsumptionMark {
  readonly clientActionId: string;
  readonly consumeId: string;
}

/**
 * Record WHAT a sweep removed, per consumed slot, for the hand-backs that have
 * not happened yet.
 *
 * Slots CONSUMED by an in-flight dispatch are invisible to the intent loop -
 * they hold no intent to filter, because the dispatch took it. And this store
 * cannot do the intersection test itself: the pick lives on the pending
 * action, and several dispatches may have taken DIFFERENT picks from one slot
 * over time, so the mark describes only the latest. What it can record is that
 * a sweep happened while a dispatch was out. So every host-matching consumed
 * slot accumulates the removed refs, and each hand-back tests its OWN intent
 * against them later ({@link partitionSweptIntent}) - the moment
 * the correct entries are actually in hand.
 *
 * No filtering here, and no "purged" state on the mark: an earlier design
 * decided at PURGE time and either refused a hand-back whose worktree
 * survived, or spared one whose worktree was gone. Deciding at hand-back time
 * is what makes the refusal - and the statement that now accompanies it -
 * true of the intent it is about.
 *
 * A slot whose host segment is EMPTY is the unresolved-host bucket, which no
 * host can claim and any host's sweep may concern, so it accumulates from
 * every sweep rather than being skipped.
 *
 * Extracted so the purge updater stays under its complexity budget.
 */
function accumulateSweptRefs(
  swept: Readonly<Record<string, RemovedWorktreeRefs | undefined>>,
  marks: Readonly<Record<string, DispatchConsumptionMark | undefined>>,
  sweptSegment: string,
  removed: RemovedWorktreeRefs,
): Readonly<Record<string, RemovedWorktreeRefs | undefined>> {
  const next: Record<string, RemovedWorktreeRefs | undefined> = { ...swept };
  let changed = false;
  for (const id of Object.keys(marks)) {
    if (marks[id] === undefined) continue;
    const slotSegment = serializedStagingKeyHostSegment(id);
    if (slotSegment !== "" && slotSegment !== sweptSegment) continue;
    const prior = next[id];
    next[id] = {
      worktreePaths: new Set([
        ...(prior?.worktreePaths ?? []),
        ...removed.worktreePaths,
      ]),
      branches: [...(prior?.branches ?? []), ...removed.branches],
    };
    changed = true;
  }
  return changed ? next : swept;
}

/**
 * Split a hand-back into what a mid-dispatch sweep took and what it left.
 *
 * `WorktreeIntent` permits one entry PER WORKSPACE FOLDER, so a multi-repo
 * staging is several independent bindings that happen to travel together.
 * Answering "was this swept" for the whole intent - an any-match boolean, as
 * this once was - made one removed worktree forfeit every surviving folder's
 * binding, and then told the user "its staged worktree no longer exists" as
 * though there had been one. Every caller NAMES folders, so no caller can use
 * the coarser answer; the boolean is gone rather than left as a second way to
 * ask. The ordinary purge loop has always filtered
 * per entry; this is the same granularity for the hand-back.
 *
 * Both halves are returned because the founding invariant is now per ENTRY:
 * each binding is either restored or stated, and a partial sweep produces one
 * of each from a single intent. `null` on either side means that half is
 * empty - a `WorktreeIntent` with no entries is not a thing the rest of the
 * system expects.
 */
export interface SweptIntentPartition {
  readonly survivors: WorktreeIntent | null;
  readonly swept: WorktreeIntent | null;
}

/**
 * Un-mark the paths a fresh staging names.
 *
 * Staging a path is the user asserting it exists - better evidence than
 * a remembered deletion - so it clears that path's mark, and only that path's.
 * Other removals in the same record are untouched.
 */
function withoutStagedPaths(
  swept: RemovedWorktreeRefs | undefined,
  entries: ReadonlyArray<WorktreeFolderIntent>,
): RemovedWorktreeRefs | undefined {
  if (swept === undefined) return undefined;
  const staged = new Set<string>();
  for (const entry of entries) {
    staged.add(entry.workspacePath);
    if ("worktreePath" in entry && typeof entry.worktreePath === "string") {
      staged.add(entry.worktreePath);
    }
  }
  const branchKeys = new Set<string>();
  for (const entry of entries) {
    // An existing-branch checkout re-staged is the same assertion about a
    // BRANCH that staging a path is about a directory. Leaving branch records
    // behind meant a recreated existing-branch selection stayed marked swept
    // forever, which is the same defect the path clearing exists to fix, one
    // field over.
    //
    // The shape is the one `worktreeFolderIntentReferencesRemoved` reads, not
    // a bare string: a `kind: "worktree"` entry carries
    // `branch: {type: "existing", name} | {type: "new", source}`. An earlier
    // version tested `typeof entry.branch === "string"`, which matches NO
    // entry in this union, so the branch half of this clearing never ran at
    // all - it read as implemented and did nothing.
    const branchName = stagedBranchName(entry);
    if (branchName !== null) {
      branchKeys.add(branchRecordKey(entry.repoIdentifier, branchName));
    }
  }
  const kept = [...swept.worktreePaths].filter((path) => !staged.has(path));
  const keptBranches = swept.branches.filter(
    (ref) => !branchKeys.has(branchRecordKey(ref.repoIdentifier, ref.branch)),
  );
  if (
    kept.length === swept.worktreePaths.size &&
    keptBranches.length === swept.branches.length
  ) {
    return swept;
  }
  return { worktreePaths: new Set(kept), branches: keptBranches };
}

/**
 * The branch a staged entry asserts exists, or `null` for one that names none.
 *
 * Mirrors `worktreeFolderIntentReferencesRemoved`'s own read so the two cannot
 * disagree about which branch an entry is about: an existing-branch checkout
 * asserts its `name`, and a new-branch fork asserts its `source` (the branch
 * it forks FROM must exist for the fork to be materializable).
 */
function stagedBranchName(entry: WorktreeFolderIntent): string | null {
  if (entry.kind !== "worktree") return null;
  return entry.branch.type === "existing"
    ? entry.branch.name
    : entry.branch.source;
}

/** Repo-qualified identity for a branch record, so `feat/x` in two repos differ. */
function branchRecordKey(
  repoIdentifier: RemovedBranchRepo | null,
  branch: string,
): string {
  const repo =
    repoIdentifier === null
      ? "\u0000unknown"
      : `${repoIdentifier.owner}/${repoIdentifier.repo}`;
  return `${repo}\u0000${branch}`;
}

/** {@link withoutStagedPaths} applied to one host's record; a null host has none. */
function withStagedPathsCleared(
  byHost: Readonly<Record<string, RemovedWorktreeRefs | undefined>>,
  hostId: string | null,
  entries: ReadonlyArray<WorktreeFolderIntent>,
): Readonly<Record<string, RemovedWorktreeRefs | undefined>> {
  if (hostId === null) return byHost;
  const next = withoutStagedPaths(byHost[hostId], entries);
  if (next === byHost[hostId]) return byHost;
  return { ...byHost, [hostId]: next };
}

/**
 * Sweep evidence currently held for this host - the source a frozen
 * ref is tested against. See `sessionSweptRefsByHost`.
 */
export function sessionSweptRefsForHost(
  hostId: string,
): RemovedWorktreeRefs | null {
  return (
    useWorktreeIntentStagingStore.getState().sessionSweptRefsByHost[hostId] ??
    null
  );
}

/**
 * The sweep evidence recorded for one consumed slot, or `null` when none is.
 *
 * Exposed because this record has a SHORTER lifetime than some of its readers.
 * It is dropped by every mutation that resolves the slot - the user staging a
 * new folder included - so a hand-back that has to survive an arbitrary wait
 * (a silent send recovery, which may be awaiting an inlining round trip while
 * the user stages something else) cannot read it at the moment it speaks. Such
 * a reader snapshots it, keeps folding later evidence in, and partitions with
 * {@link partitionIntentAgainstSweptRefs} against what it accumulated.
 */
export function sweptRefsForKey(
  key: WorktreeStagingKey,
): RemovedWorktreeRefs | null {
  return (
    useWorktreeIntentStagingStore.getState().sweptRefsByKey[
      worktreeStagingKeyString(key)
    ] ?? null
  );
}

/**
 * Fold newly observed sweep evidence into evidence already held, so a reader
 * accumulating across a slot's lifetime never loses an earlier removal to a
 * later drop. Returns `held` unchanged when `observed` adds nothing, so a
 * subscriber can use identity to decide whether to write.
 */
export function mergeRemovedWorktreeRefs(
  held: RemovedWorktreeRefs | null,
  observed: RemovedWorktreeRefs | null,
): RemovedWorktreeRefs | null {
  if (observed === null) return held;
  if (held === null) return observed;
  const paths = new Set([...held.worktreePaths, ...observed.worktreePaths]);
  // DEDUPED by repo-qualified identity. Plain concatenation made this grow
  // without bound for a caller that folds the same observation repeatedly -
  // 101 identical records after 101 unchanged observations - and identity, not
  // arrival count, is what every reader of this list asks about.
  const branches = [...held.branches];
  const seen = new Set(
    held.branches.map((ref) => branchRecordKey(ref.repoIdentifier, ref.branch)),
  );
  for (const ref of observed.branches) {
    const key = branchRecordKey(ref.repoIdentifier, ref.branch);
    if (seen.has(key)) continue;
    seen.add(key);
    branches.push(ref);
  }
  if (
    paths.size === held.worktreePaths.size &&
    branches.length === held.branches.length
  ) {
    return held;
  }
  return { worktreePaths: paths, branches };
}

/** {@link partitionSweptIntent} against refs the caller already holds. */
export function partitionIntentAgainstSweptRefs(
  intent: WorktreeIntent,
  swept: RemovedWorktreeRefs | null,
): SweptIntentPartition {
  if (swept === null) return { survivors: intent, swept: null };
  return partitionIntentBySweep(intent, swept);
}

export function partitionSweptIntent(
  key: WorktreeStagingKey,
  intent: WorktreeIntent,
): SweptIntentPartition {
  const swept =
    useWorktreeIntentStagingStore.getState().sweptRefsByKey[
      worktreeStagingKeyString(key)
    ];
  if (swept === undefined) return { survivors: intent, swept: null };
  return partitionIntentBySweep(intent, swept);
}

function partitionIntentBySweep(
  intent: WorktreeIntent,
  swept: RemovedWorktreeRefs,
): SweptIntentPartition {
  const gone = intent.entries.filter((entry) =>
    worktreeFolderIntentReferencesRemoved(entry, swept),
  );
  if (gone.length === 0) return { survivors: intent, swept: null };
  const kept = intent.entries.filter(
    (entry) => !worktreeFolderIntentReferencesRemoved(entry, swept),
  );
  return {
    survivors: kept.length === 0 ? null : { entries: kept },
    swept: { entries: gone },
  };
}

/** Shared by the mark and its swept-refs companion - one lifetime, one drop. */
function withoutDispatchMark<T>(
  marks: Readonly<Record<string, T | undefined>>,
  id: string,
): Readonly<Record<string, T | undefined>> {
  if (marks[id] === undefined) return marks;
  const next = { ...marks };
  delete next[id];
  return next;
}

/**
 * Whether the slot is empty because THIS action's dispatch took it and nothing
 * has touched it since - the only state in which it may hand its pick back.
 *
 * It deliberately does NOT record which action consumed the slot. The last
 * consumer is not the one owed a hand-back: two sends can each consume a pick
 * and die, and the one whose PROMPT comes back to the composer is the one
 * whose binding must come with it, whichever consumed last. Precedence between
 * several dead claimants is decided by the caller (see the snapshot handler),
 * not by ownership of the mark.
 */
export function stagedWorktreeIntentAwaitsDispatchOutcome(
  key: WorktreeStagingKey,
): boolean {
  const id = worktreeStagingKeyString(key);
  const state = useWorktreeIntentStagingStore.getState();
  const mark = state.consumedForDispatchByKey[id];
  return (
    state.intentByKey[id] === undefined &&
    mark !== undefined &&
    state.consumeIdBySlot[id] === mark.consumeId
  );
}

/**
 * Whether a hand-back is being refused because a sweep removed worktrees while
 * the dispatch was in flight, rather than because the user made a newer
 * choice. Only the former is worth stating - telling someone their worktree
 * was deleted when they simply re-picked would be a lie.
 */
/**
 * The slot state a consume DISPLACES rather than reads - everything
 * {@link WorktreeIntentStagingState.consumeForDispatch} drops that the pick
 * itself does not carry.
 *
 * Captured as one value so the rollback cannot restore a proper subset of it:
 * the first version of this restored the mark alone and left the suspended
 * paths behind, which fails the dispatch gate open.
 */
export interface DisplacedDispatchState {
  readonly mark: DispatchConsumptionMark | undefined;
  readonly suspendedWorkspacePaths: readonly string[] | undefined;
}

/**
 * What a dispatch is about to displace, captured so a dispatch that never
 * leaves the client can put it back. See
 * {@link WorktreeIntentStagingState.rollBackDispatch}.
 */
export function stagedDispatchDisplacement(
  key: WorktreeStagingKey,
): DisplacedDispatchState {
  const state = useWorktreeIntentStagingStore.getState();
  const id = worktreeStagingKeyString(key);
  return {
    mark: state.consumedForDispatchByKey[id],
    suspendedWorkspacePaths: state.suspendedWorkspacePathsByKey[id],
  };
}

/**
 * Whether the slot is awaiting THIS action's outcome specifically - the bar a
 * hand-back of the PICK has to clear. See {@link DispatchConsumptionMark}.
 */
export function stagedWorktreeIntentAwaitsDispatchFrom(
  key: WorktreeStagingKey,
  clientActionId: string,
): boolean {
  const mark =
    useWorktreeIntentStagingStore.getState().consumedForDispatchByKey[
      worktreeStagingKeyString(key)
    ];
  return (
    stagedWorktreeIntentAwaitsDispatchOutcome(key) &&
    mark?.clientActionId === clientActionId
  );
}

function incrementStagingRevision(
  revisionByKey: Readonly<Record<string, number | undefined>>,
  id: string,
): Readonly<Record<string, number | undefined>> {
  return {
    ...revisionByKey,
    [id]: (revisionByKey[id] ?? 0) + 1,
  };
}

type StagingConsumeIds = Readonly<Record<string, string | undefined>>;

interface SplitStaging {
  /** The account record's slots, in record order. */
  readonly persisted: StagingContents;
  /** This window's one-shot dialog slots, which never leave it. */
  readonly transient: StagingContents;
}

function pickSlots(
  record: Readonly<Record<string, unknown>>,
  keep: (slot: string) => boolean,
): string[] {
  return Object.keys(record).filter(keep);
}

function subset<T>(
  record: Readonly<Record<string, T | undefined>>,
  slots: readonly string[],
): Record<string, T> {
  const next: Record<string, T> = {};
  for (const slot of slots) {
    const value = record[slot];
    if (value !== undefined) next[slot] = value;
  }
  return next;
}

function splitStaging(contents: StagingContents): SplitStaging {
  const part = (persistable: boolean): StagingContents => {
    const keep = (slot: string): boolean =>
      isPersistableStagingKey(slot) === persistable;
    return {
      intentByKey: subset(
        contents.intentByKey,
        pickSlots(contents.intentByKey, keep),
      ),
      consumeIdBySlot: subset(
        contents.consumeIdBySlot,
        pickSlots(contents.consumeIdBySlot, keep),
      ),
    };
  };
  return { persisted: part(true), transient: part(false) };
}

function joinStaging(split: SplitStaging): StagingContents {
  return {
    intentByKey: {
      ...split.persisted.intentByKey,
      ...split.transient.intentByKey,
    },
    consumeIdBySlot: {
      ...split.persisted.consumeIdBySlot,
      ...split.transient.consumeIdBySlot,
    },
  };
}

function stagingContentsOf(state: WorktreeIntentStagingStore): StagingContents {
  return {
    intentByKey: state.intentByKey,
    consumeIdBySlot: state.consumeIdBySlot,
  };
}

/**
 * The bucket the window's state last changed under. The transient slots and
 * the dispatch metadata belong to it: a served record for any other bucket (a
 * switch, a sign-out, a re-sign-in) starts them empty.
 */
let windowSlotsOwner: string | undefined;

/** Bound while the store is created: persist hydrates before it is assigned. */
let stagingPersistence: {
  readonly boundName: () => string | undefined;
  readonly initialState: () => WorktreeIntentStagingStore;
} | null = null;

function boundStagingName(): string | undefined {
  return stagingPersistence?.boundName();
}

type StagingOutcome = (result: PreferenceSendResult) => void;

/**
 * Send one operation for the account record, carried by the store write that
 * shows its effect in this window. `onOutcome`, when given, hears main's
 * answer for it once.
 */
function writeStagingOperation(
  operation: StagingOperation,
  write: () => void,
  onOutcome: StagingOutcome | null,
): void {
  if (onOutcome === null) withPreferenceOperation(operation, write);
  else withPreferenceOperationOutcome(operation, write, onOutcome);
}

/**
 * One operation on this window's copy. A persistable slot changes through the
 * shared applier exactly as main will apply it to the record, the cap
 * included; a transient slot changes here alone. `null` when nothing changes.
 */
function applyToCopy(
  contents: StagingContents,
  operation: StagingOperation,
): { readonly contents: StagingContents; readonly send: boolean } | null {
  const split = splitStaging(contents);
  if ("slot" in operation && !isPersistableStagingKey(operation.slot)) {
    const local = applyStagingOperation(split.transient, operation);
    return local.kind === "applied"
      ? {
          contents: joinStaging({ ...split, transient: local.contents }),
          send: false,
        }
      : null;
  }
  const persisted = applyStagingOperation(split.persisted, operation);
  const transient =
    "slot" in operation
      ? { kind: "unchanged" as const }
      : applyStagingOperation(split.transient, operation);
  if (persisted.kind !== "applied" && transient.kind !== "applied") return null;
  return {
    contents: joinStaging({
      persisted:
        persisted.kind === "applied" ? persisted.contents : split.persisted,
      transient:
        transient.kind === "applied" ? transient.contents : split.transient,
    }),
    send: persisted.kind === "applied",
  };
}

function persistedStaging(state: WorktreeIntentStagingStore): StagingContents {
  return {
    ...splitStaging(stagingContentsOf(state)).persisted,
    ...(Object.keys(state.openingActionBySlot).length > 0
      ? { openingActionBySlot: state.openingActionBySlot }
      : {}),
  };
}

/**
 * A window with an older staging map may know neither a sibling's Send nor
 * its subsequent reselection. Apply the edit to the saved picks, retaining
 * the current window's transient slots. Desktop already does this in main.
 */
function stagingForEdit(): WorktreeIntentStagingStore {
  const store = useWorktreeIntentStagingStore;
  const local = store.getState();
  if (accountPreferencesServedByMainProcess()) return local;
  const { storage, name } = store.persist.getOptions();
  if (!storage || !name) return local;
  const saved = storage.getItem(name);
  if (saved !== null && "then" in saved)
    throw new Error("Expected synchronous staging storage");
  if (jsonValuesEqual(saved?.state, persistedStaging(local))) return local;
  return mergeServedStaging(saved?.state, local);
}

/**
 * Apply `operation` to the window's copy and, for the account record, send
 * it. `metadata` adds the unpersisted fields that move with the edit. Answers
 * whether the copy changed.
 */
function stageOperation(
  operation: StagingOperation,
  metadata: (
    state: WorktreeIntentStagingStore,
    contents: StagingContents,
  ) => Partial<WorktreeIntentStagingStore>,
  onOutcome: StagingOutcome | null,
): boolean {
  const store = useWorktreeIntentStagingStore;
  const state = stagingForEdit();
  const applied = applyToCopy(stagingContentsOf(state), operation);
  // An explicit choice supersedes an opening even if its value is identical.
  // Automatic seeding that found the entry already present leaves it alone.
  const actions = state.openingActionBySlot;
  const selected =
    operation.kind === "staging-set" ||
    (operation.kind === "staging-merge" && !operation.onlyMissing)
      ? operation.slot
      : null;
  if (applied === null) {
    if (selected === null || actions[selected] === undefined) return false;
    store.setState({
      ...state,
      openingActionBySlot: withoutKey(actions, selected),
      revisionByKey: incrementStagingRevision(state.revisionByKey, selected),
    });
    return true;
  }
  const openingActionBySlot = Object.fromEntries(
    Object.entries(actions).filter(
      ([slot]) =>
        slot !== selected &&
        applied.contents.intentByKey[slot] !== undefined &&
        jsonValuesEqual(
          applied.contents.intentByKey[slot],
          state.intentByKey[slot],
        ),
    ),
  );
  const write = (): void => {
    store.setState({
      ...state,
      ...applied.contents,
      openingActionBySlot,
      ...metadata(state, applied.contents),
    });
  };
  if (applied.send) writeStagingOperation(operation, write, onOutcome);
  else projectWindowStaging(write);
  return true;
}

/** The unpersisted fields of slots that moved, carried to their new slots. */
function movedSlotMetadata(
  state: WorktreeIntentStagingStore,
  moves: readonly (readonly [string, string])[],
): Pick<
  WorktreeIntentStagingStore,
  "suspendedWorkspacePathsByKey" | "revisionByKey"
> {
  const suspendedWorkspacePathsByKey = {
    ...state.suspendedWorkspacePathsByKey,
  };
  let revisionByKey = state.revisionByKey;
  for (const [fromId, toId] of moves) {
    const suspended = suspendedWorkspacePathsByKey[fromId];
    if (suspended !== undefined) {
      delete suspendedWorkspacePathsByKey[fromId];
      suspendedWorkspacePathsByKey[toId] = suspended;
    }
    revisionByKey = incrementStagingRevision(revisionByKey, fromId);
    revisionByKey = incrementStagingRevision(revisionByKey, toId);
  }
  return { suspendedWorkspacePathsByKey, revisionByKey };
}

/**
 * Move every host's copy of `from` to `to` when exactly one of them is
 * persistable. Out of the record: the record drops the slot and this window
 * keeps the pick in its transient slot. Into the record: the pick is merged
 * into the slot without displacing what the record already holds there, and
 * the transient slot goes. A destination this window already shows is left
 * as it is, as for a move between slots of the same kind.
 */
function moveAcrossPersistence(from: string, to: string): void {
  const store = useWorktreeIntentStagingStore;
  const intoRecord = isPersistableStagingKey(to);
  for (const [fromId, intent] of Object.entries(store.getState().intentByKey)) {
    if (intent === undefined || hostAgnosticStagingId(fromId) !== from)
      continue;
    const toId = withStagingHostOf(to, fromId);
    if (store.getState().intentByKey[toId] !== undefined) continue;
    const moved = (
      state: WorktreeIntentStagingStore,
      contents: StagingContents,
    ): Partial<WorktreeIntentStagingStore> => ({
      intentByKey: intoRecord
        ? withoutKey(contents.intentByKey, fromId)
        : { ...contents.intentByKey, [toId]: intent },
      ...movedSlotMetadata(state, [[fromId, toId]]),
    });
    const changed = stageOperation(
      intoRecord
        ? {
            kind: "staging-merge",
            slot: toId,
            entries: intent.entries,
            onlyMissing: true,
          }
        : { kind: "staging-set", slot: fromId, intent: null },
      moved,
      null,
    );
    if (!changed) {
      setWindowStaging((state) => moved(state, stagingContentsOf(state)));
    }
  }
}

function guardedStagingSet(
  state: WorktreeIntentStagingStore,
  slot: string,
  intent: WorktreeIntent | null,
  consumeId: string | null,
): Extract<StagingOperation, { kind: "staging-guarded-set" }> {
  const expected = state.intentByKey[slot] ?? null;
  return {
    kind: "staging-guarded-set",
    slot,
    expected,
    expectedConsumeId:
      expected === null ? (state.consumeIdBySlot[slot] ?? null) : null,
    intent,
    consumeId,
  };
}

function stageIntent(
  key: WorktreeStagingKey,
  intent: WorktreeIntent,
  onlyMissing: boolean,
): void {
  if (refusesQueueEditWrite(key)) return;
  const slot = worktreeStagingKeyString(key);
  // Bulk restaging can include untouched folders and cannot clear sweep evidence.
  stageOperation(
    {
      kind: "staging-merge",
      slot,
      entries: intent.entries,
      onlyMissing,
    },
    (state) => stagingEditMetadata(state, slot),
    null,
  );
}

function stagingEditMetadata(
  state: WorktreeIntentStagingStore,
  slot: string,
): Pick<
  WorktreeIntentStagingStore,
  "revisionByKey" | "consumedForDispatchByKey" | "sweptRefsByKey"
> {
  return {
    revisionByKey: incrementStagingRevision(state.revisionByKey, slot),
    consumedForDispatchByKey: withoutDispatchMark(
      state.consumedForDispatchByKey,
      slot,
    ),
    sweptRefsByKey: withoutDispatchMark(state.sweptRefsByKey, slot),
  };
}

function clearStagingSlots(
  state: WorktreeIntentStagingStore,
  slots: Iterable<string>,
): Pick<
  WorktreeIntentStagingStore,
  | "suspendedWorkspacePathsByKey"
  | "revisionByKey"
  | "consumedForDispatchByKey"
  | "sweptRefsByKey"
> {
  const suspendedWorkspacePathsByKey = {
    ...state.suspendedWorkspacePathsByKey,
  };
  const revisionByKey = { ...state.revisionByKey };
  const consumedForDispatchByKey = { ...state.consumedForDispatchByKey };
  const sweptRefsByKey = { ...state.sweptRefsByKey };
  for (const slot of slots) {
    delete suspendedWorkspacePathsByKey[slot];
    delete consumedForDispatchByKey[slot];
    delete sweptRefsByKey[slot];
    revisionByKey[slot] = (revisionByKey[slot] ?? 0) + 1;
  }
  return {
    suspendedWorkspacePathsByKey,
    revisionByKey,
    consumedForDispatchByKey,
    sweptRefsByKey,
  };
}

function filterSuspendedPaths(
  pathsByKey: WorktreeIntentStagingStore["suspendedWorkspacePathsByKey"],
  slot: string,
  keep: (path: string) => boolean,
): WorktreeIntentStagingStore["suspendedWorkspacePathsByKey"] {
  const paths = pathsByKey[slot];
  if (paths === undefined) return pathsByKey;
  const remaining = paths.filter(keep);
  if (remaining.length === 0) return withoutKey(pathsByKey, slot);
  return remaining.length === paths.length
    ? pathsByKey
    : { ...pathsByKey, [slot]: remaining };
}

type RestoredSlotMetadata = Partial<
  Pick<
    WorktreeIntentStagingStore,
    | "consumedForDispatchByKey"
    | "suspendedWorkspacePathsByKey"
    | "sweptRefsByKey"
  >
>;

/**
 * Main refused a hand-back this window had already shown: the slot moved on
 * in another window first. The record main serves puts the slot right; this
 * undoes what the hand-back claimed besides the pick. The revision moves on
 * even if a sibling picked identical contents, so the claim stays expired.
 */
function settleRefusedHandBack(
  slot: string,
  operation: Extract<StagingOperation, { kind: "staging-guarded-set" }>,
  handBack: StagingHandBack,
): void {
  useWorktreeIntentStagingStore.setState((state) => {
    const revisionByKey =
      state.revisionByKey[slot] === handBack.revision
        ? { ...state.revisionByKey, [slot]: handBack.revision + 1 }
        : state.revisionByKey;
    const marks = { ...state.consumedForDispatchByKey };
    const swept = { ...state.sweptRefsByKey };
    const suspended = { ...state.suspendedWorkspacePathsByKey };
    const mark = marks[slot];
    const displaced = handBack.rollback;
    if (
      mark !== undefined &&
      mark.consumeId !== state.consumeIdBySlot[slot] &&
      (mark.consumeId === operation.consumeId ||
        mark.consumeId === operation.expectedConsumeId ||
        mark === displaced?.mark)
    ) {
      delete marks[slot];
      delete swept[slot];
    }
    const paths = displaced?.suspendedWorkspacePaths;
    if (paths !== undefined && paths === suspended[slot])
      delete suspended[slot];
    return {
      revisionByKey,
      consumedForDispatchByKey: marks,
      sweptRefsByKey: swept,
      suspendedWorkspacePathsByKey: suspended,
    };
  });
}

interface StagingHandBack {
  readonly revision: number;
  readonly rollback: DisplacedDispatchState | undefined;
}

function returnedDispatchMetadata(
  state: WorktreeIntentStagingStore,
  slot: string,
  clientActionId: string,
): RestoredSlotMetadata {
  if (state.consumedForDispatchByKey[slot]?.clientActionId !== clientActionId)
    return {};
  return {
    consumedForDispatchByKey: withoutDispatchMark(
      state.consumedForDispatchByKey,
      slot,
    ),
    sweptRefsByKey: withoutDispatchMark(state.sweptRefsByKey, slot),
  };
}

/**
 * Put a pick back into a slot only while the slot still shows what the
 * hand-back expects. Answers whether this window staged it; main can still
 * refuse it against a sibling's newer write, which this window then hears.
 */
function restoreGuardedStagingSlot(
  slot: string,
  intent: WorktreeIntent | null,
  rollback: DisplacedDispatchState | undefined,
  restoreMetadata: (state: WorktreeIntentStagingStore) => RestoredSlotMetadata,
): boolean {
  const initial = useWorktreeIntentStagingStore.getState();
  const handBack: StagingHandBack = {
    revision: (initial.revisionByKey[slot] ?? 0) + 1,
    rollback,
  };
  const retainConsumeId =
    intent === null ? (rollback?.mark?.consumeId ?? null) : null;
  const operation = guardedStagingSet(initial, slot, intent, retainConsumeId);
  return stageOperation(
    operation,
    (state) => ({
      ...restoreMetadata(state),
      revisionByKey: { ...state.revisionByKey, [slot]: handBack.revision },
    }),
    (result) => {
      if (result.outcome === "refused")
        settleRefusedHandBack(slot, operation, handBack);
    },
  );
}

/**
 * Take in the account record main serves. Its slots replace the copy's
 * persistable ones, and a slot it changed moves to a new revision, so a
 * dispatch holding the old one can no longer hand back over it. The
 * transient slots and the dispatch metadata stay, unless the record belongs
 * to another bucket than the one they were written under.
 */
function mergeServedStaging(
  persisted: unknown,
  current: WorktreeIntentStagingStore,
): WorktreeIntentStagingStore {
  const served = stagingContentsOfRecordState(persisted);
  const base =
    windowSlotsOwner === boundStagingName() || stagingPersistence === null
      ? current
      : { ...current, ...stagingPersistence.initialState() };
  const before = splitStaging(stagingContentsOf(base));
  const revisionByKey = { ...base.revisionByKey };
  for (const slot of new Set([
    ...Object.keys(before.persisted.intentByKey),
    ...Object.keys(served.intentByKey),
    ...Object.keys(before.persisted.consumeIdBySlot),
    ...Object.keys(served.consumeIdBySlot),
  ])) {
    if (
      !jsonValuesEqual(
        before.persisted.intentByKey[slot],
        served.intentByKey[slot],
      ) ||
      before.persisted.consumeIdBySlot[slot] !== served.consumeIdBySlot[slot]
    )
      revisionByKey[slot] = (revisionByKey[slot] ?? 0) + 1;
  }
  return {
    ...base,
    ...joinStaging({ persisted: served, transient: before.transient }),
    openingActionBySlot: served.openingActionBySlot ?? {},
    revisionByKey,
  };
}

export const useWorktreeIntentStagingStore =
  create<WorktreeIntentStagingStore>()(
    persistRouted<WorktreeIntentStagingStore, [], [], StagingContents>(
      (set, get, api) => {
        stagingPersistence = {
          boundName: () => api.persist.getOptions().name,
          initialState: () => api.getInitialState(),
        };
        api.subscribe(() => {
          windowSlotsOwner = api.persist.getOptions().name;
        });
        return {
          intentByKey: {},
          consumeIdBySlot: {},
          openingActionBySlot: {},
          suspendedWorkspacePathsByKey: {},
          revisionByKey: {},
          consumedForDispatchByKey: {},
          sweptRefsByKey: {},
          sessionSweptRefsByHost: {},
          stageEntry: (key, entry) => {
            if (refusesQueueEditWrite(key)) return;
            const slot = worktreeStagingKeyString(key);
            stageOperation(
              {
                kind: "staging-merge",
                slot,
                entries: [entry],
                onlyMissing: false,
              },
              (state) => ({
                ...stagingEditMetadata(state, slot),
                sessionSweptRefsByHost: withStagedPathsCleared(
                  state.sessionSweptRefsByHost,
                  key.hostId,
                  [entry],
                ),
              }),
              null,
            );
          },
          stageIntent: (key, intent) => stageIntent(key, intent, false),
          seedIntent: (key, intent) => stageIntent(key, intent, true),
          releaseIntentForDispatch: (key, expectedRevision) => {
            const slot = worktreeStagingKeyString(key);
            const state = get();
            if ((state.revisionByKey[slot] ?? 0) !== expectedRevision) return;
            stageOperation(
              guardedStagingSet(state, slot, null, null),
              (current) => ({
                revisionByKey: incrementStagingRevision(
                  current.revisionByKey,
                  slot,
                ),
              }),
              null,
            );
          },
          restoreIntentForDispatch: (key, intent, clientActionId) => {
            if (
              refusesQueueEditWrite(key) ||
              !stagedWorktreeIntentAwaitsDispatchOutcome(key)
            )
              return false;
            const slot = worktreeStagingKeyString(key);
            return restoreGuardedStagingSlot(slot, intent, undefined, (state) =>
              returnedDispatchMetadata(state, slot, clientActionId),
            );
          },
          adoptReturnedWorktreeIntent: (key, intent, clientActionId) => {
            if (refusesQueueEditWrite(key)) return;
            const slot = worktreeStagingKeyString(key);
            stageOperation(
              {
                kind: "staging-merge",
                slot,
                entries: intent.entries,
                onlyMissing: false,
              },
              (state) => ({
                ...returnedDispatchMetadata(state, slot, clientActionId),
                revisionByKey: incrementStagingRevision(
                  state.revisionByKey,
                  slot,
                ),
              }),
              null,
            );
          },
          setIntent: (key, intent) => {
            if (refusesQueueEditWrite(key)) return;
            const slot = worktreeStagingKeyString(key);
            stageOperation(
              { kind: "staging-set", slot, intent },
              (state, contents) =>
                contents.intentByKey[slot] === undefined
                  ? {
                      suspendedWorkspacePathsByKey: withoutKey(
                        state.suspendedWorkspacePathsByKey,
                        slot,
                      ),
                      revisionByKey: incrementStagingRevision(
                        state.revisionByKey,
                        slot,
                      ),
                    }
                  : stagingEditMetadata(state, slot),
              null,
            );
          },
          restampPrimary: (key, primaryPath) => {
            if (refusesQueueEditWrite(key)) return;
            const slot = worktreeStagingKeyString(key);
            stageOperation(
              { kind: "staging-restamp-primary", slot, primaryPath },
              (state) => ({
                revisionByKey: incrementStagingRevision(
                  state.revisionByKey,
                  slot,
                ),
              }),
              null,
            );
          },
          unstageEntry: (key, workspacePath) => {
            const slot = worktreeStagingKeyString(key);
            stageOperation(
              { kind: "staging-remove-entry", slot, workspacePath },
              (state, contents) => ({
                ...stagingEditMetadata(state, slot),
                suspendedWorkspacePathsByKey: filterSuspendedPaths(
                  state.suspendedWorkspacePathsByKey,
                  slot,
                  (path) =>
                    contents.intentByKey[slot] !== undefined &&
                    path !== workspacePath,
                ),
              }),
              null,
            );
          },
          migrateKeyForAllHosts: (fromKey, toKey) => {
            const from = hostAgnosticStagingId(
              worktreeStagingKeyString(fromKey),
            );
            const to = worktreeStagingKeyString(toKey);
            if (from === hostAgnosticStagingId(to)) return;
            if (isPersistableStagingKey(from) !== isPersistableStagingKey(to)) {
              moveAcrossPersistence(from, to);
              return;
            }
            stageOperation(
              { kind: "staging-move-hosts", from, to },
              (state, contents) =>
                movedSlotMetadata(
                  state,
                  Object.keys(state.intentByKey)
                    .filter(
                      (fromId) =>
                        hostAgnosticStagingId(fromId) === from &&
                        contents.intentByKey[fromId] === undefined,
                    )
                    .map((fromId) => [fromId, withStagingHostOf(to, fromId)]),
                ),
              null,
            );
          },
          stageScripts: (key, workspacePath, scripts) => {
            if (refusesQueueEditWrite(key)) return;
            const slot = worktreeStagingKeyString(key);
            stageOperation(
              { kind: "staging-scripts", slot, workspacePath, scripts },
              (state) => stagingEditMetadata(state, slot),
              null,
            );
          },
          stageBranchName: (key, workspacePath, name) => {
            if (refusesQueueEditWrite(key)) return;
            const slot = worktreeStagingKeyString(key);
            stageOperation(
              {
                kind: "staging-branch",
                slot,
                workspacePath,
                name,
                retryIdentity: createWorktreeRetryIdentity(),
              },
              (state) => stagingEditMetadata(state, slot),
              null,
            );
          },
          setSuspendedWorkspacePaths: (key, workspacePaths) =>
            setWindowStaging((state) => {
              const id = worktreeStagingKeyString(key);
              const nextPaths = [...new Set(workspacePaths)].sort();
              const current = state.suspendedWorkspacePathsByKey[id] ?? [];
              if (
                current.length === nextPaths.length &&
                current.every((path, index) => path === nextPaths[index])
              ) {
                return state;
              }
              const suspendedWorkspacePathsByKey = {
                ...state.suspendedWorkspacePathsByKey,
              };
              if (nextPaths.length === 0) {
                delete suspendedWorkspacePathsByKey[id];
              } else {
                suspendedWorkspacePathsByKey[id] = nextPaths;
              }
              return { suspendedWorkspacePathsByKey };
            }),
          clear: (key) => {
            const slot = worktreeStagingKeyString(key);
            const changed = stageOperation(
              { kind: "staging-set", slot, intent: null },
              (state) => clearStagingSlots(state, [slot]),
              null,
            );
            // The revision moves even for an empty slot: the clear records the consume.
            if (!changed)
              setWindowStaging((state) => clearStagingSlots(state, [slot]));
          },
          releaseRepointedLandingDraft: (key, onCleared) => {
            const slot = worktreeStagingKeyString(key);
            const expected = get().intentByKey[slot];
            if (expected === undefined) return;
            stageOperation(
              {
                kind: "staging-release-observed",
                slot,
                expected,
                expectedConsumeId: null,
              },
              (current) => clearStagingSlots(current, [slot]),
              (result) => {
                if (result.outcome === "applied") onCleared();
              },
            );
          },
          consumeForDispatch: (key, clientActionId) => {
            const slot = worktreeStagingKeyString(key);
            const consumeId = uuidv4();
            const metadata = (
              state: WorktreeIntentStagingStore,
            ): Partial<WorktreeIntentStagingStore> => ({
              suspendedWorkspacePathsByKey: withoutKey(
                state.suspendedWorkspacePathsByKey,
                slot,
              ),
              revisionByKey: incrementStagingRevision(
                state.revisionByKey,
                slot,
              ),
              consumedForDispatchByKey: {
                ...state.consumedForDispatchByKey,
                [slot]: { clientActionId, consumeId },
              },
            });
            // An intent-free send is still this slot's state: it records its mark.
            if (
              !stageOperation(
                guardedStagingSet(get(), slot, null, consumeId),
                metadata,
                null,
              )
            )
              setWindowStaging(metadata);
          },
          rollBackDispatch: (key, restore) => {
            if (refusesQueueEditWrite(key)) return;
            const slot = worktreeStagingKeyString(key);
            restoreGuardedStagingSlot(
              slot,
              restore.intent,
              restore.displaced,
              (state) => ({
                consumedForDispatchByKey:
                  restore.displaced.mark === undefined
                    ? withoutKey(state.consumedForDispatchByKey, slot)
                    : {
                        ...state.consumedForDispatchByKey,
                        [slot]: restore.displaced.mark,
                      },
                suspendedWorkspacePathsByKey:
                  restore.displaced.suspendedWorkspacePaths === undefined
                    ? withoutKey(state.suspendedWorkspacePathsByKey, slot)
                    : {
                        ...state.suspendedWorkspacePathsByKey,
                        [slot]: restore.displaced.suspendedWorkspacePaths,
                      },
              }),
            );
          },
          clearForAllHosts: (key) => {
            const currentId = worktreeStagingKeyString(key);
            const identity = hostAgnosticStagingId(currentId);
            const ids = (state: WorktreeIntentStagingStore): Set<string> => {
              const found = new Set(
                [
                  ...Object.keys(state.intentByKey),
                  ...Object.keys(state.suspendedWorkspacePathsByKey),
                  ...Object.keys(state.consumedForDispatchByKey),
                ].filter((id) => hostAgnosticStagingId(id) === identity),
              );
              // The caller's own slot always clears, even holding nothing, so the
              // revision bump still records the consume (matching `clear`).
              found.add(currentId);
              return found;
            };
            if (
              !stageOperation(
                { kind: "staging-clear-hosts", identity },
                (state) => clearStagingSlots(state, ids(state)),
                null,
              )
            )
              setWindowStaging((state) => clearStagingSlots(state, ids(state)));
          },
          purgeRemovedWorktreeIntents: (hostId, removed) => {
            stageOperation(
              {
                kind: "staging-purge",
                hostId,
                paths: [...removed.worktreePaths],
                branches: removed.branches,
              },
              (state, contents) => {
                let suspendedWorkspacePathsByKey =
                  state.suspendedWorkspacePathsByKey;
                let revisionByKey = state.revisionByKey;
                for (const [id, prior] of Object.entries(state.intentByKey)) {
                  const intent = contents.intentByKey[id];
                  if (prior === intent) continue;
                  const surviving = new Set(
                    intent?.entries.map((entry) => entry.workspacePath),
                  );
                  suspendedWorkspacePathsByKey = filterSuspendedPaths(
                    suspendedWorkspacePathsByKey,
                    id,
                    (path) => surviving.has(path),
                  );
                  revisionByKey = incrementStagingRevision(revisionByKey, id);
                }
                return { suspendedWorkspacePathsByKey, revisionByKey };
              },
              null,
            );
            setWindowStaging((state) => {
              // Slots CONSUMED by an in-flight dispatch hold no intent to filter:
              // the dispatch took it. Record WHAT was removed against each such
              // slot, so the hand-back tests its own intent against it.
              const sweptRefsByKey = accumulateSweptRefs(
                state.sweptRefsByKey,
                state.consumedForDispatchByKey,
                stagingKeyHostSegment(hostId),
                removed,
              );
              // And the same removals against the HOST - see `sessionSweptRefsByHost`.
              const priorForHost = state.sessionSweptRefsByHost[hostId];
              const mergedForHost: RemovedWorktreeRefs =
                mergeRemovedWorktreeRefs(priorForHost ?? null, removed) ??
                removed;
              return sweptRefsByKey !== state.sweptRefsByKey ||
                mergedForHost !== priorForHost
                ? {
                    sweptRefsByKey,
                    sessionSweptRefsByHost: {
                      ...state.sessionSweptRefsByHost,
                      [hostId]: mergedForHost,
                    },
                  }
                : state;
            });
          },
          resetForTests: () => {
            liveQueueEditSlots.clear();
            set({
              intentByKey: {},
              consumeIdBySlot: {},
              openingActionBySlot: {},
              suspendedWorkspacePathsByKey: {},
              revisionByKey: {},
              consumedForDispatchByKey: {},
              sweptRefsByKey: {},
              sessionSweptRefsByHost: {},
            });
          },
        };
      },
      {
        ...basePersistOptions(worktreeIntentStagingKey(null)),
        version: WORKTREE_INTENT_STAGING_VERSION,
        storage: createJSONStorage(() => accountPreferenceStorage),
        partialize: persistedStaging,
        merge: mergeServedStaging,
        // v1 -> v2 added the host segment to every serialized key. A v1 key
        // cannot be attributed to a host, and keeping one would leave a slot
        // no live key can address while the purge read its draft/epic id as a
        // host. Dropped instead: these are pending, not-yet-sent picks, and
        // the picker re-seeds a default immediately.
        migrate: () => EMPTY_STAGING_CONTENTS,
      },
    ),
  );

/** Scope deferred staging edits to the admission and the physical bucket. */
export function applyWorktreeStagingWrite(
  lifetime: AccountWriteLifetime,
  write: (staging: WorktreeIntentStagingStore) => void,
): boolean {
  if (
    useWorktreeIntentStagingStore.persist.getOptions().name !==
    worktreeIntentStagingKey(lifetime.accountId)
  ) {
    return false;
  }
  return applyAccountWrite(lifetime, () => {
    write(useWorktreeIntentStagingStore.getState());
  });
}

/** A choice left from a previous stay must not override the move on first send. */
export function captureMovedChatStaging(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly targetHostId: string;
}): (() => void) | null {
  const key: WorktreeStagingKey = {
    surface: "owner",
    hostId: input.targetHostId,
    epicId: input.epicId,
    ownerKind: "chat",
    ownerId: input.chatId,
  };
  const slot = worktreeStagingKeyString(key);
  const observed = useWorktreeIntentStagingStore.getState();
  if (observed.intentByKey[slot] === undefined) return null;
  const release = guardedStagingSet(observed, slot, null, null);
  const revision = stagedWorktreeIntentRevision(key);
  const lifetime = captureAccountWriteLifetime();
  return () => {
    applyWorktreeStagingWrite(lifetime, () => {
      if (stagedWorktreeIntentRevision(key) !== revision) return;
      // Another window may have changed or consumed the pick during the move.
      stageOperation(
        release,
        (state) => clearStagingSlots(state, [slot]),
        null,
      );
    });
  };
}

/**
 * Browser staging is synchronous. Read the account bucket again so a reply in
 * a stale window cannot release a pick another window restaged. The action ID
 * follows the selection through reload, unlike this window's revision counter.
 */
export function updateOpeningPick(
  lifetime: AccountWriteLifetime,
  key: WorktreeStagingKey,
  intent: WorktreeIntent,
  operation:
    | {
        readonly kind: "bind";
        readonly revision: number;
        readonly actionId: string;
      }
    | { readonly kind: "release"; readonly actionId: string },
): boolean {
  const { actionId } = operation;
  const slot = worktreeStagingKeyString(key);
  const store = useWorktreeIntentStagingStore;
  let completed = false;
  try {
    applyWorktreeStagingWrite(lifetime, (before) => {
      if (!jsonValuesEqual(before.intentByKey[slot], intent)) return;
      if (
        operation.kind === "bind" &&
        stagedWorktreeIntentRevision(key) !== operation.revision
      )
        return;
      if (
        operation.kind === "release" &&
        before.openingActionBySlot[slot] !== actionId
      )
        return;
      const current = stagingForEdit();
      if (!jsonValuesEqual(current.intentByKey[slot], intent)) return;
      const revision = current.revisionByKey[slot] ?? 0;
      if (operation.kind === "bind") {
        if (revision !== operation.revision) return;
        store.setState({
          ...current,
          openingActionBySlot: {
            ...current.openingActionBySlot,
            [slot]: actionId,
          },
        });
      } else {
        if (current.openingActionBySlot[slot] !== actionId) return;
        current.releaseIntentForDispatch(key, revision);
      }
      const saved = stagingForEdit();
      completed =
        operation.kind === "bind"
          ? saved.openingActionBySlot[slot] === actionId
          : saved.intentByKey[slot] === undefined;
    });
  } catch {
    // An unreadable or full bucket must leave the landing draft in place.
    return false;
  }
  return completed;
}

/** Non-hook read of the staged intent for a surface (for getState callers). */
export function readStagedWorktreeIntent(
  key: WorktreeStagingKey,
): WorktreeIntent | null {
  return (
    useWorktreeIntentStagingStore.getState().intentByKey[
      worktreeStagingKeyString(key)
    ] ?? null
  );
}

/**
 * Whether the slot holds a pick that is NOT the one being asked about.
 *
 * The question a dispatch whose intent came from SOMEWHERE ELSE has to ask
 * before consuming. `consumeForDispatch` takes the whole slot unconditionally,
 * which is right for a send whose intent IS the slot's pick (every
 * `sendMessage`), and wrong for one carrying an intent of its own: it would
 * swallow a choice the user made while that dispatch was waiting, and then -
 * because the consume writes the mark that authorizes a hand-back - let the
 * older intent be restored over it on a rejection.
 *
 * An EMPTY slot does not differ. There is no competing choice to lose, so the
 * caller may claim it and own its hand-back; that is the ordinary case for a
 * freshly created chat, whose owner slot is written only by a user pick
 * (`host-workspace-selector.tsx`'s `emit`) and is otherwise untouched.
 *
 * "Differs" is STRUCTURAL and whole-intent, with no partial match. A
 * `WorktreeIntent` is one decision per workspace folder taken together, and the
 * slot can only be consumed whole, so a pick overlapping this one on some
 * folders and not others is a different choice for at least one folder and
 * there is no way to take only the agreeing half. The comparison is a plain
 * deep equality rather than a hand-rolled walk of the union so that a new
 * variant or field in `worktreeFolderIntentSchema` cannot silently start
 * comparing equal - the failure mode of a hand-rolled one is to MISS a
 * difference, which is the direction that loses the user's pick.
 */
export function stagedWorktreeIntentDiffersFrom(
  key: WorktreeStagingKey,
  intent: WorktreeIntent,
): boolean {
  const staged = readStagedWorktreeIntent(key);
  if (staged === null) return false;
  return !jsonValuesEqual(staged, intent);
}

/**
 * Whether ANY host's copy of this slot holds a staged intent - the read that
 * matches `clearForAllHosts`'s reach.
 *
 * A caller that clears every bucket must ask about every bucket: the same slot
 * can hold an intent staged while the surface was pinned to another host, and
 * a check scoped to the currently resolved bucket would report "nothing
 * staged" while the clear deletes it. Pair the two by breadth - a single-bucket
 * `clear` goes with {@link readStagedWorktreeIntent}, and this goes with
 * `clearForAllHosts`.
 */
export function anyHostHasStagedWorktreeIntent(
  key: WorktreeStagingKey,
): boolean {
  const identity = hostAgnosticStagingId(worktreeStagingKeyString(key));
  const intentByKey = useWorktreeIntentStagingStore.getState().intentByKey;
  return Object.keys(intentByKey).some(
    (id) =>
      hostAgnosticStagingId(id) === identity && intentByKey[id] !== undefined,
  );
}

/**
 * Current in-memory edit sequence for a staging slot. Used to make rejected
 * action restoration conditional on no newer selection (including a clear).
 */
export function stagedWorktreeIntentRevision(key: WorktreeStagingKey): number {
  return (
    useWorktreeIntentStagingStore.getState().revisionByKey[
      worktreeStagingKeyString(key)
    ] ?? 0
  );
}

/** True when an entry depends on unresolved host metadata. */
export function stagedWorktreeIntentIsSuspended(
  key: WorktreeStagingKey,
): boolean {
  const state = useWorktreeIntentStagingStore.getState();
  const id = worktreeStagingKeyString(key);
  const intent = state.intentByKey[id];
  const suspendedPaths = state.suspendedWorkspacePathsByKey[id];
  if (intent === undefined || suspendedPaths === undefined) {
    return false;
  }
  const suspended = new Set(suspendedPaths);
  return intent.entries.some(
    (entry) => entry.kind !== "local" && suspended.has(entry.workspacePath),
  );
}
