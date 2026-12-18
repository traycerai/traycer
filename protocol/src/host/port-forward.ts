/**
 * Port forwards: a loopback port on one of the user's machines made reachable
 * as a loopback port on another, over `host.tunnel.open`.
 *
 * Two tables, on two hosts. The OWNED FORWARD lives on the agent's own host
 * and is the whole record. The HELD LEASE lives on the other machine and is
 * either a bound loopback listener (`listen`) or permission for one owner to
 * reach one named port (`target`). Without the second form an owner could
 * reach any loopback port on the other machine just by asking.
 *
 * Host-to-host verbs (`host.portForward.*`) are for the host-agent principal
 * and carry `epicId` at the top level, because both the editor-role gate and
 * the communication-graph capture read it there. App-facing verbs
 * (`portForward.*`) are for the user principal.
 *
 * The OWNER mints `leaseId`, before the acquire leaves. That is what lets it
 * record the release it may come to owe while the call is still in flight: an
 * id that only existed in the answer could not be released when the answer
 * was lost. `ownerIncarnation` names the owning host PROCESS, so the lease
 * host can tell a straggler from a dead process apart from the live one, and
 * retire everything an older incarnation held when a newer one appears.
 *
 * Every method here is brand-new and unknown to every host shipped before it,
 * so each degrades as `unsupported`.
 */
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * The lowest port a host offers to forward or creates a forward on. It comes
 * down only once both computers support lower ports and older apps can read
 * them; until then a lower port is read, never created.
 */
export const PORT_FORWARD_MIN_PORT = 1024;
export const PORT_FORWARD_MAX_PORT = 65_535;

/** The lowest port a current line carries. Port 0 is never a forward's port. */
const PORT_FORWARD_READ_MIN_PORT = 1;

/** How many recent events an owned forward keeps; older ones fall off the front. */
export const PORT_FORWARD_RECENT_EVENT_LIMIT = 20;

/**
 * The port as every line before low ports binds it: `chat.subscribe` 1.14 to
 * 1.64, `host.portForward.acquireLease` and `portForward.listForHost` 1.0. A
 * literal: those lines are released and never move.
 */
const portForwardPortSchemaPreLowPorts = lazySchema(() =>
  z.number().int().min(1024).max(PORT_FORWARD_MAX_PORT),
);

/**
 * Two arms rather than one wider range, so the older lines' range stays one
 * arm of it: the registry's additivity check reads a lowered bound as an
 * incompatible change, and an added arm as growth.
 */
export const portForwardPortSchema = lazySchema(() =>
  z.union([
    portForwardPortSchemaPreLowPorts,
    z.number().int().min(PORT_FORWARD_READ_MIN_PORT).max(1023),
  ]),
);

function readableBeforeLowPorts(port: number): boolean {
  return portForwardPortSchemaPreLowPorts.safeParse(port).success;
}

function forwardEndsFields(port: z.ZodType<number>) {
  return {
    target: z.object({
      hostId: z.string().min(1),
      port,
    }),
    listen: z.object({
      hostId: z.string().min(1),
      requestedPort: port,
      boundPort: port.nullable(),
    }),
  };
}

export const portForwardStateSchema = lazySchema(() =>
  z.enum(["binding", "active", "interrupted", "stopped"]),
);
export type PortForwardState = z.infer<typeof portForwardStateSchema>;

export const portForwardEventKindSchema = lazySchema(() =>
  z.enum([
    "port-taken",
    "target-refused",
    "lease-reaped",
    "link-dropped",
    "cut-by-user",
  ]),
);
export type PortForwardEventKind = z.infer<typeof portForwardEventKindSchema>;

export const portForwardEventSchema = lazySchema(() =>
  z.object({
    atMs: z.number(),
    kind: portForwardEventKindSchema,
    detail: z.string().nullable(),
  }),
);
export type PortForwardEvent = z.infer<typeof portForwardEventSchema>;

export const portForwardCountersSchema = lazySchema(() =>
  z.object({
    openConnections: z.number().int().nonnegative(),
    totalConnections: z.number().int().nonnegative(),
    bytesIn: z.number().nonnegative(),
    bytesOut: z.number().nonnegative(),
  }),
);
export type PortForwardCounters = z.infer<typeof portForwardCountersSchema>;

/** The owned forward as `portForward.listForHost` 1.0 binds it. Frozen. */
const ownedPortForwardSchemaPreLowPorts = lazySchema(() =>
  z.object({
    forwardId: z.string().min(1),
    epicId: z.string().min(1),
    ownerAgentId: z.string().min(1),
    description: z.string(),
    target: z.object({
      hostId: z.string().min(1),
      port: portForwardPortSchemaPreLowPorts,
    }),
    listen: z.object({
      hostId: z.string().min(1),
      requestedPort: portForwardPortSchemaPreLowPorts,
      boundPort: portForwardPortSchemaPreLowPorts.nullable(),
    }),
    state: portForwardStateSchema,
    /** Why it is `interrupted` or `stopped`; null otherwise. */
    stateReason: z.string().nullable(),
    createdAtMs: z.number(),
    counters: portForwardCountersSchema,
    recentEvents: z.array(portForwardEventSchema),
  }),
);

/** The owned forward, as the owning host reports it. */
export const ownedPortForwardSchema = lazySchema(() =>
  ownedPortForwardSchemaPreLowPorts.extend(
    forwardEndsFields(portForwardPortSchema),
  ),
);
export type OwnedPortForward = z.infer<typeof ownedPortForwardSchema>;

/**
 * One of an agent's forwards as its CHAT shows it (`chat.subscribe@1.14`,
 * `snapshot.portForwards` and `portForwardsChanged`). Its own shape, not
 * {@link ownedPortForwardSchema}: there are NO counters here. Bytes and open
 * connections change with every packet, the chat's set is re-sent whole on
 * every change, and the chat row does not show them - so carrying them would
 * buy a frame per packet for nothing. The host-level listing
 * (`portForward.listForHost`) is where counters live.
 *
 * Only `active` and `interrupted` ever appear: a `binding` forward has no id
 * its agent knows yet, and a `stopped` one is gone.
 */
/**
 * The only two states a chat row can be in, as a schema of its own so an
 * invalid frame is REJECTED rather than rendered: a row reusing the four-value
 * {@link portForwardStateSchema} let `binding` and `stopped` through to a
 * renderer that shows every non-interrupted state as forwarding.
 */
export const chatPortForwardStateSchema = lazySchema(() =>
  z.enum(["active", "interrupted"]),
);
export type ChatPortForwardState = z.infer<typeof chatPortForwardStateSchema>;

/** The chat row as `chat.subscribe` 1.14 to 1.64 bind it. Frozen. */
export const chatPortForwardSchemaPreLowPorts = lazySchema(() =>
  z.object({
    forwardId: z.string().min(1),
    description: z.string(),
    target: z.object({
      hostId: z.string().min(1),
      port: portForwardPortSchemaPreLowPorts,
    }),
    listen: z.object({
      hostId: z.string().min(1),
      requestedPort: portForwardPortSchemaPreLowPorts,
      boundPort: portForwardPortSchemaPreLowPorts.nullable(),
    }),
    state: chatPortForwardStateSchema,
    /** Why it is `interrupted`; null otherwise. */
    stateReason: z.string().nullable(),
    createdAtMs: z.number(),
    recentEvents: z.array(portForwardEventSchema),
  }),
);

export const chatPortForwardSchema = lazySchema(() =>
  chatPortForwardSchemaPreLowPorts.extend(
    forwardEndsFields(portForwardPortSchema),
  ),
);
export type ChatPortForward = z.infer<typeof chatPortForwardSchema>;

/**
 * Whether a line before low ports can read this forward: its target,
 * requested and bound ports are all 1024 or above. A host serving such a line
 * leaves out a forward that fails this, rather than the whole frame or answer.
 */
export function portForwardReadableBeforeLowPorts(
  forward: ChatPortForward | OwnedPortForward,
): boolean {
  return (
    readableBeforeLowPorts(forward.target.port) &&
    readableBeforeLowPorts(forward.listen.requestedPort) &&
    (forward.listen.boundPort === null ||
      readableBeforeLowPorts(forward.listen.boundPort))
  );
}

/**
 * Which half of the forward the lease host holds: the loopback LISTENER, or
 * permission to reach one named TARGET port.
 */
export const portForwardLeaseRoleSchema = lazySchema(() =>
  z.enum(["listen", "target"]),
);
export type PortForwardLeaseRole = z.infer<typeof portForwardLeaseRoleSchema>;

/** A held lease as `portForward.listForHost` 1.0 binds it. Frozen. */
const heldPortForwardLeaseSchemaPreLowPorts = lazySchema(() =>
  z.object({
    leaseId: z.string().min(1),
    forwardId: z.string().min(1),
    epicId: z.string().min(1),
    ownerHostId: z.string().min(1),
    role: portForwardLeaseRoleSchema,
    /** The bound listener's port for `listen`; the reachable port for `target`. */
    port: portForwardPortSchemaPreLowPorts,
    description: z.string(),
    createdAtMs: z.number(),
    openConnections: z.number().int().nonnegative(),
  }),
);

/** A held lease, as the machine holding it reports it. */
export const heldPortForwardLeaseSchema = lazySchema(() =>
  heldPortForwardLeaseSchemaPreLowPorts.extend({
    port: portForwardPortSchema,
  }),
);
export type HeldPortForwardLease = z.infer<typeof heldPortForwardLeaseSchema>;

// ─── host-to-host ───────────────────────────────────────────────────────────

/** The acquire request as `host.portForward.acquireLease` 1.0 binds it. Frozen. */
const hostPortForwardAcquireLeaseRequestSchemaPreLowPorts = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    leaseId: z.string().min(1),
    forwardId: z.string().min(1),
    ownerIncarnation: z.string().min(1),
    role: portForwardLeaseRoleSchema,
    /** The port to listen on (same port first) for `listen`; the port to reach for `target`. */
    port: portForwardPortSchemaPreLowPorts,
    description: z.string(),
  }),
);

export const hostPortForwardAcquireLeaseRequestSchema = lazySchema(() =>
  hostPortForwardAcquireLeaseRequestSchemaPreLowPorts.extend({
    port: portForwardPortSchema,
  }),
);
export type HostPortForwardAcquireLeaseRequest = z.infer<
  typeof hostPortForwardAcquireLeaseRequestSchema
>;

export const portForwardLeaseRefusalReasonSchema = lazySchema(() =>
  z.enum([
    /** The port is one of the lease host's own control ports. */
    "control-port",
    /** Neither the requested port nor any other could be bound. */
    "no-free-port",
    /** The lease host is shutting down. */
    "closing",
    /** This lease id was already released; a release overtook its acquire. */
    "released",
    /** The owner incarnation has been superseded by a newer one from that host. */
    "superseded",
  ]),
);
export type PortForwardLeaseRefusalReason = z.infer<
  typeof portForwardLeaseRefusalReasonSchema
>;

/** The answer's `held` arm as `host.portForward.acquireLease` 1.0 binds it. Frozen. */
const hostPortForwardAcquireLeaseHeldSchemaPreLowPorts = lazySchema(() =>
  z.object({
    outcome: z.literal("held"),
    /** The port actually bound or admitted. */
    port: portForwardPortSchemaPreLowPorts,
    /** False when the requested listen port was taken and another was bound. */
    keptRequestedPort: z.boolean(),
  }),
);

const hostPortForwardAcquireLeaseRefusedSchema = lazySchema(() =>
  z.object({
    outcome: z.literal("refused"),
    reason: portForwardLeaseRefusalReasonSchema,
  }),
);

const hostPortForwardAcquireLeaseResponseSchemaPreLowPorts = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    hostPortForwardAcquireLeaseHeldSchemaPreLowPorts,
    hostPortForwardAcquireLeaseRefusedSchema,
  ]),
);

export const hostPortForwardAcquireLeaseResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    hostPortForwardAcquireLeaseHeldSchemaPreLowPorts.extend({
      port: portForwardPortSchema,
    }),
    hostPortForwardAcquireLeaseRefusedSchema,
  ]),
);
export type HostPortForwardAcquireLeaseResponse = z.infer<
  typeof hostPortForwardAcquireLeaseResponseSchema
>;

export const hostPortForwardAcquireLeaseV10 = defineRpcContract({
  method: "host.portForward.acquireLease",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostPortForwardAcquireLeaseRequestSchemaPreLowPorts,
  responseSchema: hostPortForwardAcquireLeaseResponseSchemaPreLowPorts,
});

/**
 * 1.1: the request and the answer carry any port from 1. A caller on 1.0 is
 * never answered a port below 1024: the lease host releases such a lease and
 * refuses it.
 */
export const hostPortForwardAcquireLeaseV11 = defineRpcContract({
  method: "host.portForward.acquireLease",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostPortForwardAcquireLeaseRequestSchema,
  responseSchema: hostPortForwardAcquireLeaseResponseSchema,
});

/** A 1.0 request or answer read as 1.1: every 1.0 port is a 1.1 port. */
export const hostPortForwardAcquireLeaseUpgradeV10ToV11 = defineUpgradePath<
  typeof hostPortForwardAcquireLeaseV10,
  typeof hostPortForwardAcquireLeaseV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const hostPortForwardReleaseLeaseRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    leaseId: z.string().min(1),
    ownerIncarnation: z.string().min(1),
  }),
);
export type HostPortForwardReleaseLeaseRequest = z.infer<
  typeof hostPortForwardReleaseLeaseRequestSchema
>;

/**
 * Always success, an unknown lease included: the owner retries a release
 * against a machine that may have restarted, and "already gone" is the answer
 * it wants.
 */
export const hostPortForwardReleaseLeaseResponseSchema = lazySchema(() =>
  z.object({
    released: z.literal(true),
  }),
);

export const hostPortForwardReleaseLeaseV10 = defineRpcContract({
  method: "host.portForward.releaseLease",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostPortForwardReleaseLeaseRequestSchema,
  responseSchema: hostPortForwardReleaseLeaseResponseSchema,
});

/**
 * Why a lease ended on the machine holding it, when the owner could not
 * otherwise learn. Per-connection trouble (a refused target, a dropped link)
 * is NOT here: it rides the reset of the tunnel it happened on. A lease that
 * ended has no tunnel and never will, so it dials back instead.
 */
export const portForwardLeaseEndCauseSchema = lazySchema(() =>
  z.enum(["cut-by-user", "listener-failed"]),
);
export type PortForwardLeaseEndCause = z.infer<
  typeof portForwardLeaseEndCauseSchema
>;

export const hostPortForwardLeaseEndedRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    leaseId: z.string().min(1),
    cause: portForwardLeaseEndCauseSchema,
  }),
);
export type HostPortForwardLeaseEndedRequest = z.infer<
  typeof hostPortForwardLeaseEndedRequestSchema
>;

/** Always success: a forward the owner no longer has is one it need not be told about. */
export const hostPortForwardLeaseEndedResponseSchema = lazySchema(() =>
  z.object({
    acknowledged: z.literal(true),
  }),
);

export const hostPortForwardLeaseEndedV10 = defineRpcContract({
  method: "host.portForward.leaseEnded",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostPortForwardLeaseEndedRequestSchema,
  responseSchema: hostPortForwardLeaseEndedResponseSchema,
});

// ─── app-facing ─────────────────────────────────────────────────────────────

export const portForwardListForHostRequestSchema = lazySchema(() =>
  z.object({}),
);

/** The host's two tables, shown as they are. */
export const portForwardListForHostResponseSchema = lazySchema(() =>
  z.object({
    owned: z.array(ownedPortForwardSchema),
    held: z.array(heldPortForwardLeaseSchema),
  }),
);
export type PortForwardListForHostResponse = z.infer<
  typeof portForwardListForHostResponseSchema
>;

const portForwardListForHostResponseSchemaPreLowPorts = lazySchema(() =>
  z.object({
    owned: z.array(ownedPortForwardSchemaPreLowPorts),
    held: z.array(heldPortForwardLeaseSchemaPreLowPorts),
  }),
);

export const portForwardListForHostV10 = defineRpcContract({
  method: "portForward.listForHost",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: portForwardListForHostRequestSchema,
  responseSchema: portForwardListForHostResponseSchemaPreLowPorts,
});

/**
 * 1.1: rows on any port from 1. A 1.0 caller is served
 * {@link projectPortForwardListForHostResponseToV10}.
 */
export const portForwardListForHostV11 = defineRpcContract({
  method: "portForward.listForHost",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: portForwardListForHostRequestSchema,
  responseSchema: portForwardListForHostResponseSchema,
});

/** A 1.0 answer read as 1.1: every 1.0 row is a 1.1 row. */
export const portForwardListForHostUpgradeV10ToV11 = defineUpgradePath<
  typeof portForwardListForHostV10,
  typeof portForwardListForHostV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** The list a 1.0 caller can read: every row on a port below 1024 left out. */
export function projectPortForwardListForHostResponseToV10(
  response: PortForwardListForHostResponse,
): PortForwardListForHostResponse {
  return {
    owned: response.owned.filter(portForwardReadableBeforeLowPorts),
    held: response.held.filter((lease) => readableBeforeLowPorts(lease.port)),
  };
}

export const portForwardStopRequestSchema = lazySchema(() =>
  z.object({
    forwardId: z.string().min(1),
  }),
);

/** Idempotent; `stopped` is false when there was no such forward. */
export const portForwardStopResponseSchema = lazySchema(() =>
  z.object({
    stopped: z.boolean(),
  }),
);

export const portForwardStopV10 = defineRpcContract({
  method: "portForward.stop",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: portForwardStopRequestSchema,
  responseSchema: portForwardStopResponseSchema,
});

export const portForwardCutLeaseRequestSchema = lazySchema(() =>
  z.object({
    leaseId: z.string().min(1),
  }),
);

/** Idempotent; `cut` is false when there was no such lease. */
export const portForwardCutLeaseResponseSchema = lazySchema(() =>
  z.object({
    cut: z.boolean(),
  }),
);

export const portForwardCutLeaseV10 = defineRpcContract({
  method: "portForward.cutLease",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: portForwardCutLeaseRequestSchema,
  responseSchema: portForwardCutLeaseResponseSchema,
});

/**
 * FATAL `code` a lease host puts on a tunnel it could not connect to the
 * target port. A per-connection event, so it rides the tunnel's own reset.
 */
export const TUNNEL_TARGET_REFUSED_CODE = "TUNNEL_TARGET_REFUSED";

/**
 * FATAL `code` on a tunnel refused because the dialing principal may not edit
 * the lease's task RIGHT NOW. Deliberately not `TUNNEL_NOT_AUTHORIZED`: that
 * one says "no such lease here", which the other side acts on by forgetting
 * the lease. A role refusal says nothing about the lease - it is still held,
 * and still owed a release - so it must never read as that.
 */
export const TUNNEL_NO_EDIT_ACCESS_CODE = "TUNNEL_NO_EDIT_ACCESS";

/**
 * FATAL `code` on a tunnel that reached an owner whose forward is still being
 * CREATED: the lease host bound its listener and accepted a connection before
 * its acquire answer got back. Refused, because a forward that is not `active`
 * carries no connection - but, like a role refusal, it says nothing about the
 * lease, so it must not read as `TUNNEL_NOT_AUTHORIZED` and cost the listener.
 */
export const TUNNEL_LEASE_NOT_READY_CODE = "TUNNEL_LEASE_NOT_READY";
