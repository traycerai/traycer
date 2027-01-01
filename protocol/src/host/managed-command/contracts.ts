/**
 * Agents author commands with guidance on flushing output. People can control
 * their lifecycle, including relaunch after a host restart.
 *
 * Deliver lets a person recover held output. A committed
 * Stop fence can leave a shell's final output held behind a durable hold that
 * NOTHING else will ever clear, because the release that normally clears one is
 * the command's own next line and a finished shell has no next line. Without an
 * explicit human path that output is unreachable, and stays unreachable across
 * restarts. Asking for output the host is already holding for you is not
 * authoring a command; it is reading one.
 *
 * The output itself is carried by the stream in `./subscribe.ts`; the set of
 * commands a chat owns, and the subset of them currently held, both ride that
 * chat's `chat.subscribe` stream.
 */
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import {
  managedCommandConfigureAgentShellRequestSchema,
  managedCommandConfigureAgentShellResponseSchema,
  managedCommandConfigureRequestSchema,
  managedCommandControlRequestSchema,
  managedCommandControlResponseSchema,
  managedCommandControlResponseSchemaV10,
  managedCommandCreateRequestSchema,
  managedCommandCreateRequestSchemaV11,
  managedCommandCreateResponseSchema,
  managedCommandCreateResponseSchemaV11,
  managedCommandDeleteRequestSchema,
  managedCommandDeleteResponseSchema,
  managedCommandDeliverHeldRequestSchema,
  managedCommandDeliverHeldResponseSchema,
  managedCommandListRequestSchema,
  managedCommandListResponseSchema,
  managedCommandReadBackRequestSchema,
  managedCommandReadBackResponseSchema,
  managedCommandRestartRequestSchema,
  managedCommandRestartRequestSchemaV11,
  managedCommandRestartResponseSchema,
  managedCommandRestartResponseSchemaV11,
  managedCommandStopForAgentRequestSchema,
  managedCommandStopForAgentResponseSchema,
  managedCommandStopRemoteRequestSchema,
  managedCommandStopRemoteResponseSchema,
  managedCommandViewRequestSchema,
  managedCommandViewResponseSchema,
} from "@traycer/protocol/host/managed-command/unary-schemas";
import {
  managedCommandSubscribeOutputV10,
  managedCommandSubscribeOutputV11,
} from "@traycer/protocol/host/managed-command/subscribe";

/**
 * Idempotent: starting an already-running command is a no-op, not an error.
 *
 * `@1.0` shipped (cli-v1.2.0) returning the command WITHOUT
 * `relaunchOnHostRestart`, so it stays pinned to that pre-image: the host's
 * within-major projection (Zod's default strip against this schema) drops the
 * flag for a `1.0` peer. `@1.1` below is the line that carries it.
 */
export const managedCommandStartV10 = defineRpcContract({
  method: "managedCommand.start",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandControlRequestSchema,
  responseSchema: managedCommandControlResponseSchemaV10,
});

/**
 * `@1.1`: the same call, returning the command with `relaunchOnHostRestart`.
 * A minor rather than an in-place change to `1.0` because the released gate
 * treats any growth of a host→client shape on a shipped line as breaking -
 * a defaulted field included - and a `1.0` peer's frozen schema must keep
 * describing exactly the bytes it gets.
 */
export const managedCommandStartV11 = defineRpcContract({
  method: "managedCommand.start",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: managedCommandControlRequestSchema,
  responseSchema: managedCommandControlResponseSchema,
});

// The request did not change. The response grew a defaulted field, so a `1.0`
// response upgrades by parsing through the live schema, which fills the
// default (`true`: a host that only serves `1.0` predates the choice and
// respawns every survivor - see `managedCommandSchema`).
export const managedCommandStartUpgradeV10ToV11 = defineUpgradePath<
  typeof managedCommandStartV10,
  typeof managedCommandStartV11
>({
  from: managedCommandStartV10.schemaVersion,
  to: managedCommandStartV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) =>
    managedCommandControlResponseSchema.parse(response),
});

/**
 * The supervisor's graceful stop: TERM to the process group, grace, then KILL.
 * Same `1.0` pre-image / `1.1` live split as `managedCommand.start`.
 */
export const managedCommandStopV10 = defineRpcContract({
  method: "managedCommand.stop",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandControlRequestSchema,
  responseSchema: managedCommandControlResponseSchemaV10,
});

export const managedCommandStopV11 = defineRpcContract({
  method: "managedCommand.stop",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: managedCommandControlRequestSchema,
  responseSchema: managedCommandControlResponseSchema,
});

export const managedCommandStopUpgradeV10ToV11 = defineUpgradePath<
  typeof managedCommandStopV10,
  typeof managedCommandStopV11
>({
  from: managedCommandStopV10.schemaVersion,
  to: managedCommandStopV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) =>
    managedCommandControlResponseSchema.parse(response),
});

/**
 * Kills the process if running, drops the row, and removes the log directory.
 * The output history dies with it, which is why the UI puts this behind a
 * confirmation that names what is lost.
 */
export const managedCommandDeleteV10 = defineRpcContract({
  method: "managedCommand.delete",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandDeleteRequestSchema,
  responseSchema: managedCommandDeleteResponseSchema,
});

export const managedCommandCreateV10 = defineRpcContract({
  method: "managedCommand.create",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandCreateRequestSchema,
  responseSchema: managedCommandCreateResponseSchema,
});

export const managedCommandCreateV11 = defineRpcContract({
  method: "managedCommand.create",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: managedCommandCreateRequestSchemaV11,
  responseSchema: managedCommandCreateResponseSchemaV11,
});

export const managedCommandCreateUpgradeV10ToV11 = defineUpgradePath<
  typeof managedCommandCreateV10,
  typeof managedCommandCreateV11
>({
  from: managedCommandCreateV10.schemaVersion,
  to: managedCommandCreateV11.schemaVersion,
  upgradeRequest: (request) =>
    managedCommandCreateRequestSchemaV11.parse(request),
  upgradeResponse: (response) =>
    managedCommandCreateResponseSchemaV11.parse(response),
});

export const managedCommandListV10 = defineRpcContract({
  method: "managedCommand.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandListRequestSchema,
  responseSchema: managedCommandListResponseSchema,
});

export const managedCommandViewV10 = defineRpcContract({
  method: "managedCommand.view",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandViewRequestSchema,
  responseSchema: managedCommandViewResponseSchema,
});

/**
 * The agent's configure, and deliberately NOT `managedCommand.configure`.
 *
 * That name belongs to the human switch below, which predates this line on the
 * released side and is what the GUI calls. This one is the agent editing
 * settings it authored - a different caller, a different field set, and the
 * wider `managedCommandAgentViewSchema` in response - so it is a separate
 * method rather than a widening of that one. Sharing the name would have
 * forced one response shape on both callers and cost the GUI its pre-image.
 */
export const managedCommandConfigureAgentShellV10 = defineRpcContract({
  method: "managedCommand.configureAgentShell",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandConfigureAgentShellRequestSchema,
  responseSchema: managedCommandConfigureAgentShellResponseSchema,
});

export const managedCommandRestartV10 = defineRpcContract({
  method: "managedCommand.restart",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandRestartRequestSchema,
  responseSchema: managedCommandRestartResponseSchema,
});

export const managedCommandRestartV11 = defineRpcContract({
  method: "managedCommand.restart",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: managedCommandRestartRequestSchemaV11,
  responseSchema: managedCommandRestartResponseSchemaV11,
});

export const managedCommandRestartUpgradeV10ToV11 = defineUpgradePath<
  typeof managedCommandRestartV10,
  typeof managedCommandRestartV11
>({
  from: managedCommandRestartV10.schemaVersion,
  to: managedCommandRestartV11.schemaVersion,
  upgradeRequest: (request) =>
    managedCommandRestartRequestSchemaV11.parse(request),
  upgradeResponse: (response) =>
    managedCommandRestartResponseSchemaV11.parse(response),
});

export const managedCommandStopForAgentV10 = defineRpcContract({
  method: "managedCommand.stopForAgent",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandStopForAgentRequestSchema,
  responseSchema: managedCommandStopForAgentResponseSchema,
});

export const managedCommandStopRemoteV10 = defineRpcContract({
  method: "managedCommand.stopRemote",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandStopRemoteRequestSchema,
  responseSchema: managedCommandStopRemoteResponseSchema,
});

export const managedCommandReadBackV10 = defineRpcContract({
  method: "managedCommand.readBack",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandReadBackRequestSchema,
  responseSchema: managedCommandReadBackResponseSchema,
});

/**
 * Configure lets the person watching a shell control its restart policy
 * without touching the running process or changing what runs. This method
 * debuted with the live command shape, so 1.0 needs no older projection.
 */
export const managedCommandConfigureV10 = defineRpcContract({
  method: "managedCommand.configure",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandConfigureRequestSchema,
  responseSchema: managedCommandControlResponseSchema,
});

/**
 * Releases the holds a committed Stop fence installed on this chat's shells and
 * offers each shell's captured output from where the agent last consumed it.
 *
 * IDEMPOTENT in the direction that matters: delivering a chat that holds
 * nothing succeeds with all lists empty. That is deliberate and not merely
 * tolerant - a hold can be released by the command's own next line between the
 * moment a surface renders the button and the moment someone presses it, and
 * treating the resulting no-op as an error would report a race as a failure.
 *
 * Does NOT inherit the host's all-or-nothing release semantics. Internally,
 * resolution means "every in-scope durable hold is provably gone" and anything
 * less throws - the guarantee that lets a caller say the output was delivered.
 * A person delivering four shells needs the split instead, so this reports it:
 * `released` and `unresolved` name commands individually, and only an
 * epic/chat the caller may not touch rejects the call outright.
 */
export const managedCommandDeliverHeldV10 = defineRpcContract({
  method: "managedCommand.deliverHeld",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: managedCommandDeliverHeldRequestSchema,
  responseSchema: managedCommandDeliverHeldResponseSchema,
});

export { managedCommandSubscribeOutputV10, managedCommandSubscribeOutputV11 };
