/**
 * `notifications.subscribe@1.0` / `@1.1` / `@1.2` - versioned streaming-RPC contract for
 * the per-user notifications Y.Doc subscription.
 *
 * `userId` is inferred from the host authentication context, and never
 * sent in the open request. At `@1.2` a reconnect can offer its state vector.
 *
 * Server frames:
 *
 * - `snapshot`  - initial state for the user's notifications doc. Text
 *                 envelope carries the document schema version. When it also
 *                 carries the host vector, the paired binary is a Yjs diff
 *                 against the offer. Otherwise it is a full snapshot.
 * - `update`    - an incremental Y.Doc update. Binary-only payload.
 * - `pong`      - heartbeat response to a client `ping`. Text-only.
 * - `awareness` - (`@1.1`) awareness update for the per-user notification
 *                 room, carrying agent-activity presence. Binary-only payload
 *                 (a y-protocols awareness encoding). Server-only: the GUI
 *                 reads activity and never publishes it, so there is no
 *                 matching client frame.
 *
 * Client frames:
 *
 * - `applyUpdate` - an incremental Y.Doc update pushed by the client.
 *                   Binary payload.
 * - `ping`        - heartbeat. Text-only.
 */
import { z } from "zod";
import {
  BULK_QOS_BODY_THRESHOLD_BYTES,
  muxMessageBodySize,
} from "@traycer/protocol/host-transport/chunking";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { hostBusyBreakdownV1Schema } from "@traycer/protocol/host/status/contracts";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * Awareness state field under which each host publishes its agent-activity
 * presence for the per-user notification room (`notifications:<userId>`),
 * grouped by epic:
 *
 * ```ts
 * { [epicId: string]: { working: string[]; turn: string[] } }
 * ```
 *
 * `working` is every agent id at the `hasActivity` level; `turn` is the subset
 * whose work is an actual agent **turn** (running or activating), as opposed to
 * background-only work (`run_in_background` / a subagent / Monitor / a
 * scheduled wakeup) that keeps a session non-idle while the agent itself is not
 * executing. The cloud merges one awareness entry per host, so the cross-host
 * union is free: a client sees working agents regardless of which host runs
 * them, and a host that dies or disconnects ages out of awareness, clearing its
 * own spinners with no cleanup protocol.
 *
 * Awareness rides an opaque binary payload (the `awareness` frame is
 * `hasBinaryPayload: true`), so this value is NOT schema-validated and is NOT
 * covered by the stream contract's `major`/`minor` negotiation - a reader
 * cannot learn from the handshake whether its peer publishes it. Four rules
 * follow, and all of them are load-bearing:
 *
 * 1. The shape above is FROZEN. Never reshape it; extend only by adding new
 *    awareness fields beside it. Readers shape-check what they find and drop
 *    what they do not recognise, so repurposing this field makes agents
 *    silently vanish from the working set on older clients.
 * 2. Absence is per-HOST, and must be read that way. Cloud-merged awareness
 *    carries one entry per host, so a single client can see an old host (field
 *    absent) and a new host (field present) simultaneously - indefinitely, not
 *    just during a rollout. An epicId absent from every entry's map is idle.
 * 3. Shape-check PER ENTRY and per epic bucket (`Array.isArray` on `working`
 *    and `turn`), and skip the offending entry or bucket rather than the whole
 *    read. One malformed publisher must not blank out every other host.
 * 4. Ids in `working` but not in `turn` are genuinely background-only. A host
 *    whose entry carries no usable tier information (`turn` absent or
 *    malformed) has an UNKNOWN tier: degrade its working ids to turns, the
 *    conservative pre-existing behaviour. A publisher therefore only needs to
 *    list ids it can positively classify; agents with no turn/background
 *    distinction (terminal agents, CLI/TUI runs) simply stay in the turn set.
 *
 * Published by the host's per-user notification-room activity pin, filtered to
 * the room's userId (rooms are per-user; publishing another user's agents would
 * leak spinners across users on a shared host). Read by the gui-app's
 * cross-epic activity surfaces. Shared here so writer and reader cannot drift.
 */
export const AGENT_ACTIVITY_AWARENESS_FIELD = "agentActivityByEpic";

/**
 * Awareness state field under which each host stamps its own `hostId` on the
 * {@link AGENT_ACTIVITY_AWARENESS_FIELD} entry it publishes. Diagnostics, plus
 * it lets a client tell its own host's entry apart from remote ones.
 *
 * Same frozen-shape and per-host-absence rules as
 * {@link AGENT_ACTIVITY_AWARENESS_FIELD}: a plain string, outside
 * `major`/`minor` negotiation, and OPTIONAL by design - an entry missing this
 * field is still a valid activity entry and its epic buckets must still be
 * read. Never treat it as a key or a filter.
 */
export const AGENT_ACTIVITY_HOST_ID_AWARENESS_FIELD = "agentActivityHostId";

/**
 * Awareness state field under which each host publishes its own RUNTIME status
 * — the drain-relevant facts about what it is doing right now:
 *
 * ```ts
 * {
 *   busy: boolean;
 *   busySessionCount: number;
 *   updateProgress: { state: "updating" | "failed"; error: string | null } | null;
 *   busyBreakdown?: {
 *     workingAgents: number;
 *     activeTerminalAgents: number;
 *     busyTerminals: number;
 *   } | null;
 * }
 * ```
 *
 * These facts used to ride the cloud `GET /api/v3/hosts` DTO, on a lease the
 * host refreshed every 20 seconds. That lease is gone, and its replacement is
 * refreshed on the order of MINUTES — far too coarse for a session count that
 * gates a destructive "Apply now — ends N sessions" button. So they moved to
 * the two channels that are actually live: `host.status@1.2` for a client
 * holding a session to the host, and this field for a client that holds the
 * room but no session (the cross-host case — the My-Hosts-style surfaces).
 * `busyBreakdown` is optional here (and nullable) because awareness is
 * unnegotiated: an older host omits the key, a newer host that cannot split
 * the total may send `null`, and both must still parse.
 *
 * ADDITIVE, and additive is the whole point: awareness entries are per-host and
 * unnegotiated, so a host that does not publish this is not an error state, it
 * is the normal steady state for part of a fleet. Every rule on
 * {@link AGENT_ACTIVITY_AWARENESS_FIELD} applies here verbatim — frozen shape,
 * per-HOST absence, shape-check per entry, skip the offending entry rather than
 * the whole read.
 *
 * One rule is specific to this field, and it is the load-bearing one:
 * **absence is not zero.** A missing entry means "this host is not telling us",
 * and the only correct rendering is no drain information at all. Defaulting it
 * to `busySessionCount: 0` would state, in the UI, that ending the update now
 * costs nothing — about a host that never said so.
 */
export const HOST_RUNTIME_STATUS_AWARENESS_FIELD = "hostRuntimeStatus";

/**
 * Shape-check for one {@link HOST_RUNTIME_STATUS_AWARENESS_FIELD} value.
 *
 * Shared so the publishing host and the reading client cannot drift on a field
 * the stream contract's `major`/`minor` negotiation does not cover. Mirrors
 * `host.status@1.2`'s `updateProgress` and `busyBreakdown` arms — the same
 * fact reaching a client by a second route must not arrive in a second shape.
 * `busyBreakdown` is `.optional()` here (and `.nullable()`) so an older host's
 * entry, which never had the key, still parses; a negotiated RPC upgrade
 * instead writes `null`.
 *
 * Deliberately NOT `.strict()`, unlike the `GET /api/v3/hosts` DTO. There,
 * strictness makes a server-side addition fail loudly, because both ends of a
 * negotiated HTTP contract ship together. Here they do not: awareness entries
 * from old and new hosts coexist in one room indefinitely, so an unrecognised
 * key must be dropped and the rest of the entry still read — a strict parse
 * would blank out a newer host's busy count on every older client.
 */
export const hostRuntimeStatusAwarenessSchema = lazySchema(() =>
  z.object({
    busy: z.boolean(),
    busySessionCount: z.number().int().nonnegative(),
    updateProgress: z
      .object({
        state: z.enum(["updating", "failed"]),
        error: z.string().nullable(),
      })
      .nullable(),
    // V1 for good: awareness is unnegotiated, so a wider breakdown here would
    // reach every older client in the room at once. The shell and wake counts
    // are `host.status` @1.6 only.
    busyBreakdown: hostBusyBreakdownV1Schema.nullable().optional(),
  }),
);
export type HostRuntimeStatusAwareness = z.infer<
  typeof hostRuntimeStatusAwarenessSchema
>;

const hostRuntimeStatusAwarenessEntrySchema = lazySchema(() =>
  z.object({
    [HOST_RUNTIME_STATUS_AWARENESS_FIELD]: hostRuntimeStatusAwarenessSchema,
  }),
);

/**
 * Reads one awareness entry's runtime status, or `null` when the entry does not
 * carry a usable one.
 *
 * A helper rather than an inline `safeParse` at each call site because the NULL
 * RETURN is the contract: "field absent" and "field malformed" are the same
 * answer to a reader — no live source — and both must stay distinguishable from
 * a host that positively reported zero busy sessions. A caller that treats the
 * null as a falsy count reintroduces exactly the claim this field refuses to
 * make.
 */
export function readHostRuntimeStatusAwareness(
  entry: unknown,
): HostRuntimeStatusAwareness | null {
  const parsed = hostRuntimeStatusAwarenessEntrySchema.safeParse(entry);
  return parsed.success
    ? parsed.data[HOST_RUNTIME_STATUS_AWARENESS_FIELD]
    : null;
}

export const notificationsSubscribeOpenRequestSchema = lazySchema(() =>
  z.object({}),
);
export type NotificationsSubscribeOpenRequest = z.infer<
  typeof notificationsSubscribeOpenRequestSchema
>;

const notificationsSnapshotMetaSchema = lazySchema(() =>
  z.object({
    schemaVersion: z.string(),
  }),
);

// ─── Frozen notifications.subscribe@1.0 shape (as shipped) ────────────────
//
// IMMUTABLE. A client that negotiated @1.0 agreed to exactly these three frame
// kinds, so this union must never learn a new one - sending a peer a frame it
// did not negotiate is the host breaking the contract, not a "graceful"
// degrade the peer happens to drop.
export const notificationsSubscribeServerFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      meta: notificationsSnapshotMetaSchema,
      hasBinaryPayload: z.literal(true),
    }),
    z.object({
      kind: z.literal("update"),
      hasBinaryPayload: z.literal(true),
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type NotificationsSubscribeServerFrameV10 = z.infer<
  typeof notificationsSubscribeServerFrameSchemaV10
>;

// ─── notifications.subscribe@1.1 - additive: room awareness ───────────────
//
// Adds the `awareness` frame: a y-protocols awareness update for the per-user
// notification room, carrying each host's agent-activity presence (see
// `AGENT_ACTIVITY_AWARENESS_FIELD`). Binary-only, like the room's `update`
// frame - the payload is opaque to this contract and is NOT covered by
// `major`/`minor` negotiation, which is why the awareness FIELD shapes are
// frozen at their constants above.
//
// Server-only: the GUI reads activity and never publishes it, so the client
// frame union is unchanged across all three minors.
//
// Eligibility MUST be gated on the NEGOTIATED minor by the emitting resolver:
// a @1.0 client must never be sent this frame. Nothing in this contract
// enforces that at runtime (streams have no bridges), so the gate is a
// resolver obligation.
export const notificationsSubscribeServerFrameSchemaV11 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      meta: notificationsSnapshotMetaSchema,
      hasBinaryPayload: z.literal(true),
    }),
    z.object({
      kind: z.literal("update"),
      hasBinaryPayload: z.literal(true),
    }),
    z.object({
      kind: z.literal("pong"),
      hasBinaryPayload: z.literal(false),
    }),
    z.object({
      kind: z.literal("awareness"),
      hasBinaryPayload: z.literal(true),
    }),
  ]),
);
export type NotificationsSubscribeServerFrameV11 = z.infer<
  typeof notificationsSubscribeServerFrameSchemaV11
>;

// Charge the entire 1.2 SUBSCRIBE body against the interactive budget.
// A base64 quartet takes four JSON bytes and carries three vector bytes.
// The host's reply uses the same bound for its vector.
const notificationsV12Version = { major: 1, minor: 2 } as const;
const offerOverhead = muxMessageBodySize(
  {
    method: "notifications.subscribe",
    schemaVersion: notificationsV12Version,
    params: { stateVectorBase64: "" },
  },
  null,
);
const vectorQuartets = Math.floor(
  (BULK_QOS_BODY_THRESHOLD_BYTES - offerOverhead) / 4,
);
export const MAX_NOTIFICATIONS_STATE_VECTOR_BASE64_CHARS = 4 * vectorQuartets;
export const MAX_NOTIFICATIONS_STATE_VECTOR_BYTES = 3 * vectorQuartets;

const notificationStateVectorSchema = lazySchema(() =>
  z.base64().min(1).max(MAX_NOTIFICATIONS_STATE_VECTOR_BASE64_CHARS),
);

export const notificationsSubscribeOpenRequestSchemaV12 = lazySchema(() =>
  z.object({ stateVectorBase64: notificationStateVectorSchema.optional() }),
);

export const notificationsSubscribeServerFrameSchemaV12 = lazySchema(() => {
  const [snapshot, update, pong, awareness] =
    notificationsSubscribeServerFrameSchemaV11.options;
  return z.discriminatedUnion("kind", [
    snapshot.extend({
      meta: notificationsSnapshotMetaSchema.extend({
        hostStateVectorBase64: notificationStateVectorSchema.optional(),
      }),
    }),
    update,
    pong,
    awareness,
  ]);
});
export type NotificationsSubscribeServerFrameV12 = z.infer<
  typeof notificationsSubscribeServerFrameSchemaV12
>;

/** The latest installed shape. Host code builds frames against this. */
export const notificationsSubscribeServerFrameSchema =
  notificationsSubscribeServerFrameSchemaV12;
export type NotificationsSubscribeServerFrame =
  NotificationsSubscribeServerFrameV12;

export const notificationsSubscribeClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("applyUpdate"),
      hasBinaryPayload: z.literal(true),
    }),
    z.object({
      kind: z.literal("ping"),
      hasBinaryPayload: z.literal(false),
    }),
  ]),
);
export type NotificationsSubscribeClientFrame = z.infer<
  typeof notificationsSubscribeClientFrameSchema
>;

export const notificationsSubscribeV10 = defineStreamRpcContract({
  method: "notifications.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: notificationsSubscribeOpenRequestSchema,
  serverFrameSchema: notificationsSubscribeServerFrameSchemaV10,
  clientFrameSchema: notificationsSubscribeClientFrameSchema,
});

export const notificationsSubscribeV11 = defineStreamRpcContract({
  method: "notifications.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: notificationsSubscribeOpenRequestSchema,
  serverFrameSchema: notificationsSubscribeServerFrameSchemaV11,
  clientFrameSchema: notificationsSubscribeClientFrameSchema,
});

export const notificationsSubscribeV12 = defineStreamRpcContract({
  method: "notifications.subscribe",
  schemaVersion: notificationsV12Version,
  openRequestSchema: notificationsSubscribeOpenRequestSchemaV12,
  serverFrameSchema: notificationsSubscribeServerFrameSchemaV12,
  clientFrameSchema: notificationsSubscribeClientFrameSchema,
});
