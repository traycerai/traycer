import { isWebApp } from "@/lib/mobile-app";
import { storageIsFull } from "./setting-storage";
import type { ReplacedDraftStore } from "@/lib/drafts/checked-draft-delete";
import {
  draftsDeleteCheckedRequestSchema,
  type DraftsDeleteCheckedRequest,
} from "@traycer/protocol/host/drafts/schemas";
import { v4 as uuid } from "uuid";
import { z } from "zod";
import { queueEditDraftFingerprint } from "@traycer-clients/shared/landing-send-operations";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  type ChatDraftAddress,
} from "@traycer-clients/shared/chat-draft-address";
import {
  LEGACY_COMPOSER_DRAFT_ID_PREFIX,
  persistedComposerDraftId,
  migratedLegacyComposerDraftId,
} from "@traycer-clients/shared/legacy-composer-draft-id";
import {
  COMPOSER_DRAFTS_KEY,
  NEW_CONVERSATION_DRAFTS_KEY,
  parseStampedDraftKey,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import {
  isFieldRecord,
  type PreferenceFieldRecord,
} from "@traycer-clients/shared/preference-field-edits";
import {
  persistKey,
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "./keys";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { contentHasInput } from "@/lib/composer/composer-content";
import { isJsonContent } from "@/lib/editor/prosemirror-json";
import { supportsExclusiveDraftWrites } from "./account-storage-lock";
import { isConcurrentTyping, rebasePhoneDraft } from "./phone-draft-edits";
import {
  phoneDraftLifetime,
  releaseUnassignedCanvas,
} from "./phone-draft-lifetime";
export { phoneDraftLifetimeKey } from "./phone-draft-lifetime";
import {
  PhoneDraftCommits,
  type DraftSaveFailure,
} from "./phone-draft-commits";

const MODAL = "draftPatchesByEpicId";
const FENCES = "pendingSubmittedDraftDeletes";
const DRAFTS = "drafts";
const changeSchema = z.object({
  field: z.string(),
  key: z.string(),
  value: z.string().nullable(),
  before: z.string().nullable(),
  authored: z.boolean(),
  fresh: z.string(),
});
type Change = z.infer<typeof changeSchema>;
const batchSchema = z.object({
  lifetime: z.string(),
  changes: z.array(changeSchema),
});
type Batch = z.infer<typeof batchSchema>;

// An unfinished Clear or an unreadable token closes the account view. A
// sign-out must still invalidate all previously bound writers in that state.
export function availablePhoneDraftLifetime(): string | null {
  try {
    return phoneDraftLifetime(window.localStorage);
  } catch {
    return null;
  }
}

export function phoneDraftRowKey(
  name: string,
  owner: string,
  field: string,
  key: string,
): string {
  return recordMapStorageKey(
    recordMapStorageKey(name, owner),
    JSON.stringify([field, key]),
  );
}

/** The editor persists synchronously into the queue. Only its initial
 * restoration is conditional. Following edits are ordinary user changes. */
let installingReturn: string | null = null;
const returnedChanges = new WeakSet<Change>();
// Only the resolved row operations go on disk. A replay never has to
// infer permission to clear a document from a retirement receipt.
type ComposerWrite = "host" | "undo" | { readonly clearAndRetire: string };
const composerWrites = new WeakMap<Change, ComposerWrite>();
let composerWrite: ComposerWrite | undefined;

export function withPhoneComposerWrite(
  intent: ComposerWrite,
  apply: () => void,
): void {
  const previous = composerWrite;
  composerWrite = intent;
  try {
    apply();
  } finally {
    composerWrite = previous;
  }
}

export function phoneComposerWriteIntent(): ComposerWrite | undefined {
  return composerWrite;
}

export function installPhoneDraftReturn(
  draftId: string,
  install: () => void,
): void {
  const previous = installingReturn;
  installingReturn = draftId;
  try {
    install();
  } finally {
    installingReturn = previous;
  }
}

// A composer replacement stages its journal batch before returning. Only
// that batch owns the notice, even if another edit precedes its grant.
interface FollowUp {
  readonly key: string;
  readonly report: DraftSaveFailure;
}
let placingFollowUp: FollowUp | null = null;

export function withFollowUpNotice(
  owner: string,
  address: ChatDraftAddress,
  report: DraftSaveFailure,
  replace: () => void,
): void {
  const previous = placingFollowUp;
  placingFollowUp = {
    key: stampDraftKey(owner, chatDraftKey(address)),
    report,
  };
  try {
    replace();
  } finally {
    placingFollowUp = previous;
  }
}

// A first keystroke can promote a window-only, annotation-only draft.
// Never publish a replayable shared edit before the window has its copy.
const promotions = new WeakMap<Change, () => void>();
let promotion: { draftId: string; prepare: () => void } | null = null;

export function promotePhoneDraft(
  draftId: string,
  prepare: () => void,
  edit: () => void,
): void {
  const prior = promotion;
  promotion = { draftId, prepare };
  try {
    edit();
  } finally {
    promotion = prior;
  }
}

function storedReturnLocation(
  { field, key }: { field: string; key: string },
  raw: string | null,
  conflicts: string | null,
  draftId: string,
): "visible" | "conflict" | null {
  if (entry(raw, field, key)?.draftId === draftId) return "visible";
  const held = record(conflicts)?.[draftId];
  return isFieldRecord(held) && held.draftId === draftId ? "conflict" : null;
}

// Not a chat address. Keeping receipts in the drafts field lets an older
// journal finish an interrupted batch without ever projecting its receipt.
const RECEIPT_PREFIX = ":restore:";
function receiptKey(owner: string, scope: readonly string[]): string {
  return stampDraftKey(owner, RECEIPT_PREFIX + JSON.stringify(scope));
}

function receiptChange(key: string, restoredId: string): Change {
  return phoneDraftChange(
    { field: DRAFTS, key },
    encode(DRAFTS, key, { restored: true, restoredId }),
    null,
    null,
  );
}

// Use the existing non-chat receipt namespace. Earlier clients replay
// these batches but cannot mistake them for a pending ID-only delete.
function listedKey(owner: string, id: string): string {
  return receiptKey(owner, ["delete", id]);
}

function listedReceipt(local: Storage, owner: string, id: string) {
  const key = listedKey(owner, id);
  const raw = local.getItem(
    phoneDraftRowKey(COMPOSER_DRAFTS_KEY, owner, DRAFTS, key),
  );
  return entry(raw, DRAFTS, key);
}

export function phoneReplacedSelection(
  owner: string,
  key: string,
  storeId: string,
  row: unknown,
): boolean {
  if (!isFieldRecord(row) || typeof row.draftId !== "string") return false;
  const local = window.localStorage;
  const marker = listedReceipt(local, owner, row.draftId);
  if (
    marker?.settled !== true ||
    marker.replacementStoreId !== storeId ||
    marker.location !== key ||
    marker.lifetime !== phoneDraftLifetime(local)
  )
    return false;
  const prior = draftsDeleteCheckedRequestSchema.safeParse(marker.previous);
  return (
    prior.success &&
    prior.data.storeId !== storeId &&
    prior.data.draftId === row.draftId &&
    prior.data.hostId === row.ownerHostId &&
    prior.data.expectedRevision === row.hostRevision &&
    marker.document === listedDocument(encode(DRAFTS, key, row), key)
  );
}

// Called under the same account grant that owns a checked receipt.
// A changed source or a newer selection cannot be acknowledged here.
export function confirmPhoneReplacement(
  owner: string,
  key: string,
  storeId: string,
  id: string,
): boolean {
  const local = window.localStorage;
  const source = listedSource({ owner, local, name: COMPOSER_DRAFTS_KEY }, key);
  const row = entry(source, DRAFTS, key);
  if (
    row?.draftId !== id ||
    row.origin !== "own" ||
    row.generation !== row.syncedGeneration ||
    !phoneReplacedSelection(owner, key, storeId, row)
  )
    return false;
  local.removeItem(
    phoneDraftRowKey(COMPOSER_DRAFTS_KEY, owner, DRAFTS, listedKey(owner, id)),
  );
  return true;
}

export function listedReceiptId(
  owner: string,
  key: string,
  value: unknown,
): string | null {
  if (!isFieldRecord(value) || !isFieldRecord(value.listed)) return null;
  const id = value.listed.id;
  return typeof id === "string" && key === listedKey(owner, id) ? id : null;
}

function sandboxReceipt(owner: string, key: string, draftId: string): string {
  return receiptKey(owner, ["sandbox-return", key, draftId]);
}

export function phoneDraftReturnStatus(
  owner: string,
  address: string | ChatDraftAddress,
  draftId: string,
): "visible" | "conflict" | "absent" | "pending" | "consumed" {
  const modal = typeof address === "string";
  const name = modal ? NEW_CONVERSATION_DRAFTS_KEY : COMPOSER_DRAFTS_KEY;
  const field = modal ? MODAL : DRAFTS;
  const key = stampDraftKey(owner, modal ? address : chatDraftKey(address));
  const read = (bucket: string, location: string) =>
    window.localStorage.getItem(
      phoneDraftRowKey(name, owner, bucket, location),
    );
  try {
    const location = storedReturnLocation(
      { field, key },
      read(field, key),
      read("conflict", key),
      draftId,
    );
    if (read("pending", "active") !== null) return "pending";
    if (location !== null) return location;
    if (!modal) {
      const marker = sandboxReceipt(owner, key, draftId);
      if (entry(read(DRAFTS, marker), DRAFTS, marker)?.restored === true)
        return "consumed";
    }
    return "absent";
  } catch {
    return "pending";
  }
}

function retiredKey(owner: string, id: string): string {
  return recordMapStorageKey(
    recordMapStorageKey(persistKey("composer-retired"), owner),
    migratedLegacyComposerDraftId(id),
  );
}

interface PhoneDeleteClaim {
  readonly command: DraftsDeleteCheckedRequest;
  readonly attempt: string;
  readonly finish: (
    result: "deleted" | "absent" | "conflict" | ReplacedDraftStore,
  ) => boolean;
}

// Capture the attempted issue before asking its document. A different
// claim must win if two documents simultaneously observe a dead sender.
export function priorDeleteAttempt(owner: string, id: string): string | null {
  const row = listedReceipt(window.localStorage, owner, id);
  if (
    !row ||
    !isFieldRecord(row.checked) ||
    typeof row.dispatching !== "string"
  )
    return null;
  if (row.conflict === true) return null;
  return row.dispatching;
}

// A second tab can see the delete receipt before the first tab gets its
// answer. Only positive evidence can retire an issued delete. A live
// listing does not prove the original request was never dispatched.
export function claimPhoneDraftDelete(
  owner: string,
  id: string,
  hostId: string,
  {
    takeover,
    expectedOperation,
    receiptId,
  }: {
    receiptId: string | undefined;
    takeover: string | null;
    expectedOperation: DraftsDeleteCheckedRequest | null;
  },
): "settled" | "conflict" | "held" | "legacy" | PhoneDeleteClaim {
  if (!id || id.trim() !== id || id.startsWith(LEGACY_COMPOSER_DRAFT_ID_PREFIX))
    return "held";
  const local = window.localStorage;
  const retired = retiredKey(owner, id);
  const proof = local.getItem(retired);
  const checkedKey = listedKey(owner, id);
  const receipt = listedReceipt(local, owner, id);
  if (receipt && receipt.settled !== true) {
    if (
      receipt.hostId !== hostId ||
      listedReceiptId(owner, checkedKey, receipt) !== id
    )
      return "held";
    if (takeover !== null && receipt.dispatching !== takeover) return "held";
    const slot = phoneDraftRowKey(
      COMPOSER_DRAFTS_KEY,
      owner,
      DRAFTS,
      checkedKey,
    );
    return checkedClaim(
      { owner, id, hostId, local, slot, key: checkedKey, retired, proof },
      receipt,
      expectedOperation,
      takeover,
    );
  }
  if (expectedOperation || takeover !== null) return "held";
  return ordinaryClaim(local, { owner, id, hostId, receiptId }, proof);
}

type ClaimTarget = {
  owner: string;
  local: Storage;
  slot: string;
  key: string;
  retired: string;
  proof: string | null;
};

// Submitted messages use the released retry lifecycle. Without an operation
// witness they cannot recover a new dispatch marker after sender death.
function ordinaryClaim(
  local: Storage,
  {
    owner,
    id,
    hostId,
    receiptId,
  }: {
    owner: string;
    id: string;
    hostId: string;
    receiptId: string | undefined;
  },
  proof: string | null,
): "held" | "settled" | "legacy" {
  if (proof !== null) return "settled";
  const key = stampDraftKey(owner, id);
  const row = entry(
    storedRow({ local, owner, name: COMPOSER_DRAFTS_KEY }, FENCES, key),
    FENCES,
    key,
  );
  if (
    !row ||
    row.hostId !== hostId ||
    row.retract === true ||
    row.receiptId !== receiptId ||
    receiptStatus(row) !== "ordinary"
  )
    return "held";
  if (
    typeof row.location === "string" &&
    parseStampedDraftKey(row.location)?.owner !== owner
  )
    return "held";
  return "legacy";
}

function currentListing(
  row: PreferenceFieldRecord,
  owner: string,
  local: Storage,
): boolean {
  if (!isFieldRecord(row.listed) || typeof row.location !== "string")
    return false;
  if (
    row.listed.location !== row.location ||
    row.listed.lifetime !== phoneDraftLifetime(local) ||
    parseStampedDraftKey(row.location)?.owner !== owner
  )
    return false;
  return true;
}
function checkedClaim(
  {
    owner,
    id,
    hostId,
    local,
    slot,
    key,
    retired,
    proof,
  }: ClaimTarget & { id: string; hostId: string },
  row: PreferenceFieldRecord,
  expectedOperation: DraftsDeleteCheckedRequest | null,
  takeover: string | null,
): "held" | "conflict" | "settled" | PhoneDeleteClaim {
  // An old, ambiguous receipt never acquires a fresh operation key.
  if (!currentListing(row, owner, local)) return "held";
  const parsed = draftsDeleteCheckedRequestSchema.safeParse(row.checked);
  if (
    !parsed.success ||
    parsed.data.hostId !== hostId ||
    !expectedOperation ||
    !sameCheckedDraftDelete(parsed.data, expectedOperation) ||
    parsed.data.draftId !== id ||
    row.retract !== false
  )
    return "held";
  if (proof !== null) return checkedProof(proof, row) ? "settled" : "held";
  if (row.conflict === true) return "conflict";
  if (row.dispatching && takeover === null) return "held";
  return issueDelete(local, { retired, slot, key }, row, parsed.data);
}

export function sameCheckedDraftDelete(
  command: DraftsDeleteCheckedRequest,
  expected: DraftsDeleteCheckedRequest,
): boolean {
  return (
    command.operationId === expected.operationId &&
    command.storeId === expected.storeId &&
    command.hostId === expected.hostId &&
    command.draftId === expected.draftId &&
    command.expectedRevision === expected.expectedRevision
  );
}

function checkedProof(
  proof: string | null,
  receipt: PreferenceFieldRecord,
): boolean {
  const command = draftsDeleteCheckedRequestSchema.safeParse(receipt.checked);
  return (
    command.success &&
    isFieldRecord(receipt.listed) &&
    proof ===
      retirementValue({
        ...receipt.listed,
        operationId: command.data.operationId,
      })
  );
}

function issueDelete(
  local: Storage,
  { retired, slot, key }: { retired: string; slot: string; key: string },
  row: PreferenceFieldRecord,
  command: DraftsDeleteCheckedRequest,
): PhoneDeleteClaim {
  const lifetime = phoneDraftLifetime(local);
  const attempt = uuid();
  const issued = encode(DRAFTS, key, { ...row, dispatching: attempt });
  local.setItem(slot, issued);
  return {
    command,
    attempt,
    finish: (result) => {
      if (
        phoneDraftLifetime(local) !== lifetime ||
        local.getItem(slot) !== issued
      )
        return false;
      if (
        !isFieldRecord(row.listed) ||
        result === "absent" ||
        local.getItem(retired) !== null
      )
        return false;
      if (result === "conflict" || typeof result === "object") {
        // This exact operation changed nothing. A crash here must release
        // the selection on recovery without recording a retirement.
        local.setItem(
          slot,
          encode(DRAFTS, key, {
            ...row,
            dispatching: attempt,
            conflict: true,
            ...(typeof result === "object" ? result : {}),
          }),
        );
      } else {
        local.setItem(
          retired,
          retirementValue({
            ...row.listed,
            operationId: command.operationId,
          }),
        );
      }
      return true;
    },
  };
}

// The next document may have Web Locks even though the one that
// journaled the delete did not. Its receipt still controls dispatch.
export function phoneDeleteStatus(
  owner: string,
  id: string,
): "ordinary" | "listed" | "issued" | "retired" {
  const key = stampDraftKey(owner, id);
  try {
    const local = window.localStorage;
    if (local.getItem(retiredKey(owner, id)) !== null) return "retired";
    const raw = readPhoneRow(
      { local, owner, name: COMPOSER_DRAFTS_KEY },
      FENCES,
      key,
    );
    const receipt = entry(raw, FENCES, key);
    return receiptStatus(receipt);
  } catch {
    // Failure to read the receipt cannot authorize a resend.
    return "issued";
  }
}

function receiptStatus(
  receipt: PreferenceFieldRecord | null,
): "ordinary" | "listed" | "issued" {
  if (typeof receipt?.dispatching === "string") return "issued";
  return receipt && ("listed" in receipt || "checked" in receipt)
    ? "listed"
    : "ordinary";
}

function retirementValue(listed: unknown): string {
  return isFieldRecord(listed) ? JSON.stringify(listed) : "1";
}

function record(raw: string | null): PreferenceFieldRecord | null {
  if (raw === null) return null;
  const data: unknown = JSON.parse(raw);
  return isFieldRecord(data) ? data : null;
}

function entry(
  raw: string | null,
  field: string,
  key: string,
): PreferenceFieldRecord | null {
  const state = record(raw)?.state;
  const map = isFieldRecord(state) ? state[field] : null;
  const row = isFieldRecord(map) ? map[key] : null;
  return isFieldRecord(row) ? row : null;
}

function encode(
  field: string,
  key: string,
  value: PreferenceFieldRecord,
): string {
  return JSON.stringify({ state: { [field]: { [key]: value } } });
}

function checkedId(raw: string | null, key: string): string | null {
  const stamp = parseStampedDraftKey(key);
  const address = stamp === null ? null : chatDraftAddressFromKey(stamp.key);
  const row = entry(raw, DRAFTS, key);
  return row === null || address === null
    ? null
    : persistedComposerDraftId(row, address.chatId);
}

function differentDocument(
  row: Readonly<Record<string, unknown>>,
  prior: PreferenceFieldRecord | null,
): boolean {
  return (
    prior === null ||
    JSON.stringify(row.content) !== JSON.stringify(prior.content) ||
    JSON.stringify(row.browserAnnotations) !==
      JSON.stringify(prior.browserAnnotations)
  );
}

function freshDraft(
  row: PreferenceFieldRecord,
  draftId: string | null,
): PreferenceFieldRecord {
  const clean = {
    ...row,
    draftId,
    hostRevision: 0,
    ownerHostId: null,
    origin: null,
    supersedes: null,
    publication: null,
    generation: 1,
    syncedGeneration: draftId === null ? 1 : 0,
  };
  const saved: Record<string, unknown> = clean;
  delete saved.returnedDraftDeliveries;
  delete saved.draftEditId;
  return clean;
}

function affectedIds(batch: Batch): Set<string> {
  const ids = new Set<string>();
  for (const change of batch.changes) {
    const stamp = parseStampedDraftKey(change.key);
    const listed =
      stamp &&
      listedReceiptId(
        stamp.owner,
        change.key,
        entry(change.value, change.field, change.key),
      );
    if (listed !== null) ids.add(listed);
    else if (change.field === FENCES) {
      if (stamp !== null) ids.add(stamp.key);
    } else {
      for (const bytes of [change.value, change.before]) {
        const row = entry(bytes, change.field, change.key);
        if (typeof row?.draftId === "string") ids.add(row.draftId);
      }
    }
  }
  return ids;
}

function storedRow(
  { local, name, owner }: Pick<JournalOptions, "local" | "name" | "owner">,
  field: string,
  key: string,
): string | null {
  const current = local.getItem(phoneDraftRowKey(name, owner, field, key));
  if (current !== null) return current === "null" ? null : current;
  const legacy = entry(local.getItem(name), field, key);
  return legacy === null ? null : encode(field, key, legacy);
}

// Undo is conditional on the physical row a browser actually observed.
// Another writer may not share its lock. Keep one recovery entry per
// address so neither Undo nor a delayed save reply can overwrite that row.
function undoProjection(
  local: Storage,
  owner: string,
  key: string,
  source: string,
) {
  const location = receiptKey(owner, ["undo", key]);
  const stored = local.getItem(
    phoneDraftRowKey(COMPOSER_DRAFTS_KEY, owner, DRAFTS, location),
  );
  const row = entry(stored, DRAFTS, location);
  if (
    row === null ||
    row.lifetime !== phoneDraftLifetime(local) ||
    row.source !== queueEditDraftFingerprint(source) ||
    typeof row.value !== "string" ||
    entry(row.value, DRAFTS, key) === null
  )
    return null;
  return row.value;
}

function listedSource(
  options: Pick<JournalOptions, "local" | "name" | "owner">,
  key: string,
) {
  const raw = storedRow(options, DRAFTS, key);
  if (raw === null) return null;
  return undoProjection(options.local, options.owner, key, raw) ?? raw;
}

// The grant compares the complete listing. After it commits, a stale
// caret or metadata-only echo is not a new document.
function listedDocument(raw: string, key: string): string {
  const row = entry(raw, DRAFTS, key);
  return queueEditDraftFingerprint(
    JSON.stringify([row?.content, row?.browserAnnotations ?? []]),
  );
}

// An older tab can write between a localStorage read and removeItem.
// Delete only the listed version, leaving the writer's slot alone. Once
// acknowledged, the same condition lives on the existing retirement key.
export function visibleComposerRow(
  local: Storage,
  owner: string,
  key: string,
  raw: string,
): string {
  const restored = undoProjection(local, owner, key, raw);
  return applyListing(local, owner, key, restored ?? raw);
}

function applyListing(
  local: Storage,
  owner: string,
  key: string,
  raw: string,
): string {
  const id = checkedId(raw, key);
  if (id === null) return raw;
  const selected = listedReceipt(local, owner, id);
  const marker = validateMarker(
    selected?.listed ?? priorListing(local, owner, id),
    key,
    id,
    local,
  );
  if (!marker) return raw;
  if (selected?.retract === true) {
    const replica = entry(raw, DRAFTS, key);
    if (
      replica?.origin !== "replica" ||
      replica.ownerHostId !== selected.hostId ||
      replica.hostRevision !== marker.replicaRevision
    )
      return raw;
  }
  if (listedDocument(raw, key) === marker.document)
    return encode(DRAFTS, key, marker.cleared);
  const row = entry(raw, DRAFTS, key);
  return row === null
    ? raw
    : encode(DRAFTS, key, freshDraft(row, marker.successor));
}

// A delayed host echo must agree with what a reload would show. Only the
// exact replica that was retracted is hidden, never the next revision.
export function phoneReplicaHidden(
  local: Storage,
  owner: string,
  key: string,
  row: unknown,
): boolean {
  if (!isFieldRecord(row) || row.origin !== "replica") return false;
  const raw = encode(DRAFTS, key, row);
  const projected = applyListing(local, owner, key, raw);
  return projected !== raw && checkedId(projected, key) === null;
}

function priorListing(local: Storage, owner: string, id: string) {
  const fence = stampDraftKey(owner, id);
  const pending = local.getItem(
    phoneDraftRowKey(COMPOSER_DRAFTS_KEY, owner, FENCES, fence),
  );
  const marker =
    entry(pending, FENCES, fence)?.listed ??
    record(local.getItem(retiredKey(owner, id)));
  return marker;
}

function validateMarker(
  marker: unknown,
  key: string,
  id: string,
  local: Storage,
) {
  if (
    !isFieldRecord(marker) ||
    marker.location !== key ||
    marker.lifetime !== phoneDraftLifetime(local) ||
    typeof marker.document !== "string" ||
    typeof marker.successor !== "string" ||
    marker.successor === id ||
    !isFieldRecord(marker.cleared) ||
    marker.cleared.draftId !== null
  )
    return null;
  return {
    document: marker.document,
    successor: marker.successor,
    cleared: marker.cleared,
    replicaRevision: marker.replicaRevision,
  };
}

function readPhoneRow(
  options: Pick<JournalOptions, "local" | "name" | "owner">,
  field: string,
  key: string,
): string | null {
  if (field === FENCES && options.name === COMPOSER_DRAFTS_KEY) {
    const id = parseStampedDraftKey(key)?.key;
    const receipt = id && listedReceipt(options.local, options.owner, id);
    if (receipt && receipt.settled !== true) return encode(field, key, receipt);
  }
  const raw = storedRow(options, field, key);
  return raw !== null &&
    field === DRAFTS &&
    options.name === COMPOSER_DRAFTS_KEY
    ? visibleComposerRow(options.local, options.owner, key, raw)
    : raw;
}

export function legacyPhoneComposerDraftId(
  owner: string,
  address: string,
): string | null {
  return checkedId(
    window.localStorage.getItem(COMPOSER_DRAFTS_KEY),
    stampDraftKey(owner, address),
  );
}

// A tab can still show the writer's newer edit under the old id while the
// journal already projects it under the successor. Never clear or publish
// a divergent in-memory edit on the strength of the old tombstone.
export function conditionalComposerSuccessor(
  owner: string,
  address: string,
  deletedId: string,
  {
    content,
    browserAnnotations,
  }: { readonly content: unknown; readonly browserAnnotations: unknown },
): string | null | undefined {
  try {
    const key = stampDraftKey(owner, address);
    const local = window.localStorage;
    const raw = storedRow(
      { local, name: COMPOSER_DRAFTS_KEY, owner },
      DRAFTS,
      key,
    );
    if (raw === null || checkedId(raw, key) !== deletedId) return null;
    const projected = visibleComposerRow(local, owner, key, raw);
    if (projected === raw) return null;
    const saved = entry(raw, DRAFTS, key);
    if (differentDocument({ content, browserAnnotations }, saved))
      return undefined;
    return checkedId(projected, key);
  } catch {
    return undefined;
  }
}

export function storedPhoneComposerDraftId(
  owner: string,
  address: string,
): string | null {
  const key = stampDraftKey(owner, address);
  const raw = readPhoneRow(
    { local: window.localStorage, name: COMPOSER_DRAFTS_KEY, owner },
    DRAFTS,
    key,
  );
  return checkedId(raw, key);
}

export interface PhoneDeleteSettlement {
  readonly receiptId?: string;
  readonly checked?: DraftsDeleteCheckedRequest;
  readonly hostId: string;
  readonly retract: boolean;
  readonly unsupported: boolean;
}

function listedSelection(
  prior: string,
  key: string,
  id: string,
  own: object | undefined,
): "ordinary" | "checked" | "replica" | "local" | "invalid" {
  if (!isFieldRecord(own))
    return entry(prior, DRAFTS, key)?.ownerHostId === null
      ? "local"
      : "invalid";
  if (own.retract === true) {
    const row = entry(prior, DRAFTS, key);
    return row?.draftId === id &&
      row.origin === "replica" &&
      row.ownerHostId === own.hostId
      ? "replica"
      : "invalid";
  }
  if (!("checked" in own)) return "ordinary";
  return checkedSelection(entry(prior, DRAFTS, key), id, own);
}

function checkedSelection(
  source: PreferenceFieldRecord | null,
  id: string,
  own: PreferenceFieldRecord,
): "checked" | "invalid" {
  if (own.retract !== false) return "invalid";
  // Hydration may have derived or migrated an ID. Only the exact
  // canonical row that was listed can authorize this mutation.
  const command = draftsDeleteCheckedRequestSchema.safeParse(own.checked);
  if (
    !command.success ||
    command.data.draftId !== id ||
    command.data.hostId !== own.hostId ||
    id !== id.trim() ||
    id.startsWith(LEGACY_COMPOSER_DRAFT_ID_PREFIX) ||
    source?.draftId !== id ||
    source.ownerHostId !== own.hostId ||
    source.origin !== "own" ||
    source.hostRevision !== command.data.expectedRevision
  )
    return "invalid";
  return "checked";
}

function settlementEvidence(
  fence: PreferenceFieldRecord,
  {
    checked,
    unsupported,
    retract,
    aliases,
  }: {
    checked: DraftsDeleteCheckedRequest | undefined;
    unsupported: boolean;
    retract: boolean;
    aliases: number;
  },
  proof: () => string | null,
): "invalid" | "conflict" | "accepted" {
  if (checked) {
    const durable = draftsDeleteCheckedRequestSchema.safeParse(fence.checked);
    if (!durable.success || !sameCheckedDraftDelete(durable.data, checked))
      return "invalid";
  }
  if ("checked" in fence) {
    // An ordinary tombstone and an unsupported result prove nothing
    // about the selected version. Never retire an alias in its place.
    if (unsupported || aliases !== 0 || retract || !isFieldRecord(fence.listed))
      return "invalid";
    if (fence.conflict === true) return "conflict";
    if (!checkedProof(proof(), fence)) return "invalid";
  }
  return "accepted";
}

interface JournalOptions {
  readonly local: Storage;
  readonly name: string;
  readonly owner: string;
  readonly fields: readonly string[];
  readonly refresh: () => void;
  readonly admitted: () => boolean;
}

/** A box whose text or attachments are only in this page. */
export interface UnsavedBox {
  readonly id: string;
  readonly content: JsonContent | null;
  /** How many browser annotations are with it. */
  readonly annotations: number;
}

function rowAnnotations(row: PreferenceFieldRecord): number {
  const captured = isFieldRecord(row.captures) ? row.captures.records : [];
  return [row.browserAnnotations, captured].reduce<number>(
    (count, records) => count + (Array.isArray(records) ? records.length : 0),
    0,
  );
}

function rowHoldsInput(row: PreferenceFieldRecord | null): boolean {
  return (
    row !== null &&
    (rowAnnotations(row) > 0 ||
      (isJsonContent(row.content, 0) && contentHasInput(row.content)))
  );
}

/** What a box holds once its draft is deleted from the list. */
function clearedByDelete(cleared: object): PreferenceFieldRecord {
  return {
    ...cleared,
    chatTitle: null,
    epicTitle: null,
    draftEditId: null,
  };
}

function isReceipt({ field, key }: Change): boolean {
  return (
    field === FENCES ||
    parseStampedDraftKey(key)?.key.startsWith(RECEIPT_PREFIX) === true
  );
}

function onlyDeletes(changes: readonly Change[]): boolean {
  return changes.every(
    ({ field, key, value }) => !rowHoldsInput(entry(value, field, key)),
  );
}

/**
 * The website has no room for drafts that a computer sent. It has them, and
 * they show in this tab: waiting for room, they would hold up what the person
 * types, and tell them that a draft of theirs is not saved.
 */
function notWorthKeeping(batch: Batch, error: unknown): boolean {
  return (
    isWebApp() &&
    storageIsFull(error) &&
    batch.changes.every((change) => composerWrites.get(change) === "host")
  );
}

/** Pending edits live in this document until the storage grant. A durable
 * operation must complete before any subsequent holder changes the row. */
export class PhoneDraftJournal {
  private readonly lifetime: string;
  private readonly prefix: string;
  // A whole-store refresh must include every later edit already in this
  // queue. Keep the request across a refused append until Retry drains it.
  private refreshDue = false;
  private readonly divergent = new Map<string, string>();
  private heldPastes: ReadonlySet<string> = new Set();
  // An editor still hashing a paste keeps its previous view. Hash settlement
  // belongs to that same edit even if a refresh ran between keystrokes.
  projectionInstalled(pending: ReadonlySet<string>): void {
    this.heldPastes = pending;
  }
  private holdsPaste(key: string): boolean {
    const location = parseStampedDraftKey(key);
    return location !== null && this.heldPastes.has(location.key);
  }
  private readonly commits = new PhoneDraftCommits(
    () => this.current(),
    () => {
      if (!this.refreshDue && !this.alone) return;
      if (this.current()) this.options.refresh();
      for (const key of this.divergent.keys()) {
        if (!this.holdsPaste(key)) this.divergent.delete(key);
      }
      this.refreshDue = false;
    },
  );
  private readonly replacements = new Map<string, string>();
  private readonly deferred: Batch[] = [];
  private readonly queued = new Set<Batch>();
  private applying = false;
  private alone = false;
  private get activeKey(): string {
    return this.key("pending", "active");
  }
  cancel(): void {
    this.refreshDue = false;
    this.commits.cancel();
    this.deferred.length = 0;
    this.queued.clear();
  }
  /**
   * The sign-in ended while edits wait for the grant. They are saved under the
   * account they were typed in, unless a Clear comes first. Returns false when
   * nothing waits. Call it while the editors still hold their rows.
   */
  goOnAlone(): boolean {
    if (!this.unsaved) return false;
    for (const change of [...this.queued].flatMap((batch) => batch.changes)) {
      try {
        promotions.get(change)?.();
      } catch {
        // The text is saved without its cards rather than not at all.
      }
      promotions.delete(change);
    }
    this.alone = true;
    this.commits.goOnAlone();
    return true;
  }
  /**
   * The edits a person typed into a box since the last clear or send of it, by
   * box, that are only in this page. Those before it belong to what was sent.
   */
  private typedEdits(): Map<string, { batch: Batch; change: Change }[]> {
    const edits = new Map<string, { batch: Batch; change: Change }[]>();
    const sealed = new Set<string>();
    for (const batch of [...this.queued].reverse()) {
      const sends = batch.changes.some(({ field }) => field === FENCES);
      for (const change of batch.changes) {
        const { field, key, value, authored } = change;
        const box = JSON.stringify([field, key]);
        const intent = composerWrites.get(change);
        if (field === FENCES || sealed.has(box) || intent === "host") continue;
        const typed =
          !sends &&
          typeof intent !== "object" &&
          rowHoldsInput(entry(value, field, key));
        if (!typed) sealed.add(box);
        else if (authored)
          edits.set(box, [...(edits.get(box) ?? []), { batch, change }]);
      }
    }
    return edits;
  }
  /** What each box shows of it, latest edit first applied. */
  unsavedBoxes(): readonly UnsavedBox[] {
    return [...this.typedEdits()].flatMap(([id, [{ change }]]) => {
      const row = entry(change.value, change.field, change.key);
      return row === null
        ? []
        : [
            {
              id,
              content: isJsonContent(row.content, 0) ? row.content : null,
              annotations: rowAnnotations(row),
            },
          ];
    });
  }
  /** Leaves every clear, receipt and settlement in the queue. */
  dropTypedEdits(): void {
    for (const { batch, change } of [...this.typedEdits().values()].flat())
      batch.changes.splice(batch.changes.indexOf(change), 1);
  }
  get owner(): string {
    return this.options.owner;
  }
  get refused(): boolean {
    return this.commits.refused;
  }
  get goesOnAlone(): boolean {
    return this.alone;
  }
  get unsaved(): boolean {
    return this.commits.unsaved;
  }
  private readonly conflicts = new Set<string>();
  constructor(private readonly options: JournalOptions) {
    this.lifetime = phoneDraftLifetime(options.local);
    this.prefix = recordMapStoragePrefix(
      recordMapStorageKey(options.name, options.owner),
    );
  }
  private key(field: string, key: string): string {
    return phoneDraftRowKey(this.options.name, this.options.owner, field, key);
  }
  private current(): boolean {
    return (
      (this.alone || this.options.admitted()) &&
      this.lifetime === phoneDraftLifetime(this.options.local)
    );
  }
  private raw(field: string, key: string): string | null {
    return readPhoneRow(this.options, field, key);
  }
  private erase(field: string, key: string): void {
    const { local, name } = this.options;
    const id = this.key(field, key);
    if (entry(local.getItem(name), field, key) !== null)
      local.setItem(id, "null");
    else local.removeItem(id);
  }
  private retired(id: string): boolean {
    const { owner, local } = this.options;
    const canonical = migratedLegacyComposerDraftId(id);
    return (
      !this.current() || local.getItem(retiredKey(owner, canonical)) !== null
    );
  }
  blocked(id: string): boolean {
    const canonical = migratedLegacyComposerDraftId(id);
    const key = stampDraftKey(this.options.owner, canonical);
    const pending = entry(this.raw(FENCES, key), FENCES, key);
    return (
      (pending !== null && pending.retract !== true) ||
      (this.options.name === COMPOSER_DRAFTS_KEY &&
        listedReceipt(this.options.local, this.options.owner, canonical)
          ?.localOnly === true) ||
      this.parseBatch(this.options.local.getItem(this.activeKey))?.changes.some(
        (change) =>
          change.field === FENCES &&
          change.key === key &&
          change.value !== null &&
          entry(change.value, FENCES, key)?.retract === false,
      ) === true ||
      this.retired(canonical)
    );
  }
  replacement(id: string): string {
    // A refused write can precede another edit made under its replacement.
    // Follow the writer's retired IDs to one successor so the later edit
    // updates the same recovery even if both IDs retired before Retry.
    let tail = id;
    let next = this.replacements.get(tail);
    while (next !== undefined) {
      if (!this.blocked(next)) return next;
      tail = next;
      next = this.replacements.get(tail);
    }
    const fresh = uuid();
    this.replacements.set(tail, fresh);
    return fresh;
  }
  private parseBatch(raw: string | null): Batch | null {
    if (raw === null) return null;
    const parsed = batchSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) throw new Error("Unreadable pending draft");
    const batch = parsed.data;

    const fields = new Set(this.options.fields);
    for (const change of batch.changes) {
      if (
        !fields.has(change.field) ||
        parseStampedDraftKey(change.key)?.owner !== this.options.owner
      )
        throw new Error("Invalid pending draft owner");
    }
    return batch;
  }
  // An older writer may have saved after the inventory check. Until
  // the first receipt lands we can refuse the entire delete. Afterwards
  // replay must keep the decision and the newer document's successor.
  private displacedListing(change: Change): boolean {
    if (change.field !== DRAFTS || change.value === null) return false;
    const row = entry(change.value, DRAFTS, change.key);
    const listed = row?.listed;
    if (
      !isFieldRecord(listed) ||
      listedReceiptId(this.options.owner, change.key, row) === null
    )
      return false;
    const existing = entry(this.raw(DRAFTS, change.key), DRAFTS, change.key);
    if (existing && existing.settled !== true) return false;
    const location = listed.location;
    if (
      typeof location !== "string" ||
      parseStampedDraftKey(location)?.owner !== this.options.owner
    )
      return true;
    const current = listedSource(this.options, location);
    return (
      current === null ||
      queueEditDraftFingerprint(current) !== listed.fingerprint
    );
  }

  // The newest store can eventually reach the previous revision with the
  // same content. Consume the exception during drain, after the actual row
  // has advanced, so even a replay of this batch closes it.
  private retireReplacement(change: Change): void {
    const { local, owner, name } = this.options;
    if (change.field !== DRAFTS || name !== COMPOSER_DRAFTS_KEY) return;
    const id =
      checkedId(change.before, change.key) ??
      entry(change.value, DRAFTS, change.key)?.sourceDraftId;
    if (typeof id !== "string") return;
    const marker = listedReceipt(local, owner, id);
    if (
      marker?.settled !== true ||
      typeof marker.replacementStoreId !== "string" ||
      typeof marker.location !== "string" ||
      parseStampedDraftKey(marker.location)?.owner !== owner
    )
      return;
    const source = listedSource(this.options, marker.location);
    const saved = entry(source, DRAFTS, marker.location);
    if (
      saved?.draftId === id &&
      phoneReplacedSelection(
        owner,
        marker.location,
        marker.replacementStoreId,
        saved,
      )
    )
      return;
    this.erase(DRAFTS, listedKey(owner, id));
  }

  // One active operation per account and record. Every holder finishes the
  // predecessor first, even a tab that was open before a crash. No later edit
  // can be committed between applying a batch and retiring its replay key.
  private drain(): void {
    const { local } = this.options;
    const batch = this.parseBatch(this.options.local.getItem(this.activeKey));
    if (batch === null) return;
    if (
      batch.lifetime === this.lifetime &&
      !batch.changes.some((change) => this.displacedListing(change))
    ) {
      for (const [index, change] of batch.changes.entries()) {
        this.write(change, batch.changes[index - 1]);
        this.retireReplacement(change);
        if (
          change.field !== DRAFTS ||
          checkedId(change.before, change.key) !== null
        )
          continue;
        const id = checkedId(change.value, change.key);
        if (
          id !== null &&
          checkedId(this.raw(DRAFTS, change.key), change.key) === id
        )
          releaseUnassignedCanvas(local, change.key, id);
      }
    }
    local.removeItem(this.activeKey);
  }
  private saveConflict(
    key: string,
    row: PreferenceFieldRecord,
    fresh: string,
  ): void {
    const id = this.key("conflict", key);
    const previous = this.options.local.getItem(id);
    const rows = previous === null ? {} : record(previous);
    if (rows === null) throw new Error("Unreadable recovered drafts");
    this.options.local.setItem(
      id,
      JSON.stringify({ ...rows, [fresh]: this.recoveredRow(row, fresh) }),
    );
    this.conflicts.add(key);
  }
  private recoveredRow(
    row: PreferenceFieldRecord,
    fresh: string,
  ): PreferenceFieldRecord {
    if (this.options.name === COMPOSER_DRAFTS_KEY)
      return freshDraft(row, fresh);
    const { draftEditId: _discarded, ...rest } = row;
    return {
      ...rest,
      draftId: fresh,
      hostRevision: 0,
      ownerHostId: null,
      generation: 1,
      syncedGeneration: 0,
    };
  }

  private installConflict(
    field: string,
    key: string,
    fresh: string,
    row: PreferenceFieldRecord,
  ): boolean {
    const { local } = this.options;
    const current = this.raw(field, key);
    const live =
      field === DRAFTS
        ? checkedId(current, key)
        : entry(current, field, key)?.draftId;
    if (field === MODAL && current !== null && typeof live !== "string")
      return false;
    if (
      typeof live === "string" &&
      live !== fresh &&
      (field === MODAL || !this.retired(live))
    )
      return false;
    if (live !== fresh && (field === MODAL || !this.blocked(fresh)))
      local.setItem(this.key(field, key), encode(field, key, row));
    return true;
  }
  private restoreConflict(key: string): boolean {
    const id = this.key("conflict", key);
    const { local } = this.options;
    const rows = record(local.getItem(id));
    if (rows === null) return false;
    const field = this.options.name === COMPOSER_DRAFTS_KEY ? DRAFTS : MODAL;
    for (const [fresh, row] of Object.entries(rows)) {
      if (!isFieldRecord(row) || row.draftId !== fresh)
        throw new Error("Unreadable recovered draft");
      if (!this.installConflict(field, key, fresh, row)) return false;
      const rest = Object.fromEntries(
        Object.entries(rows).filter(([k]) => k !== fresh),
      );
      if (Object.keys(rest).length === 0) local.removeItem(id);
      else local.setItem(id, JSON.stringify(rest));
      return true;
    }
    return false;
  }
  private isConflict(
    change: Change,
    row: PreferenceFieldRecord,
    current: string | null,
  ): boolean {
    // A fork carries its reserved ID in the value so crash replay makes
    // the same choice even without this writer's in-memory view.
    return (
      row.draftId === change.fresh &&
      current !== null &&
      entry(current, change.field, change.key)?.draftId !== change.fresh
    );
  }
  private remove({ field, key, before }: Change, current: string | null): void {
    if (current === before) this.erase(field, key);
    if (field === MODAL && (current !== before || this.restoreConflict(key)))
      this.refreshDue = true;
  }
  private preserveListedEdit(
    change: Change,
    previous: Change | undefined,
    current: string | null,
  ): boolean {
    const { key, value } = change;
    // A listed delete journals a conditional removal followed by an
    // empty row. If a writer outside the grant saved over the observed
    // row, the removal left that edit in place. Carry it past retirement
    // using the same successor even if this batch is replayed.
    if (
      current !== null &&
      change.before === null &&
      checkedId(value, key) === null &&
      previous?.field === DRAFTS &&
      previous.key === key &&
      previous.value === null
    ) {
      const prior = checkedId(previous.before, key);
      if (
        prior !== null &&
        checkedId(current, key) === prior &&
        this.blocked(prior)
      ) {
        const saved = entry(current, DRAFTS, key);
        if (saved !== null)
          this.options.local.setItem(
            this.key(DRAFTS, key),
            encode(DRAFTS, key, freshDraft(saved, change.fresh)),
          );
      }
      return true;
    }
    return false;
  }
  private writeListing(
    { field, key, value }: Change,
    current: string | null,
  ): boolean {
    const { local, owner } = this.options;
    if (
      field === DRAFTS &&
      value !== null &&
      listedReceiptId(owner, key, entry(value, field, key)) !== null
    ) {
      const prior = entry(current, field, key);
      if (prior === null || prior.settled === true)
        local.setItem(this.key(field, key), value);
      return true;
    }
    // A delayed submit or replay only knows the projected receipt.
    // Only settlement may remove a listing or its dispatch claim.
    if (
      field === FENCES &&
      receiptStatus(entry(current, field, key)) !== "ordinary"
    ) {
      this.refreshDue = true;
      return true;
    }
    return false;
  }
  private write(change: Change, previous: Change | undefined): void {
    const { local, owner } = this.options;
    const { field, key, value } = change;
    const id = this.key(field, key);
    const current = this.raw(field, key);
    if (this.writeListing(change, current)) return;
    if (value === null) {
      this.remove(change, current);
      return;
    }
    if (current === value) return;
    const stamped = parseStampedDraftKey(key);
    const row = entry(value, field, key);
    if (stamped?.owner !== owner || row === null)
      throw new Error("Invalid draft entry");
    if (this.isConflict(change, row, current)) {
      this.saveConflict(key, row, change.fresh);
      this.refreshDue = true;
      return;
    }
    if (field === DRAFTS) {
      if (this.preserveListedEdit(change, previous, current)) return;
      const next = this.compose(change, row, current);
      if (next !== null) local.setItem(id, encode(field, key, next));
    } else if (field === MODAL) {
      const next = this.modalChange(change, row, current);
      if (next !== null) local.setItem(id, encode(field, key, next));
    } else if (field !== FENCES || !this.retired(stamped.key)) {
      local.setItem(id, encode(field, key, row));
    }
  }
  private modalChange(
    change: Change,
    row: PreferenceFieldRecord,
    current: string | null,
  ): PreferenceFieldRecord | null {
    if (change.authored || current === change.before) return row;
    const saved = entry(current, change.field, change.key);
    return saved?.draftId === row.draftId ? this.caret(row, saved, true) : null;
  }
  private detach(
    change: Change,
    row: PreferenceFieldRecord,
    current: string | null,
    prior: string,
  ): PreferenceFieldRecord | null {
    const { key, before, fresh } = change;
    if (checkedId(current, key) !== prior) return null;
    const saved = entry(current, DRAFTS, key);
    // A sibling committed a distinct edit under D before the grant.
    if (saved !== null && differentDocument(saved, entry(before, DRAFTS, key)))
      return freshDraft(saved, fresh);
    return freshDraft(saved ?? row, null);
  }
  private hasOtherLiveRow(
    live: string | null,
    incoming: string | null,
    prior: string | null,
    replacement: string,
  ): boolean {
    // Later keystrokes queued before the first grant still carry the submitted
    // ID. They advance this writer's replacement, rather than displacing it.
    return (
      live !== null &&
      live !== replacement &&
      live !== incoming &&
      live !== prior &&
      !this.blocked(live)
    );
  }
  private draftIds(change: Change, current: string | null) {
    const { key, before } = change;
    const incoming = checkedId(change.value, key);
    const prior = checkedId(before, key);
    const live = checkedId(current, key);
    // A listed replica retract or a local-only delete leaves no permanent
    // fence. A queued edit based on the displaced document still needs a
    // fresh identity, even if the receipt has already settled.
    const displaced =
      incoming !== null &&
      incoming === prior &&
      live !== prior &&
      (!supportsExclusiveDraftWrites() ||
        listedReceipt(this.options.local, this.options.owner, incoming)
          ?.retract === true) &&
      // A held paste advances an existing conflict. Its identity is still
      // present even when another row occupies the editor's shared slot.
      storedReturnLocation(
        change,
        current,
        this.options.local.getItem(this.key("conflict", key)),
        incoming,
      ) !== "conflict";
    // A peer may have issued the delete after this window hydrated.
    // Include that receipt in the next host listing even though the new
    // edit already has its own identity.
    if (
      change.authored &&
      prior !== null &&
      prior !== incoming &&
      this.blocked(prior)
    )
      this.refreshDue = true;
    return { incoming, prior, live, displaced };
  }
  private preserveCompetingEdit(
    { key, fresh, authored }: Change,
    row: PreferenceFieldRecord,
    incoming: string | null,
    stale: boolean,
  ): void {
    // A stale caret must not make the next edit from that editor
    // look like typing into the sibling's newer document.
    if (!authored) return;
    // Hash settlement still belongs to the returned draft held in this
    // editor. Save its conflict without switching to the sibling's row.
    if (this.divergent.get(key) !== incoming || !this.holdsPaste(key))
      this.refreshDue = true;
    this.saveConflict(key, row, stale || incoming === null ? fresh : incoming);
  }
  private compose(
    change: Change,
    row: PreferenceFieldRecord,
    current: string | null,
  ): PreferenceFieldRecord | null {
    const { key, before, authored, fresh } = change;
    const { incoming, prior, live, displaced } = this.draftIds(change, current);
    const saved = entry(current, DRAFTS, key);
    if (displaced && !authored) return null;
    const stale = displaced || (incoming !== null && this.blocked(incoming));
    if (incoming === null && prior !== null && this.blocked(prior)) {
      return this.detach(change, row, current, prior);
    }
    if (this.hasOtherLiveRow(live, incoming, prior, fresh)) {
      this.preserveCompetingEdit(change, row, incoming, stale);
      return null;
    }
    // A caret captured before recovery carries the old document. It can
    // move only within that document, never reinstall it over a newer edit.
    if (!authored && !stale && current !== before)
      return this.caret(row, saved, true);
    if (!stale) return row;
    if (authored) {
      if (displaced) this.refreshDue = true;
      return freshDraft(row, fresh);
    }
    return this.caret(row, saved, live === fresh);
  }
  private caret(
    row: PreferenceFieldRecord,
    saved: PreferenceFieldRecord | null,
    replacement: boolean,
  ): PreferenceFieldRecord | null {
    if (saved === null || differentDocument(row, saved)) return null;
    const moved = { ...saved, selection: row.selection ?? null };
    return replacement ? moved : freshDraft(moved, null);
  }
  private recoverHeld(): boolean {
    const needed = this.options.local.getItem(this.activeKey) !== null;
    this.drain();
    let restored = false;
    for (const key of this.conflicts)
      if (this.restoreConflict(key)) restored = true;
    this.conflicts.clear();
    return needed || restored;
  }
  private collectConflicts(rows: Map<string, string>): void {
    for (const key of rows.keys()) {
      if (!key.startsWith(this.prefix)) continue;
      let tuple: unknown;
      try {
        tuple = JSON.parse(decodeURIComponent(key.slice(this.prefix.length)));
      } catch {
        continue;
      }
      if (
        Array.isArray(tuple) &&
        tuple[0] === "conflict" &&
        typeof tuple[1] === "string" &&
        parseStampedDraftKey(tuple[1])?.owner === this.options.owner
      )
        this.conflicts.add(tuple[1]);
    }
  }
  recover(
    rows: Map<string, string>,
    granted: boolean,
    looking: boolean,
  ): boolean {
    if (!this.current()) throw new Error("Draft storage was cleared");
    this.collectConflicts(rows);
    if (granted) {
      if (!this.applying) this.commits.commitGranted();
      return (
        this.recoverHeld() ||
        this.options.local.getItem(this.activeKey) !== null
      );
    }

    if (looking) return false;
    const active = this.parseBatch(rows.get(this.activeKey) ?? null);
    if (active !== null || this.conflicts.size > 0)
      this.commits.enqueue(
        () => {
          if (this.recoverHeld() || active !== null) this.refreshDue = true;
        },
        active === null ? new Set() : affectedIds(active),
      );
    return false;
  }
  stage(changes: Change[]): void {
    if (changes.length === 0) return;
    if (!this.current()) throw new Error("Draft storage was cleared");
    for (const change of changes) {
      if (change.field !== FENCES || change.value === null) continue;
      const id = parseStampedDraftKey(change.key)?.key;
      const row = entry(change.value, FENCES, change.key);
      const draft = changes.find(
        (other) =>
          other.field === DRAFTS && checkedId(other.before, other.key) === id,
      );
      if (row !== null && draft !== undefined)
        change.value = encode(FENCES, change.key, {
          ...row,
          location: draft.key,
        });
    }
    const batch: Batch = {
      lifetime: this.lifetime,
      changes,
    };
    this.deferred.push(batch);
  }
  // A refused append has no durable ID yet. A sibling may have retired
  // the previous replacement while this writer was waiting for Retry.
  private assignReplacements(changes: Change[]): void {
    for (const change of changes) {
      if (change.field !== DRAFTS) continue;
      const id = checkedId(change.value, change.key);
      if (id === null) continue;
      change.fresh = this.replacement(id);
    }
  }
  // Only a granted writer can decide which fields still apply. Record the
  // resolved bytes before applying them, so replay never increments twice.
  private resolve(change: Change): Change {
    const { field, key, before, value } = change;
    if ((field !== DRAFTS && field !== MODAL) || value === null) return change;
    const current = this.raw(field, key);
    const edit = entry(value, field, key);
    if (!edit || typeof edit.draftId !== "string") return change;
    if (returnedChanges.has(change))
      return this.resolveReturn(change, edit.draftId, current);
    if (current === before || current === value) return change;
    const latest = entry(current, field, key);
    const base = entry(before, field, key);
    if (field === MODAL && latest?.draftId !== edit.draftId)
      return this.displacedModal(change, edit, base, current);
    if (
      !base ||
      !latest ||
      !this.sameLiveDraft(field, edit.draftId, base, latest)
    )
      return change;
    return this.resolveEdit(change, { base, edit, latest }, current);
  }

  // The predecessor may have finished the return and recorded more
  // typing, or a sibling may have filled this slot while the grant waited.
  private resolveReturn(
    change: Change,
    draftId: string,
    current: string | null,
  ): Change {
    const { key } = change;
    if (
      storedReturnLocation(
        change,
        current,
        this.options.local.getItem(this.key("conflict", key)),
        draftId,
      ) !== null
    ) {
      this.refreshDue = true;
      return { ...change, before: current, value: current };
    }
    if (current === null || current === change.before) return change;
    this.refreshDue = true;
    this.divergent.set(key, draftId);
    return { ...change, before: current, fresh: draftId };
  }

  private displacedModal(
    change: Change,
    edit: PreferenceFieldRecord,
    base: PreferenceFieldRecord | null,
    current: string | null,
  ): Change {
    this.refreshDue = true;
    // A metadata change alone cannot bring back deleted text or replace
    // a different draft at this location.
    if (
      this.divergent.has(change.key) ||
      differentDocument(edit, base) ||
      JSON.stringify(edit.captures) !== JSON.stringify(base?.captures)
    )
      return this.forkChange({ ...change, before: current }, edit);
    return { ...change, before: current, value: current };
  }

  private sameLiveDraft(
    field: string,
    id: string,
    base: PreferenceFieldRecord,
    latest: PreferenceFieldRecord,
  ): boolean {
    return (
      id === base.draftId &&
      id === latest.draftId &&
      (field !== DRAFTS || !this.blocked(id))
    );
  }

  private resolveEdit(
    change: Change,
    {
      base,
      edit,
      latest,
    }: {
      base: PreferenceFieldRecord;
      edit: PreferenceFieldRecord;
      latest: PreferenceFieldRecord;
    },
    current: string | null,
  ): Change {
    const { field, key } = change;
    const fork = this.divergent.get(key);
    const updated =
      fork === undefined
        ? rebasePhoneDraft(base, edit, latest, this.options.owner)
        : null;
    if (
      updated === null &&
      !this.refreshDue &&
      field === DRAFTS &&
      change.authored &&
      isConcurrentTyping(base, edit, latest)
    )
      return change;
    this.refreshDue = true;
    if (updated !== null)
      return { ...change, before: current, value: encode(field, key, updated) };
    return this.forkChange(change, edit);
  }

  private forkChange(change: Change, edit: PreferenceFieldRecord): Change {
    // Edits made against the same stale view advance a single conflict.
    const { field, key } = change;
    const fresh = this.divergent.get(key) ?? uuid();
    this.divergent.set(key, fresh);
    return {
      ...change,
      fresh,
      value: encode(field, key, this.recoveredRow(edit, fresh)),
    };
  }

  stillObserved(key: string, prior: string): boolean {
    return (
      this.current() &&
      parseStampedDraftKey(key)?.owner === this.options.owner &&
      this.options.local.getItem(this.activeKey) === null &&
      this.raw(DRAFTS, key) === prior
    );
  }

  /** Another box's words that did not fit wait for the room a delete makes. */
  private freeToDelete(id: string): boolean {
    return (
      !this.unsaved || (isWebApp() && this.refused && !this.commits.holds(id))
    );
  }

  private stillListed(
    key: string,
    prior: string,
    current: () => boolean,
  ): boolean {
    return current() && this.current() && this.raw(DRAFTS, key) === prior;
  }

  /** On the website: the receipt alone hides the text and keeps its room. */
  private emptied(key: string, prior: string, cleared: object): Change[] {
    if (!isWebApp()) return [];
    const row = encode(DRAFTS, key, clearedByDelete(cleared));
    return [phoneDraftChange({ field: DRAFTS, key }, row, prior, prior)];
  }

  deleteListed(
    { key, id, prior }: { key: string; id: string; prior: string },
    cleared: object,
    receipts: Record<string, object>,
    current: () => boolean,
  ): false | { completion: Promise<boolean> } {
    const { owner } = this.options;
    if (
      !this.current() ||
      !this.freeToDelete(id) ||
      parseStampedDraftKey(key)?.owner !== owner
    )
      return false;
    this.drain();
    if (checkedId(prior, key) !== id || this.blocked(id)) return false;
    const selection = listedSelection(prior, key, id, receipts[id]);
    if (selection === "invalid") return false;
    const conditional = selection !== "ordinary";
    // A local selection has no remote receipt. Its settled mask protects
    // the shared slot from exactly the same older writers as a retract.
    if (selection === "local")
      receipts[id] = { settled: true, localOnly: true };
    const changes = this.listedReceipts(
      { key, id, prior },
      cleared,
      receipts,
      conditional,
    );
    if (!changes) return false;
    if (!conditional) {
      const location = { field: DRAFTS, key };
      changes.push(
        phoneDraftChange(location, null, prior, prior),
        phoneDraftChange(
          location,
          encode(DRAFTS, key, { ...cleared }),
          null,
          null,
        ),
      );
    }
    if (!this.stillListed(key, prior, current)) return false;
    // A recovered successor that has not yet acquired a slot cannot
    // safely be deleted by a second conditional removal.
    if (conditional && listedSource(this.options, key) !== prior) return false;
    if (conditional) changes.unshift(...this.emptied(key, prior, cleared));
    let installed = false;
    this.appendOrDelete(changes);
    const completion = this.commits.finishAppended(
      () => {
        this.drain();
        installed =
          selection === "local"
            ? listedReceipt(this.options.local, owner, id)?.localOnly === true
            : !conditional ||
              this.raw(FENCES, stampDraftKey(owner, id)) !== null;
        this.refreshDue = true;
      },
      new Set([id, ...Object.keys(receipts)]),
    );
    return { completion: completion.then((saved) => saved && installed) };
  }

  private listedReceipts(
    { key, id, prior }: { key: string; id: string; prior: string },
    cleared: object,
    receipts: Record<string, object>,
    conditional: boolean,
  ): Change[] | null {
    const { owner } = this.options;
    const changes: Change[] = [];
    for (const [draftId, receipt] of Object.entries(receipts)) {
      const fence = stampDraftKey(owner, draftId);
      if (this.raw(FENCES, fence) !== null) return null;
      const listed =
        conditional && draftId === id
          ? {
              id,
              replicaRevision: entry(prior, DRAFTS, key)?.hostRevision ?? null,
              location: key,
              lifetime: this.lifetime,
              fingerprint: queueEditDraftFingerprint(prior),
              document: listedDocument(prior, key),
              successor: uuid(),
              // The retirement key outlives the editor's display snapshots.
              cleared: clearedByDelete(cleared),
            }
          : null;
      const location =
        listed === null
          ? { field: FENCES, key: fence }
          : { field: DRAFTS, key: listedKey(owner, id) };
      const value = encode(location.field, location.key, {
        ...receipt,
        location: key,
        ...(listed === null ? {} : { listed }),
      });
      changes.push(phoneDraftChange(location, value, null, null));
    }
    return changes;
  }

  // The account grant is already held. Finish earlier work (including
  // edits made while waiting for the grant) before looking for a receipt.
  restore(
    address: string,
    scope: readonly string[],
    build: () => {
      row: PreferenceFieldRecord;
      undo: (() => void) | undefined;
    } | null,
    {
      current,
      retry,
      onRecovery,
      onCommitted,
    }: {
      current: () => boolean;
      retry: () => void;
      onRecovery?: () => void;
      onCommitted?: (() => void) | undefined;
    },
  ):
    | { status: "restored" | "unacknowledged"; draftId: string | null }
    | "refused" {
    const { owner, name, refresh } = this.options;
    const admitted = () => this.current() && current();
    if (name !== COMPOSER_DRAFTS_KEY || !admitted()) return "refused";
    const key = stampDraftKey(owner, address);
    const marker = receiptKey(owner, scope);
    const ids = new Set<string>();
    let recoveryCallback: (() => void) | undefined;
    try {
      this.commits.commitGranted();
      this.drain();
      refresh();
      if (!admitted() || this.unsaved) return "refused";
      const receipt = entry(this.raw(DRAFTS, marker), DRAFTS, marker);
      const before = this.raw(DRAFTS, key);
      const id = checkedId(before, key);
      if (receipt?.restored === true) {
        onCommitted?.();
        return {
          status: "unacknowledged",
          draftId: receipt.restoredId === id ? id : null,
        };
      }
      if (id !== null) ids.add(id);
      const built = build();
      if (!built || typeof built.row.draftId !== "string") return "refused";
      const fresh = built.row.draftId;
      ids.add(fresh);
      const change = phoneDraftChange(
        { field: DRAFTS, key },
        encode(DRAFTS, key, built.row),
        before,
        before,
      );
      recoveryCallback = onRecovery;
      if (
        !this.appendRestore(change, receiptChange(marker, fresh), current, {
          undo: built.undo,
          onCommitted,
        })
      )
        return "refused";
      this.drain();
      refresh();
      if (!this.canInstall(key, change.value, current)) return "refused";
      return { status: "restored", draftId: fresh };
    } catch {
      this.retryRestore(ids, retry, recoveryCallback);
      return "refused";
    }
  }

  private retryRestore(
    ids: ReadonlySet<string>,
    retry: () => void,
    onRecovery: (() => void) | undefined,
  ): void {
    if (!this.current()) return;
    // A failed predecessor already has a Retry action. Otherwise the
    // active batch may be durable, so recover it before waking the driver.
    if (!this.unsaved) {
      this.commits.deferRecovery(() => {
        this.drain();
        this.refreshDue = true;
      }, ids);
    }
    onRecovery?.();
    void this.commits.afterRetry().then((saved) => {
      if (saved && this.current()) retry();
    });
  }

  private appendRestore(
    change: Change,
    receipt: Change,
    current: () => boolean,
    {
      undo,
      onCommitted,
    }: {
      undo: (() => void) | undefined;
      onCommitted: (() => void) | undefined;
    },
  ): boolean {
    let staged = false;
    try {
      if (!this.canInstall(change.key, change.before, current)) return false;
      this.append([change, receipt]);
      staged = true;
      return true;
    } finally {
      // Publication can fail after the receipt is durable. Only an
      // uncommitted restore may put the prompt back in the send queue.
      if (staged) onCommitted?.();
      else {
        const active = this.options.local.getItem(this.activeKey);
        if (active === null) undo?.();
        else if (
          this.parseBatch(active)?.changes.some(
            (item) => item.key === receipt.key && item.value === receipt.value,
          )
        )
          onCommitted?.();
      }
    }
  }

  private canInstall(
    key: string,
    before: string | null,
    current: () => boolean,
  ) {
    return (
      current() &&
      this.current() &&
      !this.unsaved &&
      before === this.raw(DRAFTS, key)
    );
  }

  private guardedWrite(change: Change, undo: boolean): Change | Change[] {
    const { owner, local } = this.options;
    const { key, value, before } = change;
    const physical = storedRow(this.options, DRAFTS, key);
    const restored =
      physical === null ? null : undoProjection(local, owner, key, physical);
    const source = restored ?? physical;
    const current =
      source === null ? null : applyListing(local, owner, key, source);
    if (
      (current !== before && current !== value) ||
      (!undo &&
        phoneReplicaHidden(local, owner, key, entry(value, DRAFTS, key)))
    ) {
      this.refreshDue = true;
      return [];
    }
    if (!undo && restored === null) return this.resolve(change);
    if (physical === null || value === null) {
      this.refreshDue = true;
      return [];
    }
    const slot = receiptKey(owner, ["undo", key]);
    const projected = encode(DRAFTS, slot, {
      source: queueEditDraftFingerprint(physical),
      sourceDraftId: checkedId(before, key),
      lifetime: this.lifetime,
      value,
    });
    this.refreshDue = true;
    return [
      phoneDraftChange(
        { field: DRAFTS, key: slot },
        projected,
        this.raw(DRAFTS, slot),
        null,
      ),
    ];
  }

  // Materialize a routed submission under the grant. Even an older reader
  // can replay this exact remove and install without re-deciding the edit.
  private resolveBatch(batch: Batch): Change[] {
    return batch.changes.flatMap((change) => {
      const { field, key, before, value } = change;
      const intent = composerWrites.get(change);
      if (field !== DRAFTS || !intent) return this.resolve(change);
      if (intent === "host" || intent === "undo")
        return this.guardedWrite(change, intent === "undo");
      const current = this.raw(field, key);
      const prior = intent.clearAndRetire;
      if (checkedId(before, key) !== prior || checkedId(value, key) !== null)
        return this.resolve(change);
      const saved = entry(current, field, key);
      if (saved === null || checkedId(current, key) !== prior) {
        this.refreshDue = true;
        return [];
      }
      const changed = differentDocument(saved, entry(before, field, key));
      if (changed) this.refreshDue = true;
      const replacement = changed
        ? encode(field, key, freshDraft(saved, this.replacement(prior)))
        : value;
      return [
        phoneDraftChange({ field, key }, null, current, current),
        phoneDraftChange({ field, key }, replacement, null, null),
      ];
    });
  }

  private append(changes: Change[]): void {
    this.options.local.setItem(
      this.activeKey,
      JSON.stringify({ lifetime: this.lifetime, changes }),
    );
  }

  /**
   * Records `changes` for {@link drain}. When the website has no room for that,
   * a deletion is made at once: it is what makes room. If the page ends half
   * way, the draft's computer still has it and lists it again.
   */
  private appendOrDelete(changes: Change[]): void {
    try {
      this.append(changes);
    } catch (error) {
      if (!isWebApp() || !storageIsFull(error) || !onlyDeletes(changes))
        throw error;
      const receipts = changes.filter(isReceipt);
      const rows = changes.filter((change) => !isReceipt(change));
      for (const [index, change] of [...rows, ...receipts].entries()) {
        this.write(change, rows[index - 1]);
        this.retireReplacement(change);
      }
    }
  }

  flush(): void {
    for (const batch of this.deferred.splice(0)) {
      const ids = affectedIds(batch);
      let durable = false;
      this.queued.add(batch);
      const commit = () => {
        this.applying = true;
        try {
          if (!durable) {
            this.drain();
            for (const change of batch.changes) promotions.get(change)?.();
            this.assignReplacements(batch.changes);
            const changes = this.resolveBatch(batch);
            for (const change of batch.changes) {
              if (change.field !== DRAFTS || !returnedChanges.has(change))
                continue;
              const id = checkedId(change.value, change.key);
              if (id !== null)
                changes.push(
                  receiptChange(
                    sandboxReceipt(this.options.owner, change.key, id),
                    id,
                  ),
                );
            }
            this.appendOrDelete(changes);
            durable = true;
            this.queued.delete(batch);
          }
          this.drain();
        } catch (error) {
          if (!notWorthKeeping(batch, error)) throw error;
          if (durable) this.options.local.removeItem(this.activeKey);
          this.queued.delete(batch);
        } finally {
          this.applying = false;
        }
      };
      const followUp = placingFollowUp;
      if (
        followUp &&
        batch.changes.some(
          (change) => change.field === DRAFTS && change.key === followUp.key,
        )
      ) {
        placingFollowUp = null;
        this.commits.enqueue({ commit, report: followUp.report }, ids);
      } else {
        this.commits.enqueue(commit, ids);
      }
    }
  }
  private admitSettlement(
    draftId: string,
    originals: readonly string[],
    { hostId, retract, unsupported, checked, receiptId }: PhoneDeleteSettlement,
  ): Map<string, PreferenceFieldRecord> | null {
    // A peer can issue while an unsupported answer waits for the writer.
    // Validate every alias before retiring or removing any of them.
    const { owner, local } = this.options;
    const fences = new Map<string, PreferenceFieldRecord>();
    let rejected = false;
    for (const id of [draftId, ...originals]) {
      const key = stampDraftKey(owner, id);
      const fence = entry(this.raw(FENCES, key), FENCES, key);
      if (fence === null) continue;
      const evidence = settlementEvidence(
        fence,
        { checked, unsupported, retract, aliases: originals.length },
        () => local.getItem(retiredKey(owner, id)),
      );
      if (evidence === "invalid") return null;
      if (evidence === "conflict") rejected = true;
      if (
        fence.hostId !== hostId ||
        fence.receiptId !== receiptId ||
        (fence.retract === true) !== retract ||
        (unsupported && receiptStatus(fence) === "issued")
      )
        return null;
      fences.set(key, fence);
    }
    if (rejected) {
      this.refreshDue = true;
      return fences;
    }
    if (fences.size > 0 && !retract && !this.retired(draftId)) {
      const listed = fences.get(stampDraftKey(owner, draftId))?.listed;
      local.setItem(retiredKey(owner, draftId), retirementValue(listed));
    }
    return fences;
  }
  private settleListing(
    key: string,
    fence: PreferenceFieldRecord,
    retract: boolean,
  ) {
    const { local } = this.options;
    const slot = this.key(DRAFTS, key);
    if (retract) {
      // Suppress only the retracted replica, never its next revision.
      local.setItem(slot, encode(DRAFTS, key, { ...fence, settled: true }));
      return;
    }
    if (
      fence.conflict === true &&
      typeof fence.replacementStoreId === "string" &&
      isFieldRecord(fence.listed)
    ) {
      // Replace the receipt atomically. This no longer masks a row or
      // authorizes dispatch. Only the exact predecessor can use it.
      local.setItem(
        slot,
        encode(DRAFTS, key, {
          settled: true,
          replacementStoreId: fence.replacementStoreId,
          previous: fence.checked,
          location: fence.location,
          lifetime: this.lifetime,
          document: fence.listed.document,
        }),
      );
      return;
    }
    this.erase(DRAFTS, key);
  }
  settle(
    draftId: string,
    settlement: PhoneDeleteSettlement,
    originals: readonly string[],
    done: () => void,
  ): void {
    const { local, owner } = this.options;
    this.commits.enqueue(
      () => {
        if (!this.current()) return;
        this.drain();
        const fences = this.admitSettlement(draftId, originals, settlement);
        if (fences === null) return;
        const { retract } = settlement;
        let restored = false;
        for (const [original, fence] of fences) {
          if (isFieldRecord(fence.listed)) {
            // A conflict releases only this selection. A committed delete
            // projects through its retirement marker. Neither owns the
            // original slot, where an older writer may have saved text.
            const selectedId = listedReceiptId(
              owner,
              listedKey(owner, draftId),
              fence,
            );
            if (selectedId === null) {
              this.erase(FENCES, original);
            } else {
              const key = listedKey(owner, selectedId);
              this.settleListing(key, fence, retract);
            }
            continue;
          }
          if (
            typeof fence.location === "string" &&
            parseStampedDraftKey(fence.location)?.owner === owner
          ) {
            const location = fence.location;
            const current = this.raw(DRAFTS, location);
            const row = entry(current, DRAFTS, location);
            if (
              !retract &&
              row !== null &&
              checkedId(current, location) === draftId
            )
              local.setItem(
                this.key(DRAFTS, location),
                encode(DRAFTS, location, freshDraft(row, null)),
              );
            if (!retract && this.restoreConflict(location)) restored = true;
          }
          this.erase(FENCES, original);
        }
        done();
        if (restored) this.refreshDue = true;
      },
      new Set([draftId]),
    );
  }
}

export function phoneDraftChange(
  location: { field: string; key: string },
  value: string | null,
  before: string | null,
  projected: string | null,
): Change {
  const { field, key } = location;
  const row = entry(value, field, key);
  const previous = entry(projected, field, key);
  const authored =
    row !== null &&
    (differentDocument(row, previous) ||
      (field === MODAL &&
        (row.draftId !== previous?.draftId ||
          row.generation !== previous.generation)));
  const change = { field, key, value, before, authored, fresh: uuid() };
  if (composerWrite) composerWrites.set(change, composerWrite);
  if (field === DRAFTS && promotion && row?.draftId === promotion.draftId)
    promotions.set(change, promotion.prepare);
  if (
    (field === MODAL || field === DRAFTS) &&
    installingReturn !== null &&
    row?.draftId === installingReturn
  )
    returnedChanges.add(change);
  return change;
}
