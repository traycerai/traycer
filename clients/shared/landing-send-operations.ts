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
]);

export type LandingSendsRequest = z.infer<typeof landingSendsRequestSchema>;

export type LandingSendStamps = Readonly<Record<string, LandingSendStamp>>;

export type LandingSendsResponse =
  | { readonly kind: "listed"; readonly stamps: LandingSendStamps }
  | { readonly kind: "stamped"; readonly stamps: LandingSendStamps }
  /** The draft already has a Send in flight. */
  | { readonly kind: "sending"; readonly stamps: LandingSendStamps }
  /** The window's copy in main is not the content being sent. */
  | { readonly kind: "changed"; readonly stamps: LandingSendStamps }
  | { readonly kind: "settled"; readonly stamps: LandingSendStamps }
  /** The stamp named is not the draft's: a Clear or another settlement took it. */
  | { readonly kind: "stale"; readonly stamps: LandingSendStamps }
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
