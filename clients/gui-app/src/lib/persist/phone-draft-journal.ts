import { v4 as uuid } from "uuid";
import { z } from "zod";
import { chatDraftAddressFromKey } from "@traycer-clients/shared/chat-draft-address";
import {
  persistedComposerDraftId,
  migratedLegacyComposerDraftId,
} from "@traycer-clients/shared/legacy-composer-draft-id";
import {
  COMPOSER_DRAFTS_KEY,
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
import { PhoneDraftCommits } from "./phone-draft-commits";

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

export const phoneDraftLifetimeKey = persistKey("phone-draft-lifetime");
function phoneDraftLifetime(local: Storage): string {
  const key = local.getItem(phoneDraftLifetimeKey);
  if (key?.startsWith("clearing:"))
    throw new Error("Draft storage clear is incomplete");
  return key ?? "initial";
}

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
  private readonly commits = new PhoneDraftCommits(
    () => this.current(),
    () => {
      if (!this.refreshDue) return;
      if (this.current()) this.options.refresh();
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
    const { local, name } = this.options;
    const current = local.getItem(this.key(field, key));
    if (current !== null) return current === "null" ? null : current;
    const legacy = entry(local.getItem(name), field, key);
    return legacy === null ? null : encode(field, key, legacy);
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
      for (const change of batch.changes) this.write(change);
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
      JSON.stringify({ ...rows, [fresh]: freshDraft(row, fresh) }),
    );
    this.conflicts.add(key);
  }
  private restoreConflict(key: string): boolean {
    const id = this.key("conflict", key);
    const { local } = this.options;
    const rows = record(local.getItem(id));
    if (rows === null) return false;
    const current = this.raw(DRAFTS, key);
    const live = checkedId(current, key);
    for (const [fresh, row] of Object.entries(rows)) {
      if (!isFieldRecord(row) || row.draftId !== fresh)
        throw new Error("Unreadable recovered draft");
      if (live !== null && live !== fresh && !this.retired(live)) return false;
      if (live !== fresh && !this.blocked(fresh))
        local.setItem(this.key(DRAFTS, key), encode(DRAFTS, key, row));
      const rest = Object.fromEntries(
        Object.entries(rows).filter(([k]) => k !== fresh),
      );
      if (Object.keys(rest).length === 0) local.removeItem(id);
      else local.setItem(id, JSON.stringify(rest));
      return true;
    }
    return false;
  }
  private write(change: Change): void {
    const { local, owner, name } = this.options;
    const { field, key, value, before } = change;
    const id = this.key(field, key);
    const current = this.raw(field, key);
    if (current === value) return;
    if (value === null) {
      if (current === before) this.erase(field, key);
      return;
    }
    const stamped = parseStampedDraftKey(key);
    const row = entry(value, field, key);
    if (stamped?.owner !== owner || row === null)
      throw new Error("Invalid draft entry");
    if (name === COMPOSER_DRAFTS_KEY && field === DRAFTS) {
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
      if (authored)
        this.saveConflict(
          key,
          row,
          stale || incoming === null ? fresh : incoming,
        );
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
  flush(): void {
    for (const batch of this.deferred.splice(0)) {
      const ids = affectedIds(batch);
      let durable = false;
      this.commits.enqueue(() => {
        this.applying = true;
        try {
          if (!durable) {
            this.drain();
            this.assignReplacements(batch.changes);
            this.options.local.setItem(this.activeKey, JSON.stringify(batch));
            durable = true;
          }
          this.drain();
        } finally {
          this.applying = false;
        }
      }, ids);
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
  return { field, key, value, before, authored, fresh: uuid() };
}
