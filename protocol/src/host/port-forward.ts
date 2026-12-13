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
 *
 * Ports 1-1023 arrived after the first release. Every contract released before
 * them keeps {@link legacyPortForwardPortSchema}, and a peer that negotiated
 * one of those lines is never sent a forward, lease or chat row below 1024:
 * the host drops such a record on the way down rather than refusing the call.
 */
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** Port 0 is never a forward's port: it asks the OS to pick one. */
export const PORT_FORWARD_MIN_PORT = 1;
/**
 * The floor every contract released before ports 1-1023 binds. A record below
 * it is withheld from a peer on one of those lines.
 */
export const PORT_FORWARD_LEGACY_MIN_PORT = 1024;
export const PORT_FORWARD_MAX_PORT = 65_535;

/** How many recent events an owned forward keeps; older ones fall off the front. */
export const PORT_FORWARD_RECENT_EVENT_LIMIT = 20;

/** The port as every line released before ports 1-1023 decodes it. */
export const legacyPortForwardPortSchema = lazySchema(() =>
  z.number().int().min(PORT_FORWARD_LEGACY_MIN_PORT).max(PORT_FORWARD_MAX_PORT),
);

/**
 * Any forwardable port, 1-65535, declared as the legacy range plus ports
 * 1-1023 rather than as one wider bound: a minor may not widen a bound, but it
 * may add a union arm beside the old form, and that is what lets the `@1.1`
 * lines admit ports below 1024 over a byte-identical `@1.0`.
 */
export const portForwardPortSchema = lazySchema(() =>
  z.union([
    legacyPortForwardPortSchema,
    z
      .number()
      .int()
      .min(PORT_FORWARD_MIN_PORT)
      .max(PORT_FORWARD_LEGACY_MIN_PORT - 1),
  ]),
);

/** Whether a peer on a line released before ports 1-1023 can decode `port`. */
export function portForwardPortFitsLegacyRange(port: number): boolean {
  return port >= PORT_FORWARD_LEGACY_MIN_PORT;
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

type PortForwardPortSchema =
  | typeof portForwardPortSchema
  | typeof legacyPortForwardPortSchema;

function buildOwnedPortForwardSchema(port: PortForwardPortSchema) {
  return z.object({
    forwardId: z.string().min(1),
    epicId: z.string().min(1),
    ownerAgentId: z.string().min(1),
    description: z.string(),
    target: z.object({
      hostId: z.string().min(1),
      port,
    }),
    listen: z.object({
      hostId: z.string().min(1),
      requestedPort: port,
      boundPort: port.nullable(),
    }),
    state: portForwardStateSchema,
    /** Why it is `interrupted` or `stopped`; null otherwise. */
    stateReason: z.string().nullable(),
    createdAtMs: z.number(),
    counters: portForwardCountersSchema,
    recentEvents: z.array(portForwardEventSchema),
  });
}

/** The owned forward, as the owning host reports it. */
export const ownedPortForwardSchema = lazySchema(() =>
  buildOwnedPortForwardSchema(portForwardPortSchema),
);
/** {@link ownedPortForwardSchema} as `portForward.listForHost@1.0` decodes it. */
const legacyOwnedPortForwardSchema = lazySchema(() =>
  buildOwnedPortForwardSchema(legacyPortForwardPortSchema),
);
export type OwnedPortForward = z.infer<typeof ownedPortForwardSchema>;

/** Whether every port the forward names fits a line released before ports 1-1023. */
function portForwardRouteFitsLegacyRange(
  forward: Pick<OwnedPortForward, "target" | "listen">,
): boolean {
  return (
    portForwardPortFitsLegacyRange(forward.target.port) &&
    portForwardPortFitsLegacyRange(forward.listen.requestedPort) &&
    (forward.listen.boundPort === null ||
      portForwardPortFitsLegacyRange(forward.listen.boundPort))
  );
}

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

function buildChatPortForwardSchema(port: PortForwardPortSchema) {
  return z.object({
    forwardId: z.string().min(1),
    description: z.string(),
    target: z.object({
      hostId: z.string().min(1),
      port,
    }),
    listen: z.object({
      hostId: z.string().min(1),
      requestedPort: port,
      boundPort: port.nullable(),
    }),
    state: chatPortForwardStateSchema,
    /** Why it is `interrupted`; null otherwise. */
    stateReason: z.string().nullable(),
    createdAtMs: z.number(),
    recentEvents: z.array(portForwardEventSchema),
  });
}

/** The chat row from `chat.subscribe@1.57` on, where ports 1-1023 may appear. */
export const chatPortForwardSchema = lazySchema(() =>
  buildChatPortForwardSchema(portForwardPortSchema),
);
/** The chat row as `chat.subscribe@1.14` through `@1.56` decode it. */
export const legacyChatPortForwardSchema = lazySchema(() =>
  buildChatPortForwardSchema(legacyPortForwardPortSchema),
);
export type ChatPortForward = z.infer<typeof chatPortForwardSchema>;

/**
 * The rows a `chat.subscribe` peer below `@1.57` may be sent: every port the
 * row names fits the legacy range. The host drops the rest from such a peer's
 * `snapshot.portForwards` and `portForwardsChanged`; the forward itself is
 * untouched.
 */
export function withholdLowPortChatForwards(
  rows: readonly ChatPortForward[],
): ChatPortForward[] {
  return rows.filter(portForwardRouteFitsLegacyRange);
}

/**
 * Which half of the forward the lease host holds: the loopback LISTENER, or
 * permission to reach one named TARGET port.
 */
export const portForwardLeaseRoleSchema = lazySchema(() =>
  z.enum(["listen", "target"]),
);
export type PortForwardLeaseRole = z.infer<typeof portForwardLeaseRoleSchema>;

function buildHeldPortForwardLeaseSchema(port: PortForwardPortSchema) {
  return z.object({
    leaseId: z.string().min(1),
    forwardId: z.string().min(1),
    epicId: z.string().min(1),
    ownerHostId: z.string().min(1),
    role: portForwardLeaseRoleSchema,
    /** The bound listener's port for `listen`; the reachable port for `target`. */
    port,
    description: z.string(),
    createdAtMs: z.number(),
    openConnections: z.number().int().nonnegative(),
  });
}

/** A held lease, as the machine holding it reports it. */
export const heldPortForwardLeaseSchema = lazySchema(() =>
  buildHeldPortForwardLeaseSchema(portForwardPortSchema),
);
/** {@link heldPortForwardLeaseSchema} as `portForward.listForHost@1.0` decodes it. */
const legacyHeldPortForwardLeaseSchema = lazySchema(() =>
  buildHeldPortForwardLeaseSchema(legacyPortForwardPortSchema),
);
export type HeldPortForwardLease = z.infer<typeof heldPortForwardLeaseSchema>;

// ─── host-to-host ───────────────────────────────────────────────────────────

function buildHostPortForwardAcquireLeaseRequestSchema(
  port: PortForwardPortSchema,
) {
  return z.object({
    epicId: z.string().min(1),
    leaseId: z.string().min(1),
    forwardId: z.string().min(1),
    ownerIncarnation: z.string().min(1),
    role: portForwardLeaseRoleSchema,
    /** The port to listen on (same port first) for `listen`; the port to reach for `target`. */
    port,
    description: z.string(),
  });
}

export const hostPortForwardAcquireLeaseRequestSchema = lazySchema(() =>
  buildHostPortForwardAcquireLeaseRequestSchema(portForwardPortSchema),
);
const legacyHostPortForwardAcquireLeaseRequestSchema = lazySchema(() =>
  buildHostPortForwardAcquireLeaseRequestSchema(legacyPortForwardPortSchema),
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

function buildHostPortForwardAcquireLeaseResponseSchema(
  port: PortForwardPortSchema,
) {
  return z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("held"),
      /** The port actually bound or admitted. */
      port,
      /** False when the requested listen port was taken and another was bound. */
      keptRequestedPort: z.boolean(),
    }),
    z.object({
      outcome: z.literal("refused"),
      reason: portForwardLeaseRefusalReasonSchema,
    }),
  ]);
}

export const hostPortForwardAcquireLeaseResponseSchema = lazySchema(() =>
  buildHostPortForwardAcquireLeaseResponseSchema(portForwardPortSchema),
);
const legacyHostPortForwardAcquireLeaseResponseSchema = lazySchema(() =>
  buildHostPortForwardAcquireLeaseResponseSchema(legacyPortForwardPortSchema),
);
export type HostPortForwardAcquireLeaseResponse = z.infer<
  typeof hostPortForwardAcquireLeaseResponseSchema
>;

export const hostPortForwardAcquireLeaseV10 = defineRpcContract({
  method: "host.portForward.acquireLease",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: legacyHostPortForwardAcquireLeaseRequestSchema,
  responseSchema: legacyHostPortForwardAcquireLeaseResponseSchema,
});

/**
 * `@1.1` admits ports 1-1023 in the request and the answer. An owner sends a
 * port below 1024 only to a lease host that serves this minor
 * (`PORT_FORWARD_LOW_PORT_REQUIRED_HOST_VERSION`), and a `@1.0` owner never
 * asks for one; a lease host that binds an OS-chosen port below 1024 for a
 * `@1.0` owner must answer it without that port.
 */
export const hostPortForwardAcquireLeaseV11 = defineRpcContract({
  method: "host.portForward.acquireLease",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostPortForwardAcquireLeaseRequestSchema,
  responseSchema: hostPortForwardAcquireLeaseResponseSchema,
});

/** Every `@1.0` request and answer is already a `@1.1` one. */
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
const legacyPortForwardListForHostResponseSchema = lazySchema(() =>
  z.object({
    owned: z.array(legacyOwnedPortForwardSchema),
    held: z.array(legacyHeldPortForwardLeaseSchema),
  }),
);
export type PortForwardListForHostResponse = z.infer<
  typeof portForwardListForHostResponseSchema
>;

export const portForwardListForHostV10 = defineRpcContract({
  method: "portForward.listForHost",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: portForwardListForHostRequestSchema,
  responseSchema: legacyPortForwardListForHostResponseSchema,
});

/** `@1.1` lists forwards and leases on ports 1-1023 too. */
export const portForwardListForHostV11 = defineRpcContract({
  method: "portForward.listForHost",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: portForwardListForHostRequestSchema,
  responseSchema: portForwardListForHostResponseSchema,
});

export const portForwardListForHostUpgradeV10ToV11 = defineUpgradePath<
  typeof portForwardListForHostV10,
  typeof portForwardListForHostV11
>({
  from: { major: 1, minor: 0 },
  to: { major: 1, minor: 1 },
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * What a `portForward.listForHost@1.0` caller is served: the same two tables
 * without any forward or lease on a port below 1024, which that caller cannot
 * decode. A row withheld here can still be stopped by its agent, and is listed
 * in full to a `@1.1` caller.
 */
export function projectPortForwardListForHostBeforeLowPorts(
  response: PortForwardListForHostResponse,
): PortForwardListForHostResponse {
  return {
    owned: response.owned.filter(portForwardRouteFitsLegacyRange),
    held: response.held.filter((lease) =>
      portForwardPortFitsLegacyRange(lease.port),
    ),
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
