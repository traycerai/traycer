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
  readonly sentAt: number;
  /** {@link landingDraftContentFingerprint} of the content as sent. */
  readonly fingerprint: string;
}

const idSchema = z.string().min(1).max(256);

const stampSchema = z.strictObject({
  epicId: idSchema,
  hostId: idSchema,
  accountId: idSchema,
  sentAt: z.number().int().nonnegative(),
  fingerprint: z.string().min(1).max(64),
});

export const landingSendsRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("list") }),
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
   * makes the draft an ordinary draft again.
   */
  z.strictObject({
    kind: z.literal("settle"),
    draftId: idSchema,
    epicId: idSchema,
    sentAt: z.number().int().nonnegative(),
    outcome: z.enum(["landed", "given-up"]),
  }),
  /**
   * Main holds every write this window made before it heard of the
   * deliveries up to `revision`.
   */
  z.strictObject({
    kind: z.literal("ack"),
    revision: z.number().int().nonnegative(),
  }),
  /**
   * Ask main to retire `draftId`, delivered at `revision`. Main decides
   * against its live copies: only while the id's latest delivery is final
   * and no window keeps a copy. A decision is saved before
   * it is answered, and from then on main admits no copy of the id.
   */
  z.strictObject({
    kind: z.literal("retire"),
    draftId: idSchema,
    revision: z.number().int().nonnegative(),
  }),
  /**
   * Storage holds the retirement receipt main decided for `draftId` at
   * `revision`.
   */
  z.strictObject({
    kind: z.literal("retired"),
    draftId: idSchema,
    revision: z.number().int().nonnegative(),
  }),
]);

export type LandingSendsRequest = z.infer<typeof landingSendsRequestSchema>;

export type LandingSendStamps = Readonly<Record<string, LandingSendStamp>>;

/** A confirmed landing main still keeps evidence of. */
export interface LandingDelivery {
  readonly draftId: string;
  readonly fingerprint: string;
  /** The delivery revision it raised main to. */
  readonly revision: number;
  /** Some window still holds a copy of the draft: an edited one. */
  readonly kept: boolean;
  /**
   * Every live window has acknowledged it: no write from before it can still
   * arrive, so whether a copy is kept is settled.
   */
  readonly final: boolean;
}

/** What every window hears after each change. */
export interface LandingSendsView {
  readonly stamps: LandingSendStamps;
  /** Rises with each delivery; a window acknowledges up to it. */
  readonly deliveryRevision: number;
  readonly deliveries: readonly LandingDelivery[];
}

export type LandingSendsResponse =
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
        /** Main decided the retirement: the window may store its receipt. */
        | "retiring"
        /** Main keeps the id: a copy lives on, or the delivery is not final. */
        | "kept"
        | "retired";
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
