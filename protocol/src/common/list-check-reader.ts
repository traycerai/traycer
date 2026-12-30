import type { SandboxPatchCounts } from "./list-volume";
import { canonicalJsonSha256 } from "../environment/canonical-sha256";
import {
  CHECK_BODY_BYTES,
  HINT_COUNT,
  LIST_CHECK_HEADER,
  LIST_CHECK_REVISION,
  LIST_CHECK_ROUTES,
  LIST_CHECK_UNSUPPORTED,
  LIST_ROW_TAG_LENGTH,
  canonicalJsonStringify,
  listAnswerDigest,
  listCheckAnswerSchemas,
  listCheckRequestSchemas,
  listRowTag,
  type ListCheckOperation,
} from "./list-check";

export interface ListCheckScope {
  operation: ListCheckOperation;
  /** Origin including any deployment prefix. */
  service: string;
  /** Caller, principal, viewer, team and credential generation. Never a token. */
  authority: readonly (string | number | null)[];
  query: object;
}

export type ListCheckAttempt =
  | { kind: "ordinary"; recovery: boolean }
  | {
      kind: "conditional";
      method: "POST";
      path: string;
      redirect: "manual";
      body: string;
    };

export type ListCheckResponse =
  | { kind: "response"; status: number; body: unknown; hint: string | null }
  | { kind: "unsupported" }
  | { kind: "wait"; resume: () => Promise<void> };

export type ListCheckFallback =
  | "evicted"
  | "oversize"
  | "whole"
  | "unsupported"
  | "invalid";

export interface ListCheckRead<T> {
  scope: ListCheckScope;
  /** Strictly increasing per scope, reserved before any caller awaits.
   * Omit when entry into read() already determines the start order. */
  order?: number;
  /** The owner's existing delivery guard, including cancellation and ordering. */
  current(): boolean;
  /** Call dispatch immediately before sending. A false result forbids the
   * send. Return wait only for a waitable refusal BEFORE dispatch. Throw
   * ordinary errors and all non-recoverable transport failures unchanged. */
  send(
    attempt: ListCheckAttempt,
    dispatch: () => boolean,
  ): Promise<ListCheckResponse>;
  /** Receives detached ordinary JSON. Throw on schema failure. */
  decode(body: unknown): T;
  fallback(reason: ListCheckFallback): void;
}

export interface ListCheckCandidate<T> {
  value: T;
  sandboxPatch?: SandboxPatchCounts;
  /** Call only at complete adoption. A retired scope can deliver but cannot install. */
  commit(): boolean;
  discard(): void;
}

/** Run before the ordinary error mapper or credential observer. The service
 * evidence comes from the caller's trusted error reader under its deadline. */
export function listCheckUnsupported(
  operation: ListCheckOperation,
  status: number,
  evidence: {
    serviceRefusal: boolean;
    code: string | null;
    spentTeamHost: boolean;
    hasCodeHeader: boolean;
  },
): boolean {
  if (status === 404 || status === 405 || status === 413) return true;
  if (!evidence.serviceRefusal) return false;
  if (status === 400) return evidence.code === LIST_CHECK_UNSUPPORTED;
  return (
    status === 401 &&
    operation !== "hosts" &&
    evidence.spentTeamHost &&
    !evidence.hasCodeHeader
  );
}

/** For a successful HTTP status only. An interrupted body rejects. A complete
 * malformed body is a reconstruction failure, even across an IPC boundary. */
export async function readListCheckResponse(
  response: Pick<Response, "text" | "status" | "headers">,
): Promise<ListCheckResponse> {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return {
    kind: "response",
    status: response.status,
    body,
    hint: response.headers.get(LIST_CHECK_HEADER),
  };
}

type Data = Record<string, unknown>;
interface Base {
  raw: Uint8Array;
  bytes: number;
  hinted: boolean;
  pins: number;
}
interface Slot {
  base: Base | null;
  published: number;
  sequence: number;
  replacements: number;
  pending: number;
}
const encode = new TextEncoder();
const decode = new TextDecoder();

function keyOf({ operation, service, authority, query }: ListCheckScope) {
  return canonicalJsonStringify([
    LIST_CHECK_REVISION,
    operation,
    service,
    authority,
    query,
  ]);
}

function fromBytes(bytes: Uint8Array): Data {
  return JSON.parse(decode.decode(bytes));
}

function withoutCursor(operation: ListCheckOperation, ordinary: Data): Data {
  if (operation !== "chats") return ordinary;
  const { changeCursor: _cursor, ...data } = ordinary;
  return data;
}

function usable(scope: ListCheckScope, ordinary: Data): boolean {
  const { operation, query } = scope;
  if (
    operation === "chats" &&
    !(
      typeof ordinary.changeCursor === "string" &&
      ordinary.changeCursor.length > 0 &&
      ordinary.changeCursor.length <= 128
    )
  )
    return false;
  const data = withoutCursor(operation, ordinary);
  // Use the whole variant's wire schema only as a predicate. The raw value
  // survives even when the legacy decoder drops or normalizes a field.
  if (
    !listCheckAnswerSchemas[operation].options[1].shape.data.safeParse(data)
      .success
  )
    return false;
  if (operation === "status") {
    const ids = "ids" in query ? query.ids : null;
    return (
      Array.isArray(ids) &&
      Array.isArray(data.entries) &&
      data.entries.length === ids.length &&
      data.entries.every(
        (entry: { id: string }, index: number) => entry.id === ids[index],
      )
    );
  }
  return true;
}

function pack(scope: ListCheckScope, data: Data, remaining: number) {
  const { operation, query } = scope;
  if (operation !== "hosts" && operation !== "sandboxes") return undefined;
  const rows = data[operation];
  if (!Array.isArray(rows) || rows.length * LIST_ROW_TAG_LENGTH > remaining)
    return undefined;
  const ids = new Set<string>();
  const tags = new Set<string>();
  for (const row of rows) {
    const id = operation === "hosts" ? row.hostId : row.id;
    const tag = listRowTag(operation, query, row);
    if (ids.has(id) || tags.has(tag)) return undefined;
    tags.add(tag);
    ids.add(id);
  }
  return [...tags].join("");
}

function prepare(scope: ListCheckScope, input: Base) {
  const { operation, query } = scope;
  const data = withoutCursor(operation, fromBytes(input.raw));
  const base = listAnswerDigest(operation, query, data);
  const check = { rev: LIST_CHECK_REVISION, base };
  const request = { ...query, check };
  if (
    "check" in query ||
    !listCheckRequestSchemas[operation].safeParse(request).success
  )
    return null;
  const small = canonicalJsonStringify(request);
  const remaining = CHECK_BODY_BYTES - encode.encode(small).length;
  if (remaining < 0) return null;
  const map = pack(scope, data, remaining - ',"map":""'.length);
  const body =
    map === undefined
      ? small
      : canonicalJsonStringify({ ...query, check: { ...check, map } });
  const attempt: ListCheckAttempt = {
    kind: "conditional",
    method: "POST",
    path: LIST_CHECK_ROUTES[operation],
    redirect: "manual",
    body,
  };
  return { attempt, base, mapped: map !== undefined };
}

// Compare raw rows so a field unknown to this client still counts as a
// real change. An unchanged row would cost its old index in the order array.
function measureSandboxPatch(
  rows: readonly Data[],
  order: readonly (Data | number)[],
): SandboxPatchCounts | undefined {
  const indices = new Map(rows.map((row, index) => [row.id, index]));
  const counts = {
    changedRows: 0,
    activityOnlyRows: 0,
    activityOnlyBytes: 0,
    avoidableBytes: 0,
  };
  let sameOrder = rows.length === order.length;
  for (const [position, slot] of order.entries()) {
    if (typeof slot === "number") {
      if (slot !== position) sameOrder = false;
      continue;
    }
    counts.changedRows++;
    const index = indices.get(slot.id);
    if (index === undefined) continue;
    if (index !== position) sameOrder = false;
    const { lastActivityAt: before, ...previous } = rows[index];
    const { lastActivityAt: after, ...current } = slot;
    if (
      before === after ||
      canonicalJsonStringify(previous) !== canonicalJsonStringify(current)
    )
      continue;
    const bytes = encode.encode(JSON.stringify(slot)).length;
    counts.activityOnlyRows++;
    counts.activityOnlyBytes += bytes;
    counts.avoidableBytes += bytes - String(index).length;
  }
  if (!counts.changedRows) return undefined;
  if (sameOrder && counts.changedRows === counts.activityOnlyRows) {
    // The fixed-length digests cancel out when the entire patch disappears.
    counts.avoidableBytes =
      encode.encode(JSON.stringify({ kind: "patch", order })).length -
      '{"kind":"unchanged"}'.length;
  }
  return counts;
}

function rebuild(
  scope: ListCheckScope,
  input: Base,
  check: { base: string; mapped: boolean },
  body: unknown,
) {
  const { operation, query } = scope;
  const parsed = listCheckAnswerSchemas[operation].safeParse(body);
  if (!parsed.success || parsed.data.base !== check.base) return null;
  const answer = parsed.data;
  let data: Data;
  let sandboxPatch: SandboxPatchCounts | undefined;
  if (answer.kind === "whole") {
    // Keep original members even when a schema parser would omit them.
    if (!body || typeof body !== "object" || !("data" in body)) return null;
    data = body.data as Data;
  } else {
    data = withoutCursor(operation, fromBytes(input.raw));
    if (answer.kind === "patch") {
      const rows = data[operation];
      if (!check.mapped || !Array.isArray(rows)) return null;
      const seen = new Set<number>();
      const ids = new Set<string>();
      const next: Data[] = [];
      for (const slot of answer.order) {
        if (typeof slot === "number") {
          if (slot >= rows.length || seen.has(slot)) return null;
          seen.add(slot);
        }
        const row = typeof slot === "number" ? rows[slot] : slot;
        const id = operation === "hosts" ? row.hostId : row.id;
        if (ids.has(id)) return null;
        ids.add(id);
        next.push(row);
      }
      if (operation === "sandboxes")
        sandboxPatch = measureSandboxPatch(rows, answer.order);
      data = { [operation]: next };
    }
  }
  if (listAnswerDigest(operation, query, data) !== answer.digest) return null;
  const ordinary =
    "changeCursor" in answer
      ? { ...data, changeCursor: answer.changeCursor }
      : data;
  return usable(scope, ordinary)
    ? { ordinary, kind: answer.kind, sandboxPatch }
    : null;
}

async function exchange<T>(
  read: ListCheckRead<T>,
  attempt: ListCheckAttempt,
  current: () => boolean,
  reason: ListCheckFallback | null,
) {
  while (current()) {
    let sent = false;
    const dispatch = () => {
      if (sent || !current()) return false;
      sent = true;
      if (reason) read.fallback(reason);
      return true;
    };
    // A transport waiting for a refusal body can recheck authority without
    // attempting another dispatch or charging a second send.
    const result = await read.send(
      attempt,
      Object.assign(dispatch, { current }),
    );
    if (result.kind !== "wait") {
      if (!sent) throw new Error("List response without a dispatch");
      return result;
    }
    if (sent) throw new Error("Cannot replay a dispatched list read");
    if (!current()) return null;
    await result.resume();
  }
  return null;
}

/** One ledger per logical reader. Retiring a scope prevents new sends and
 * publication; an already dispatched read still owns its captured bytes. */
export class ListCheckReader {
  private readonly slots = new Map<string, Slot>();
  private readonly retained = new Set<Base>();
  // Bounded diagnostic tombstones only. Never authorize a check from these.
  private readonly evicted = new Set<string>();
  private bytes = 0;

  constructor(private readonly limits: { bytes: number; count: number }) {}

  clear(): void {
    for (const slot of this.slots.values()) this.detach(slot);
    this.slots.clear();
    this.evicted.clear();
  }

  invalidate(scope: ListCheckScope): void {
    const key = keyOf(scope);
    const slot = this.slots.get(key);
    if (slot) this.detach(slot);
    this.slots.delete(key);
    this.evicted.delete(canonicalJsonSha256(key));
  }

  snapshot(scope: ListCheckScope): unknown | null {
    const key = keyOf(scope);
    const slot = this.touch(key);
    return slot?.base ? fromBytes(slot.base.raw) : null;
  }

  /** The owner has already accepted a raw delta merge. No freshness effect. */
  replace(scope: ListCheckScope, ordinary: unknown): void {
    this.replaceAt(scope, ordinary, undefined);
  }

  /** Pass the delta's start order when reads are ordered by the owner. */
  replaceAt(
    scope: ListCheckScope,
    ordinary: unknown,
    order: number | undefined,
  ): void {
    const key = keyOf(scope);
    const slot = this.slots.get(key);
    if (!slot) return;
    if (order === undefined) {
      // Fence readers already in flight without inventing an owner stamp.
      slot.replacements++;
    } else {
      if (order <= slot.published) return;
      slot.published = order;
      slot.sequence = Math.max(slot.sequence, order);
    }
    // Recovery detaches its input while the read still needs this fence.
    if (!slot.base) return;
    this.install(key, slot, this.capture(scope, ordinary, slot.base.hinted));
    this.prune(key, slot);
  }

  private capture(scope: ListCheckScope, raw: unknown, hinted: boolean) {
    if (!hinted && scope.operation !== "chats") return null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    // Older chat snapshots can seed a delta merge without tombstones.
    // Supply the empty array for validation only, never for hashing or storage.
    const validation =
      scope.operation === "chats" && !hinted && !("tombstones" in raw)
        ? { ...raw, tombstones: [] }
        : raw;
    if (!usable(scope, validation as Data)) return null;
    try {
      return { raw: encode.encode(canonicalJsonStringify(raw)), hinted };
    } catch {
      // An uncacheable ordinary success still belongs to its original reader.
      return null;
    }
  }

  private touch(key: string) {
    const slot = this.slots.get(key);
    if (slot) {
      this.slots.delete(key);
      this.slots.set(key, slot);
    }
    return slot;
  }

  private prune(key: string, slot: Slot) {
    if (!slot.pending && !slot.base && this.slots.get(key) === slot)
      this.slots.delete(key);
  }

  private free(base: Base) {
    if (!base.pins && this.retained.delete(base)) {
      this.bytes -= base.bytes;
      base.raw = new Uint8Array(0);
    }
  }

  private detach(slot: Slot) {
    if (slot.base) this.free(slot.base);
    slot.base = null;
  }

  private markEvicted(key: string) {
    this.evicted.add(canonicalJsonSha256(key));
    if (this.evicted.size > HINT_COUNT) {
      const oldest = this.evicted.values().next();
      if (!oldest.done) this.evicted.delete(oldest.value);
    }
  }

  private install(
    key: string,
    slot: Slot,
    snapshot: { raw: Uint8Array; hinted: boolean } | null,
  ) {
    this.detach(slot);
    this.evicted.delete(canonicalJsonSha256(key));
    if (!snapshot) return;
    const bytes = encode.encode(key).length + snapshot.raw.length;
    const count = Math.min(this.limits.count, HINT_COUNT);
    if (bytes > this.limits.bytes || count < 1) return this.markEvicted(key);
    const fits = () =>
      this.retained.size < count && this.bytes + bytes <= this.limits.bytes;
    for (const [otherKey, other] of this.slots) {
      if (fits()) break;
      if (other.base && !other.base.pins) {
        this.detach(other);
        this.markEvicted(otherKey);
        this.prune(otherKey, other);
      }
    }
    if (!fits()) return this.markEvicted(key);
    slot.base = { ...snapshot, bytes, pins: 0 };
    this.retained.add(slot.base);
    this.bytes += bytes;
    this.touch(key);
  }

  async read<T>(read: ListCheckRead<T>): Promise<ListCheckCandidate<T> | null> {
    const { operation } = read.scope;
    const scope = {
      ...read.scope,
      query: JSON.parse(canonicalJsonStringify(read.scope.query)) as object,
    };
    const key = keyOf(scope);
    const slot: Slot = this.touch(key) ?? {
      published: -Infinity,
      sequence: 0,
      replacements: 0,
      pending: 0,
      base: null,
    };
    this.slots.set(key, slot);
    slot.pending++;
    const start = read.order ?? slot.sequence + 1;
    slot.sequence = Math.max(slot.sequence, start);
    const replacements = slot.replacements;
    const current = () =>
      this.slots.get(key) === slot &&
      slot.replacements === replacements &&
      slot.published < start &&
      read.current();
    const input = slot.base;
    if (input) input.pins++;
    let staged = false;
    let settled = false;
    const discard = () => {
      if (settled) return;
      settled = true;
      slot.pending--;
      this.prune(key, slot);
    };
    const stage = (ordinary: unknown, hint: boolean) => {
      const snapshot = this.capture(scope, ordinary, hint);
      if (ordinary === undefined) throw new SyntaxError("Invalid list JSON");
      const value = read.decode(structuredClone(ordinary));
      staged = true;
      return {
        value,
        discard,
        commit: () => {
          if (settled) return false;
          try {
            if (!current()) return false;
            slot.published = start;
            this.install(key, slot, snapshot);
            return true;
          } finally {
            discard();
          }
        },
      };
    };

    try {
      if (!current()) return null;
      const check = input?.hinted ? prepare(scope, input) : null;
      let reason: ListCheckFallback | null = input?.hinted
        ? "oversize"
        : this.evicted.has(canonicalJsonSha256(key))
          ? "evicted"
          : null;
      if (input && check) {
        const response = await exchange(read, check.attempt, current, null);
        if (!response || !read.current()) return null;
        if (response.kind === "response") {
          if (response.status < 200 || response.status >= 300)
            throw new Error("Unexpected list transport status");
          let candidate: ListCheckCandidate<T> | null = null;
          let whole = false;
          try {
            const verified =
              response.status === 200 &&
              rebuild(scope, input, check, response.body);
            if (verified) {
              candidate = stage(verified.ordinary, true);
              if (verified.sandboxPatch)
                candidate.sandboxPatch = verified.sandboxPatch;
              whole = verified.kind === "whole";
            }
          } catch {
            // Completed but invalid wire data, or the ordinary decoder rejected it.
          }
          if (candidate) {
            if (
              whole &&
              current() &&
              (operation === "hosts" || operation === "sandboxes")
            )
              read.fallback("whole");
            return candidate;
          }
          reason = "invalid";
        } else reason = "unsupported";
        if (!current()) return null;
        if (slot.base === input) this.detach(slot);
      }
      const response = await exchange(
        read,
        { kind: "ordinary", recovery: !!check },
        current,
        reason,
      );
      if (!response || !read.current()) return null;
      if (response.kind !== "response" || response.status !== 200)
        throw new Error("Unexpected ordinary transport status");
      return stage(
        response.body,
        response.hint?.trim() === operation + "/" + LIST_CHECK_REVISION,
      );
    } catch (error) {
      const active = current();
      discard();
      if (!active) return null;
      throw error;
    } finally {
      if (input) {
        input.pins--;
        if (slot.base !== input) this.free(input);
      }
      if (!staged) discard();
    }
  }
}
