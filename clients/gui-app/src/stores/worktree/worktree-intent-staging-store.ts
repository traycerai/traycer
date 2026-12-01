import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  type WorktreeBindingOwnerKind,
  type WorktreeEntryScripts,
  type WorktreeFolderIntent,
  type WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import {
  mergeWorktreeIntentEntry,
  removeWorktreeIntentEntry,
  setWorktreeIntentEntryBranchName,
  setWorktreeIntentEntryScripts,
} from "@/components/home/host-workspace-selector/worktree-intent-merge";
import {
  applyAccountWrite,
  desktopWriteAdmission,
  readDesktopWriteAdmission,
  type AccountWriteLifetime,
  type PreferenceAdmission,
} from "@/lib/persist/preference-storage";
import { basePersistOptions, worktreeIntentStagingKey } from "@/lib/persist";
import {
  rendererAccountRetirementKey,
  worktreeIntentStagingKeyPrefix,
} from "@/lib/persist/keys";
import { appLogger, describeLogError } from "@/lib/logger";
import { retargetPersistedStore } from "@/lib/persist/zustand-persist-lifecycle";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { stagingCutoff } from "@/lib/worktree/worktree-staging-lifetime";
import { createWorktreeRetryIdentity } from "@/lib/worktree/worktree-retry-identity";
import {
  worktreeFolderIntentReferencesRemoved,
  type RemovedBranchRepo,
  type RemovedWorktreeRefs,
} from "@/lib/worktree/removed-worktree-refs";

/**
 * The *current, not-yet-created* worktree intent for a surface - the pending
 * layer that sits above the host binding (`stagedEntry ?? binding`), so a
 * mid-setup "create worktree" shows before it is materialized at send.
 *
 * Persisted to localStorage (bucketed by the signed-in user's account ID) so a
 * pending pick survives a mid-setup reload before send - otherwise the row would
 * revert to the binding's mode. Cleared on send (the binding then owns it). The
 * transient launcher / fork scratch slots are NOT persisted: they back one-shot
 * dialogs that are closed on reload, so a restored stale pick there would be
 * confusing - they re-seed fresh on reopen. Client-local only; intent carries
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
 * MOST `owner` slots' `ownerId` implies one host for life, so their host
 * segment is redundant for isolation - it is carried anyway so the purge can
 * scope by host without asking each slot's owner which host it belongs to.
 *
 * The fork-chat scratch slot is the exception, and the reason this is worded as
 * "most" rather than "every": the fork dialog lets the user retarget another
 * machine while it is open, so that slot's host is a live choice rather than a
 * property of its owner, and the segment is its ONLY isolation. Treat a new
 * scratch slot as this case unless its owner id is minted per host.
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

// Backstop cap for abandoned (never-sent) staged picks. Clear-on-send handles
// the common case; this bounds pathological growth (FIFO by insertion order).
export const WORKTREE_INTENT_STAGING_CAP = 100;

const PENDING_TERMINAL_AGENT_OWNER_ID = "__pending_terminal_agent__";
const PENDING_FORK_CHAT_OWNER_ID = "__pending_fork_chat__";
// Per-parent child-launcher owner-id prefix. Each chat / terminal-agent row's
// "+" submenu stages under `<prefix><parentId>` so concurrent rows never share
// the single `__pending_terminal_agent__` slot (nor the panel-header root
// create). The serialized owner segment carries the prefix, so the
// scratch-slot persistence guard matches on it the same way it matches the two
// fixed scratch ids above.
const PENDING_CHILD_TERMINAL_AGENT_OWNER_PREFIX =
  "__pending_child_terminal_agent__:";
const PENDING_FORK_TERMINAL_AGENT_OWNER_ID = "__pending_fork_terminal_agent__";
// Per-row slot for the folders picked while one queued message is edited:
// `<prefix><chatId>:<queueItemId>`. Matched by prefix in the persistence guard.
const QUEUE_EDIT_OWNER_PREFIX = "__queue_edit__:";

// The host segment sits right after the surface tag and is percent-encoded, so
// a `:` inside a host id can never split the key (the rule
// `lib/persist/keys.ts` applies to its own id segments). An EMPTY segment is
// the unresolved-host bucket - `encodeURIComponent` of a non-empty id is
// non-empty, so the two can never be confused.
function stagingKeyHostSegment(hostId: string | null): string {
  return hostId === null ? "" : encodeURIComponent(hostId);
}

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

// One slot's identity with the host stripped, so every host's copy of the same
// landing draft / modal / owner slot compares equal. Blanking the segment
// rather than dropping it keeps the segment COUNT stable, so this can never
// conflate two different surfaces' keys.
function hostAgnosticStagingId(serializedKey: string): string {
  const parts = serializedKey.split(":");
  if (parts.length < 2) return serializedKey;
  parts[1] = "";
  return parts.join(":");
}

// `template`'s identity carrying `serializedKey`'s OWN host segment.
function withStagingHostOf(template: string, serializedKey: string): string {
  const parts = template.split(":");
  if (parts.length < 2) return template;
  parts[1] = serializedKey.split(":")[1] ?? "";
  return parts.join(":");
}

// Compared in ENCODED form so no serialized key is ever decoded - a
// hand-edited payload could carry a malformed escape, and `decodeURIComponent`
// throws on one.
function serializedStagingKeyHostSegment(serializedKey: string): string {
  return serializedKey.split(":")[1] ?? "";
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
 * Scratch slot for the pre-create terminal-agent launcher dropdown. The
 * launcher has no owner id yet (the agent does not exist until launch), so the
 * key is scoped by the epic it launches into - opening the launcher in epic A
 * then epic B must not bleed A's seeded picks into B. Only one launcher is open
 * at a time per epic, so the epic id alone disambiguates.
 */
export function pendingTerminalAgentStagingKey(
  hostId: string | null,
  epicId: string,
): WorktreeStagingKey {
  return {
    surface: "owner",
    hostId,
    epicId,
    ownerKind: "terminal-agent",
    ownerId: PENDING_TERMINAL_AGENT_OWNER_ID,
  };
}

/**
 * Scratch slot for a chat / terminal-agent ROW's "+" terminal-agent submenu,
 * scoped to the spawning PARENT (`parentId`) on top of the epic. A per-parent
 * key (distinct owner id from the shared `__pending_terminal_agent__` launcher
 * and the fork slot) keeps two rows' open submenus from clobbering each other's
 * staged folder picks, and is seeded from the parent's `workspaceFolders` so the
 * picker defaults to the parent's workspace. Transient like the launcher slot:
 * never persisted (see `isPersistableStagingKey`).
 */
export function pendingChildTerminalAgentStagingKey(
  hostId: string | null,
  epicId: string,
  parentId: string,
): WorktreeStagingKey {
  return {
    surface: "owner",
    hostId,
    epicId,
    ownerKind: "terminal-agent",
    ownerId: `${PENDING_CHILD_TERMINAL_AGENT_OWNER_PREFIX}${parentId}`,
  };
}

/**
 * Scratch slot for the fork-chat dialog, which configures a worktree for a chat
 * that does not exist yet (its id is minted on submit). Scoped by the epic the
 * fork lands in for the same cross-epic isolation reason as the launcher above.
 *
 * This is the one `owner` slot whose host segment is NOT redundant. The type's
 * own doc notes that an `ownerId` usually implies one host for life — true of
 * every other owner slot, and false here: the fork dialog lets the user retarget
 * another machine while it is open, so this slot's host is a live choice rather
 * than a property of its owner. The host coordinate is what keeps folders staged
 * against one machine out of a submit against another.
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
 * it. Transient like the launcher slots: an edit does not survive a reload.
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

/**
 * End one edit session: its picks are dropped, and any pick that arrives for
 * it afterwards is refused. A pick can trail the edit - an autosave flushed
 * when the closing picker unmounts - and would otherwise stage folders for an
 * edit nobody is making any more.
 */
export function closeQueueEditStaging(key: WorktreeStagingKey): void {
  const id = worktreeStagingKeyString(key);
  liveQueueEditSlots.delete(id);
  useWorktreeIntentStagingStore.setState((state) => ({
    intentByKey: withoutKey(state.intentByKey, id),
    consumeIdBySlot: withoutKey(state.consumeIdBySlot ?? {}, id),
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

export function pendingForkTerminalAgentStagingKey(
  hostId: string | null,
  epicId: string,
): WorktreeStagingKey {
  return {
    surface: "owner",
    hostId,
    epicId,
    ownerKind: "terminal-agent",
    ownerId: PENDING_FORK_TERMINAL_AGENT_OWNER_ID,
  };
}

interface WorktreeIntentStagingStore {
  // Values are possibly-undefined: most keys have nothing staged, and indexing
  // a missing key must narrow to `undefined` at the call sites.
  readonly intentByKey: Readonly<Record<string, WorktreeIntent | undefined>>;
  /** The durable consume token is separate from this window’s dispatch mark. */
  readonly consumeIdBySlot?: StagingConsumeIds;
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
  /** Clear an observed pick during an automatic host change. */
  readonly clearObserved: (key: WorktreeStagingKey) => boolean;
  /**
   * `clear` for every host's copy of one slot identity - what CONSUMING a slot
   * means on a surface whose host can change under it (the landing composer,
   * the new-conversation modal). A send/create consumes the whole session, not
   * just the host that happened to be selected at submit: leaving the other
   * hosts' copies alive lets a reopened surface apply a stale pick from an
   * already-consumed session over its fresh seed. Surfaces pinned to one host
   * for life, and scratch slots that already clear per key on a host switch
   * (the terminal-agent launcher), use plain `clear`.
   */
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
    (!usesDesktopStagingQueue(id) ||
      state.consumeIdBySlot?.[id] === mark.consumeId) &&
    !stagingReconciliationPending(id)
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

const heldStagingAccounts = new Set<string>();
interface StagingReceiptFence {
  readonly mounted: ReadonlyMap<string, string>;
  /** Undefined while main cannot safely decide the receipt. */
  readonly current: (hash: string) => Promise<string | null | undefined>;
}
let stagingReceipts: StagingReceiptFence | null | undefined;
let reloadingStaging = false;
type StagingIntents = WorktreeIntentStagingStore["intentByKey"];
type StagingConsumeIds = Readonly<Record<string, string | undefined>>;

interface StagingHandBack {
  readonly revision: number;
  readonly rollback: DisplacedDispatchState | undefined;
  withdrawn: boolean;
}

interface GuardedStagingSet {
  readonly kind: "guarded-set";
  readonly slot: string;
  readonly expected: WorktreeIntent | null;
  readonly expectedConsumeId: string | null;
  readonly intent: WorktreeIntent | null;
  readonly consumeId: string | null;
  readonly handBack?: StagingHandBack;
}

interface StagingContents {
  readonly intentByKey: StagingIntents;
  readonly consumeIdBySlot?: StagingConsumeIds;
}

type StagingOperation =
  | {
      readonly kind: "merge";
      readonly slot: string;
      readonly entries: readonly WorktreeFolderIntent[];
      readonly onlyMissing: boolean;
    }
  | {
      readonly kind: "set";
      readonly slot: string;
      readonly intent: WorktreeIntent | null;
    }
  | GuardedStagingSet
  | {
      readonly kind: "remove-entry";
      readonly slot: string;
      readonly path: string;
    }
  | {
      readonly kind: "branch";
      readonly slot: string;
      readonly path: string;
      readonly name: string;
      readonly retryIdentity: string;
    }
  | {
      readonly kind: "scripts";
      readonly slot: string;
      readonly path: string;
      readonly scripts: WorktreeEntryScripts | null;
    }
  | { readonly kind: "clear-hosts"; readonly identity: string }
  | { readonly kind: "move-hosts"; readonly from: string; readonly to: string }
  | {
      readonly kind: "purge";
      readonly hostId: string;
      readonly removed: RemovedWorktreeRefs;
    };

function putStagingSlot(
  contents: StagingContents,
  slot: string,
  intent: WorktreeIntent | null,
  consumeId: string | null,
): StagingContents {
  const intentByKey = { ...contents.intentByKey };
  const consumeIdBySlot = { ...contents.consumeIdBySlot };
  if (intent !== null && intent.entries.length > 0) intentByKey[slot] = intent;
  else delete intentByKey[slot];
  delete consumeIdBySlot[slot];
  if (consumeId !== null) consumeIdBySlot[slot] = consumeId;
  return { intentByKey, consumeIdBySlot };
}

function mergeStagingEntries(
  existing: WorktreeIntent | null,
  entries: readonly WorktreeFolderIntent[],
  onlyMissing: boolean,
): WorktreeIntent | null {
  return entries.reduce<WorktreeIntent | null>((current, entry) => {
    if (
      onlyMissing &&
      current?.entries.some(
        (item) => item.workspacePath === entry.workspacePath,
      ) === true
    )
      return current;
    return mergeWorktreeIntentEntry(current, entry);
  }, existing);
}

function applyStagingSelection(
  contents: StagingContents,
  operation: Extract<
    StagingOperation,
    { kind: "clear-hosts" | "move-hosts" | "purge" }
  >,
  mode: "mounted" | "durable",
): StagingContents {
  const { intentByKey: intents, consumeIdBySlot = {} } = contents;
  if (operation.kind === "clear-hosts") {
    const outsideSelection = ([slot]: [string, unknown]): boolean =>
      hostAgnosticStagingId(slot) !== operation.identity;
    return {
      intentByKey: Object.fromEntries(
        Object.entries(intents).filter(outsideSelection),
      ),
      consumeIdBySlot: Object.fromEntries(
        Object.entries(consumeIdBySlot).filter(outsideSelection),
      ),
    };
  }
  const next = { ...intents };
  const nextConsumes = { ...consumeIdBySlot };
  for (const [slot, intent] of Object.entries(intents)) {
    if (intent === undefined) continue;
    if (operation.kind === "purge") {
      const host = serializedStagingKeyHostSegment(slot);
      if (host !== "" && host !== stagingKeyHostSegment(operation.hostId))
        continue;
      const entries = intent.entries.filter(
        (entry) =>
          !worktreeFolderIntentReferencesRemoved(entry, operation.removed),
      );
      if (entries.length === 0) delete next[slot];
      else if (entries.length !== intent.entries.length)
        next[slot] = { entries };
    } else if (hostAgnosticStagingId(slot) === operation.from) {
      const to = withStagingHostOf(operation.to, slot);
      if (
        intents[to] !== undefined ||
        (mode === "durable" && !isPersistableStagingKey(to))
      )
        continue;
      delete next[slot];
      next[to] = intent;
      delete nextConsumes[to];
    }
  }
  return { intentByKey: next, consumeIdBySlot: nextConsumes };
}

function applyStagingOperation(
  contents: StagingContents,
  operation: StagingOperation,
  mode: "mounted" | "durable",
): StagingContents {
  if (!("slot" in operation))
    return applyStagingSelection(contents, operation, mode);
  const { slot } = operation;
  const existing = contents.intentByKey[slot] ?? null;
  if (operation.kind === "guarded-set") {
    if (
      operation.handBack?.withdrawn === true ||
      (contents.consumeIdBySlot?.[slot] ?? null) !==
        operation.expectedConsumeId ||
      !jsonValuesEqual(existing, operation.expected)
    )
      return contents;
    return putStagingSlot(
      contents,
      slot,
      operation.intent,
      operation.consumeId,
    );
  }
  if (operation.kind === "set")
    return putStagingSlot(contents, slot, operation.intent, null);
  const next = editStagingIntent(existing, operation);
  return next === existing
    ? contents
    : putStagingSlot(contents, slot, next, null);
}

function editStagingIntent(
  existing: WorktreeIntent | null,
  operation: Extract<
    StagingOperation,
    { kind: "merge" | "remove-entry" | "branch" | "scripts" }
  >,
): WorktreeIntent | null {
  switch (operation.kind) {
    case "merge":
      return mergeStagingEntries(
        existing,
        operation.entries,
        operation.onlyMissing,
      );
    case "remove-entry":
      return existing === null
        ? null
        : removeWorktreeIntentEntry(existing, operation.path);
    case "branch":
      return setWorktreeIntentEntryBranchName(
        existing,
        operation.path,
        operation.name,
        operation.retryIdentity,
      );
    case "scripts":
      return setWorktreeIntentEntryScripts(
        existing,
        operation.path,
        operation.scripts,
      );
  }
}

function guardedStagingSet(
  state: WorktreeIntentStagingStore,
  slot: string,
  intent: WorktreeIntent | null,
  consumeId: string | null,
): GuardedStagingSet {
  const expected = state.intentByKey[slot] ?? null;
  return {
    kind: "guarded-set",
    slot,
    expected,
    expectedConsumeId:
      expected === null ? (state.consumeIdBySlot?.[slot] ?? null) : null,
    intent,
    consumeId,
  };
}

function stagingContentsOf(state: WorktreeIntentStagingStore): StagingContents {
  return {
    intentByKey: state.intentByKey,
    consumeIdBySlot: state.consumeIdBySlot,
  };
}

function stagingOperationSlots(
  before: StagingContents,
  after: StagingContents,
  operation: StagingOperation,
): Set<string> {
  const slots = new Set<string>();
  if ("slot" in operation) slots.add(operation.slot);
  for (const slot of [
    ...Object.keys(before.intentByKey),
    ...Object.keys(after.intentByKey),
    ...Object.keys(before.consumeIdBySlot ?? {}),
    ...Object.keys(after.consumeIdBySlot ?? {}),
  ]) {
    if (
      before.intentByKey[slot] !== after.intentByKey[slot] ||
      before.consumeIdBySlot?.[slot] !== after.consumeIdBySlot?.[slot]
    )
      slots.add(slot);
  }
  return slots;
}

interface QueuedStagingOperation {
  readonly operation: StagingOperation;
  readonly mountedSlots: ReadonlySet<string>;
}

function stageOperation(
  before: StagingContents,
  operation: StagingOperation,
): { readonly contents: StagingContents; readonly queued: boolean } {
  const contents = applyStagingOperation(before, operation, "mounted");
  const name = useWorktreeIntentStagingStore.persist.getOptions().name;
  const queued =
    name !== undefined &&
    (!("slot" in operation) || isPersistableStagingKey(operation.slot)) &&
    persistStagingWrite(name, "edit", undefined, {
      before,
      edit: {
        operation,
        mountedSlots: stagingOperationSlots(before, contents, operation),
      },
    });
  return { contents, queued };
}

interface PendingStagingWrite {
  readonly accountId: string | null;
  readonly admissionId: number;
  readonly clearRevision: number;
  receipt: string | null | undefined;
  cutoff: number | undefined;
  sealed: boolean;
  mountedBase: StagingContents | undefined;
  readonly operations: QueuedStagingOperation[];
  readonly reconciling: Set<string>;
  readonly write: ((receipt: string | null) => void) | undefined;
}

const pendingStagingWrites = new Map<string, PendingStagingWrite[]>();

function mountedStagingJobs(name: string): readonly PendingStagingWrite[] {
  const current = desktopWriteAdmission();
  if (current === null) return [];
  const hash = accountBucketHash(current.accountId ?? "anon");
  return (pendingStagingWrites.get(`edit:${name}`) ?? []).filter(
    (job) =>
      stagingAdmissionMatches(current, job) &&
      compatibleEvidence(job.cutoff, observedStagingCutoff(current, hash)) &&
      compatibleEvidence(job.receipt, current.retirementReceipt),
  );
}

function stagingReconciliationSlots(
  jobs: readonly PendingStagingWrite[],
): Set<string> {
  const slots = new Set<string>();
  for (const job of jobs) {
    for (const slot of job.reconciling) slots.add(slot);
    for (const { operation } of job.operations) {
      if (
        operation.kind === "guarded-set" &&
        operation.handBack !== undefined
      ) {
        slots.add(operation.slot);
      } else if (operation.kind === "move-hosts")
        includeMovedStagingSlots(slots, operation);
    }
  }
  return slots;
}

function includeMovedStagingSlots(
  slots: Set<string>,
  operation: Extract<StagingOperation, { kind: "move-hosts" }>,
): void {
  for (const from of slots) {
    if (hostAgnosticStagingId(from) === operation.from)
      slots.add(withStagingHostOf(operation.to, from));
  }
}

function stagingReconciliationPending(slot: string): boolean {
  const name = useWorktreeIntentStagingStore.persist.getOptions().name;
  return (
    name !== undefined &&
    stagingReconciliationSlots(mountedStagingJobs(name)).has(slot)
  );
}

export function trackStagingRetirements(
  receipts: StagingReceiptFence,
): () => void {
  stagingReceipts = receipts;
  return () => {
    if (stagingReceipts === receipts) {
      stagingReceipts = null;
      pendingStagingWrites.clear();
    }
  };
}

/** Receipt cleanup owns the shared bucket even if the auth end arrives later. */
export function discardStagingOnAuthEnd(
  name: string,
  discard: () => void,
): void {
  persistStagingWrite(
    name,
    "retirement",
    (receipt) => {
      if (receipt === null) discard();
    },
    undefined,
  );
}

export function holdStagingAccount(hash: string): void {
  heldStagingAccounts.add(hash);
}

export function releaseStagingAccounts(): void {
  heldStagingAccounts.clear();
}

function withoutStagingPersistence(update: () => void): void {
  const wasReloading = reloadingStaging;
  reloadingStaging = true;
  try {
    update();
  } finally {
    reloadingStaging = wasReloading;
  }
}

export function resetMountedStaging(): void {
  const store = useWorktreeIntentStagingStore;
  withoutStagingPersistence(() => store.setState(store.getInitialState()));
}

/** Refresh a mounted copy after another renderer may already have written fresh staging. */
export function reloadMountedStaging(reset: () => void): void {
  withoutStagingPersistence(() => {
    reset();
    void useWorktreeIntentStagingStore.persist.rehydrate();
    const name = useWorktreeIntentStagingStore.persist.getOptions().name;
    if (name === undefined) return;
    const jobs = mountedStagingJobs(name);
    if (jobs.length === 0) return;
    const store = useWorktreeIntentStagingStore;
    const { contents } = rebaseStagingJobs(
      stagingContentsOf(store.getState()),
      jobs,
      "mounted",
      undefined,
    );
    store.setState(contents);
  });
}

export function retargetWorktreeStaging(
  name: string,
  legacyName: string | null,
): void {
  const store = useWorktreeIntentStagingStore;
  if (stagingReceipts === undefined) {
    retargetPersistedStore({ store, name, legacyName });
    return;
  }
  // A mount reading an empty bucket must not enqueue a deletion of a pick
  // another window writes between this read and acquiring the origin lock.
  withoutStagingPersistence(() =>
    retargetPersistedStore({ store, name, legacyName: null }),
  );
  if (legacyName === null || window.localStorage.getItem(legacyName) === null)
    return;
  const intents = store.getState().intentByKey;
  persistStagingWrite(
    name,
    "migration",
    (receipt) => {
      if (
        receipt === null &&
        store.persist.getOptions().name === name &&
        store.getState().intentByKey === intents
      ) {
        withoutStagingPersistence(() =>
          retargetPersistedStore({ store, name, legacyName }),
        );
      }
    },
    undefined,
  );
}

interface StagingProjection extends StagingContents {
  readonly stagingGeneration?: number;
}

const stagingStorage = createJSONStorage<StagingProjection>(
  () => window.localStorage,
);

function sameStagingStamp(
  existing: PendingStagingWrite,
  next: PendingStagingWrite,
): boolean {
  return (
    existing.accountId === next.accountId &&
    existing.admissionId === next.admissionId &&
    existing.clearRevision === next.clearRevision &&
    compatibleEvidence(existing.receipt, next.receipt) &&
    compatibleEvidence(existing.cutoff, next.cutoff)
  );
}

function compatibleEvidence<T>(
  first: T | undefined,
  second: T | undefined,
): boolean {
  return first === undefined || second === undefined || first === second;
}

function stagingAdmissionMatches(
  current: PreferenceAdmission,
  job: PendingStagingWrite,
): boolean {
  return (
    current.accountId === job.accountId &&
    (current.writeAdmissionId ?? current.admissionId) === job.admissionId &&
    (current.clearRevision ?? 0) === job.clearRevision
  );
}

function stagingCleanupPending(hash: string, receipt: string | null): boolean {
  return receipt === null
    ? heldStagingAccounts.has(hash)
    : window.localStorage.getItem(rendererAccountRetirementKey(hash)) !==
        receipt;
}

interface StagingReplay {
  readonly contents: StagingContents;
  readonly slots: ReadonlySet<string>;
  readonly refused: readonly GuardedStagingSet[];
}

function capStagingContents(contents: StagingContents): StagingContents {
  return {
    intentByKey: persistableStagingEntries(contents.intentByKey),
    consumeIdBySlot: Object.fromEntries(
      Object.entries(contents.consumeIdBySlot ?? {}).slice(
        -WORKTREE_INTENT_STAGING_CAP,
      ),
    ),
  };
}

function replayStagingOperations(
  base: StagingContents,
  edits: readonly QueuedStagingOperation[],
  mode: "mounted" | "durable",
): StagingReplay {
  let contents = base;
  const slots = new Set<string>();
  const refused: GuardedStagingSet[] = [];
  for (const { operation, mountedSlots } of edits) {
    const next = applyStagingOperation(contents, operation, mode);
    if (operation.kind === "guarded-set" && next === contents)
      refused.push(operation);
    const result =
      mode === "durable" && next !== contents ? capStagingContents(next) : next;
    for (const slot of stagingOperationSlots(contents, result, operation))
      slots.add(slot);
    for (const slot of mountedSlots) slots.add(slot);
    contents = result;
  }
  return { contents, slots, refused };
}

function stagingBucketAtCutoff(name: string, cutoff: number): StagingContents {
  const stored = stagingStorage?.getItem(name);
  return stored instanceof Promise ||
    stored?.version !== 2 ||
    (stored.state.stagingGeneration ?? 0) < cutoff
    ? { intentByKey: {} }
    : stored.state;
}

function writeStagingBucket(
  name: string,
  job: PendingStagingWrite,
  cutoff: number,
): StagingReplay | undefined {
  if (job.write !== undefined) {
    job.write(job.receipt ?? null);
    return undefined;
  }
  if (stagingStorage === undefined) return undefined;
  const before = stagingBucketAtCutoff(name, cutoff);
  const result = replayStagingOperations(before, job.operations, "durable");
  const { contents } = result;
  if (contents !== before) {
    if (
      Object.keys(contents.intentByKey).length === 0 &&
      Object.keys(contents.consumeIdBySlot ?? {}).length === 0
    )
      stagingStorage.removeItem(name);
    else
      stagingStorage.setItem(name, {
        state: { ...contents, stagingGeneration: cutoff },
        version: 2,
      });
  }
  return result;
}

function observedStagingCutoff(
  admission: PreferenceAdmission,
  hash: string,
): number | undefined {
  const cutoffs = admission.stagingCutoffs;
  return cutoffs === null || cutoffs?.pendingAccounts?.includes(hash) === true
    ? undefined
    : stagingCutoff(cutoffs, hash);
}

function persistStagingWrite(
  name: string,
  kind: "edit" | "migration" | "retirement",
  write: ((receipt: string | null) => void) | undefined,
  operation:
    | {
        readonly before: StagingContents;
        readonly edit: QueuedStagingOperation;
      }
    | undefined,
): boolean {
  if (reloadingStaging) return false;
  const receipts = stagingReceipts;
  if (receipts === undefined) {
    write?.(null);
    return false;
  }
  if (receipts === null) return false;
  const admission = desktopWriteAdmission();
  const accountId =
    name === worktreeIntentStagingKey(null)
      ? null
      : name.slice(worktreeIntentStagingKeyPrefix().length);
  if (admission?.accountId !== accountId) return false;
  const hash = accountBucketHash(accountId ?? "anon");
  const job: PendingStagingWrite = {
    accountId,
    admissionId: admission.writeAdmissionId ?? admission.admissionId,
    clearRevision: admission.clearRevision ?? 0,
    receipt:
      admission.retirementReceipt ??
      receipts.mounted.get(hash) ??
      (admission.stagingCutoffs === null ? undefined : null),
    cutoff: observedStagingCutoff(admission, hash),
    sealed: false,
    mountedBase: operation?.before,
    operations: operation === undefined ? [] : [operation.edit],
    reconciling: new Set(),
    write,
  };
  queuePendingStagingWrite(
    {
      name,
      key: `${kind}:${name}`,
      hash,
      job,
      evidenceView: admission.admissionId,
    },
    receipts,
  );
  return true;
}

function queuePendingStagingWrite(
  pending: StagingJob,
  receipts: StagingReceiptFence,
): void {
  const { key, job } = pending;
  const queue = pendingStagingWrites.get(key) ?? [];
  const last = queue.at(-1);
  if (
    job.operations.length > 0 &&
    last !== undefined &&
    !last.sealed &&
    sameStagingStamp(last, job)
  ) {
    last.operations.push(...job.operations);
    return;
  }
  queue.push(job);
  pendingStagingWrites.set(key, queue);
  runStagingJob(pending, receipts);
}

interface StagingJob {
  readonly name: string;
  readonly key: string;
  readonly hash: string;
  readonly job: PendingStagingWrite;
  evidenceView: number;
}

function checkStagingJob(
  pending: StagingJob,
  current: PreferenceAdmission,
  latestReceipt: string | null | undefined,
): "ready" | "wait" | "expired" {
  const { job, hash } = pending;
  if (!stagingAdmissionMatches(current, job)) return "expired";
  if (current.admissionId !== pending.evidenceView) {
    pending.evidenceView = current.admissionId;
    return "wait";
  }
  const cutoff = observedStagingCutoff(current, hash);
  if (latestReceipt === undefined || cutoff === undefined) return "wait";
  if (
    !compatibleEvidence(job.cutoff, cutoff) ||
    !compatibleEvidence(job.receipt, latestReceipt) ||
    (current.retirementReceipt ?? null) !== latestReceipt
  )
    return "expired";
  if (stagingCleanupPending(hash, latestReceipt)) return "wait";
  job.cutoff = cutoff;
  job.receipt = latestReceipt;
  return "ready";
}

function runStagingJob(
  pending: StagingJob,
  receipts: StagingReceiptFence,
): void {
  const { name, key, hash, job } = pending;
  const isPending = (): boolean =>
    stagingReceipts === receipts &&
    pendingStagingWrites.get(key)?.includes(job) === true;
  const finish = (): void => {
    if (!isPending()) return;
    const remaining =
      pendingStagingWrites.get(key)?.filter((item) => item !== job) ?? [];
    if (remaining.length === 0) pendingStagingWrites.delete(key);
    else pendingStagingWrites.set(key, remaining);
  };
  let retryDelay = 250;
  const retryLater = (): void => {
    window.setTimeout(() => void tryWrite(), retryDelay);
    retryDelay = Math.min(retryDelay * 2, 1_000);
  };
  const tryWrite = async (): Promise<void> => {
    if (!isPending()) return;
    try {
      // Clear and retirement may take the lock while this evidence is pending.
      const latestReceipt =
        job.accountId === null
          ? null
          : await receipts.current(hash).catch(() => undefined);
      const retry = await withAccountStorageLock(async () => {
        const current = await readDesktopWriteAdmission().catch(() => null);
        if (!isPending()) return false;
        if (current === null) return true;
        const result = checkStagingJob(pending, current, latestReceipt);
        if (result === "wait") return true;
        if (result === "expired") {
          finish();
          discardExpiredHandBacks(name, job);
          return false;
        }
        const jobs = pendingStagingWrites.get(key) ?? [];
        if (
          jobs
            .slice(0, jobs.indexOf(job))
            .some((older) => sameStagingStamp(older, job))
        )
          return true;
        job.sealed = true;
        const written = writeStagingBucket(name, job, job.cutoff ?? 0);
        // Seal the committed prefix before publication. Subscribers can enqueue
        // more work while the affected slots are being published.
        finish();
        if (written !== undefined) publishStagingCommit(name, job, written);
        return false;
      });
      if (retry && isPending()) {
        retryLater();
        return;
      }
    } catch (error: unknown) {
      appLogger.warn("[preferences] could not save worktree staging", {
        error: describeLogError(error),
      });
      if (isPending() && stagingReconciliationSlots([job]).size > 0) {
        retryLater();
        return;
      }
    }
    finish();
  };
  void tryWrite();
}

function stageIntent(
  set: (
    updater: (
      state: WorktreeIntentStagingStore,
    ) => Partial<WorktreeIntentStagingStore>,
  ) => void,
  key: WorktreeStagingKey,
  intent: WorktreeIntent,
  onlyMissing: boolean,
): void {
  if (refusesQueueEditWrite(key)) return;
  const slot = worktreeStagingKeyString(key);
  set((state) => {
    if (refusesQueueEditWrite(key)) return state;
    const { contents } = stageOperation(stagingContentsOf(state), {
      kind: "merge",
      slot,
      entries: intent.entries,
      onlyMissing,
    });
    if (contents.intentByKey === state.intentByKey) return state;
    // Bulk restaging can include untouched folders and cannot clear sweep evidence.
    return { ...contents, ...stagingEditMetadata(state, slot) };
  });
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

interface ReconciledStagingSlots extends StagingContents {
  readonly consumeIdBySlot: Record<string, string | undefined>;
  readonly revisionByKey: Record<string, number | undefined>;
}

function reconcileStagingContents(
  state: WorktreeIntentStagingStore,
  contents: StagingContents,
  slots: ReadonlySet<string>,
): ReconciledStagingSlots {
  const intentByKey = { ...state.intentByKey };
  const consumeIdBySlot = { ...state.consumeIdBySlot };
  const revisionByKey = { ...state.revisionByKey };
  for (const slot of slots) {
    if (!isPersistableStagingKey(slot)) continue;
    const intent = contents.intentByKey[slot];
    const consumeId = contents.consumeIdBySlot?.[slot];
    if (
      !jsonValuesEqual(intentByKey[slot], intent) ||
      consumeIdBySlot[slot] !== consumeId
    ) {
      revisionByKey[slot] = (revisionByKey[slot] ?? 0) + 1;
    }
    if (intent === undefined) delete intentByKey[slot];
    else intentByKey[slot] = intent;
    if (consumeId === undefined) delete consumeIdBySlot[slot];
    else consumeIdBySlot[slot] = consumeId;
  }
  return { intentByKey, consumeIdBySlot, revisionByKey };
}

function applyStagingRefusals(
  state: WorktreeIntentStagingStore,
  reconciled: ReconciledStagingSlots,
  refused: readonly GuardedStagingSet[],
): RestoredSlotMetadata {
  const marks = { ...state.consumedForDispatchByKey };
  const swept = { ...state.sweptRefsByKey };
  const suspended = { ...state.suspendedWorkspacePathsByKey };
  const { consumeIdBySlot, revisionByKey } = reconciled;
  for (const operation of refused) {
    const { slot, handBack } = operation;
    // A failed claim expires even if a sibling picked identical contents.
    if (handBack !== undefined && revisionByKey[slot] === handBack.revision)
      revisionByKey[slot] = handBack.revision + 1;
    if (handBack?.withdrawn === true) continue;
    const mark = marks[slot];
    const displaced = handBack?.rollback;
    if (
      mark !== undefined &&
      mark.consumeId !== consumeIdBySlot[slot] &&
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
  }
  return {
    consumedForDispatchByKey: marks,
    sweptRefsByKey: swept,
    suspendedWorkspacePathsByKey: suspended,
  };
}

function publishStagingSlots(
  contents: StagingContents,
  slots: ReadonlySet<string>,
  refused: readonly GuardedStagingSet[],
): void {
  useWorktreeIntentStagingStore.setState((state) => {
    const reconciled = reconcileStagingContents(state, contents, slots);
    return {
      ...reconciled,
      ...applyStagingRefusals(state, reconciled, refused),
    };
  });
}

function rebaseStagingJobs(
  base: StagingContents,
  jobs: readonly PendingStagingWrite[],
  mode: "mounted" | "durable",
  blocked: ReadonlySet<string> | undefined,
): { readonly contents: StagingContents; readonly slots: ReadonlySet<string> } {
  let contents = base;
  const slots = new Set<string>();
  for (const job of jobs) {
    job.mountedBase = contents;
    const replay = replayStagingOperations(contents, job.operations, mode);
    for (const slot of replay.slots) {
      slots.add(slot);
      if (blocked?.has(slot) === true) job.reconciling.add(slot);
    }
    contents = replay.contents;
  }
  return { contents, slots };
}

function publishStagingCommit(
  name: string,
  job: PendingStagingWrite,
  committed: StagingReplay,
): void {
  const store = useWorktreeIntentStagingStore;
  if (store.persist.getOptions().name !== name) return;
  const current = desktopWriteAdmission();
  const hash = accountBucketHash(job.accountId ?? "anon");
  if (
    current === null ||
    !stagingAdmissionMatches(current, job) ||
    !compatibleEvidence(job.cutoff, observedStagingCutoff(current, hash)) ||
    !compatibleEvidence(job.receipt, current.retirementReceipt)
  )
    return;

  const remaining = mountedStagingJobs(name).filter((pending) =>
    sameStagingStamp(job, pending),
  );
  const blocked = stagingReconciliationSlots([job, ...remaining]);
  const suffix = rebaseStagingJobs(
    committed.contents,
    remaining,
    "durable",
    blocked,
  );
  publishStagingSlots(
    suffix.contents,
    new Set([...committed.slots, ...suffix.slots]),
    committed.refused,
  );
}

function discardExpiredHandBacks(name: string, job: PendingStagingWrite): void {
  const store = useWorktreeIntentStagingStore;
  const current = desktopWriteAdmission();
  // A scope change may have reached the write check before the renderer's
  // admission event. Drop the speculative picks only if that view still owns
  // the slot. A renderer already on the new scope has its own projection.
  if (
    current === null ||
    store.persist.getOptions().name !== name ||
    !stagingAdmissionMatches(current, job)
  )
    return;
  const slots = stagingReconciliationSlots([job]);
  if (slots.size === 0) return;
  store.setState((state) => ({
    ...reconcileStagingContents(state, { intentByKey: {} }, slots),
    ...clearStagingSlots(state, slots),
  }));
}

function withdrawPendingHandBack(slot: string, revision: number): boolean {
  const store = useWorktreeIntentStagingStore;
  const name = store.persist.getOptions().name;
  if (name === undefined) return false;
  const jobs = mountedStagingJobs(name);
  const base = jobs[0]?.mountedBase;
  if (base === undefined) return false;
  for (const { operation } of jobs.flatMap((job) => job.operations)) {
    if (operation.kind !== "guarded-set" || operation.slot !== slot) continue;
    const handBack = operation.handBack;
    if (handBack?.revision !== revision || handBack.withdrawn) continue;
    handBack.withdrawn = true;
    const replay = rebaseStagingJobs(base, jobs, "mounted", undefined);
    publishStagingSlots(replay.contents, replay.slots, [operation]);
    return true;
  }
  return false;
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

function usesDesktopStagingQueue(slot: string): boolean {
  return stagingReceipts !== undefined && isPersistableStagingKey(slot);
}

function restoreGuardedStagingSlot(
  slot: string,
  intent: WorktreeIntent | null,
  rollback: DisplacedDispatchState | undefined,
  restoreMetadata: (state: WorktreeIntentStagingStore) => RestoredSlotMetadata,
): boolean {
  const store = useWorktreeIntentStagingStore;
  const initial = store.getState();
  const before = stagingContentsOf(initial);
  const revision = (initial.revisionByKey[slot] ?? 0) + 1;
  const retainConsumeId =
    intent === null ? (rollback?.mark?.consumeId ?? null) : null;
  const { contents, queued } = stageOperation(before, {
    ...guardedStagingSet(initial, slot, intent, retainConsumeId),
    handBack: { revision, rollback, withdrawn: false },
  });
  if (usesDesktopStagingQueue(slot) && !queued) return false;
  store.setState({
    ...contents,
    ...restoreMetadata(initial),
    revisionByKey: { ...initial.revisionByKey, [slot]: revision },
  });
  return true;
}

export const useWorktreeIntentStagingStore =
  create<WorktreeIntentStagingStore>()(
    persist<WorktreeIntentStagingStore, [], [], StagingProjection>(
      (set, get) => ({
        intentByKey: {},
        consumeIdBySlot: {},
        suspendedWorkspacePathsByKey: {},
        revisionByKey: {},
        consumedForDispatchByKey: {},
        sweptRefsByKey: {},
        sessionSweptRefsByHost: {},
        stageEntry: (key, entry) => {
          if (refusesQueueEditWrite(key)) return;
          const slot = worktreeStagingKeyString(key);
          set((state) => {
            const { contents } = stageOperation(stagingContentsOf(state), {
              kind: "merge",
              slot,
              entries: [entry],
              onlyMissing: false,
            });
            return {
              ...contents,
              ...stagingEditMetadata(state, slot),
              sessionSweptRefsByHost: withStagedPathsCleared(
                state.sessionSweptRefsByHost,
                key.hostId,
                [entry],
              ),
            };
          });
        },
        stageIntent: (key, intent) => stageIntent(set, key, intent, false),
        seedIntent: (key, intent) => stageIntent(set, key, intent, true),
        releaseIntentForDispatch: (key, expectedRevision) => {
          const slot = worktreeStagingKeyString(key);
          if (withdrawPendingHandBack(slot, expectedRevision)) return;
          set((state) => {
            if ((state.revisionByKey[slot] ?? 0) !== expectedRevision)
              return state;
            const { contents } = stageOperation(
              stagingContentsOf(state),
              guardedStagingSet(state, slot, null, null),
            );
            return {
              ...contents,
              revisionByKey: incrementStagingRevision(
                state.revisionByKey,
                slot,
              ),
            };
          });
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
          set((state) => {
            const { contents } = stageOperation(stagingContentsOf(state), {
              kind: "merge",
              slot,
              entries: intent.entries,
              onlyMissing: false,
            });
            return {
              ...contents,
              ...returnedDispatchMetadata(state, slot, clientActionId),
              revisionByKey: incrementStagingRevision(
                state.revisionByKey,
                slot,
              ),
            };
          });
        },
        setIntent: (key, intent) => {
          if (refusesQueueEditWrite(key)) return;
          const slot = worktreeStagingKeyString(key);
          set((state) => {
            const { contents } = stageOperation(stagingContentsOf(state), {
              kind: "set",
              slot,
              intent,
            });
            if (contents.intentByKey[slot] === undefined) {
              return {
                ...contents,
                suspendedWorkspacePathsByKey: withoutKey(
                  state.suspendedWorkspacePathsByKey,
                  slot,
                ),
                revisionByKey: incrementStagingRevision(
                  state.revisionByKey,
                  slot,
                ),
              };
            }
            return { ...contents, ...stagingEditMetadata(state, slot) };
          });
        },
        unstageEntry: (key, workspacePath) => {
          const slot = worktreeStagingKeyString(key);
          set((state) => {
            const { contents } = stageOperation(stagingContentsOf(state), {
              kind: "remove-entry",
              slot,
              path: workspacePath,
            });
            if (contents.intentByKey === state.intentByKey) return state;
            return {
              ...contents,
              ...stagingEditMetadata(state, slot),
              suspendedWorkspacePathsByKey: filterSuspendedPaths(
                state.suspendedWorkspacePathsByKey,
                slot,
                (path) =>
                  contents.intentByKey[slot] !== undefined &&
                  path !== workspacePath,
              ),
            };
          });
        },
        migrateKeyForAllHosts: (fromKey, toKey) => {
          const from = hostAgnosticStagingId(worktreeStagingKeyString(fromKey));
          const to = worktreeStagingKeyString(toKey);
          if (from === hostAgnosticStagingId(to)) return;
          set((state) => {
            const { contents } = stageOperation(stagingContentsOf(state), {
              kind: "move-hosts",
              from,
              to,
            });
            const suspendedWorkspacePathsByKey = {
              ...state.suspendedWorkspacePathsByKey,
            };
            let revisionByKey = state.revisionByKey;
            for (const fromId of Object.keys(state.intentByKey)) {
              if (hostAgnosticStagingId(fromId) !== from) continue;
              const existing = state.intentByKey[fromId];
              if (
                existing === undefined ||
                contents.intentByKey[fromId] !== undefined
              )
                continue;
              const toId = withStagingHostOf(to, fromId);
              const suspended = suspendedWorkspacePathsByKey[fromId];
              if (suspended !== undefined) {
                delete suspendedWorkspacePathsByKey[fromId];
                suspendedWorkspacePathsByKey[toId] = suspended;
              }
              revisionByKey = incrementStagingRevision(revisionByKey, fromId);
              revisionByKey = incrementStagingRevision(revisionByKey, toId);
            }
            return revisionByKey === state.revisionByKey
              ? state
              : { ...contents, suspendedWorkspacePathsByKey, revisionByKey };
          });
        },
        stageScripts: (key, workspacePath, scripts) => {
          if (refusesQueueEditWrite(key)) return;
          const slot = worktreeStagingKeyString(key);
          set((state) => {
            const { contents } = stageOperation(stagingContentsOf(state), {
              kind: "scripts",
              slot,
              path: workspacePath,
              scripts,
            });
            return contents.intentByKey === state.intentByKey
              ? state
              : { ...contents, ...stagingEditMetadata(state, slot) };
          });
        },
        stageBranchName: (key, workspacePath, name) => {
          if (refusesQueueEditWrite(key)) return;
          const slot = worktreeStagingKeyString(key);
          const retryIdentity = createWorktreeRetryIdentity();
          set((state) => {
            const { contents } = stageOperation(stagingContentsOf(state), {
              kind: "branch",
              slot,
              path: workspacePath,
              name,
              retryIdentity,
            });
            return contents.intentByKey === state.intentByKey
              ? state
              : { ...contents, ...stagingEditMetadata(state, slot) };
          });
        },
        setSuspendedWorkspacePaths: (key, workspacePaths) =>
          set((state) => {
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
          set((state) => ({
            ...stageOperation(stagingContentsOf(state), {
              kind: "set",
              slot,
              intent: null,
            }).contents,
            ...clearStagingSlots(state, [slot]),
          }));
        },
        clearObserved: (key) => {
          const slot = worktreeStagingKeyString(key);
          const state = get();
          if (state.intentByKey[slot] === undefined) return false;
          const { contents } = stageOperation(
            stagingContentsOf(state),
            guardedStagingSet(state, slot, null, null),
          );
          set({ ...contents, ...clearStagingSlots(state, [slot]) });
          return true;
        },
        consumeForDispatch: (key, clientActionId) => {
          const slot = worktreeStagingKeyString(key);
          const consumeId = uuidv4();
          set((state) => ({
            ...stageOperation(
              stagingContentsOf(state),
              guardedStagingSet(state, slot, null, consumeId),
            ).contents,
            suspendedWorkspacePathsByKey: withoutKey(
              state.suspendedWorkspacePathsByKey,
              slot,
            ),
            revisionByKey: incrementStagingRevision(state.revisionByKey, slot),
            consumedForDispatchByKey: {
              ...state.consumedForDispatchByKey,
              [slot]: { clientActionId, consumeId },
            },
          }));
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
          set((state) => {
            const { contents } = stageOperation(stagingContentsOf(state), {
              kind: "clear-hosts",
              identity,
            });
            const ids = new Set(
              [
                ...Object.keys(state.intentByKey),
                ...Object.keys(state.suspendedWorkspacePathsByKey),
                ...Object.keys(state.consumedForDispatchByKey),
              ].filter((id) => hostAgnosticStagingId(id) === identity),
            );
            // The caller's own slot always clears, even holding nothing, so the
            // revision bump still records the consume (matching `clear`).
            ids.add(currentId);
            return { ...contents, ...clearStagingSlots(state, ids) };
          });
        },
        purgeRemovedWorktreeIntents: (hostId, removed) => {
          set((state) => {
            const { contents } = stageOperation(stagingContentsOf(state), {
              kind: "purge",
              hostId,
              removed,
            });
            const sweptSegment = stagingKeyHostSegment(hostId);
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
            // Slots CONSUMED by an in-flight dispatch are invisible to the
            // loop above - they hold no intent to filter, because the dispatch
            // took it. Their pick lives on the pending action, so this store
            // cannot tell whether it names a removed worktree; what it CAN
            // tell is that a sweep happened while that dispatch was out. So it
            // records WHAT was removed against each such slot, and the
            // hand-back tests its own intent against that record - refusing
            // only when the pick it is actually holding was swept, and giving
            // the refusal something true to STATE instead of the prompt coming
            // back silently unbound.
            const sweptRefsByKey = accumulateSweptRefs(
              state.sweptRefsByKey,
              state.consumedForDispatchByKey,
              sweptSegment,
              removed,
            );
            // And the same removals again, against the HOST rather than a
            // slot - see `sessionSweptRefsByHost`.
            const priorForHost = state.sessionSweptRefsByHost[hostId];
            // Through the shared merge, which dedupes branch records by
            // repo-qualified identity and returns the PRIOR object unchanged
            // when an observation adds nothing. The hand-rolled union here did
            // neither: the live sweep folds after every sweep, so repeats
            // accumulated identical branch records, and a new object every time
            // made the `!==` below true on a purge that changed nothing - so
            // every subscriber, including each recovery's sweep-evidence
            // listener, re-ran for no reason. `removed` is never null, so the
            // fallback is unreachable and present only to keep the type honest.
            const mergedForHost: RemovedWorktreeRefs =
              mergeRemovedWorktreeRefs(priorForHost ?? null, removed) ??
              removed;
            const sessionSweptRefsByHost = {
              ...state.sessionSweptRefsByHost,
              [hostId]: mergedForHost,
            };
            return revisionByKey !== state.revisionByKey ||
              sweptRefsByKey !== state.sweptRefsByKey ||
              mergedForHost !== priorForHost
              ? {
                  ...contents,
                  suspendedWorkspacePathsByKey,
                  revisionByKey,
                  sweptRefsByKey,
                  sessionSweptRefsByHost,
                }
              : state;
          });
        },
        resetForTests: () => {
          liveQueueEditSlots.clear();
          set({
            intentByKey: {},
            consumeIdBySlot: {},
            suspendedWorkspacePathsByKey: {},
            revisionByKey: {},
            consumedForDispatchByKey: {},
            sweptRefsByKey: {},
            sessionSweptRefsByHost: {},
          });
        },
      }),
      {
        ...basePersistOptions(worktreeIntentStagingKey(null)),
        version: 2,
        storage: stagingStorage && {
          ...stagingStorage,
          getItem(name) {
            const stored = stagingStorage.getItem(name);
            if (stored === null || stored instanceof Promise) return null;
            return {
              version: stored.version,
              state: {
                intentByKey: stored.state.intentByKey,
                consumeIdBySlot: stored.state.consumeIdBySlot ?? {},
              },
            };
          },
          setItem(name, value) {
            if (reloadingStaging) return;
            if (stagingReceipts === undefined) {
              if (Object.keys(value.state.intentByKey).length === 0)
                stagingStorage.removeItem(name);
              else stagingStorage.setItem(name, value);
              return;
            }
          },
        },
        partialize: (state) => ({
          intentByKey: persistableStagingEntries(state.intentByKey),
        }),
        // v1 -> v2 added the host segment to every serialized key. A v1 key
        // cannot be attributed to a host (that is the defect), and keeping one
        // would leave a slot no live key can ever address while the purge read
        // its draft/epic id as a host. Dropped instead: these are pending,
        // not-yet-sent picks, so the cost is one mid-setup selection reverting
        // to the binding's mode on the upgrade, and the picker re-seeds a
        // default immediately.
        migrate: () => ({ intentByKey: {} }),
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

function isUnknownArray(value: object): value is readonly unknown[] {
  return Array.isArray(value);
}

function isUnknownRecord(value: object): value is Record<string, unknown> {
  return !Array.isArray(value);
}

/**
 * Deep equality over parsed-JSON values. `WorktreeIntent` is exactly that -
 * every field is a string, boolean, array or plain object out of Zod - so
 * structural identity is the whole question, and an absent key is genuinely
 * distinct from a present one (the `new`-branch union has an arm carrying
 * `collision`/`retryIdentity` and an arm without).
 */
function jsonValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (a === null || b === null) return false;
  if (isUnknownArray(a) || isUnknownArray(b)) {
    if (!isUnknownArray(a) || !isUnknownArray(b)) return false;
    if (a.length !== b.length) return false;
    return a.every((item, index) => jsonValuesEqual(item, b[index]));
  }
  if (!isUnknownRecord(a) || !isUnknownRecord(b)) return false;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every(
    (aKey) => Object.hasOwn(b, aKey) && jsonValuesEqual(a[aKey], b[aKey]),
  );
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

/** True while host metadata or the pending staging replay can change the pick. */
export function stagedWorktreeIntentIsSuspended(
  key: WorktreeStagingKey,
): boolean {
  const state = useWorktreeIntentStagingStore.getState();
  const id = worktreeStagingKeyString(key);
  if (stagingReconciliationPending(id)) return true;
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

// Single source of truth for "this owner id backs a one-shot scratch slot and
// must never persist": the fixed launcher/fork ids (exact) plus any per-parent
// child slot or queued-message edit slot (prefix). Checked against the
// structured owner id, not by sniffing the full serialized key.
function isTransientStagingOwnerId(ownerId: string): boolean {
  return (
    ownerId === PENDING_TERMINAL_AGENT_OWNER_ID ||
    ownerId === PENDING_FORK_CHAT_OWNER_ID ||
    ownerId === PENDING_FORK_TERMINAL_AGENT_OWNER_ID ||
    ownerId.startsWith(PENDING_CHILD_TERMINAL_AGENT_OWNER_PREFIX) ||
    ownerId.startsWith(QUEUE_EDIT_OWNER_PREFIX)
  );
}

function isPersistableStagingKey(serializedKey: string): boolean {
  if (serializedKey.startsWith("new-conversation:")) return false;
  // Only `owner:` keys carry an owner id (`landing:` keys always persist).
  // `worktreeStagingKeyString` serializes them as
  // `owner:<host>:<epicId>:<ownerKind>:<ownerId>`; the host segment is
  // percent-encoded and epicId (uuid) and ownerKind never contain ':', so the
  // owner id is everything after the fourth segment.
  const parts = serializedKey.split(":");
  if (parts[0] !== "owner") return true;
  return !isTransientStagingOwnerId(parts.slice(4).join(":"));
}

function persistableStagingEntries(
  intentByKey: Readonly<Record<string, WorktreeIntent | undefined>>,
): Record<string, WorktreeIntent> {
  const entries = Object.entries(intentByKey).flatMap(([key, intent]) =>
    intent !== undefined && isPersistableStagingKey(key)
      ? [[key, intent] as const]
      : [],
  );
  // FIFO backstop: keep the most-recently-inserted keys.
  return Object.fromEntries(entries.slice(-WORKTREE_INTENT_STAGING_CAP));
}
