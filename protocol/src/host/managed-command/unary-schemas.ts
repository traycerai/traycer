/**
 * Shared wire shapes for the managed-command surface - the human half of the
 * subsystem whose agent half is the `traycer_*_shell` tool set. A managed
 * command is a supervised shell command owned by the host. There is ONE entity
 * and no kinds: a shell either notifies its owning agent as it prints
 * (`monitoring`) or only when it dies, and that flag is live-tunable, so it is
 * state to render rather than a second sort of thing.
 *
 * These schemas are shared by the unary lifecycle contracts in `./contracts.ts`
 * and the two streams in `./subscribe.ts`, the same way `terminalSessionInfo`
 * is shared across the terminal surface.
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * The command's lifecycle, mirroring the supervisor's own status union. There
 * is no `desiredState` here for the same reason there is none in the host: a
 * process that dies on its own is `exited`, and restarting is an explicit act.
 *
 * The supervisor's orphan-verification fingerprint (`pidStartTimeMs`) is
 * deliberately NOT carried - it exists to prove a pid still belongs to the same
 * process across a host restart, which is nothing a viewer can act on.
 */
export const managedCommandStatusSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({
      state: z.literal("running"),
      pid: z.number().int(),
      startedAtMs: z.number(),
    }),
    z.object({ state: z.literal("stopped"), stoppedAtMs: z.number() }),
    z.object({
      state: z.literal("exited"),
      // Both null when the process was lost without either being observable.
      exitCode: z.number().int().nullable(),
      signal: z.string().nullable(),
      exitedAtMs: z.number(),
    }),
    // The host process died while this command was running; the child was reaped
    // on the next boot.
    z.object({ state: z.literal("interrupted"), interruptedAtMs: z.number() }),
  ]),
);
export type ManagedCommandStatus = z.infer<typeof managedCommandStatusSchema>;

/**
 * The cadence a monitoring shell's digests are paced at - the agent's own
 * `debounceMs`/`maxWaitMs`/`throttleMs`, echoed back so a human can read why a
 * watcher is quiet. Null on a shell that is not monitoring, where the timings
 * govern nothing and reporting them would describe a policy with no effect.
 */
export const managedCommandCadenceSchema = lazySchema(() =>
  z.object({
    /** Quiet gap that completes a batch of output. */
    debounceMs: z.number().int(),
    /** Ceiling before output that never pauses is delivered anyway. */
    maxWaitMs: z.number().int(),
    /** Floor between consecutive deliveries from this one shell. */
    throttleMs: z.number().int(),
  }),
);
export type ManagedCommandCadence = z.infer<typeof managedCommandCadenceSchema>;

/**
 * One managed command as a human surface sees it: enough to render a row
 * ("Shell · deploy watcher"), a status dot, an activity ordering, the backlink
 * to the chat that created it, and the details a person debugging one asks for.
 *
 * This used to be deliberately narrower than the agent's view, carrying no
 * `command`, `cwd` or cadence on the reasoning that the UI neither authors nor
 * edits commands. That held only while the human surface was a list of rows.
 * The output window's details popover is the case it does not survive: someone
 * reading a shell's log and asking "what exactly ran, and where?" is not
 * authoring anything, and answering "open the agent's transcript and find the
 * tool call" is the surface refusing to say what it plainly knows. Product
 * decision, 2026-08-13.
 *
 * `interpreter` and `logDirectory` stay OUT, and that half of the original
 * reasoning is unchanged: which shell binary resolved and where the log file
 * sits are facts about the host's disk, not about the work, and no human
 * surface has a question they answer.
 *
 * Everything added since the first shipped shape is DEFAULTED, so a host too
 * old to send it still parses.
 */
export const managedCommandSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    /** Output is delivered to the owning agent as it prints, not only at death. */
    monitoring: z.boolean(),
    /** The command's human label, shown as the row title. */
    description: z.string(),
    /**
     * The command line as the agent wrote it, verbatim. Null - never `""` - when
     * the host is too old to send it, so a surface can say "this host does not
     * report it" instead of rendering an empty command line as fact.
     */
    command: z.string().nullable().default(null),
    /** Absolute working directory the command runs in; null on an old host. */
    cwd: z.string().nullable().default(null),
    /** How digests are paced; null unless `monitoring`. */
    cadence: managedCommandCadenceSchema.nullable().default(null),
    status: managedCommandStatusSchema,
    /**
     * Whether a host restart brings this command back. Off, the host records
     * a command it finds running at boot as `interrupted` and leaves it for
     * Start; on, it respawns it - bounded by a loop breaker that parks a
     * command whose relaunch keeps taking the host down.
     *
     * Defaulted `true`, NOT the new host's off-by-default: only a host
     * predating the flag omits it (a current host always sends it, and strips
     * it only for a peer whose contract does not name it), and such a host
     * respawns EVERY command that was running when it went down. Reading an
     * absent flag as `false` would show "stays down" for exactly the shells
     * that loop.
     */
    relaunchOnHostRestart: z.boolean().default(true),
    /**
     * The chat that created the command - the row's backlink. This is the
     * creating agent's id, which for a chat-hosted agent IS its chat id; the same
     * equivalence the delivery path relies on to route a digest back.
     */
    chatId: z.string(),
    createdAtMs: z.number(),
    /** Last lifecycle or spec change; the list's "most recent activity" order. */
    updatedAtMs: z.number(),
  }),
);
export type ManagedCommand = z.infer<typeof managedCommandSchema>;

/**
 * A managed command as `chat.subscribe@1.51`+ reports it in a chat's open-shell
 * list (snapshot and `managedCommandsChanged`). Extends {@link managedCommandSchema}
 * with what a chat's host tracks for a shell running on another host:
 *
 * - `hostId`: the host running the shell. Present ONLY for a shell on another
 *   host; a shell on the chat's own host carries null or omits it. The
 *   projection for apps below 1.51 drops every row that names a host, so a
 *   producer that stamped the chat's own host here would hide local shells
 *   from them.
 * - `stopPending`: true while the chat's host owes that host a stop it has not
 *   confirmed.
 * - `starting`: true while the create is in flight and has returned no
 *   command id.
 * - `statusUnknown`: true when the shell's host sends no lifecycle updates, so
 *   the status after start is not known.
 *
 * Every added field is optional, so a row from an older host parses as it is.
 */
export const chatManagedCommandSchema = lazySchema(() =>
  managedCommandSchema.extend({
    hostId: z.string().nullable().optional(),
    stopPending: z.boolean().optional(),
    starting: z.boolean().optional(),
    statusUnknown: z.boolean().optional(),
  }),
);
export type ChatManagedCommand = z.infer<typeof chatManagedCommandSchema>;

/**
 * The command shape as it SHIPPED (cli-v1.2.0): everything above except
 * `relaunchOnHostRestart`. A hand-written literal, not `.omit()` over the live
 * schema, so a future addition to the live shape cannot leak onto the released
 * lines that bind this - `managedCommand.start@1.0`, `stop@1.0`,
 * `subscribeOutput@1.0` and `chat.subscribe@1.6` - which the compat gate
 * checks against the shipped peer. The live schema carries the flag on the
 * lines opened after the release (`@1.1` of each, `chat.subscribe@1.7`+).
 */
export const managedCommandSchemaPreRelaunch = lazySchema(() =>
  z.object({
    id: z.string(),
    monitoring: z.boolean(),
    description: z.string(),
    command: z.string().nullable().default(null),
    cwd: z.string().nullable().default(null),
    cadence: managedCommandCadenceSchema.nullable().default(null),
    status: managedCommandStatusSchema,
    chatId: z.string(),
    createdAtMs: z.number(),
    updatedAtMs: z.number(),
  }),
);
export type ManagedCommandPreRelaunch = z.infer<
  typeof managedCommandSchemaPreRelaunch
>;

/**
 * The live command as a peer on a pre-relaunch line receives it. The host
 * serializes frames as-is - no per-version schema step - so a stream resolver
 * serving a `1.0` output subscriber, or the chat projection serving a `1.6`
 * peer, drops the key here rather than relying on the peer's parse to strip
 * a field its contract does not name.
 */
export function managedCommandWithoutRelaunchFlag(
  command: ManagedCommand,
): ManagedCommandPreRelaunch {
  const { relaunchOnHostRestart: _relaunchOnHostRestart, ...rest } = command;
  return rest;
}

/**
 * Every id-addressed control names its epic. Scoping is not advisory: a command
 * in another epic is answered exactly as an id that never existed, so the
 * surface cannot be used to probe for commands the caller may not see.
 */
export const managedCommandControlRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    commandId: z.string(),
  }),
);
export type ManagedCommandControlRequest = z.infer<
  typeof managedCommandControlRequestSchema
>;

/**
 * Start and stop answer with the command's post-transition state. The list
 * stream pushes the same change to every subscriber; this is what lets the
 * caller that pressed the button settle its own row without waiting for it.
 */
export const managedCommandControlResponseSchema = lazySchema(() =>
  z.object({
    command: managedCommandSchema,
  }),
);
export type ManagedCommandControlResponse = z.infer<
  typeof managedCommandControlResponseSchema
>;

/** The `@1.0` response: the shipped command shape, without the relaunch flag. */
export const managedCommandControlResponseSchemaV10 = lazySchema(() =>
  z.object({
    command: managedCommandSchemaPreRelaunch,
  }),
);
export type ManagedCommandControlResponseV10 = z.infer<
  typeof managedCommandControlResponseSchemaV10
>;

export const managedCommandDeleteRequestSchema =
  managedCommandControlRequestSchema;
export type ManagedCommandDeleteRequest = ManagedCommandControlRequest;

/**
 * The one setting a human edits on a command: whether it comes back after a
 * host restart. Everything else about a command is still the agent's to
 * author (see `contracts.ts`); this is lifecycle policy, and the person whose
 * host keeps relaunching a shell they did not ask for is the one who needs the
 * switch. Answers with the command's post-change state, like start and stop.
 */
export const managedCommandConfigureRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    commandId: z.string(),
    relaunchOnHostRestart: z.boolean(),
  }),
);
export type ManagedCommandConfigureRequest = z.infer<
  typeof managedCommandConfigureRequestSchema
>;

/**
 * Delete has no post-state to report: the row, the process and the entire
 * output history are gone. The echoed id is what lets a caller match the
 * result to the window it should now tear down.
 */
export const managedCommandDeleteResponseSchema = lazySchema(() =>
  z.object({
    commandId: z.string(),
  }),
);
export type ManagedCommandDeleteResponse = z.infer<
  typeof managedCommandDeleteResponseSchema
>;

/**
 * Agent-facing command row. Wider than the human `managedCommandSchema`:
 * the authoring agent already knows the command line and cwd, and list/view
 * over a dialed session must return them.
 */
export const managedCommandAgentViewSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    monitor: z.boolean(),
    debounceMs: z.number().int().nonnegative().optional(),
    maxWaitMs: z.number().int().nonnegative().optional(),
    throttleMs: z.number().int().nonnegative().optional(),
    description: z.string(),
    command: z.string(),
    cwd: z.string(),
    /**
     * Reported so an agent's own configure/view round-trips the flag it can
     * author. The human `managedCommandSchema` carries the same field; this row
     * is the agent's view of the same command, not a second source of truth.
     */
    relaunchOnHostRestart: z.boolean(),
    status: managedCommandStatusSchema,
    logDirectory: z.string(),
    createdByAgentId: z.string(),
    createdAtMs: z.number(),
    updatedAtMs: z.number(),
    hint: z.string().optional(),
    notice: z.string().optional(),
  }),
);
export type ManagedCommandAgentView = z.infer<
  typeof managedCommandAgentViewSchema
>;

export const managedCommandCreateRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    createdByAgentId: z.string().min(1),
    command: z.string().min(1),
    description: z.string().min(1),
    cwd: z.string().min(1).nullable(),
    monitor: z.boolean(),
    debounceMs: z.number().int().nonnegative().nullable(),
    maxWaitMs: z.number().int().nonnegative().nullable(),
    throttleMs: z.number().int().nonnegative().nullable(),
    /**
     * `null` takes the host default rather than asserting one, so an agent that
     * does not care about restart policy does not have to state one.
     */
    relaunchOnHostRestart: z.boolean().nullable(),
  }),
);
export type ManagedCommandCreateRequest = z.infer<
  typeof managedCommandCreateRequestSchema
>;

export const managedCommandCreateResponseSchema = lazySchema(() =>
  z.object({
    command: managedCommandAgentViewSchema,
  }),
);
export type ManagedCommandCreateResponse = z.infer<
  typeof managedCommandCreateResponseSchema
>;

/**
 * `managedCommand.create@1.1` request: adds idempotent `startKey`, the caller's
 * `lifecycleSupported` declaration, and the chat's monotonic `stopGeneration`
 * fence so an in-flight create behind an agent stop is refused.
 */
export const managedCommandCreateRequestSchemaV11 = lazySchema(() =>
  managedCommandCreateRequestSchema.extend({
    startKey: z.string().min(1).nullable().default(null),
    lifecycleSupported: z.boolean().default(false),
    stopGeneration: z.number().int().nonnegative().nullable().default(null),
  }),
);
export type ManagedCommandCreateRequestV11 = z.infer<
  typeof managedCommandCreateRequestSchemaV11
>;

/**
 * `managedCommand.create@1.1` response: adds the shell host's id and the
 * monotonic `(runNumber, revision)` ordering tuple alongside the agent view.
 * All three are null in a reply upgraded from a 1.0 host, which orders nothing.
 */
export const managedCommandCreateResponseSchemaV11 = lazySchema(() =>
  managedCommandCreateResponseSchema.extend({
    hostId: z.string().min(1).nullable().default(null),
    runNumber: z.number().int().nonnegative().nullable().default(null),
    revision: z.number().int().nonnegative().nullable().default(null),
  }),
);
export type ManagedCommandCreateResponseV11 = z.infer<
  typeof managedCommandCreateResponseSchemaV11
>;

export const managedCommandListRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    createdByAgentId: z.string().min(1),
  }),
);
export type ManagedCommandListRequest = z.infer<
  typeof managedCommandListRequestSchema
>;

export const managedCommandListResponseSchema = lazySchema(() =>
  z.object({
    commands: z.array(managedCommandAgentViewSchema),
  }),
);
export type ManagedCommandListResponse = z.infer<
  typeof managedCommandListResponseSchema
>;

export const managedCommandViewRequestSchema =
  managedCommandControlRequestSchema;
export type ManagedCommandViewRequest = ManagedCommandControlRequest;

export const managedCommandViewResponseSchema = lazySchema(() =>
  z.object({
    command: managedCommandAgentViewSchema,
  }),
);
export type ManagedCommandViewResponse = z.infer<
  typeof managedCommandViewResponseSchema
>;

/**
 * The AGENT's configure, distinct from the human `managedCommand.configure`
 * above: it edits the notification settings and label an agent authored, and
 * answers with the wider `managedCommandAgentViewSchema`. The two share a verb
 * and nothing else - a different caller, a different field set, a different
 * response shape - so they are separate methods rather than one widened one.
 *
 * Every field but the ids is nullable-meaning-unchanged, so an agent may set
 * one setting without restating the rest. `relaunchOnHostRestart` is here as
 * well as on the human call because the agent tool has always been able to
 * author it (`traycer_run_shell`), and a configure that could not edit what
 * run could set would be a hole the agent has no other way to close.
 */
export const managedCommandConfigureAgentShellRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    commandId: z.string().min(1),
    description: z.string().min(1).nullable(),
    monitor: z.boolean().nullable(),
    debounceMs: z.number().int().nonnegative().nullable(),
    maxWaitMs: z.number().int().nonnegative().nullable(),
    throttleMs: z.number().int().nonnegative().nullable(),
    relaunchOnHostRestart: z.boolean().nullable(),
  }),
);
export type ManagedCommandConfigureAgentShellRequest = z.infer<
  typeof managedCommandConfigureAgentShellRequestSchema
>;

export const managedCommandConfigureAgentShellResponseSchema = lazySchema(() =>
  z.object({
    command: managedCommandAgentViewSchema,
  }),
);
export type ManagedCommandConfigureAgentShellResponse = z.infer<
  typeof managedCommandConfigureAgentShellResponseSchema
>;

export const managedCommandRestartRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    commandId: z.string().min(1),
    command: z.string().min(1).nullable(),
    cwd: z.string().min(1).nullable(),
  }),
);
export type ManagedCommandRestartRequest = z.infer<
  typeof managedCommandRestartRequestSchema
>;

export const managedCommandRestartResponseSchema = lazySchema(() =>
  z.object({
    command: managedCommandAgentViewSchema,
  }),
);
export type ManagedCommandRestartResponse = z.infer<
  typeof managedCommandRestartResponseSchema
>;

/**
 * `managedCommand.restart@1.1` request: adds the chat's monotonic
 * `stopGeneration` fence so an in-flight restart behind an agent stop is refused.
 */
export const managedCommandRestartRequestSchemaV11 = lazySchema(() =>
  managedCommandRestartRequestSchema.extend({
    stopGeneration: z.number().int().nonnegative().nullable().default(null),
  }),
);
export type ManagedCommandRestartRequestV11 = z.infer<
  typeof managedCommandRestartRequestSchemaV11
>;

/**
 * `managedCommand.restart@1.1` response: adds the shell host's id and the
 * updated `(runNumber, revision)` ordering tuple alongside the agent view.
 * All three are null in a reply upgraded from a 1.0 host.
 */
export const managedCommandRestartResponseSchemaV11 = lazySchema(() =>
  managedCommandRestartResponseSchema.extend({
    hostId: z.string().min(1).nullable().default(null),
    runNumber: z.number().int().nonnegative().nullable().default(null),
    revision: z.number().int().nonnegative().nullable().default(null),
  }),
);
export type ManagedCommandRestartResponseV11 = z.infer<
  typeof managedCommandRestartResponseSchemaV11
>;

/**
 * Host-to-host settle-by-agent RPC (`managedCommand.stopForAgent@1.0`). Raises
 * the `(originHostId, epicId, agentId)` stop-generation fence first, so a
 * create or restart sent before this call is refused, then stops and deletes
 * the named shells that `agentId` created from the calling host.
 *
 * Every named id and start key is answered once, by outcome: the caller acts
 * on an answer and never on an id's absence.
 */
export const managedCommandStopForAgentRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    agentId: z.string().min(1),
    /** Shells to stop. */
    commandIds: z.array(z.string().min(1)).max(500),
    /**
     * Also stop every other running shell of the agent, each answered like a
     * named one. Set while a create whose id the caller never learned may
     * have started a shell.
     */
    sweepOpen: z.boolean(),
    /** Shells to delete, with their logs. */
    deleteCommandIds: z.array(z.string().min(1)).max(500),
    /**
     * Start keys of creates whose reply the caller never got: whatever shell
     * was made under each is deleted. `not-found` proves none was made and,
     * with the fence raised, none will be.
     */
    deleteStartKeys: z.array(z.string().min(1)).max(500),
    stopGeneration: z.number().int().nonnegative(),
    cause: z.string().min(1),
  }),
);
export type ManagedCommandStopForAgentRequest = z.infer<
  typeof managedCommandStopForAgentRequestSchema
>;

/**
 * One shell's answer. `unavailable` is a shell this call may not act on or
 * could not read; it says nothing about whether the shell exists.
 */
export const managedCommandStopForAgentResultSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("stopped"),
      commandId: z.string(),
      status: managedCommandStatusSchema,
      runNumber: z.number().int().nonnegative(),
      revision: z.number().int().nonnegative(),
    }),
    z.object({
      outcome: z.literal("already-ended"),
      commandId: z.string(),
      status: managedCommandStatusSchema,
      runNumber: z.number().int().nonnegative(),
      revision: z.number().int().nonnegative(),
    }),
    z.object({ outcome: z.literal("deleted"), commandId: z.string() }),
    z.object({ outcome: z.literal("not-found"), commandId: z.string() }),
    z.object({ outcome: z.literal("unavailable"), commandId: z.string() }),
  ]),
);
export type ManagedCommandStopForAgentResult = z.infer<
  typeof managedCommandStopForAgentResultSchema
>;

export const managedCommandStopForAgentStartKeyResultSchema = lazySchema(() =>
  z.object({
    startKey: z.string(),
    outcome: z.enum(["deleted", "not-found", "unavailable"]),
  }),
);
export type ManagedCommandStopForAgentStartKeyResult = z.infer<
  typeof managedCommandStopForAgentStartKeyResultSchema
>;

export const managedCommandStopForAgentResponseSchema = lazySchema(() =>
  z.object({
    results: z.array(managedCommandStopForAgentResultSchema),
    startKeyResults: z.array(managedCommandStopForAgentStartKeyResultSchema),
  }),
);
export type ManagedCommandStopForAgentResponse = z.infer<
  typeof managedCommandStopForAgentResponseSchema
>;

/**
 * Host-to-host batched read-back RPC (`managedCommand.readBack@1.0`). A chat's
 * host asks a shell host for the current status and ordering tuple of its open
 * remote shell references in a single call per host.
 */
export const managedCommandReadBackItemRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    commandId: z.string().min(1),
  }),
);
export type ManagedCommandReadBackItemRequest = z.infer<
  typeof managedCommandReadBackItemRequestSchema
>;

export const managedCommandReadBackRequestSchema = lazySchema(() =>
  z.object({
    items: z.array(managedCommandReadBackItemRequestSchema).min(1).max(500),
  }),
);
export type ManagedCommandReadBackRequest = z.infer<
  typeof managedCommandReadBackRequestSchema
>;

/**
 * `not-found` is the shell host's word that the shell is gone. `unavailable`
 * is a shell the caller may not read here; it says nothing about the shell.
 */
export const managedCommandReadBackItemResultSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({
      state: z.literal("found"),
      epicId: z.string(),
      commandId: z.string(),
      command: managedCommandSchema,
      runNumber: z.number().int().nonnegative(),
      revision: z.number().int().nonnegative(),
    }),
    z.object({
      state: z.literal("not-found"),
      epicId: z.string(),
      commandId: z.string(),
    }),
    z.object({
      state: z.literal("unavailable"),
      epicId: z.string(),
      commandId: z.string(),
    }),
  ]),
);
export type ManagedCommandReadBackItemResult = z.infer<
  typeof managedCommandReadBackItemResultSchema
>;

export const managedCommandReadBackResponseSchema = lazySchema(() =>
  z.object({
    results: z.array(managedCommandReadBackItemResultSchema),
  }),
);
export type ManagedCommandReadBackResponse = z.infer<
  typeof managedCommandReadBackResponseSchema
>;

/**
 * `managedCommand.stopRemote@1.0`, served by the CHAT's host. The app sends it
 * for a shell on another host that it could not reach: the chat's host records
 * the stop as owed on its reference and sends it when that host answers.
 */
export const managedCommandStopRemoteRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    commandId: z.string().min(1),
  }),
);
export type ManagedCommandStopRemoteRequest = z.infer<
  typeof managedCommandStopRemoteRequestSchema
>;

/**
 * `stopped`: the shell's host confirmed the stop. `pending`: the stop is owed
 * and will be sent. `not-found`: this host holds no reference to that shell
 * for the chat.
 */
export const managedCommandStopRemoteResponseSchema = lazySchema(() =>
  z.object({
    status: z.enum(["stopped", "pending", "not-found"]),
  }),
);
export type ManagedCommandStopRemoteResponse = z.infer<
  typeof managedCommandStopRemoteResponseSchema
>;

/**
 * One shell whose last batch of output a committed Stop fence captured and is
 * holding back. The hold is DURABLE and survives host restarts, which is the
 * whole reason this needs a surface: a shell that is still running releases its
 * own hold the moment it prints again, and the chat's next wake (any message
 * or resume that launches a turn) releases every hold it owns - but a chat
 * that stays idle over a shell whose FINAL batch the Stop caught has nothing
 * coming to clear it, and only an explicit Deliver can.
 *
 * Deliberately narrow. `description` rides along so a surface can name the row
 * without joining, but everything else a viewer needs - status, monitoring, the
 * command line - is already on the chat's `managedCommands` entry under the
 * same `commandId`, and a held command is always still in that set (deleting
 * one cascades its hold away).
 *
 * The delivery-state revision carrying the hold is deliberately NOT here, for
 * the reason `managedCommandStatusSchema` leaves out `pidStartTimeMs`: it
 * settles an internal write race and is nothing a viewer can act on.
 *
 * SHARED BY TWO FAMILIES - `chat.subscribe` (snapshot + `heldUpdatesChanged`)
 * and `managedCommand.deliverHeld` both reference this object, so a field added
 * here lands on both surfaces at once. `chat.subscribe` freezes its released
 * minors against hand-written pre-images; when the next one freezes, this
 * object must be inlined into that pre-image rather than referenced, or the
 * freeze tracks this definition and stops being a freeze. That is exactly how
 * the 1.6 details widening leaked, and it is the reason the pre-image files are
 * literals rather than imports.
 */
export const heldManagedCommandUpdateSchema = lazySchema(() =>
  z.object({
    commandId: z.string(),
    /** The command's human label, so the row reads without a join. */
    description: z.string(),
    /** When the Stop commit installed the hold. */
    heldAtMs: z.number(),
  }),
);
export type HeldManagedCommandUpdate = z.infer<
  typeof heldManagedCommandUpdateSchema
>;

/**
 * Deliver is chat-scoped, not command-scoped, because a hold is: the Stop that
 * installed it fenced a CHAT, and "deliver everything you are holding for me"
 * is the action a human actually takes. `commandIds` narrows it to specific
 * shells; null means every hold this chat owns.
 *
 * `epicId` is named for the same reason the id-addressed controls name it - a
 * chat in another epic is answered exactly as one that never existed. It is
 * also load-bearing for AUTHORIZATION: the host proves this chat belongs to
 * this epic before it scans, because the durable rows carry the chat and no
 * epic, so a scan keyed on the chat alone would answer for a chat the caller
 * named but has no rights to.
 */
export const managedCommandDeliverHeldRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
    /**
     * The holds to deliver; null means every hold this chat owns.
     *
     * An EMPTY array is rejected rather than accepted as "deliver nothing".
     * Nothing a person can do produces it, so in practice it is a caller that
     * meant `null` and built the array from an empty selection - and answering
     * that with an empty, fully-successful response reads identically to a real
     * delivery. The narrow branch is the dangerous one to make silent.
     */
    commandIds: z.array(z.string()).min(1).nullable(),
  }),
);
export type ManagedCommandDeliverHeldRequest = z.infer<
  typeof managedCommandDeliverHeldRequestSchema
>;

/**
 * One hold the host could not prove it released.
 *
 * The host's own release path is all-or-nothing: it throws unless EVERY
 * in-scope durable row is provably hold-free, because resolution there means
 * "you may tell the user this output was delivered". That is the right
 * guarantee for a proof obligation and the wrong shape for a surface - a person
 * who asked to deliver four shells and got three should be told which one is
 * stuck, not that the whole action failed. So the RPC reports the split instead
 * of inheriting it (see `managedCommandDeliverHeldResponseSchema`).
 *
 * `retryable` is the ONLY field a client may branch on, and it is a boolean on
 * purpose: the one bit a surface acts on, in a shape that never needs widening.
 *
 * (An added enum value on a host->client payload IS a wire break at a released
 * version - `surface-compat.ts` - but that argument alone proves too much to
 * lean on here: this method has not shipped, so an enum would be free today,
 * and freezing-plus-bridging is a ritual this repo pays routinely elsewhere.
 * The boolean earns its place by being the whole decision a surface makes.)
 *
 * - `true`  - transient. The hold is real and this host process could still
 *   release it: the pair has not been materialized by a reconcile pass yet, or
 *   a later Stop re-installed the hold. Offer the action again.
 * - `false` - wedged for the life of this host process, and no amount of
 *   retrying changes it: a delivery row written by a NEWER build that this one
 *   cannot decode, or a boot record load that failed (the supervisor memoizes
 *   that rejection and never reloads). Say so - "this shell's output needs a
 *   newer/restarted host" - rather than offering a button that cannot work.
 *
 * `code` is a free-form string, NOT an enum, precisely so new failure modes can
 * be distinguished in logs and telemetry without a wire break. Clients must not
 * branch on it; it is for humans reading a report.
 */
export const managedCommandHeldReleaseFailureSchema = lazySchema(() =>
  z.object({
    /**
     * The command this entry is about. Always present: a failure the host cannot
     * attribute to one command is reported in `unattributed` instead, so that
     * `unresolved.length` is always a count of SHELLS and can be rendered as one.
     */
    commandId: z.string(),
    /** Stable identifier for logs and telemetry. Never branch on this. */
    code: z.string(),
    /** Whether retrying against THIS host process could ever succeed. */
    retryable: z.boolean(),
    /**
     * Host-authored detail. Show it verbatim rather than composing copy from
     * `retryable` alone: `false` covers two different human remedies - a row a
     * NEWER build wrote (upgrade this host) and a boot load that failed (restart
     * it) - and only this string distinguishes them, since `code` is not
     * branchable.
     */
    message: z.string(),
  }),
);
export type ManagedCommandHeldReleaseFailure = z.infer<
  typeof managedCommandHeldReleaseFailureSchema
>;

/**
 * A failure that belongs to the CALL, not to any one command.
 *
 * Three of the host's proof arms - a disposed router, a delivery-state table it
 * could not read, and a boot record load that failed - fail BEFORE anything is
 * enumerated, so there is no id to name. The last is the sharp one: with
 * `commandIds: null` the in-scope set IS the owned-record set, which is exactly
 * what the failed load did not produce.
 *
 * This is its own field rather than a null `commandId` inside `unresolved`
 * because the two answer different questions and callers kept conflating them.
 * `unresolved` is "which shells are stuck", and its length is a shell count a
 * surface can put in a sentence. An un-attributed failure is "this Deliver
 * proved NOTHING about this chat" - it says nothing about how many holds stand,
 * and a chat with four holds produces exactly one of these. Sharing one array
 * made `unresolved.length` mean neither reliably, and the first client to read
 * it got "1 shell can't be delivered" for a chat holding four.
 *
 * A non-empty `unattributed` also disarms the rest of the response: `released`
 * and `held` are empty because nothing could be determined, NOT because there
 * was nothing to determine. Never render an empty `held` as "nothing is held"
 * without checking this field first.
 *
 * Same `retryable`/`code`/`message` contract as the per-command failure.
 */
export const managedCommandHeldReleaseUnattributedSchema = lazySchema(() =>
  z.object({
    /** Stable identifier for logs and telemetry. Never branch on this. */
    code: z.string(),
    /** Whether retrying against THIS host process could ever succeed. */
    retryable: z.boolean(),
    /** Host-authored detail. Show it verbatim; see the per-command note. */
    message: z.string(),
  }),
);
export type ManagedCommandHeldReleaseUnattributed = z.infer<
  typeof managedCommandHeldReleaseUnattributedSchema
>;

/**
 * Deliver answers with what actually happened, per command, and RESOLVES even
 * when part of it failed. A non-empty `unresolved` is a normal, expected
 * outcome - not an error channel - so a caller can render "3 delivered, 1 still
 * held" in one pass. The RPC itself rejects only for the ordinary reasons any
 * other control does: an epic/chat the caller may not touch, or a transport
 * failure.
 *
 * `held` is the post-state, the same way start and stop answer with the
 * command's post-transition state: the chat's REMAINING holds after the call.
 * On a fully successful Deliver of every hold it is empty. It is not derivable
 * from `released` + `unresolved` - a hold installed by a Stop that landed
 * concurrently belongs in it and in neither of the others - which is why it is
 * reported at all rather than left to the stream. Read it as the host's best
 * current view, NOT as authority to clear a row you did not name; the field's
 * own note says why, and this sentence used to say the opposite.
 *
 * Read the fields in this order: `unattributed` first (a non-empty one means
 * nothing else here was determined), then `released`/`unresolved` for the rows
 * you named, then `held` as context.
 */
export const managedCommandDeliverHeldResponseSchema = lazySchema(() =>
  z.object({
    /** Command ids whose hold this call proved gone. */
    released: z.array(z.string()),
    /**
     * In-scope commands whose release could not be proven, one entry per command.
     * `unresolved.length` is a SHELL COUNT and safe to render as one.
     */
    unresolved: z.array(managedCommandHeldReleaseFailureSchema),
    /**
     * Failures belonging to the call rather than to any command. Check this
     * BEFORE reading anything else: while it is non-empty, `released` and `held`
     * are empty because nothing was determined, not because nothing was there.
     */
    unattributed: z.array(managedCommandHeldReleaseUnattributedSchema),
    /**
     * The holds the chat still owns once this call settled, as far as the host
     * can SEE them - not a proof of completeness, and the difference matters.
     *
     * Its producer is derived from the host's in-memory pair set, and a delivery
     * row this build cannot decode never becomes a pair (the reconcile pass skips
     * it), so such a hold can never appear here. It surfaces in `unresolved`
     * instead whenever it is in scope - but `held` is chat-wide while the proof is
     * scoped to `commandIds`, so a narrowed Deliver can leave an undecodable hold
     * on a SIBLING shell in neither list.
     *
     * So: settle the rows you asked about from `released`/`unresolved`, and treat
     * `held` as the best current view rather than as authority to clear a row you
     * did not name. An empty `held` alongside a non-empty `unresolved` never means
     * "nothing is held".
     */
    held: z.array(heldManagedCommandUpdateSchema),
  }),
);
export type ManagedCommandDeliverHeldResponse = z.infer<
  typeof managedCommandDeliverHeldResponseSchema
>;
