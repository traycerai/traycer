import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { z } from "zod";
import {
  worktreeIntentSchema,
  type WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { AccountPreferenceOperation } from "@traycer-clients/shared/account-preference-operations";
import {
  isFieldRecord,
  type PreferenceFieldRecord,
  type PreferenceFieldValue,
} from "@traycer-clients/shared/preference-field-edits";
import {
  mergeWorktreeIntentEntry,
  removeWorktreeIntentEntry,
  restampWorktreeIntentPrimary,
  setWorktreeIntentEntryBranchName,
  setWorktreeIntentEntryScripts,
} from "@/components/home/host-workspace-selector/worktree-intent-merge";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { worktreeFolderIntentReferencesRemoved } from "@/lib/worktree/removed-worktree-refs";

/**
 * The staging record's persist version. v1 keys had no host segment and are
 * dropped on read; v2 is the host-segmented layout `worktreeStagingKeyString`
 * writes.
 */
export const WORKTREE_INTENT_STAGING_VERSION = 2;

// Backstop cap for abandoned (never-sent) staged picks. Clear-on-send handles
// the common case; this bounds pathological growth (FIFO by insertion order).
export const WORKTREE_INTENT_STAGING_CAP = 100;

export type StagingOperation = Extract<
  AccountPreferenceOperation,
  { kind: `staging-${string}` }
>;

export function isStagingOperation(
  operation: AccountPreferenceOperation,
): operation is StagingOperation {
  return operation.kind.startsWith("staging-");
}

export interface StagingContents {
  readonly intentByKey: Readonly<Record<string, WorktreeIntent | undefined>>;
  /** The durable consume token of each slot a dispatch has taken. */
  readonly consumeIdBySlot: Readonly<Record<string, string | undefined>>;
}

export type StagingApplyResult =
  | { readonly kind: "applied"; readonly contents: StagingContents }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly reason: "guard" };

export const EMPTY_STAGING_CONTENTS: StagingContents = {
  intentByKey: {},
  consumeIdBySlot: {},
};

export const PENDING_FORK_CHAT_OWNER_ID = "__pending_fork_chat__";
// Per-row slot for the folders picked while one queued message is edited:
// `<prefix><chatId>:<queueItemId>`.
export const QUEUE_EDIT_OWNER_PREFIX = "__queue_edit__:";

// "This owner id backs a one-shot scratch slot and must never persist": the
// fixed fork id (exact) plus any queued-message edit slot (prefix).
function isTransientStagingOwnerId(ownerId: string): boolean {
  return (
    ownerId === PENDING_FORK_CHAT_OWNER_ID ||
    ownerId.startsWith(QUEUE_EDIT_OWNER_PREFIX)
  );
}

/**
 * Whether a serialized staging key belongs in the account record. Transient
 * slots back dialogs that close on reload and live only in the window.
 */
export function isPersistableStagingKey(serializedKey: string): boolean {
  if (serializedKey.startsWith("new-conversation:")) return false;
  // `owner:<host>:<epicId>:<ownerKind>:<ownerId>`: the host segment is
  // percent-encoded and epicId (uuid) and ownerKind never contain ':', so the
  // owner id is everything after the fourth segment. `landing:` keys always
  // persist.
  const parts = serializedKey.split(":");
  if (parts[0] !== "owner") return true;
  return !isTransientStagingOwnerId(parts.slice(4).join(":"));
}

/** A slot an older build kept for a terminal agent, which nothing reads now. */
export function isTerminalAgentStagingKey(serializedKey: string): boolean {
  const [surface, , , ownerKind] = serializedKey.split(":");
  return surface === "owner" && ownerKind === "terminal-agent";
}

// The host segment of a serialized key, compared in ENCODED form so no key is
// ever decoded: a hand-edited record could carry a malformed escape.
export function serializedStagingKeyHostSegment(serializedKey: string): string {
  return serializedKey.split(":")[1] ?? "";
}

/**
 * One slot's identity with the host blanked, so every host's copy of the same
 * landing draft / modal / owner slot compares equal. Blanking rather than
 * dropping keeps the segment count, so two surfaces never conflate.
 */
export function hostAgnosticStagingId(serializedKey: string): string {
  const parts = serializedKey.split(":");
  if (parts.length < 2) return serializedKey;
  parts[1] = "";
  return parts.join(":");
}

/** `template`'s identity carrying `serializedKey`'s own host segment. */
export function withStagingHostOf(
  template: string,
  serializedKey: string,
): string {
  const parts = template.split(":");
  if (parts.length < 2) return template;
  parts[1] = serializedStagingKeyHostSegment(serializedKey);
  return parts.join(":");
}

/** The draft and encoded host a landing slot names. */
export function landingStagingSlot(
  slot: string,
): { readonly hostSegment: string; readonly draftId: string } | null {
  const match = /^landing:([^:]*):(.+)$/u.exec(slot);
  return match === null ? null : { hostSegment: match[1], draftId: match[2] };
}

/** An empty host segment is the unresolved-host bucket. */
export function stagingKeyHostSegment(hostId: string | null): string {
  return hostId === null ? "" : encodeURIComponent(hostId);
}

function putSlot(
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

function editSlot(
  contents: StagingContents,
  operation: Extract<
    StagingOperation,
    {
      kind:
        | "staging-merge"
        | "staging-remove-entry"
        | "staging-branch"
        | "staging-scripts"
        | "staging-restamp-primary";
    }
  >,
): StagingContents {
  const existing = contents.intentByKey[operation.slot] ?? null;
  let next: WorktreeIntent | null;
  switch (operation.kind) {
    case "staging-merge":
      next = operation.entries.reduce<WorktreeIntent | null>(
        (current, entry) =>
          operation.onlyMissing &&
          current?.entries.some(
            (item) => item.workspacePath === entry.workspacePath,
          ) === true
            ? current
            : mergeWorktreeIntentEntry(current, entry),
        existing,
      );
      break;
    case "staging-remove-entry":
      next = removeWorktreeIntentEntry(existing, operation.workspacePath);
      break;
    case "staging-branch":
      next = setWorktreeIntentEntryBranchName(
        existing,
        operation.workspacePath,
        operation.name,
        operation.retryIdentity,
      );
      break;
    case "staging-scripts":
      next = setWorktreeIntentEntryScripts(
        existing,
        operation.workspacePath,
        operation.scripts,
      );
      break;
    case "staging-restamp-primary":
      next = restampWorktreeIntentPrimary(existing, operation.primaryPath);
      break;
  }
  return next === existing
    ? contents
    : putSlot(contents, operation.slot, next, null);
}

function applySelection(
  contents: StagingContents,
  operation: Extract<
    StagingOperation,
    { kind: "staging-clear-hosts" | "staging-move-hosts" | "staging-purge" }
  >,
): StagingContents {
  const { intentByKey, consumeIdBySlot } = contents;
  if (operation.kind === "staging-clear-hosts") {
    const outside = ([slot]: [string, unknown]): boolean =>
      hostAgnosticStagingId(slot) !== operation.identity;
    return {
      intentByKey: Object.fromEntries(
        Object.entries(intentByKey).filter(outside),
      ),
      consumeIdBySlot: Object.fromEntries(
        Object.entries(consumeIdBySlot).filter(outside),
      ),
    };
  }
  const next = { ...intentByKey };
  const nextConsumes = { ...consumeIdBySlot };
  for (const [slot, intent] of Object.entries(intentByKey)) {
    if (intent === undefined) continue;
    if (operation.kind === "staging-purge") {
      const host = serializedStagingKeyHostSegment(slot);
      if (host !== "" && host !== stagingKeyHostSegment(operation.hostId))
        continue;
      const removed = {
        worktreePaths: new Set(operation.paths),
        branches: operation.branches,
      };
      const entries = intent.entries.filter(
        (entry) => !worktreeFolderIntentReferencesRemoved(entry, removed),
      );
      if (entries.length === 0) delete next[slot];
      else if (entries.length !== intent.entries.length)
        next[slot] = { entries };
    } else if (hostAgnosticStagingId(slot) === operation.from) {
      // Never clobber a pick the destination already holds. A move between a
      // persistable and a transient slot is two operations, never this one,
      // so the account record never holds a transient slot.
      const to = withStagingHostOf(operation.to, slot);
      if (isPersistableStagingKey(slot) !== isPersistableStagingKey(to))
        continue;
      if (intentByKey[to] !== undefined) continue;
      delete next[slot];
      next[to] = intent;
      delete nextConsumes[to];
    }
  }
  return { intentByKey: next, consumeIdBySlot: nextConsumes };
}

function capStaging(contents: StagingContents): StagingContents {
  const intents = Object.entries(contents.intentByKey);
  const consumes = Object.entries(contents.consumeIdBySlot);
  if (
    intents.length <= WORKTREE_INTENT_STAGING_CAP &&
    consumes.length <= WORKTREE_INTENT_STAGING_CAP
  )
    return contents;
  // Keep the most recently inserted slots.
  return {
    intentByKey: Object.fromEntries(
      intents.slice(-WORKTREE_INTENT_STAGING_CAP),
    ),
    consumeIdBySlot: Object.fromEntries(
      consumes.slice(-WORKTREE_INTENT_STAGING_CAP),
    ),
  };
}

function sameContents(a: StagingContents, b: StagingContents): boolean {
  return (
    jsonValuesEqual(a.intentByKey, b.intentByKey) &&
    jsonValuesEqual(a.consumeIdBySlot, b.consumeIdBySlot)
  );
}

/**
 * One staging operation on the live contents: what main applies to the
 * account record in its turn and what a window replays over the record it was
 * served, so the two always agree, the cap included.
 */
export function applyStagingOperation(
  contents: StagingContents,
  operation: StagingOperation,
): StagingApplyResult {
  let next: StagingContents;
  switch (operation.kind) {
    case "staging-guarded-set":
    case "staging-release-observed": {
      const existing = contents.intentByKey[operation.slot] ?? null;
      if (
        (contents.consumeIdBySlot[operation.slot] ?? null) !==
          operation.expectedConsumeId ||
        !jsonValuesEqual(existing, operation.expected)
      )
        return { kind: "refused", reason: "guard" };
      next =
        operation.kind === "staging-guarded-set"
          ? putSlot(
              contents,
              operation.slot,
              operation.intent,
              operation.consumeId,
            )
          : putSlot(contents, operation.slot, null, null);
      break;
    }
    case "staging-set":
      next = putSlot(contents, operation.slot, operation.intent, null);
      break;
    case "staging-clear-hosts":
    case "staging-move-hosts":
    case "staging-purge":
      next = applySelection(contents, operation);
      break;
    default:
      next = editSlot(contents, operation);
  }
  next = capStaging(next);
  return sameContents(contents, next)
    ? { kind: "unchanged" }
    : { kind: "applied", contents: next };
}

const stagingRecordStateSchema = z.object({
  intentByKey: z.record(z.string(), worktreeIntentSchema),
  consumeIdBySlot: z.record(z.string(), z.string()).optional(),
});

/** The contents a staging record holds; an unreadable record is empty. */
export function stagingContentsOfRecordState(state: unknown): StagingContents {
  const parsed = stagingRecordStateSchema.safeParse(state);
  if (!parsed.success) return EMPTY_STAGING_CONTENTS;
  const { intentByKey, consumeIdBySlot = {} } = parsed.data;
  return { intentByKey, consumeIdBySlot };
}

// Run at import or the local storage boundary, before the store sees a key.
export function movedStagingKeys(state: unknown): PreferenceFieldRecord | null {
  return phaseSlots(state, true);
}

// After a refused write, keep only picks that already have a saved address.
// A later edit of this one bucket must never serialize a discarded loser.
export function withoutLosingPicks(state: unknown) {
  return phaseSlots(state, false);
}

function phaseSlotTarget(key: string) {
  const [surface, host, task, kind, id, ...rest] = key.split(":");
  if (
    surface !== "owner" ||
    kind !== "chat" ||
    rest.length ||
    id !== `${task}-phase-conversation`
  )
    return null;
  return `owner:${host}:${task}:chat:${cloudChatIdOf(id)}`;
}

function phaseSlots(
  state: unknown,
  move: boolean,
): PreferenceFieldRecord | null {
  if (!isFieldRecord(state) || !isFieldRecord(state.intentByKey)) return null;
  const intentByKey = { ...state.intentByKey };
  const consumeIdBySlot = isFieldRecord(state.consumeIdBySlot)
    ? { ...state.consumeIdBySlot }
    : {};
  let changed = false;
  // The pick and its dispatch guard address the same chat on the same host.
  // A pick already staged under the new address wins as a unit.
  for (const key of new Set([
    ...Object.keys(intentByKey),
    ...Object.keys(consumeIdBySlot),
  ])) {
    const target = phaseSlotTarget(key);
    if (target === null || target === key) continue;
    if (
      !Object.hasOwn(intentByKey, target) &&
      !Object.hasOwn(consumeIdBySlot, target)
    ) {
      if (!move) continue;
      if (Object.hasOwn(intentByKey, key))
        intentByKey[target] = intentByKey[key];
      if (Object.hasOwn(consumeIdBySlot, key))
        consumeIdBySlot[target] = consumeIdBySlot[key];
    }
    changed = true;
    delete intentByKey[key];
    delete consumeIdBySlot[key];
  }
  return changed
    ? {
        ...state,
        intentByKey,
        ...(Object.hasOwn(state, "consumeIdBySlot") && { consumeIdBySlot }),
      }
    : null;
}

function fieldValue(value: unknown): PreferenceFieldValue | undefined {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return value;
  if (Array.isArray(value)) {
    const items: PreferenceFieldValue[] = [];
    for (const item of value) {
      const field = fieldValue(item);
      if (field === undefined) return undefined;
      items.push(field);
    }
    return items;
  }
  if (typeof value !== "object") return undefined;
  const record: Record<string, PreferenceFieldValue> = {};
  for (const [key, item] of Object.entries(value)) {
    // An absent optional field is left out, as JSON leaves it out.
    if (item === undefined) continue;
    const field = fieldValue(item);
    if (field === undefined) return undefined;
    record[key] = field;
  }
  return record;
}

export type StagingStateOutcome =
  | { readonly kind: "applied"; readonly state: PreferenceFieldRecord }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly reason: "guard" };

/**
 * {@link applyStagingOperation} on a staging record's state, for the shared
 * account-operation applier, which reports a refused guarded set to the
 * window that sent it.
 */
export function applyStagingStateOperation(
  state: PreferenceFieldRecord,
  operation: StagingOperation,
): StagingStateOutcome {
  const result = applyStagingOperation(
    stagingContentsOfRecordState(state),
    operation,
  );
  if (result.kind !== "applied") return result;
  const next = fieldValue(result.contents);
  return isFieldRecord(next)
    ? { kind: "applied", state: next }
    : { kind: "unchanged" };
}
