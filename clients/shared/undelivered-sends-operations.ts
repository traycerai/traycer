import { z } from "zod";

/**
 * The stores that hold a message a person sent before it was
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
  "traycer-gui-app:unsent-messages",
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

const [INITIAL_HANDOFFS, STAGED_SENDS, PENDING_SENDS, UNSENT_MESSAGES] =
  UNDELIVERED_SEND_STORE_NAMES;
const legacySendFields = {
  [INITIAL_HANDOFFS]: "handoffs",
  [STAGED_SENDS]: "bySurface",
  [PENDING_SENDS]: "sends",
  [UNSENT_MESSAGES]: "messages",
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
  /** The key's tombstone is one the writer left over a record it had read. */
  readonly removedByWriter: (key: string) => boolean;
}

/** For writes no window sends: a replay's caps. */
export const NO_WRITER_JUDGE: UndeliveredSendWriteJudge = {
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
 * record's tombstone expects it; the window that removed it expects nothing.
 */
function putMatches(
  current: string | null,
  write: Extract<UndeliveredSendWrite, { kind: "put" }>,
  judge: UndeliveredSendWriteJudge,
): boolean {
  if (current === write.expected) return true;
  return (
    write.expected === null &&
    current === UNDELIVERED_SEND_TOMBSTONE &&
    judge.removedByWriter(write.key)
  );
}

/**
 * Apply `writes` in order to `entries`, each judged on the live entries the
 * earlier ones left. Pure: main runs it on a copy and keeps the result only
 * once it is on disk.
 *
 * A put expecting nothing takes the place of a tombstone only when
 * `judge.removedByWriter` says that writer left it itself.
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
        if (!putMatches(current, write, judge)) return "conflict";
        if (
          current === null &&
          write.key.startsWith(undeliveredSendRecordPrefix(PENDING_SENDS)) &&
          landingSourceTaken(next, write.value)
        )
          return "conflict";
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
                request,
              );
        return holds ? set(write.key, write.value) : "refused";
      }
      case "remove-store": {
        const prefix = undeliveredSendRecordPrefix(write.name);
        let removed = false;
        for (const [key, value] of next) {
          if (key === write.name) {
            next.delete(key);
          } else if (key.startsWith(prefix)) {
            if (value === UNDELIVERED_SEND_TOMBSTONE) continue;
            next.set(key, UNDELIVERED_SEND_TOMBSTONE);
          } else {
            continue;
          }
          changed.add(key);
          removed = true;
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
 * Windows mint independent send ids. Arbitrate the draft itself in the
 * same main-process write that publishes its first send, before either
 * window can ask for a sandbox. A reload sees the same durable owner.
 */
function landingSourceTaken(
  entries: ReadonlyMap<string, string>,
  value: string,
): boolean {
  const send = parseRecord(value);
  const source = asRecord(send?.landingSource);
  if (
    send?.epicConfirmed !== false ||
    typeof send.userId !== "string" ||
    typeof source?.draftId !== "string"
  )
    return false;
  const prefix = undeliveredSendRecordPrefix(PENDING_SENDS);
  for (const [key, text] of entries) {
    if (!key.startsWith(prefix) || text === UNDELIVERED_SEND_TOMBSTONE)
      continue;
    const other = parseRecord(text);
    if (other?.userId !== send.userId || other.delivery !== null) continue;
    const held = asRecord(other.landingSource);
    if (
      held?.draftId === source.draftId &&
      held.clearRevision === source.clearRevision
    )
      return true;
  }
  return false;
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

/** Only attempts aimed at the vanished sandbox lose their Retry action. */
export function stageRetryTargetsGone(action: unknown, gone: boolean): boolean {
  return gone && (action === "retry-stage" || action === "retry-creation");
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
  request: JsonRecord | null,
): boolean {
  if (stage === null || request === null) return false;
  const failure = asRecord(stage.failure);
  const gone = failure?.kind === "failed" && failure.gone === true;
  return (
    typeof request.id === "string" &&
    request.id.length > 0 &&
    request.clientRequestId === clientRequestId &&
    (request.userId === undefined || request.userId === userId) &&
    !stageRetryTargetsGone(request.action, gone) &&
    send !== null &&
    send.returnRequested === undefined &&
    (!Object.hasOwn(send, "landingSource") ||
      (send.epicConfirmed === true && request.userId === userId)) &&
    send.userId === userId &&
    send.delivery === null &&
    (send.dispatch === null || send.dispatch === undefined) &&
    send.ended !== true &&
    send.stopRequested !== true &&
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
