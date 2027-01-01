import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * Host and client wire shapes for chat forks.
 *
 * ## Verbatim pass-through
 *
 * Mirror `ChatForkEvent` and its nested types field for field from
 * `traycer-host/src/domain/chat-publish/chat-fork-event.ts`. Extend the
 * host payload if the renderer needs more information.
 *
 * ## Candidates are described by content, never by device
 *
 * Compare candidates by throughRecordSeq, capturedAt and partCount.
 * Never show a host id or device name. Only diagnostic may mention machine
 * provenance as a cause. The cloud-chat reader exposes full content only
 * for the published head. The challenger has summary data alone.
 *
 * ## `get` is a READ, and the only RPC here
 *
 * Clients only read the episode. The host can submit its decision to the
 * server once it knows the current repair epoch and has a filed report.
 *
 * What survives is the read: an open episode is a real, observable host state
 * (it is what drives the per-chat `pendingFork` indicator) for the seconds
 * between detection and adoption, and after a filing failure for as long as
 * the report is undelivered. `get` is registered optional (`degrade: { kind:
 * "unsupported" }`, not on the released floor): a host predating it answers
 * `E_HOST_UNSUPPORTED` and the client degrades to no fork surface at all.
 */

// ---- The fork event, mirrored from chat-fork-event.ts verbatim --------- //

/** Mirrors `ChatForkCause` (`chat-publication-continuity.ts`) - a routing key, not prose. */
export const chatForkCauseSchema = lazySchema(() =>
  z.enum(["sibling-of-receipt", "unrelated-lineage", "indeterminate"]),
);
export type ChatForkCause = z.infer<typeof chatForkCauseSchema>;

/** Lowercase hex sha256 - the only form a content address is written in. */
const sha256HexSchema = lazySchema(() => z.string().regex(/^[0-9a-f]{64}$/));

export const chatForkCandidateSummarySchema = lazySchema(() =>
  z.object({
    headSha256: sha256HexSchema,
    /** The lineage this head extends, or null when it starts one. */
    parentHeadSha256: sha256HexSchema.nullable(),
    throughRecordSeq: z.number().int().nonnegative(),
    /** Wall-clock ms the head was serialized by whoever wrote it. */
    capturedAt: z.number(),
    /** Parts the head names. A rough size, and cheap - no part is fetched. */
    partCount: z.number().int().nonnegative(),
  }),
);
export type ChatForkCandidateSummary = z.infer<
  typeof chatForkCandidateSummarySchema
>;

export const chatForkChatNoticeSchema = lazySchema(() =>
  z.object({
    taskId: z.string().min(1),
    /**
     * The local chat identity: authoritative for UI, option lookup, and
     * settlement on the publisher that raised the notice. It never changes when
     * a losing lineage is redirected.
     */
    chatId: z.string().min(1),
    /**
     * The cloud row whose lineage, repair, and fork occurrence are being
     * arbitrated. Always populated; equals `chatId` before any redirect and
     * differs after the local lineage publishes through a fork clone.
     */
    publicationChatId: z.string().min(1),
    /**
     * The chat's human name, as the host's registry holds it.
     *
     * A host-global notice can name an unopened chat whose UUID the reader
     * cannot resolve locally. Use an empty string if the registry row is
     * unreadable.
     */
    chatTitle: z.string(),
    /** The head the cloud holds - the lineage that would continue by default. */
    incumbent: chatForkCandidateSummarySchema,
    /**
     * This host's own candidate, quarantined at detection. Null when it could
     * not be composed - the episode is still real and still halts; there is
     * simply one side to inspect rather than two.
     */
    candidate: chatForkCandidateSummarySchema.nullable(),
    /**
     * This CHAT's own repair era at detection, not the episode's. An episode
     * can bundle several chats at different eras; the host's own auto-submission
     * fences each one against exactly this value rather than against a single
     * episode-level scalar.
     */
    repairEpoch: z.number().int().nonnegative(),
    /**
     * Mirror the host-issued occurrence id from the event. The server
     * uses it to match a decision to this fork. The renderer does not
     * display it.
     */
    forkOccurrenceId: z.string().min(1),
  }),
);
export type ChatForkChatNotice = z.infer<typeof chatForkChatNoticeSchema>;

export const chatForkEventSchema = lazySchema(() =>
  z.object({
    kind: z.literal("chat-publication-fork"),
    /** Stable for the episode's life. A consumer seeing the same id twice knows it is a redelivery. */
    episodeId: z.string().min(1),
    detectedAt: z.number(),
    cause: chatForkCauseSchema,
    /** The same thing in a sentence - the only place machine provenance appears. */
    diagnostic: z.string(),
    chats: z.array(chatForkChatNoticeSchema),
  }),
);
export type ChatForkEvent = z.infer<typeof chatForkEventSchema>;

// ---- host.chatFork.get --------------------------------------------------- //

export const chatForkGetRequestSchema = lazySchema(() => z.object({}));
export type ChatForkGetRequest = z.infer<typeof chatForkGetRequestSchema>;

export const chatForkGetResponseSchema = lazySchema(() =>
  z.object({
    /** Host-global, not epic-scoped: a fork episode can span chats across tasks. */
    event: chatForkEventSchema.nullable(),
  }),
);
export type ChatForkGetResponse = z.infer<typeof chatForkGetResponseSchema>;
