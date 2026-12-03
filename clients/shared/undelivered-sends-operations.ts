import { z } from "zod";

/**
 * The three stores that hold a message a person sent before it was
 * delivered, by the exact Local Storage names they were saved under. On the
 * desktop their entries live in the main process
 * (`<userData>/desktop-state/undelivered-sends.json`) under those same keys,
 * so the per-record layout, its `"null"` tombstones and its `retry-request:`
 * mailboxes keep their meaning.
 */
export const UNDELIVERED_SEND_STORE_NAMES = [
  "traycer-gui-app:initial-chat-handoffs",
  "traycer-gui-app:staged-sandbox-sends",
  "traycer-gui-app:pending-sandbox-sends",
] as const;

export type UndeliveredSendStoreName =
  (typeof UNDELIVERED_SEND_STORE_NAMES)[number];

/** A record-map tombstone: the record was removed and is never written again. */
export const UNDELIVERED_SEND_TOMBSTONE = "null";

const RETRY_REGISTER_PREFIX = "retry-request:";

export function undeliveredSendRecordPrefix(name: string): string {
  return `${name}:records:`;
}

export function undeliveredSendRecordKey(name: string, id: string): string {
  return `${undeliveredSendRecordPrefix(name)}${encodeURIComponent(id)}`;
}

/** The store a key belongs to: its header key or one of its records. */
export function undeliveredSendStoreOf(
  key: string,
): UndeliveredSendStoreName | null {
  for (const name of UNDELIVERED_SEND_STORE_NAMES) {
    if (key === name || key.startsWith(undeliveredSendRecordPrefix(name))) {
      return name;
    }
  }
  return null;
}

const [INITIAL_HANDOFFS, STAGED_SENDS, PENDING_SENDS] =
  UNDELIVERED_SEND_STORE_NAMES;
const legacySendFields = {
  [INITIAL_HANDOFFS]: "handoffs",
  [STAGED_SENDS]: "bySurface",
  [PENDING_SENDS]: "sends",
};
const legacyHeaderSchema = z.object({
  state: z.record(z.string(), z.unknown()),
  version: z.unknown().optional(),
  recordStorage: z.unknown().optional(),
});
const legacyRecordMap = z.record(z.string(), z.unknown());

interface LegacySendHeader {
  readonly field: string;
  readonly version: number;
  readonly records: Record<string, unknown>;
  readonly recordStorage: boolean;
}

/** Earlier builds could keep a whole record map in the header itself. */
export function legacySendHeader(
  key: string,
  value: string | null,
): LegacySendHeader | null {
  const name = undeliveredSendStoreOf(key);
  if (name === null || key !== name || value === null) return null;
  try {
    const header = legacyHeaderSchema.parse(JSON.parse(value));
    const field = legacySendFields[name];
    return {
      field,
      version: typeof header.version === "number" ? header.version : 1,
      records: legacyRecordMap.parse(header.state[field]),
      recordStorage: header.recordStorage === true,
    };
  } catch {
    return null;
  }
}

export function hasLegacySendPayload(
  entries: Readonly<Record<string, string>>,
): boolean {
  return Object.entries(entries).some(([key, value]) => {
    const header = legacySendHeader(key, value);
    return header === null || Object.keys(header.records).length > 0;
  });
}

const keySchema = z
  .string()
  .max(1024)
  .refine((key) => undeliveredSendStoreOf(key) !== null);
const nameSchema = z.enum(UNDELIVERED_SEND_STORE_NAMES);
const valueSchema = z.string().max(64 * 1024 * 1024);

export const undeliveredSendWriteSchema = z.discriminatedUnion("kind", [
  /**
   * Compare-and-set against the text this window last saw for the key
   * (`null`: it expects none). A value equal to what is there is
   * `unchanged` whatever was expected.
   */
  z.strictObject({
    kind: z.literal("put"),
    key: keySchema,
    value: valueSchema,
    expected: valueSchema.nullable(),
  }),
  /**
   * A record under a key the writer minted in this gesture, from a fresh id:
   * no older record can share it, so it needs no observation of the store.
   * Refused when the key holds anything, a tombstone included.
   */
  z.strictObject({
    kind: z.literal("create"),
    key: keySchema,
    value: valueSchema.refine((value) => value !== UNDELIVERED_SEND_TOMBSTONE),
  }),
  /** A retry mailbox, written only while the request it names still holds. */
  z.strictObject({
    kind: z.literal("put-retry"),
    key: keySchema,
    value: valueSchema,
    guard: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("dispatch"), sendKey: keySchema }),
      z.strictObject({
        kind: z.literal("stage"),
        sendKey: keySchema,
        stageKey: keySchema,
        userId: z.string().nullable(),
        clientRequestId: z.string().nullable(),
      }),
    ]),
  }),
  z.strictObject({ kind: z.literal("remove-store"), name: nameSchema }),
  /** Keep the newest `keep` delivered sends of the live store. */
  z.strictObject({
    kind: z.literal("cap-delivered"),
    name: nameSchema,
    keep: z.number().int().min(0),
  }),
]);

export type UndeliveredSendWrite = z.infer<typeof undeliveredSendWriteSchema>;

export const undeliveredSendsRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("list"), name: nameSchema }),
  z.strictObject({ kind: z.literal("get"), key: keySchema }),
  /** `clearRevision`: the clear this window last loaded under. */
  z.strictObject({
    kind: z.literal("write"),
    clearRevision: z.number().int().min(0),
    writes: z.array(undeliveredSendWriteSchema).max(4096),
  }),
]);

export type UndeliveredSendsRequest = z.infer<
  typeof undeliveredSendsRequestSchema
>;

export type UndeliveredSendWriteOutcome =
  | "written"
  | "unchanged"
  | "conflict"
  /**
   * A put expecting its record absent, from a window whose list of the store
   * is older than its floor: nothing on record contradicts it, but that list
   * cannot vouch for it either.
   */
  | "stale"
  | "refused";

export type UndeliveredSendsResponse =
  | {
      readonly kind: "list";
      readonly revision: number;
      readonly entries: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "value";
      readonly revision: number;
      readonly value: string | null;
    }
  | {
      readonly kind: "written";
      readonly revision: number;
      readonly outcomes: readonly UndeliveredSendWriteOutcome[];
    }
  /** The window loaded before a clear main has since accepted. Nothing changed. */
  | { readonly kind: "fenced"; readonly revision: number }
  /** Unread, held, or the write did not reach disk. Nothing changed. */
  | { readonly kind: "unavailable"; readonly reason: string }
  /**
   * The write reached the folder but could be neither proven saved nor put
   * back: whether it stays is not known yet. Nothing may be built on it, and
   * every call waits until it is settled.
   */
  | { readonly kind: "undecided"; readonly reason: string };

/** What main knows of the writing window that the entries do not hold. */
export interface UndeliveredSendWriteJudge {
  /** The writer's last list of the key's store predates its floor. */
  readonly belowFloor: (key: string) => boolean;
  /** The key's tombstone is one the writer left over a record it had read. */
  readonly removedByWriter: (key: string) => boolean;
}

/** For writes no window sends: a replay's caps. */
export const NO_WRITER_JUDGE: UndeliveredSendWriteJudge = {
  belowFloor: () => false,
  removedByWriter: () => false,
};

export interface UndeliveredSendsApplied {
  readonly entries: ReadonlyMap<string, string>;
  readonly outcomes: readonly UndeliveredSendWriteOutcome[];
  readonly changedKeys: readonly string[];
  /**
   * Keys the delivered cap tombstoned and that stay so, any the batch put
   * itself included: the writer's own view of them is out of date.
   */
  readonly evictedKeys: readonly string[];
}

/**
 * A put's `expected` against the live record. A window that listed a
 * record's tombstone expects it, and main may since have reclaimed it; the
 * window that removed the record expects nothing there.
 */
function putMatches(
  current: string | null,
  write: Extract<UndeliveredSendWrite, { kind: "put" }>,
  judge: UndeliveredSendWriteJudge,
): boolean {
  if (current === write.expected) return true;
  if (write.expected === UNDELIVERED_SEND_TOMBSTONE) return current === null;
  return (
    write.expected === null &&
    current === UNDELIVERED_SEND_TOMBSTONE &&
    judge.removedByWriter(write.key)
  );
}

/**
 * A put that does not match, from a window whose list predates its floor,
 * expecting nothing where a tombstone stands: listing again, it would see
 * the tombstone.
 */
function refusedPut(
  current: string | null,
  write: Extract<UndeliveredSendWrite, { kind: "put" }>,
  judge: UndeliveredSendWriteJudge,
): UndeliveredSendWriteOutcome {
  return write.expected === null &&
    current === UNDELIVERED_SEND_TOMBSTONE &&
    judge.belowFloor(write.key)
    ? "stale"
    : "conflict";
}

/**
 * Apply `writes` in order to `entries`, each judged on the live entries the
 * earlier ones left. Pure: main runs it on a copy and keeps the result only
 * once it is on disk.
 *
 * A put expecting a tombstone takes the record's place once main has
 * reclaimed that tombstone, and one expecting nothing takes the place of a
 * tombstone `judge.removedByWriter` says the writer left itself. A put from
 * a window whose list predates its floor (`judge.belowFloor`) is refused as
 * `stale` where it expects nothing and finds nothing or a tombstone: main's
 * answer for a window that must list again before it decides.
 */
export function applyUndeliveredSendWrites(
  entries: ReadonlyMap<string, string>,
  writes: readonly UndeliveredSendWrite[],
  judge: UndeliveredSendWriteJudge,
): UndeliveredSendsApplied {
  const next = new Map(entries);
  const changed = new Set<string>();
  const evicted = new Set<string>();
  const set = (key: string, value: string): UndeliveredSendWriteOutcome => {
    if (next.get(key) === value) return "unchanged";
    next.set(key, value);
    changed.add(key);
    return "written";
  };
  const outcomes = writes.map((write): UndeliveredSendWriteOutcome => {
    switch (write.kind) {
      case "put": {
        const current = next.get(write.key) ?? null;
        if (current === write.value) return "unchanged";
        if (!putMatches(current, write, judge))
          return refusedPut(current, write, judge);
        if (current === null && judge.belowFloor(write.key)) return "stale";
        return set(write.key, write.value);
      }
      case "create": {
        const current = next.get(write.key) ?? null;
        if (current === write.value) return "unchanged";
        if (current !== null) return "conflict";
        return set(write.key, write.value);
      }
      case "put-retry": {
        const send = parseRecord(next.get(write.guard.sendKey));
        const request = parseRecord(write.value);
        const holds =
          write.guard.kind === "dispatch"
            ? dispatchRetryHolds(send, request)
            : stageRetryHolds(
                send,
                parseRecord(next.get(write.guard.stageKey)),
                write.guard.userId,
                write.guard.clientRequestId,
              );
        return holds ? set(write.key, write.value) : "refused";
      }
      case "remove-store": {
        const prefix = undeliveredSendRecordPrefix(write.name);
        let removed = false;
        for (const key of [...next.keys()]) {
          if (key === write.name || key.startsWith(prefix)) {
            next.delete(key);
            changed.add(key);
            removed = true;
          }
        }
        return removed ? "written" : "unchanged";
      }
      case "cap-delivered":
        return capDelivered(next, write.name, write.keep, changed, evicted);
    }
  });
  return {
    entries: next,
    outcomes,
    changedKeys: [...changed],
    evictedKeys: [...evicted].filter(
      (key) => next.get(key) === UNDELIVERED_SEND_TOMBSTONE,
    ),
  };
}

/**
 * The renderer's `withoutOldDeliveries`, judged on the live store so two
 * windows cannot each trim a different set. A capped send's mailbox goes
 * with it, as the record map's own write would have removed it.
 */
function capDelivered(
  entries: Map<string, string>,
  name: string,
  keep: number,
  changed: Set<string>,
  evicted: Set<string>,
): UndeliveredSendWriteOutcome {
  const prefix = undeliveredSendRecordPrefix(name);
  const delivered: { readonly id: string; readonly createdAt: number }[] = [];
  for (const [key, value] of entries) {
    if (!key.startsWith(prefix)) continue;
    const id = decodeURIComponent(key.slice(prefix.length));
    if (id.startsWith(RETRY_REGISTER_PREFIX)) continue;
    const send = parseRecord(value);
    if (send === null || send.delivery === null || send.delivery === undefined)
      continue;
    delivered.push({
      id,
      createdAt: typeof send.createdAt === "number" ? send.createdAt : 0,
    });
  }
  if (delivered.length <= keep) return "unchanged";
  delivered.sort((a, b) => b.createdAt - a.createdAt);
  for (const { id } of delivered.slice(keep)) {
    for (const key of [
      undeliveredSendRecordKey(name, id),
      undeliveredSendRecordKey(name, `${RETRY_REGISTER_PREFIX}${id}`),
    ]) {
      const current = entries.get(key);
      if (current === undefined || current === UNDELIVERED_SEND_TOMBSTONE)
        continue;
      entries.set(key, UNDELIVERED_SEND_TOMBSTONE);
      changed.add(key);
      evicted.add(key);
    }
  }
  return "written";
}

type JsonRecord = Record<string, unknown>;

const jsonRecordSchema = z.record(z.string(), z.unknown());

function asRecord(value: unknown): JsonRecord | null {
  const parsed = jsonRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseRecord(text: string | undefined): JsonRecord | null {
  if (text === undefined) return null;
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * A dispatch retry names the claimed request it retries: the same account,
 * chat and host, while that claim is undelivered and not ended.
 */
export function dispatchRetryHolds(
  send: JsonRecord | null,
  request: unknown,
): boolean {
  const retry = asRecord(request);
  if (send === null || retry === null) return false;
  const input = asRecord(asRecord(send.dispatch)?.input);
  return (
    send.userId === retry.userId &&
    send.delivery === null &&
    send.ended !== true &&
    input !== null &&
    input.chatId === retry.chatId &&
    input.hostId === retry.hostId
  );
}

/**
 * A stage retry is for this account's undispatched, unended, unstopped send,
 * on the create the stage still holds.
 */
export function stageRetryHolds(
  send: JsonRecord | null,
  stage: JsonRecord | null,
  userId: string | null,
  clientRequestId: string | null,
): boolean {
  return (
    send !== null &&
    send.userId === userId &&
    send.delivery === null &&
    (send.dispatch === null || send.dispatch === undefined) &&
    send.ended !== true &&
    send.stopRequested !== true &&
    stage !== null &&
    stage.clientRequestId === clientRequestId
  );
}

const HASH_PATTERN = /[0-9a-f]{64}/g;

/** Every 64-hex string in the entries: the image hashes a send's content names. */
export function undeliveredSendImageHashes(
  entries: ReadonlyMap<string, string>,
): Set<string> {
  const hashes = new Set<string>();
  for (const value of entries.values()) {
    for (const match of value.matchAll(HASH_PATTERN)) hashes.add(match[0]);
  }
  return hashes;
}
