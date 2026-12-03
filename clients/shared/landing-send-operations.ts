import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { isFieldRecord } from "./preference-field-edits";
import { z } from "zod";

/**
 * A landing draft's Send, as the desktop main process holds it from the
 * Send until the host confirms the create landed or the send is given up.
 * The draft stays the only copy of its text throughout: the stamp gates its
 * Send in every window, and only a confirmed landing removes the draft.
 */
export interface LandingSendStamp {
  /** The epic the create makes; the create's idempotency key. */
  readonly epicId: string;
  /** The host the create was sent to. */
  readonly hostId: string;
  /** The account that sent it; only it may ask the host whether it landed. */
  readonly accountId: string;
  /** The host that owns the mirrored draft, when different from the create host. */
  readonly draftHostId?: string | undefined;
  readonly sentAt: number;
  /** {@link landingDraftContentFingerprint} of the content as sent. */
  readonly fingerprint: string;
}

const idSchema = z.string().min(1).max(256);
const deleteTargetSchema = z.strictObject({
  hostId: idSchema,
  accountId: idSchema,
  retract: z.literal(true).optional(),
});

const fingerprintSchema = z.string().min(1).max(64);
export interface MirroredDraftRetirement {
  readonly fingerprint: string;
  readonly sentRevision: number;
  readonly sentClearGeneration: number;
  readonly sentAuthorship?: string;
  readonly successorId: string;
}

export const desktopDraftDeliverySchema = z.strictObject({
  draftId: idSchema,
  target: deleteTargetSchema,
  fingerprint: fingerprintSchema.optional(),
  sentRevision: z.number().int().nonnegative().optional(),
  sentClearGeneration: z.number().int().nonnegative().optional(),
  sentAuthorship: idSchema.optional(),
  sourceChatId: idSchema.optional(),
});

export type DesktopDraftDelivery = z.infer<typeof desktopDraftDeliverySchema>;

const chatScopeFields = {
  hostId: idSchema,
  accountId: idSchema,
  epicId: idSchema,
  chatId: idSchema,
};
const queueEditDraftProofSchema = z.strictObject({
  messageId: idSchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
export type QueueEditDraftProof = z.infer<typeof queueEditDraftProofSchema>;

export function queueEditDraftFingerprint(canonicalContent: string): string {
  return bytesToHex(sha256(utf8ToBytes(canonicalContent)));
}

export const chatDraftSendSchema = z.strictObject({
  ...chatScopeFields,
  /** The edit action ID when queueEdit is set, otherwise the new message ID. */
  messageId: idSchema,
  queueEdit: z.literal(true).optional(),
  queueEditProof: queueEditDraftProofSchema.optional(),
  drafts: z.array(desktopDraftDeliverySchema).min(1),
});
export type ChatDraftSend = z.infer<typeof chatDraftSendSchema>;
export type ChatDraftSendScope = Pick<
  ChatDraftSend,
  keyof typeof chatScopeFields
>;

const stampSchema = z.strictObject({
  epicId: idSchema,
  hostId: idSchema,
  accountId: idSchema,
  draftHostId: idSchema.optional(),
  sentAt: z.number().int().nonnegative(),
  fingerprint: z.string().min(1).max(64),
});

export const landingSendsRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("list") }),
  z.strictObject({
    kind: z.literal("track-chat-draft-send"),
    send: chatDraftSendSchema,
  }),
  z.strictObject({
    kind: z.literal("confirm-chat-draft-sends"),
    scope: z.strictObject(chatScopeFields),
    messageIds: z.array(idSchema),
    queueEdit: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal("refuse-chat-draft-send"),
    scope: z.strictObject(chatScopeFields),
    messageId: idSchema,
    queueEdit: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal("queue-edit-proof-targets"),
    scope: z.strictObject(chatScopeFields),
  }),
  z.strictObject({
    kind: z.literal("observe-queue-edit-drafts"),
    scope: z.strictObject(chatScopeFields),
    proofs: z.array(queueEditDraftProofSchema),
  }),
  z.strictObject({
    kind: z.literal("save-successor-draft-owner"),
    draftId: idSchema,
    hostId: idSchema,
    accountId: idSchema,
    clearRevision: z.number().int().nonnegative(),
  }),
  z.strictObject({ kind: z.literal("retirement-view") }),
  z.strictObject({
    kind: z.literal("mirrored-draft-revision"),
    draftId: idSchema,
    fingerprint: fingerprintSchema,
  }),
  z.strictObject({ kind: z.literal("allocate-draft") }),
  z.strictObject({
    kind: z.literal("retire-draft"),
    draftId: idSchema,
    clearRevision: z.number().int().nonnegative(),
    deleteTarget: deleteTargetSchema.nullable(),
    hostDeleted: z.boolean(),
    legacy: z.strictObject({ confirmedAt: z.number().nullable() }).optional(),
    /** A confirmed delivery can finish across a device Clear. */
    hostDelivered: z.literal(true).optional(),
    fingerprint: fingerprintSchema.optional(),
    sentRevision: z.number().int().nonnegative().optional(),
    sentClearGeneration: z.number().int().nonnegative().optional(),
    sentAuthorship: idSchema.optional(),
  }),
  z.strictObject({ kind: z.literal("check-draft"), draftId: idSchema }),
  z.strictObject({
    kind: z.literal("check-recovery-draft"),
    draftId: idSchema,
    fingerprint: stampSchema.shape.fingerprint,
  }),
  /**
   * Compare-and-set: only a draft with no stamp is stamped, and only when
   * the sending window's own copy in main is the content being sent.
   */
  z.strictObject({
    kind: z.literal("stamp"),
    draftId: idSchema,
    stamp: stampSchema,
  }),
  /**
   * The send's outcome, for the stamp it names only. `landed` removes every
   * copy of the draft that still holds the content as sent; `given-up`
   * makes an uncleared draft ordinary again. A Clear leaves the create
   * in flight until its deadline.
   */
  z.strictObject({
    kind: z.literal("settle"),
    draftId: idSchema,
    epicId: idSchema,
    sentAt: z.number().int().nonnegative(),
    outcome: z.enum([
      "landed",
      "given-up",
      "deadline-absent",
      "deadline-given-up",
    ]),
  }),
  /**
   * Main holds every write this window made before it heard of the
   * deliveries up to `revision`.
   */
  z.strictObject({
    kind: z.literal("ack"),
    revision: z.number().int().nonnegative(),
  }),
  /** Bind a legacy delivery to the owner that offered back its draft. */
  z.strictObject({
    kind: z.literal("resolve-delete-target"),
    draftId: idSchema,
    hostId: idSchema,
    accountId: idSchema,
  }),
  /** The owning host confirmed the row deleted or absent. */
  z.strictObject({
    kind: z.literal("confirm-delete"),
    draftId: idSchema,
    hostId: idSchema,
    accountId: idSchema,
    revision: z.number().int().positive(),
    retract: z.literal(true).optional(),
  }),
]);

export type LandingSendsRequest = z.infer<typeof landingSendsRequestSchema>;
export type LandingSendSettlement = Extract<
  LandingSendsRequest,
  { kind: "settle" }
>["outcome"];

export type LandingSendStamps = Readonly<Record<string, LandingSendStamp>>;

/** A confirmed landing main still keeps evidence of. */
export interface LandingDelivery {
  readonly draftId: string;
  readonly revision: number;
  /** Older delivery records may have no saved route. */
  readonly deleteTarget: LandingDraftDeleteTarget | null;
  /** Every live window has drained its writes for the delivered id. */
  readonly final: boolean;
}

export interface LandingDraftDeleteTarget {
  readonly hostId: string;
  readonly accountId: string;
  /** Retract a superseded cloud row when its owner is unknown. */
  readonly retract?: true | undefined;
}

/** What every window hears after each change. */
export interface LandingSendsView {
  /** An unreadable import index holds older stamps and deliveries. */
  readonly coverage: "complete" | "fresh-only";
  readonly stamps: LandingSendStamps;
  /** Creates still owed a settlement after a desktop Clear. */
  readonly clearedStamps: LandingSendStamps;
  /** IDs retained after host deletion to fence stale account-directory heads. */
  readonly retiredDraftIds: readonly string[];
  /** Rises with each delivery; a window acknowledges up to it. */
  readonly deliveryRevision: number;
  readonly deliveries: readonly LandingDelivery[];
}

/** A presentation snapshot, ordered for the lifetime of this main process. */
export interface LandingDraftRetirementSnapshot {
  readonly revision: number;
  /** Null holds existing IDs while the retirement ledger is unread. */
  readonly retiredIds: readonly string[] | null;
  /** The revision that started the current unread period. */
  readonly heldSinceRevision?: number;
  /** Main-allocated IDs that can be used during this hold, across windows. */
  readonly freshIds?: readonly string[];
  /** IDs whose retirement is known but has yet to be saved. */
  readonly pendingIds?: readonly string[];
}

export type LandingSendsResponse =
  | {
      readonly kind: "mirrored-draft-revision";
      readonly revision: number | null;
      readonly clearGeneration: number;
    }
  | { readonly kind: "chat-draft-send-tracked" }
  | { readonly kind: "chat-draft-send-settled" }
  | {
      readonly kind: "queue-edit-proof-targets";
      readonly messageIds: readonly string[];
    }
  | { readonly kind: "successor-draft-owner-saved" }
  | {
      readonly kind: "draft-allocated";
      readonly draftId: string;
      readonly heldRevision: number | null;
    }
  | {
      readonly kind: "retirement-view";
      readonly snapshot: LandingDraftRetirementSnapshot;
    }
  | { readonly kind: "draft-checked"; readonly delivered: boolean }
  | { readonly kind: "recovery-draft-checked"; readonly saved: boolean }
  | {
      readonly kind:
        | "listed"
        | "stamped"
        /** The draft already has a Send in flight. */
        | "sending"
        /** The window's copy in main is not the content being sent. */
        | "changed"
        | "settled"
        /** The stamp named is not the draft's: a Clear or another settlement took it. */
        | "stale"
        | "acknowledged"
        | "draft-retired"
        | "delete-confirmed"
        | "delete-target-resolved";
      readonly view: LandingSendsView;
    }
  /** Nothing was saved; the same request may be sent again. */
  | { readonly kind: "unavailable"; readonly reason: string };

/**
 * A fingerprint of a landing draft's content as main holds it (hash-only
 * editor JSON): equal for equal JSON whatever its key order.
 */
export function landingDraftContentFingerprint(content: unknown): string {
  const text = canonicalJson(content);
  // Two FNV-1a passes with different offsets: 64 bits, enough to tell one
  // version of a draft from another.
  let first = 0x811c9dc5;
  let second = 0x01000193 ^ 0x5bd1e995;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x01000193) >>> 0;
  }
  return `${first.toString(16).padStart(8, "0")}${second
    .toString(16)
    .padStart(8, "0")}:${text.length.toString(16)}`;
}

export function parseMirroredDraftRow(
  serialized: unknown,
): Record<string, unknown> | null {
  if (typeof serialized !== "string") return null;
  try {
    const row: unknown = JSON.parse(serialized);
    return isFieldRecord(row) ? row : null;
  } catch {
    return null;
  }
}

/** Compare the renderer payload with a desktop copy that carries an admission stamp. */
export function serializeUnstampedMirroredDraft(raw: unknown): string | null {
  const row = parseMirroredDraftRow(raw);
  if (row === null) return null;
  const {
    admittedRevision: _revision,
    admittedClearGeneration: _clear,
    authoredVersion: _authorship,
    admittedFromHost: _hostProjection,
    ...draft
  } = row;
  return JSON.stringify(draft);
}

/** Include editable payload, excluding cursor movement and mirror bookkeeping. */
export function mirroredDraftFingerprint(
  row: Readonly<Record<string, unknown>>,
): string {
  return landingDraftContentFingerprint([
    row.content,
    row.browserAnnotations ?? [],
    row.answers,
    row.workspace,
    row.settings,
    row.composerMode,
  ]);
}

export function draftVersionAfter(
  version: { readonly revision: number; readonly clearGeneration: number },
  earlier: {
    readonly sentRevision: number;
    readonly sentClearGeneration: number;
  },
): boolean {
  return (
    version.clearGeneration > earlier.sentClearGeneration ||
    (version.clearGeneration === earlier.sentClearGeneration &&
      version.revision > earlier.sentRevision)
  );
}

/** Discard repeated payloads and earlier writes queued by the sending editor. */
export function isSentOrEarlierDraftWrite(
  fingerprint: string,
  authoredVersion: unknown,
  sent: {
    readonly fingerprint?: string | undefined;
    readonly sentAuthorship?: string | undefined;
  },
): boolean {
  if (typeof authoredVersion !== "string" || sent.sentAuthorship === undefined)
    return fingerprint === sent.fingerprint;
  if (authoredVersion === sent.sentAuthorship) return true;
  const [author, sequence] = authoredVersion.split(":");
  const [sender, sentSequence] = sent.sentAuthorship.split(":");
  return author === sender && Number(sequence) <= Number(sentSequence);
}

/** A later edit belongs to a fresh lineage once the sent version is retired. */
export function rekeyMirroredDraft<
  T extends {
    readonly draftId: string | null;
    readonly generation: number;
  },
>(row: T, retirement: MirroredDraftRetirement): T {
  return {
    ...row,
    draftId: retirement.successorId,
    generation: row.generation + 1,
    syncedGeneration: 0,
    hostRevision: 0,
    ownerHostId: null,
    origin: null,
    publication: null,
    supersedes: null,
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number")
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value
      .filter((entry) => entry !== undefined)
      .map(canonicalJson)
      .join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => compareKeys(a, b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(",")}}`;
  }
  return "null";
}

/** Code-unit order: the same in every process, whatever its locale. */
function compareKeys(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
