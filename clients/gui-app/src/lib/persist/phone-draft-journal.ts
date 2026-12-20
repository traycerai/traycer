import { v4 as uuid } from "uuid";
import { z } from "zod";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  type ChatDraftAddress,
} from "@traycer-clients/shared/chat-draft-address";
import {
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
type ComposerWrite = "host" | { readonly clearAndRetire: string };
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
function receiptKey(owner: string, scope: readonly string[]): string {
  return stampDraftKey(owner, ":restore:" + JSON.stringify(scope));
}

function receiptChange(key: string, restoredId: string): Change {
  return phoneDraftChange(
    { field: DRAFTS, key },
    encode(DRAFTS, key, { restored: true, restoredId }),
    null,
    null,
  );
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
  row: PreferenceFieldRecord,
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
    if (change.field === FENCES) {
      const stamp = parseStampedDraftKey(change.key);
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

function readPhoneRow(
  { local, name, owner }: Pick<JournalOptions, "local" | "name" | "owner">,
  field: string,
  key: string,
): string | null {
  const current = local.getItem(phoneDraftRowKey(name, owner, field, key));
  if (current !== null) return current === "null" ? null : current;
  const legacy = entry(local.getItem(name), field, key);
  return legacy === null ? null : encode(field, key, legacy);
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

interface JournalOptions {
  readonly local: Storage;
  readonly name: string;
  readonly owner: string;
  readonly fields: readonly string[];
  readonly refresh: () => void;
  readonly admitted: () => boolean;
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
      if (!this.refreshDue) return;
      if (this.current()) this.options.refresh();
      for (const key of this.divergent.keys()) {
        if (!this.holdsPaste(key)) this.divergent.delete(key);
      }
      this.refreshDue = false;
    },
  );
  private readonly replacements = new Map<string, string>();
  private readonly deferred: Batch[] = [];
  private applying = false;
  private get activeKey(): string {
    return this.key("pending", "active");
  }
  cancel(): void {
    this.refreshDue = false;
    this.commits.cancel();
    this.deferred.length = 0;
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
      this.options.admitted() &&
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
  // One active operation per account and record. Every holder finishes the
  // predecessor first, even a tab that was open before a crash. No later edit
  // can be committed between applying a batch and retiring its replay key.
  private drain(): void {
    const { local } = this.options;
    const batch = this.parseBatch(this.options.local.getItem(this.activeKey));
    if (batch === null) return;
    if (batch.lifetime === this.lifetime) {
      for (const change of batch.changes) {
        this.write(change);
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
  private write(change: Change): void {
    const { local, owner } = this.options;
    const { field, key, value } = change;
    const id = this.key(field, key);
    const current = this.raw(field, key);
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
  private compose(
    change: Change,
    row: PreferenceFieldRecord,
    current: string | null,
  ): PreferenceFieldRecord | null {
    const { key, before, authored, fresh } = change;
    const incoming = checkedId(change.value, key);
    const prior = checkedId(before, key);
    const live = checkedId(current, key);
    const saved = entry(current, DRAFTS, key);
    const stale = incoming !== null && this.blocked(incoming);
    if (incoming === null && prior !== null && this.blocked(prior)) {
      return this.detach(change, row, current, prior);
    }
    if (this.hasOtherLiveRow(live, incoming, prior, fresh)) {
      // A stale caret must not make the next edit from that editor
      // look like typing into the sibling's newer document.
      if (authored) {
        // Hash settlement still belongs to the returned draft held in this
        // editor. Save its conflict without switching to the sibling's row.
        if (this.divergent.get(key) !== incoming || !this.holdsPaste(key))
          this.refreshDue = true;
        this.saveConflict(
          key,
          row,
          stale || incoming === null ? fresh : incoming,
        );
      }
      return null;
    }
    // A caret captured before recovery carries the old document. It can
    // move only within that document, never reinstall it over a newer edit.
    if (!authored && !stale && current !== before)
      return this.caret(row, saved, true);
    if (!stale) return row;
    if (authored) return freshDraft(row, fresh);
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
  recover(rows: Map<string, string>, granted: boolean): boolean {
    if (!this.current()) throw new Error("Draft storage was cleared");
    this.collectConflicts(rows);
    if (granted) {
      if (!this.applying) this.commits.commitGranted();
      return (
        this.recoverHeld() ||
        this.options.local.getItem(this.activeKey) !== null
      );
    }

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

  deleteListed(
    { key, id, prior }: { key: string; id: string; prior: string },
    cleared: object,
    receipts: Record<string, object>,
    current: () => boolean,
  ): false | { completion: Promise<boolean> } {
    const { owner } = this.options;
    if (
      !this.current() ||
      this.unsaved ||
      parseStampedDraftKey(key)?.owner !== owner
    )
      return false;
    this.drain();
    if (checkedId(prior, key) !== id || this.blocked(id)) return false;
    const changes: Change[] = [];
    for (const [draftId, receipt] of Object.entries(receipts)) {
      const fence = stampDraftKey(owner, draftId);
      if (this.raw(FENCES, fence) !== null) return false;
      const value = encode(FENCES, fence, { ...receipt, location: key });
      changes.push(
        phoneDraftChange({ field: FENCES, key: fence }, value, null, null),
      );
    }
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
    if (!this.canInstall(key, prior, current)) return false;
    this.append(changes);
    const completion = this.commits.finishAppended(
      () => {
        this.drain();
        this.refreshDue = true;
      },
      new Set([id, ...Object.keys(receipts)]),
    );
    return { completion };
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
    { current, retry }: { current: () => boolean; retry: () => void },
  ):
    | { status: "restored" | "unacknowledged"; draftId: string | null }
    | "refused" {
    const { owner, name, refresh } = this.options;
    if (name !== COMPOSER_DRAFTS_KEY || !this.current() || !current())
      return "refused";
    const key = stampDraftKey(owner, address);
    const marker = receiptKey(owner, scope);
    const ids = new Set<string>();
    try {
      this.commits.commitGranted();
      this.drain();
      refresh();
      if (!this.current() || !current() || this.unsaved) return "refused";
      const receipt = entry(this.raw(DRAFTS, marker), DRAFTS, marker);
      const before = this.raw(DRAFTS, key);
      const id = checkedId(before, key);
      if (receipt?.restored === true) {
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
      if (
        !this.appendRestore(
          change,
          receiptChange(marker, fresh),
          current,
          built.undo,
        )
      )
        return "refused";
      this.drain();
      refresh();
      if (!this.canInstall(key, change.value, current)) return "refused";
      return { status: "restored", draftId: fresh };
    } catch {
      this.retryRestore(ids, retry);
      return "refused";
    }
  }

  private retryRestore(ids: ReadonlySet<string>, retry: () => void): void {
    if (!this.current()) return;
    // A failed predecessor already has a Retry action. Otherwise the
    // active batch may be durable, so recover it before waking the driver.
    if (!this.unsaved) {
      this.commits.deferRecovery(() => {
        this.drain();
        this.refreshDue = true;
      }, ids);
    }
    void this.commits.afterRetry().then((saved) => {
      if (saved && this.current()) retry();
    });
  }

  private appendRestore(
    change: Change,
    receipt: Change,
    current: () => boolean,
    undo: (() => void) | undefined,
  ): boolean {
    let staged = false;
    try {
      if (!this.canInstall(change.key, change.before, current)) return false;
      this.append([change, receipt]);
      staged = true;
      return true;
    } finally {
      if (!staged && this.options.local.getItem(this.activeKey) === null)
        undo?.();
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

  // Materialize a routed submission under the grant. Even an older reader
  // can replay this exact remove and install without re-deciding the edit.
  private resolveBatch(batch: Batch): Change[] {
    return batch.changes.flatMap((change) => {
      const { field, key, before, value } = change;
      const intent = composerWrites.get(change);
      if (field !== DRAFTS || !intent) return this.resolve(change);
      const current = this.raw(field, key);
      if (intent === "host") {
        if (before === current || value === current)
          return this.resolve(change);
        this.refreshDue = true;
        return [];
      }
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

  flush(): void {
    for (const batch of this.deferred.splice(0)) {
      const ids = affectedIds(batch);
      let durable = false;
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
            this.append(changes);
            durable = true;
          }
          this.drain();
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
  settle(
    draftId: string,
    retract: boolean,
    originals: readonly string[],
    done: () => void,
  ): void {
    const { local, owner } = this.options;
    this.commits.enqueue(
      () => {
        if (!this.current()) return;
        this.drain();
        const key = stampDraftKey(owner, draftId);
        const keys = [key, ...originals.map((id) => stampDraftKey(owner, id))];
        if (!retract && !this.retired(draftId))
          local.setItem(retiredKey(owner, draftId), "1");
        let restored = false;
        for (const original of keys) {
          const fence = entry(this.raw(FENCES, original), FENCES, original);
          if (fence === null) continue;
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
