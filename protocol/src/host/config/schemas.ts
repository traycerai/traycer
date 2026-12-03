import { z } from "zod";
import { LOG_LEVELS } from "@traycer/protocol/config/log-level";
import { AGENT_WORKTREE_CREATE_POLICIES } from "@traycer/protocol/config/schema";
import { SESSION_NAME_TEMPLATE_MAX_LENGTH } from "@traycer/protocol/config/session-name-template";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { releasedExecutableWriteGrantSchema } from "@traycer/protocol/host/released-executable-write-grant";
import { withSettingsSaveProposalId } from "@traycer/protocol/host/environment/settings-save-proposal-id";
import {
  withSettingsShownCopy,
  withSettingsShownRows,
} from "@traycer/protocol/host/environment/settings-shown-copy";

/**
 * RPC payloads for the machine-user-global CLI config store.
 *
 * The store lives at `~/.traycer/cli/config.json`, outside a host slot. Shell,
 * environment, and CLI/host log-level changes therefore apply to every Traycer
 * host environment run by this OS user. Writes are intentionally last-writer-
 * wins and use the store's atomic-write path; these contracts add no per-host
 * state or locking layer.
 */

const emptyRequestSchema = lazySchema(() => z.object({}));
const shellArgsSchema = lazySchema(() => z.array(z.string()).nullable());
const shellPathSchema = lazySchema(() => z.string().min(1));
const envKeySchema = lazySchema(() =>
  z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
);

export const configShellGetRequestSchema = emptyRequestSchema;
export type ConfigShellGetRequest = z.infer<typeof configShellGetRequestSchema>;

export const configShellGetResponseSchemaV10 = lazySchema(() =>
  z.object({
    path: shellPathSchema,
    args: z.array(z.string()),
    synthesised: z.boolean(),
  }),
);
export type ConfigShellGetResponseV10 = z.infer<
  typeof configShellGetResponseSchemaV10
>;

/** `args: null`: none remembered, so the default applies. */
export const configShellGetResponseSchemaV11 = lazySchema(() =>
  configShellGetResponseSchemaV10.extend({
    entries: z.array(configShellEntrySchema),
  }),
);
export type ConfigShellGetResponseV11 = z.infer<
  typeof configShellGetResponseSchemaV11
>;

export const configShellGetResponseSchema = lazySchema(() =>
  withSettingsShownRows(configShellGetResponseSchemaV11),
);
export type ConfigShellGetResponse = z.infer<
  typeof configShellGetResponseSchema
>;

/**
 * The host computes the item from its own config and never writes the stated
 * value over it; a difference waits in the review list. `not_stated`: the app
 * expects no proposal.
 */
export const configShellSelectionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("shell"),
      path: shellPathSchema,
      args: z.array(z.string()),
    }),
    z.object({ kind: z.literal("system_default") }),
    z.object({ kind: z.literal("not_stated") }),
  ]),
);
export type ConfigShellSelection = z.infer<typeof configShellSelectionSchema>;

// A shell-set operation must change either the selected program or its args;
// accepting `{ path: null, args: null }` would turn an RPC typo into a silent
// config-file rewrite instead of matching the CLI command's validation.
//
// The v1.0 request is frozen as released (`host-v1.5.1`).
export const configShellSetRequestSchemaV10 = lazySchema(() =>
  z.union([
    z.object({ path: shellPathSchema, args: shellArgsSchema }),
    z.object({ path: z.null(), args: z.array(z.string()) }),
  ]),
);

/**
 * v1.1 as released: each arm carries the inert grant field, `null` from every
 * current caller and never read by the host.
 */
export const configShellSetRequestSchemaV11 = lazySchema(() =>
  z.union([
    z.object({
      path: shellPathSchema,
      args: shellArgsSchema,
      executableWriteGrant: releasedExecutableWriteGrantSchema,
    }),
    z.object({
      path: z.null(),
      args: z.array(z.string()),
      executableWriteGrant: releasedExecutableWriteGrantSchema,
    }),
  ]),
);
export type ConfigShellSetRequestV11 = z.infer<
  typeof configShellSetRequestSchemaV11
>;

/**
 * v1.2 adds `selection`. A switch that names no arguments takes the shell's
 * remembered ones (`config.shell.get@1.1`'s `entries`), else
 * `defaultShellArgs(path)`; "System default" is `system_default`.
 */
export const configShellSetRequestSchemaV12 = lazySchema(() =>
  z.union([
    z.object({
      path: shellPathSchema,
      args: shellArgsSchema,
      selection: configShellSelectionSchema,
      executableWriteGrant: releasedExecutableWriteGrantSchema,
    }),
    z.object({
      path: z.null(),
      args: z.array(z.string()),
      selection: configShellSelectionSchema,
      executableWriteGrant: releasedExecutableWriteGrantSchema,
    }),
  ]),
);
export type ConfigShellSetRequestV12 = z.infer<
  typeof configShellSetRequestSchemaV12
>;

/** Each choice of `@1.2`, with the id the app chose for this save. */
export const configShellSetRequestSchema = lazySchema(() => {
  const [chosen, inherited] = configShellSetRequestSchemaV12._zod.def.options;
  return z.union([
    withSettingsSaveProposalId(chosen),
    withSettingsSaveProposalId(inherited),
  ]);
});
export type ConfigShellSetRequest = z.infer<typeof configShellSetRequestSchema>;

/**
 * The shell choice the Settings editor produces and the local CLI bridge writes.
 */
export type ConfigShellSetRequestV10 = z.infer<
  typeof configShellSetRequestSchemaV10
>;

export const configShellSetResponseSchema = lazySchema(() =>
  z.object({
    path: shellPathSchema.nullable(),
    args: shellArgsSchema,
  }),
);
export type ConfigShellSetResponse = z.infer<
  typeof configShellSetResponseSchema
>;

/** The v1.0 request, FROZEN as released: empty. */
export const configShellResetRequestSchemaV10 = emptyRequestSchema;

/** v1.1 as released, with the inert grant field. */
export const configShellResetRequestSchemaV11 = lazySchema(() =>
  z.object({ executableWriteGrant: releasedExecutableWriteGrantSchema }),
);
export type ConfigShellResetRequestV11 = z.infer<
  typeof configShellResetRequestSchemaV11
>;

export const configShellResetRequestSchema = lazySchema(() =>
  withSettingsSaveProposalId(configShellResetRequestSchemaV11),
);
export type ConfigShellResetRequest = z.infer<
  typeof configShellResetRequestSchema
>;

export const configShellResetResponseSchema = lazySchema(() =>
  z.object({
    reset: z.literal(true),
  }),
);
export type ConfigShellResetResponse = z.infer<
  typeof configShellResetResponseSchema
>;

/** The v1.0 request, FROZEN as released. */
export const configShellAddRequestSchemaV10 = lazySchema(() =>
  z.object({ path: shellPathSchema }),
);

/** v1.1 as released, with the inert grant field. */
export const configShellAddRequestSchemaV11 = lazySchema(() =>
  z.object({
    path: shellPathSchema,
    executableWriteGrant: releasedExecutableWriteGrantSchema,
  }),
);
export type ConfigShellAddRequestV11 = z.infer<
  typeof configShellAddRequestSchemaV11
>;

/** Add selects the shell, so the app states `{ path, args: defaultShellArgs(path) }`. */
export const configShellAddRequestSchemaV12 = lazySchema(() =>
  configShellAddRequestSchemaV11.extend({
    selection: configShellSelectionSchema,
  }),
);
export type ConfigShellAddRequestV12 = z.infer<
  typeof configShellAddRequestSchemaV12
>;

export const configShellAddRequestSchema = lazySchema(() =>
  withSettingsSaveProposalId(configShellAddRequestSchemaV12),
);
export type ConfigShellAddRequest = z.infer<typeof configShellAddRequestSchema>;

export const configShellEntrySchema = lazySchema(() =>
  z.object({
    path: shellPathSchema,
    args: shellArgsSchema,
  }),
);
export type ConfigShellEntry = z.infer<typeof configShellEntrySchema>;

export const configShellAddResponseSchema = lazySchema(() =>
  z.object({
    path: shellPathSchema,
    entries: z.array(configShellEntrySchema),
  }),
);
export type ConfigShellAddResponse = z.infer<
  typeof configShellAddResponseSchema
>;

/** The v1.0 request, FROZEN as released. */
export const configShellRemoveRequestSchemaV10 = lazySchema(() =>
  z.object({
    path: shellPathSchema,
  }),
);

/** v1.1 as released, with the inert grant field. */
export const configShellRemoveRequestSchemaV11 = lazySchema(() =>
  z.object({
    path: shellPathSchema,
    executableWriteGrant: releasedExecutableWriteGrantSchema,
  }),
);
export type ConfigShellRemoveRequestV11 = z.infer<
  typeof configShellRemoveRequestSchemaV11
>;

/** `system_default` when `path` is the current shell, else `not_stated`. */
export const configShellRemoveRequestSchemaV12 = lazySchema(() =>
  configShellRemoveRequestSchemaV11.extend({
    selection: configShellSelectionSchema,
  }),
);
export type ConfigShellRemoveRequestV12 = z.infer<
  typeof configShellRemoveRequestSchemaV12
>;

export const configShellRemoveRequestSchema = lazySchema(() =>
  withSettingsSaveProposalId(configShellRemoveRequestSchemaV12),
);
export type ConfigShellRemoveRequest = z.infer<
  typeof configShellRemoveRequestSchema
>;

export const configShellRemoveResponseSchema = lazySchema(() =>
  z.object({
    removed: z.boolean(),
    path: shellPathSchema.nullable(),
  }),
);
export type ConfigShellRemoveResponse = z.infer<
  typeof configShellRemoveResponseSchema
>;

/** The v1.0 request, FROZEN as released. */
export const configShellRevertArgsRequestSchemaV10 = lazySchema(() =>
  z.object({
    path: shellPathSchema,
  }),
);

/** v1.1 as released, with the inert grant field. */
export const configShellRevertArgsRequestSchemaV11 = lazySchema(() =>
  z.object({
    path: shellPathSchema,
    executableWriteGrant: releasedExecutableWriteGrantSchema,
  }),
);
export type ConfigShellRevertArgsRequestV11 = z.infer<
  typeof configShellRevertArgsRequestSchemaV11
>;

/** `{ path, args: defaultShellArgs(path) }` when `path` is the current shell, else `not_stated`. */
export const configShellRevertArgsRequestSchemaV12 = lazySchema(() =>
  configShellRevertArgsRequestSchemaV11.extend({
    selection: configShellSelectionSchema,
  }),
);
export type ConfigShellRevertArgsRequestV12 = z.infer<
  typeof configShellRevertArgsRequestSchemaV12
>;

export const configShellRevertArgsRequestSchema = lazySchema(() =>
  withSettingsSaveProposalId(configShellRevertArgsRequestSchemaV12),
);
export type ConfigShellRevertArgsRequest = z.infer<
  typeof configShellRevertArgsRequestSchema
>;

export const configShellRevertArgsResponseSchema = lazySchema(() =>
  z.object({
    path: shellPathSchema,
    reverted: z.boolean(),
  }),
);
export type ConfigShellRevertArgsResponse = z.infer<
  typeof configShellRevertArgsResponseSchema
>;

export const configShellListDetectedRequestSchema = emptyRequestSchema;
export type ConfigShellListDetectedRequest = z.infer<
  typeof configShellListDetectedRequestSchema
>;

/**
 * The v1.0 row, FROZEN as released (cli-v1.2.0 shipped this shape). Adding a
 * key here - even an optional one - changes the wire schema at a released
 * version, which the protocol-compat gate rightly blocks; growth happens at
 * v1.1 below instead.
 */
export const configDetectedShellSchemaV10 = lazySchema(() =>
  z.object({
    name: z.string(),
    path: shellPathSchema,
    isDefault: z.boolean(),
    source: z.enum(["detected", "added"]),
    missing: z.boolean(),
  }),
);

/**
 * v1.1 adds `wslHealth`: optional both ways - absent from hosts predating the
 * probe, and absent on every healthy or non-WSL row. See
 * `DetectedShell.wslHealth`. This unversioned name stays the canonical row
 * shape clients import.
 */
export const configDetectedShellSchema = lazySchema(() =>
  configDetectedShellSchemaV10.extend({
    wslHealth: z.enum(["not-installed", "no-distro"]).optional(),
  }),
);
export type ConfigDetectedShell = z.infer<typeof configDetectedShellSchema>;

export const configShellListDetectedResponseSchemaV10 = lazySchema(() =>
  z.object({
    shells: z.array(configDetectedShellSchemaV10),
  }),
);

export const configShellListDetectedResponseSchema = lazySchema(() =>
  z.object({
    shells: z.array(configDetectedShellSchema),
  }),
);
export type ConfigShellListDetectedResponse = z.infer<
  typeof configShellListDetectedResponseSchema
>;

export const configShellProbeRequestSchema = lazySchema(() =>
  z.object({
    path: shellPathSchema,
  }),
);
export type ConfigShellProbeRequest = z.infer<
  typeof configShellProbeRequestSchema
>;

export const configShellProbeResponseSchema = lazySchema(() =>
  z.object({
    exists: z.boolean(),
    executable: z.boolean(),
  }),
);
export type ConfigShellProbeResponse = z.infer<
  typeof configShellProbeResponseSchema
>;

export const configEnvListRequestSchema = emptyRequestSchema;
export type ConfigEnvListRequest = z.infer<typeof configEnvListRequestSchema>;

export const configEnvEntrySchema = lazySchema(() =>
  z.object({
    // Hand-edited legacy config can contain a key the CLI would no longer let a
    // user create. Listing it must still work so it can be inspected or removed.
    key: z.string(),
    value: z.string().nullable(),
  }),
);
export type ConfigEnvEntry = z.infer<typeof configEnvEntrySchema>;

export const configEnvListResponseSchemaV10 = lazySchema(() =>
  z.object({
    entries: z.array(configEnvEntrySchema),
  }),
);
export type ConfigEnvListResponseV10 = z.infer<
  typeof configEnvListResponseSchemaV10
>;

export const configEnvListResponseSchema = lazySchema(() =>
  withSettingsShownRows(configEnvListResponseSchemaV10),
);
export type ConfigEnvListResponse = z.infer<typeof configEnvListResponseSchema>;

/** The v1.0 request, FROZEN as released. */
export const configEnvSetRequestSchemaV10 = lazySchema(() =>
  z.object({
    key: envKeySchema,
    value: z.string().nullable(),
  }),
);

/** v1.1 as released: sets or unsets a host-process variable, with the inert grant field. */
export const configEnvSetRequestSchemaV11 = lazySchema(() =>
  z.object({
    key: envKeySchema,
    value: z.string().nullable(),
    executableWriteGrant: releasedExecutableWriteGrantSchema,
  }),
);
export type ConfigEnvSetRequestV11 = z.infer<
  typeof configEnvSetRequestSchemaV11
>;

export const configEnvSetRequestSchema = lazySchema(() =>
  withSettingsSaveProposalId(configEnvSetRequestSchemaV11),
);
export type ConfigEnvSetRequest = z.infer<typeof configEnvSetRequestSchema>;

export const configEnvSetResponseSchema = lazySchema(() =>
  z.object({
    key: envKeySchema,
    value: z.string().nullable(),
  }),
);
export type ConfigEnvSetResponse = z.infer<typeof configEnvSetResponseSchema>;

export const configEnvDeleteRequestSchemaV10 = lazySchema(() =>
  z.object({
    key: z.string().min(1),
  }),
);
export type ConfigEnvDeleteRequestV10 = z.infer<
  typeof configEnvDeleteRequestSchemaV10
>;

export const configEnvDeleteRequestSchema = lazySchema(() =>
  withSettingsSaveProposalId(configEnvDeleteRequestSchemaV10),
);
export type ConfigEnvDeleteRequest = z.infer<
  typeof configEnvDeleteRequestSchema
>;

export const configEnvDeleteResponseSchema = lazySchema(() =>
  z.object({
    key: z.string(),
    deleted: z.literal(true),
  }),
);
export type ConfigEnvDeleteResponse = z.infer<
  typeof configEnvDeleteResponseSchema
>;

/** The only remote-configurable scopes. `desktop` stays window-local. */
export const configLogLevelScopeSchema = lazySchema(() =>
  z.enum(["cli", "host"]),
);
export type ConfigLogLevelScope = z.infer<typeof configLogLevelScopeSchema>;

export const configLogLevelSchema = lazySchema(() => z.enum(LOG_LEVELS));
export type ConfigLogLevel = z.infer<typeof configLogLevelSchema>;

/**
 * Reads the machine-user-global CLI and host thresholds. They are deliberately
 * not keyed by host id or deploy slot.
 */
export const configLogLevelsGetRequestSchema = emptyRequestSchema;
export type ConfigLogLevelsGetRequest = z.infer<
  typeof configLogLevelsGetRequestSchema
>;

export const configLogLevelsResponseSchema = lazySchema(() =>
  z.object({
    cliLogLevel: configLogLevelSchema,
    hostLogLevel: configLogLevelSchema,
  }),
);
export type ConfigLogLevelsResponse = z.infer<
  typeof configLogLevelsResponseSchema
>;

/**
 * Changes one machine-user-global threshold. There is no `desktop` scope on
 * the host wire: that threshold belongs to the local Electron window.
 */
export const configLogLevelsSetRequestSchema = lazySchema(() =>
  z.object({
    scope: configLogLevelScopeSchema,
    level: configLogLevelSchema,
  }),
);
export type ConfigLogLevelsSetRequest = z.infer<
  typeof configLogLevelsSetRequestSchema
>;

export const configLogLevelsSetResponseSchema = configLogLevelsResponseSchema;
export type ConfigLogLevelsSetResponse = z.infer<
  typeof configLogLevelsSetResponseSchema
>;

/**
 * Reads the machine-user-global switch for agent access to the in-app browser.
 * Like the log thresholds it is not keyed by host id or deploy slot: the file
 * is one per OS user, so the answer covers every host environment that user
 * runs on this machine.
 */
export const configBrowserGetRequestSchema = emptyRequestSchema;
export type ConfigBrowserGetRequest = z.infer<
  typeof configBrowserGetRequestSchema
>;

export const configBrowserResponseSchemaV10 = lazySchema(() =>
  z.object({
    agentAccess: z.boolean(),
  }),
);
export type ConfigBrowserResponseV10 = z.infer<
  typeof configBrowserResponseSchemaV10
>;

export const configBrowserResponseSchema = lazySchema(() =>
  withSettingsShownCopy(configBrowserResponseSchemaV10),
);
export type ConfigBrowserResponse = z.infer<typeof configBrowserResponseSchema>;

/** Flips the machine-user-global agent browser-access switch. */
export const configBrowserSetRequestSchemaV10 = lazySchema(() =>
  z.object({
    agentAccess: z.boolean(),
  }),
);
export type ConfigBrowserSetRequestV10 = z.infer<
  typeof configBrowserSetRequestSchemaV10
>;

export const configBrowserSetRequestSchema = lazySchema(() =>
  withSettingsSaveProposalId(configBrowserSetRequestSchemaV10),
);
export type ConfigBrowserSetRequest = z.infer<
  typeof configBrowserSetRequestSchema
>;

export const configBrowserSetResponseSchema = configBrowserResponseSchemaV10;
export type ConfigBrowserSetResponse = z.infer<
  typeof configBrowserSetResponseSchema
>;

/**
 * Reads whether the configuration this host runs lets its agents take part in
 * its shared memories. Unlike the switches above this is not machine-global:
 * it belongs to the configuration, so the answer is about the one the host
 * serves now. A host serving none answers the value saved on this computer,
 * `false` when nothing was saved, with `revision` and `environmentId` null.
 */
export const configAgentMemoriesGetRequestSchema = emptyRequestSchema;
export type ConfigAgentMemoriesGetRequest = z.infer<
  typeof configAgentMemoriesGetRequestSchema
>;

/**
 * `revision` is the configuration revision this answer was read AT - how far
 * the host's projection has got, not the item's own. A caller that has just
 * written compares it with the revision its write was saved as: an `enabled`
 * read below that revision is some earlier revision's answer, and matching
 * what was asked for does not make it this write's. `null` before the host's
 * first read of the configuration, and for a host serving none.
 */
export const configAgentMemoriesResponseSchemaV10 = lazySchema(() =>
  z.object({
    enabled: z.boolean(),
    revision: z.number().int().nonnegative().nullable(),
    /**
     * The configuration the two above are ABOUT, read in the same snapshot
     * as them. A host can rebind from one configuration to another
     * without changing its id, so a caller comparing a read against its own
     * write has to compare this too: a later configuration's revision and
     * value say nothing about a write addressed to the one before it.
     * `null` on a host serving none.
     */
    environmentId: z.string().min(1).nullable(),
  }),
);
export type ConfigAgentMemoriesResponseV10 = z.infer<
  typeof configAgentMemoriesResponseSchemaV10
>;

export const configAgentMemoriesResponseSchema = lazySchema(() =>
  withSettingsShownCopy(configAgentMemoriesResponseSchemaV10),
);
export type ConfigAgentMemoriesResponse = z.infer<
  typeof configAgentMemoriesResponseSchema
>;

/**
 * Turns shared memories for the configuration's agents on or off. The write
 * goes to the configuration, which authorizes it; a refusal, a stale row or a
 * held edit is an error, never a response. A host serving none saves it on
 * this computer only, from minor 1: no configuration holds it and none
 * authorizes it.
 */
export const configAgentMemoriesSetRequestSchemaV11 = lazySchema(() =>
  z.object({
    enabled: z.boolean(),
  }),
);
export type ConfigAgentMemoriesSetRequestV11 = z.infer<
  typeof configAgentMemoriesSetRequestSchemaV11
>;

export const configAgentMemoriesSetRequestSchema = lazySchema(() =>
  withSettingsSaveProposalId(configAgentMemoriesSetRequestSchemaV11),
);
export type ConfigAgentMemoriesSetRequest = z.infer<
  typeof configAgentMemoriesSetRequestSchema
>;

/**
 * What the host reads back for the configuration the write was addressed to.
 * A `local_only` answer was addressed to none.
 *
 * `enabled` is that configuration's setting as this host reads it, never
 * another's: a host that has moved to a different configuration answers
 * `false`, the behaviour its agents have. In a `local_only` answer it is the
 * value saved on this computer.
 *
 * `state` says how far the change has got, which the caller needs told apart
 * because the four are different promises to the person:
 *
 * - `applied` - the configuration holds this change and this host has
 *   received it, so `enabled` is this write's own state and the
 *   configuration's agents behave accordingly.
 * - `saved` - the configuration holds it; this host has not received it yet,
 *   so `enabled` is still the state from before. It arrives on its own, and
 *   the caller reads back rather than treating it as in force here.
 * - `queued` - this computer is holding the edit to send, with no connection
 *   to the configuration: it is not saved anywhere yet and in force nowhere.
 * - `local_only` - this host serves no configuration: the change is saved on
 *   this computer and in force here, nothing has been proposed, and there is
 *   no receipt to wait for. When this computer is next bound to a
 *   configuration, the host proposes the saved value to it; a proposal that
 *   cannot be made leaves the value saved here only.
 *
 * `applied` is a claim about what this host READS, not a receipt for the
 * write, and it is made only of the revision the configuration saved THIS
 * write as: a host that reads the asked-for value at an older revision has
 * not received this change and answers `saved`, because a later revision it
 * has not received can still overturn what it reads. A host that has moved to
 * another configuration answers `saved` too, rather than claiming a state it
 * cannot see.
 *
 * `revision` is the configuration revision this write was saved as, for the
 * caller to recognise it in a later read's `revision`. `null` when the write
 * is only `queued`, which has been saved nowhere and so is no revision, and
 * when the configuration's answer named none this host could read. A `null`
 * revision is therefore not confirmable by a later read: the caller may say
 * the change is waiting, and must not later claim it arrived. A `local_only`
 * answer has no `revision`, `environmentId` or `uploadId` field at all.
 */
export const configAgentMemoriesSetResponseSchemaV10 = lazySchema(() =>
  z.object({
    enabled: z.boolean(),
    state: z.enum(["applied", "saved", "queued"]),
    revision: z.number().int().nonnegative().nullable(),
    /**
     * The configuration this write was ADDRESSED to, named before it was
     * sent. Part of the correspondence, not decoration: a host can rebind
     * without changing its id, so a caller must match this against the
     * `environmentId` of the read it later compares, or a new
     * configuration's answer would resolve a write made to the old one.
     */
    environmentId: z.string().min(1),
    /**
     * The id this edit carries while it is held, so a caller can recognise it
     * later in `environment.status` - as a refusal in `pendingUploads`, or as
     * an `acceptedUploads` receipt naming the revision the configuration
     * eventually saved it as. Only a `queued` write has one: a write already
     * `saved` or `applied` carries its revision here instead, and nothing is
     * waiting to be recognised.
     */
    uploadId: z.string().min(1).nullable(),
  }),
);
/** A completed save on a computer with no known bound environment has no receipt. */
export const configAgentMemoriesSetResponseSchema = lazySchema(() =>
  z.union([
    configAgentMemoriesSetResponseSchemaV10,
    z.object({ state: z.literal("local_only"), enabled: z.boolean() }),
  ]),
);
export type ConfigAgentMemoriesSetResponse = z.infer<
  typeof configAgentMemoriesSetResponseSchema
>;

/**
 * Reads the machine-user-global policy for worktrees agents create. Like the
 * browser switch it is not keyed by host id or deploy slot: the file is one per
 * OS user, so the answer covers every host environment that user runs on this
 * machine, and it governs the agents running there.
 */
export const configWorktreesGetRequestSchema = emptyRequestSchema;
export type ConfigWorktreesGetRequest = z.infer<
  typeof configWorktreesGetRequestSchema
>;

/** The `config.worktrees.*` v1.0 response: the agent-create policy alone. */
export const configWorktreesResponseSchemaV10 = lazySchema(() =>
  z.object({
    agentCreate: z.enum(AGENT_WORKTREE_CREATE_POLICIES),
  }),
);

/**
 * v1.1 adds `recoverMissing`: whether this host recovers a run whose bound
 * worktree or folder is gone instead of refusing it.
 */
export const configWorktreesResponseSchema = lazySchema(() =>
  z.object({
    agentCreate: z.enum(AGENT_WORKTREE_CREATE_POLICIES),
    recoverMissing: z.boolean(),
  }),
);
export type ConfigWorktreesResponse = z.infer<
  typeof configWorktreesResponseSchema
>;

/** The v1.0 write: the agent-create policy, always present. */
export const configWorktreesSetRequestSchemaV10 = lazySchema(() =>
  z.object({
    agentCreate: z.enum(AGENT_WORKTREE_CREATE_POLICIES),
  }),
);

/**
 * Sets the machine-user-global worktree settings. v1.1 writes either setting on
 * its own: `null` leaves that one as it is.
 */
export const configWorktreesSetRequestSchema = lazySchema(() =>
  z.object({
    agentCreate: z.enum(AGENT_WORKTREE_CREATE_POLICIES).nullable(),
    recoverMissing: z.boolean().nullable(),
  }),
);
export type ConfigWorktreesSetRequest = z.infer<
  typeof configWorktreesSetRequestSchema
>;

export const configWorktreesSetResponseSchema = configWorktreesResponseSchema;
export type ConfigWorktreesSetResponse = z.infer<
  typeof configWorktreesSetResponseSchema
>;

/**
 * Reads whether agents get the page tools (`visualization.agentPages`).
 * Machine-user-global like the browser switch, and read at agent launch, so a
 * change applies to agents started after it.
 */
export const configVisualizationGetRequestSchema = emptyRequestSchema;
export type ConfigVisualizationGetRequest = z.infer<
  typeof configVisualizationGetRequestSchema
>;

export const configVisualizationResponseSchema = lazySchema(() =>
  z.object({
    agentPages: z.boolean(),
  }),
);
export type ConfigVisualizationResponse = z.infer<
  typeof configVisualizationResponseSchema
>;

/** Turns the page tools on or off for agents launched from now on. */
export const configVisualizationSetRequestSchema = lazySchema(() =>
  z.object({
    agentPages: z.boolean(),
  }),
);
export type ConfigVisualizationSetRequest = z.infer<
  typeof configVisualizationSetRequestSchema
>;

export const configVisualizationSetResponseSchema =
  configVisualizationResponseSchema;
export type ConfigVisualizationSetResponse = z.infer<
  typeof configVisualizationSetResponseSchema
>;

/**
 * Reads the template the host renders into the name of a Claude Code session
 * it starts on the Terminal interface (`sessionNames.claudeTemplate`), with the
 * default and the placeholders THIS host knows, so the Settings field offers
 * and accepts only what the host renders. Read at the launch that creates the
 * session, so a change applies to sessions started after it.
 */
export const configSessionNamesGetRequestSchema = emptyRequestSchema;
export type ConfigSessionNamesGetRequest = z.infer<
  typeof configSessionNamesGetRequestSchema
>;

export const configSessionNamesResponseSchema = lazySchema(() =>
  z.object({
    claudeTemplate: z.string(),
    defaultClaudeTemplate: z.string(),
    placeholders: z.array(z.string()),
  }),
);
export type ConfigSessionNamesResponse = z.infer<
  typeof configSessionNamesResponseSchema
>;

/**
 * Writes the Claude session name template. The host refuses a template that
 * names a placeholder it does not know.
 */
export const configSessionNamesSetRequestSchema = lazySchema(() =>
  z.object({
    claudeTemplate: z.string().max(SESSION_NAME_TEMPLATE_MAX_LENGTH),
  }),
);
export type ConfigSessionNamesSetRequest = z.infer<
  typeof configSessionNamesSetRequestSchema
>;

export const configSessionNamesSetResponseSchema =
  configSessionNamesResponseSchema;
export type ConfigSessionNamesSetResponse = z.infer<
  typeof configSessionNamesSetResponseSchema
>;

/**
 * Reads the machine-wide catalog probe timeout: how long the host waits for a
 * provider to list its models or commands. Like the worktrees policy it is not
 * keyed by host id or deploy slot: the file is one per OS user.
 */
export const configCatalogGetRequestSchema = emptyRequestSchema;
export type ConfigCatalogGetRequest = z.infer<
  typeof configCatalogGetRequestSchema
>;

/**
 * The host-enforced range, sent so the GUI's control cannot offer a value the
 * host will refuse. Bounds are host constants, not user policy - they travel
 * as data so they can move without a protocol change.
 */
export const configCatalogBoundsSchema = lazySchema(() =>
  z.object({
    minSeconds: z.number().int().positive(),
    maxSeconds: z.number().int().positive(),
  }),
);
export type ConfigCatalogBounds = z.infer<typeof configCatalogBoundsSchema>;

/**
 * The 1.0 response: the shared timeout and its bounds. Frozen - 1.1 adds the
 * providers' own values beside it.
 */
export const configCatalogResponseSchemaV10 = lazySchema(() =>
  z.object({
    // Whole seconds, already clamped into `bounds` by the host.
    probeTimeoutSeconds: z.number().int().positive(),
    bounds: configCatalogBoundsSchema,
  }),
);
export type ConfigCatalogResponseV10 = z.infer<
  typeof configCatalogResponseSchemaV10
>;

/**
 * The 1.1 response. `probeTimeoutSeconds` is the value every provider shares;
 * `overrides` maps a harness id to that provider's own value, for each
 * provider whose "Same for all providers" switch is off. A provider absent
 * from it follows the shared value. Keys are open strings, so a harness this
 * schema predates still decodes; every value is clamped into `bounds`.
 */
export const configCatalogResponseSchema = lazySchema(() =>
  z.object({
    probeTimeoutSeconds: z.number().int().positive(),
    overrides: z.record(z.string().min(1), z.number().int().positive()),
    bounds: configCatalogBoundsSchema,
  }),
);
export type ConfigCatalogResponse = z.infer<typeof configCatalogResponseSchema>;

/**
 * The 1.0 request: sets the shared timeout. The schema proves only a positive
 * whole number: the host refuses a value outside its bounds, so a schema-level
 * range would freeze an implementation constant into the wire. Frozen; a 1.0
 * body reaches a 1.1 host as `{ scope: "all" }` through the registry's upgrade.
 */
export const configCatalogSetRequestSchemaV10 = lazySchema(() =>
  z.object({
    probeTimeoutSeconds: z.number().int().positive(),
  }),
);
export type ConfigCatalogSetRequestV10 = z.infer<
  typeof configCatalogSetRequestSchemaV10
>;

/**
 * The 1.1 request, one of two writes:
 *
 * - `scope: "all"` sets the shared value. It leaves every provider's own value
 *   alone: a provider whose switch is off keeps its value.
 * - `scope: "harness"` sets one provider's own value, or clears it with `null`
 *   so the provider follows the shared value again. `harnessId` is an open
 *   string, like the response's keys; the host refuses an id it does not know.
 *
 * Bounds are the host's to enforce, for both scopes, as in 1.0.
 */
export const configCatalogSetRequestSchema = lazySchema(() =>
  z.discriminatedUnion("scope", [
    z.object({
      scope: z.literal("all"),
      probeTimeoutSeconds: z.number().int().positive(),
    }),
    z.object({
      scope: z.literal("harness"),
      harnessId: z.string().min(1),
      probeTimeoutSeconds: z.number().int().positive().nullable(),
    }),
  ]),
);
export type ConfigCatalogSetRequest = z.infer<
  typeof configCatalogSetRequestSchema
>;

export const configCatalogSetResponseSchemaV10 = configCatalogResponseSchemaV10;
export type ConfigCatalogSetResponseV10 = z.infer<
  typeof configCatalogSetResponseSchemaV10
>;

export const configCatalogSetResponseSchema = configCatalogResponseSchema;
export type ConfigCatalogSetResponse = z.infer<
  typeof configCatalogSetResponseSchema
>;
