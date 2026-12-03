import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { withSettingsSaveProposalId } from "@traycer/protocol/host/environment/settings-save-proposal-id";
import {
  withNoShownCopy,
  withNoShownRows,
  withSettingsShownCopy,
  withSettingsShownRows,
} from "@traycer/protocol/host/environment/settings-shown-copy";
import {
  configAgentMemoriesGetRequestSchema,
  configAgentMemoriesResponseSchema,
  configAgentMemoriesSetRequestSchema,
  configAgentMemoriesSetResponseSchema,
  configAgentMemoriesSetResponseSchemaV10,
  configBrowserGetRequestSchema,
  configBrowserResponseSchema,
  configBrowserSetRequestSchema,
  configBrowserSetResponseSchema,
  configCatalogGetRequestSchema,
  configCatalogResponseSchema,
  configCatalogResponseSchemaV10,
  configCatalogSetRequestSchema,
  configCatalogSetRequestSchemaV10,
  configCatalogSetResponseSchema,
  configCatalogSetResponseSchemaV10,
  configEnvDeleteRequestSchema,
  configEnvDeleteResponseSchema,
  configEnvListRequestSchema,
  configEnvListResponseSchema,
  configEnvSetRequestSchema,
  configEnvSetRequestSchemaV10,
  configEnvSetResponseSchema,
  configLogLevelsGetRequestSchema,
  configLogLevelsResponseSchema,
  configLogLevelsSetRequestSchema,
  configLogLevelsSetResponseSchema,
  configShellAddRequestSchema,
  configShellAddRequestSchemaV10,
  configShellAddRequestSchemaV12,
  configWorktreesGetRequestSchema,
  configWorktreesResponseSchema,
  configWorktreesResponseSchemaV10,
  configWorktreesSetRequestSchema,
  configWorktreesSetRequestSchemaV10,
  configWorktreesSetResponseSchema,
  configVisualizationGetRequestSchema,
  configVisualizationResponseSchema,
  configVisualizationSetRequestSchema,
  configVisualizationSetResponseSchema,
  configSessionNamesGetRequestSchema,
  configSessionNamesResponseSchema,
  configSessionNamesSetRequestSchema,
  configSessionNamesSetResponseSchema,
  configShellAddResponseSchema,
  configShellGetRequestSchema,
  configShellGetResponseSchema,
  configShellGetResponseSchemaV11,
  configShellListDetectedRequestSchema,
  configShellListDetectedResponseSchema,
  configShellListDetectedResponseSchemaV10,
  configShellProbeRequestSchema,
  configShellProbeResponseSchema,
  configShellRemoveRequestSchema,
  configShellRemoveRequestSchemaV10,
  configShellRemoveRequestSchemaV12,
  configShellRemoveResponseSchema,
  configShellResetRequestSchema,
  configShellResetRequestSchemaV10,
  configShellResetResponseSchema,
  configShellRevertArgsRequestSchema,
  configShellRevertArgsRequestSchemaV10,
  configShellRevertArgsRequestSchemaV12,
  configShellRevertArgsResponseSchema,
  configShellSetRequestSchema,
  configShellSetRequestSchemaV10,
  configShellSetRequestSchemaV12,
  configShellSetRequestSchemaV13,
  configShellSetResponseSchema,
} from "./schemas";

/** Machine-user-global shell configuration; never host-slot scoped. */
export const configShellGetV10 = defineRpcContract({
  method: "config.shell.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configShellGetRequestSchema,
  responseSchema: configShellGetResponseSchema,
});

export const configShellSetV10 = defineRpcContract({
  method: "config.shell.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configShellSetRequestSchemaV10,
  responseSchema: configShellSetResponseSchema,
});

export const configShellResetV10 = defineRpcContract({
  method: "config.shell.reset",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configShellResetRequestSchemaV10,
  responseSchema: configShellResetResponseSchema,
});

export const configShellAddV10 = defineRpcContract({
  method: "config.shell.add",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configShellAddRequestSchemaV10,
  responseSchema: configShellAddResponseSchema,
});

export const configShellRemoveV10 = defineRpcContract({
  method: "config.shell.remove",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configShellRemoveRequestSchemaV10,
  responseSchema: configShellRemoveResponseSchema,
});

export const configShellRevertArgsV10 = defineRpcContract({
  method: "config.shell.revertArgs",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configShellRevertArgsRequestSchemaV10,
  responseSchema: configShellRevertArgsResponseSchema,
});

/** Shell discovery runs against the connected host's own filesystem. */
export const configShellListDetectedV10 = defineRpcContract({
  method: "config.shell.listDetected",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configShellListDetectedRequestSchema,
  responseSchema: configShellListDetectedResponseSchemaV10,
});

// v1.1 adds the optional `wslHealth` annotation to each row (a Windows
// wsl.exe that cannot host a terminal: the installer stub, or no registered
// distribution). Shipped as a minor rather than an in-place change to v1.0
// because cli-v1.2.0 released the v1.0 response shape: a released peer never
// sends the key, so it may only exist at a version that peer does not
// negotiate. The extra object key is strippable by the within-major skew
// handler, so a v1.1 host answering a v1.0 client drops it on the wire. See
// the RPC backward-compat decision log.
export const configShellListDetectedV11 = defineRpcContract({
  method: "config.shell.listDetected",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configShellListDetectedRequestSchema,
  responseSchema: configShellListDetectedResponseSchema,
});

// The request is empty either way, and a v1.0 response is already a valid
// v1.1 response - `wslHealth` is optional and its absence means "no verdict",
// exactly what a host that never probed should express - so both upgrades are
// the identity.
export const configShellListDetectedUpgradeV10ToV11 = defineUpgradePath<
  typeof configShellListDetectedV10,
  typeof configShellListDetectedV11
>({
  from: configShellListDetectedV10.schemaVersion,
  to: configShellListDetectedV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Shell executable probing runs against the connected host's filesystem. */
export const configShellProbeV10 = defineRpcContract({
  method: "config.shell.probe",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configShellProbeRequestSchema,
  responseSchema: configShellProbeResponseSchema,
});

/** Machine-user-global host-process environment overrides. */
export const configEnvListV10 = defineRpcContract({
  method: "config.env.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configEnvListRequestSchema,
  responseSchema: configEnvListResponseSchema,
});

/** Names the copy its values came from, and the row each item came from (`settings-shown-copy.ts`). */
export const configEnvListV11 = defineRpcContract({
  method: "config.env.list",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configEnvListV10.requestSchema,
  responseSchema: lazySchema(() =>
    withSettingsShownRows(configEnvListV10.responseSchema),
  ),
});

export const configEnvListUpgradeV10ToV11 = defineUpgradePath<
  typeof configEnvListV10,
  typeof configEnvListV11
>({
  from: configEnvListV10.schemaVersion,
  to: configEnvListV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: withNoShownRows,
});

export const configEnvSetV10 = defineRpcContract({
  method: "config.env.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configEnvSetRequestSchemaV10,
  responseSchema: configEnvSetResponseSchema,
});

export const configEnvDeleteV10 = defineRpcContract({
  method: "config.env.delete",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configEnvDeleteRequestSchema,
  responseSchema: configEnvDeleteResponseSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const configEnvDeleteV11 = defineRpcContract({
  method: "config.env.delete",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: lazySchema(() =>
    withSettingsSaveProposalId(configEnvDeleteV10.requestSchema),
  ),
  responseSchema: configEnvDeleteV10.responseSchema,
});

export const configEnvDeleteUpgradeV10ToV11 = defineUpgradePath<
  typeof configEnvDeleteV10,
  typeof configEnvDeleteV11
>({
  from: configEnvDeleteV10.schemaVersion,
  to: configEnvDeleteV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Reads machine-user-global CLI and host log thresholds; desktop is local-only. */
export const configLogLevelsGetV10 = defineRpcContract({
  method: "config.logLevels.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configLogLevelsGetRequestSchema,
  responseSchema: configLogLevelsResponseSchema,
});

/** Writes one machine-user-global CLI or host log threshold; no desktop scope. */
export const configLogLevelsSetV10 = defineRpcContract({
  method: "config.logLevels.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configLogLevelsSetRequestSchema,
  responseSchema: configLogLevelsSetResponseSchema,
});

/** Reads the machine-user-global agent browser-access switch. */
export const configBrowserGetV10 = defineRpcContract({
  method: "config.browser.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configBrowserGetRequestSchema,
  responseSchema: configBrowserResponseSchema,
});

/** Names the copy its values came from (`settings-shown-copy.ts`). */
export const configBrowserGetV11 = defineRpcContract({
  method: "config.browser.get",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configBrowserGetV10.requestSchema,
  responseSchema: lazySchema(() =>
    withSettingsShownCopy(configBrowserGetV10.responseSchema),
  ),
});

export const configBrowserGetUpgradeV10ToV11 = defineUpgradePath<
  typeof configBrowserGetV10,
  typeof configBrowserGetV11
>({
  from: configBrowserGetV10.schemaVersion,
  to: configBrowserGetV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: withNoShownCopy,
});

/** Writes the machine-user-global agent browser-access switch. */
export const configBrowserSetV10 = defineRpcContract({
  method: "config.browser.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configBrowserSetRequestSchema,
  responseSchema: configBrowserSetResponseSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const configBrowserSetV11 = defineRpcContract({
  method: "config.browser.set",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: lazySchema(() =>
    withSettingsSaveProposalId(configBrowserSetV10.requestSchema),
  ),
  responseSchema: configBrowserSetV10.responseSchema,
});

export const configBrowserSetUpgradeV10ToV11 = defineUpgradePath<
  typeof configBrowserSetV10,
  typeof configBrowserSetV11
>({
  from: configBrowserSetV10.schemaVersion,
  to: configBrowserSetV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Reads whether the configuration's agents take part in its shared memories. */
export const configAgentMemoriesGetV10 = defineRpcContract({
  method: "config.agentMemories.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configAgentMemoriesGetRequestSchema,
  responseSchema: configAgentMemoriesResponseSchema,
});

/** Names the copy its values came from (`settings-shown-copy.ts`). */
export const configAgentMemoriesGetV11 = defineRpcContract({
  method: "config.agentMemories.get",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configAgentMemoriesGetV10.requestSchema,
  responseSchema: lazySchema(() =>
    withSettingsShownCopy(configAgentMemoriesGetV10.responseSchema),
  ),
});

export const configAgentMemoriesGetUpgradeV10ToV11 = defineUpgradePath<
  typeof configAgentMemoriesGetV10,
  typeof configAgentMemoriesGetV11
>({
  from: configAgentMemoriesGetV10.schemaVersion,
  to: configAgentMemoriesGetV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: withNoShownCopy,
});

/** Turns the configuration's shared memories for agents on or off. */
export const configAgentMemoriesSetV10 = defineRpcContract({
  method: "config.agentMemories.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configAgentMemoriesSetRequestSchema,
  responseSchema: configAgentMemoriesSetResponseSchemaV10,
});

export const configAgentMemoriesSetV11 = defineRpcContract({
  method: "config.agentMemories.set",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configAgentMemoriesSetRequestSchema,
  responseSchema: configAgentMemoriesSetResponseSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const configAgentMemoriesSetV12 = defineRpcContract({
  method: "config.agentMemories.set",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: lazySchema(() =>
    withSettingsSaveProposalId(configAgentMemoriesSetV11.requestSchema),
  ),
  responseSchema: configAgentMemoriesSetV11.responseSchema,
});

export const configAgentMemoriesSetUpgradeV11ToV12 = defineUpgradePath<
  typeof configAgentMemoriesSetV11,
  typeof configAgentMemoriesSetV12
>({
  from: configAgentMemoriesSetV11.schemaVersion,
  to: configAgentMemoriesSetV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const configAgentMemoriesSetUpgradeV10ToV11 = defineUpgradePath<
  typeof configAgentMemoriesSetV10,
  typeof configAgentMemoriesSetV11
>({
  from: configAgentMemoriesSetV10.schemaVersion,
  to: configAgentMemoriesSetV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Reads the machine-user-global policy for worktrees agents create. */
export const configWorktreesGetV10 = defineRpcContract({
  method: "config.worktrees.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configWorktreesGetRequestSchema,
  responseSchema: configWorktreesResponseSchemaV10,
});

// v1.1 adds `recoverMissing`. The extra key is strippable, so a 1.1 host
// answering a 1.0 client drops it on the wire.
export const configWorktreesGetV11 = defineRpcContract({
  method: "config.worktrees.get",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configWorktreesGetRequestSchema,
  responseSchema: configWorktreesResponseSchema,
});

// A 1.0 host refuses a run whose bound folder is gone, so it recovers nothing.
export const configWorktreesGetUpgradeV10ToV11 = defineUpgradePath<
  typeof configWorktreesGetV10,
  typeof configWorktreesGetV11
>({
  from: configWorktreesGetV10.schemaVersion,
  to: configWorktreesGetV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, recoverMissing: false }),
});

/** Writes the machine-user-global policy for worktrees agents create. */
export const configWorktreesSetV10 = defineRpcContract({
  method: "config.worktrees.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configWorktreesSetRequestSchemaV10,
  responseSchema: configWorktreesResponseSchemaV10,
});

// v1.1 writes either setting on its own; the response grows `recoverMissing`
// as `config.worktrees.get` does.
export const configWorktreesSetV11 = defineRpcContract({
  method: "config.worktrees.set",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configWorktreesSetRequestSchema,
  responseSchema: configWorktreesSetResponseSchema,
});

// A 1.0 body only ever wrote the agent-create policy, so it leaves
// `recoverMissing` as it is.
export const configWorktreesSetUpgradeV10ToV11 = defineUpgradePath<
  typeof configWorktreesSetV10,
  typeof configWorktreesSetV11
>({
  from: configWorktreesSetV10.schemaVersion,
  to: configWorktreesSetV11.schemaVersion,
  upgradeRequest: (request) => ({
    agentCreate: request.agentCreate,
    recoverMissing: null,
  }),
  upgradeResponse: (response) => ({ ...response, recoverMissing: false }),
});

/** Reads whether agents get the page tools. */
export const configVisualizationGetV10 = defineRpcContract({
  method: "config.visualization.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configVisualizationGetRequestSchema,
  responseSchema: configVisualizationResponseSchema,
});

/** Turns the page tools on or off for agents launched from now on. */
export const configVisualizationSetV10 = defineRpcContract({
  method: "config.visualization.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configVisualizationSetRequestSchema,
  responseSchema: configVisualizationSetResponseSchema,
});

/** Reads the Claude terminal session name template. */
export const configSessionNamesGetV10 = defineRpcContract({
  method: "config.sessionNames.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configSessionNamesGetRequestSchema,
  responseSchema: configSessionNamesResponseSchema,
});

/** Writes the Claude terminal session name template. */
export const configSessionNamesSetV10 = defineRpcContract({
  method: "config.sessionNames.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configSessionNamesSetRequestSchema,
  responseSchema: configSessionNamesSetResponseSchema,
});

/** Reads the shared catalog probe timeout and its bounds. */
export const configCatalogGetV10 = defineRpcContract({
  method: "config.catalog.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configCatalogGetRequestSchema,
  responseSchema: configCatalogResponseSchemaV10,
});

// v1.1 adds `overrides`, each provider's own timeout (Settings > Providers >
// CLI & Args > Model list, "Same for all providers" off). The extra key is
// strippable, so a 1.1 host answering a 1.0 client drops it on the wire.
export const configCatalogGetV11 = defineRpcContract({
  method: "config.catalog.get",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configCatalogGetRequestSchema,
  responseSchema: configCatalogResponseSchema,
});

// A 1.0 host has no per-provider values, so every provider follows the shared
// one: `overrides` is empty.
export const configCatalogGetUpgradeV10ToV11 = defineUpgradePath<
  typeof configCatalogGetV10,
  typeof configCatalogGetV11
>({
  from: configCatalogGetV10.schemaVersion,
  to: configCatalogGetV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, overrides: {} }),
});

/** Writes the shared catalog probe timeout. */
export const configCatalogSetV10 = defineRpcContract({
  method: "config.catalog.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: configCatalogSetRequestSchemaV10,
  responseSchema: configCatalogSetResponseSchemaV10,
});

// v1.1 writes either the shared value (`scope: "all"`, which leaves providers'
// own values alone) or one provider's own value (`scope: "harness"`, `null`
// clears it). The response grows `overrides` as `config.catalog.get` does.
export const configCatalogSetV11 = defineRpcContract({
  method: "config.catalog.set",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configCatalogSetRequestSchema,
  responseSchema: configCatalogSetResponseSchema,
});

// A 1.0 body - a bare `{ probeTimeoutSeconds }` - always meant the shared
// value, so it upgrades to `scope: "all"`, and a 1.0 client keeps working
// against a 1.1 host unchanged.
export const configCatalogSetUpgradeV10ToV11 = defineUpgradePath<
  typeof configCatalogSetV10,
  typeof configCatalogSetV11
>({
  from: configCatalogSetV10.schemaVersion,
  to: configCatalogSetV11.schemaVersion,
  upgradeRequest: (request) => ({
    scope: "all",
    probeTimeoutSeconds: request.probeTimeoutSeconds,
  }),
  upgradeResponse: (response) => ({ ...response, overrides: {} }),
});

// The v1.1 lines as released: each carries the inert grant field, which a v1.0
// request gains as `null` and no host reads.

export const configShellSetV11 = defineRpcContract({
  method: "config.shell.set",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configShellSetRequestSchema,
  responseSchema: configShellSetResponseSchema,
});

export const configShellSetUpgradeV10ToV11 = defineUpgradePath<
  typeof configShellSetV10,
  typeof configShellSetV11
>({
  from: configShellSetV10.schemaVersion,
  to: configShellSetV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, executableWriteGrant: null }),
  upgradeResponse: (response) => response,
});

export const configShellResetV11 = defineRpcContract({
  method: "config.shell.reset",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configShellResetRequestSchema,
  responseSchema: configShellResetResponseSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const configShellResetV12 = defineRpcContract({
  method: "config.shell.reset",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: lazySchema(() =>
    withSettingsSaveProposalId(configShellResetV11.requestSchema),
  ),
  responseSchema: configShellResetV11.responseSchema,
});

export const configShellResetUpgradeV11ToV12 = defineUpgradePath<
  typeof configShellResetV11,
  typeof configShellResetV12
>({
  from: configShellResetV11.schemaVersion,
  to: configShellResetV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const configShellResetUpgradeV10ToV11 = defineUpgradePath<
  typeof configShellResetV10,
  typeof configShellResetV11
>({
  from: configShellResetV10.schemaVersion,
  to: configShellResetV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, executableWriteGrant: null }),
  upgradeResponse: (response) => response,
});

export const configShellAddV11 = defineRpcContract({
  method: "config.shell.add",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configShellAddRequestSchema,
  responseSchema: configShellAddResponseSchema,
});

export const configShellAddUpgradeV10ToV11 = defineUpgradePath<
  typeof configShellAddV10,
  typeof configShellAddV11
>({
  from: configShellAddV10.schemaVersion,
  to: configShellAddV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, executableWriteGrant: null }),
  upgradeResponse: (response) => response,
});

export const configShellRemoveV11 = defineRpcContract({
  method: "config.shell.remove",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configShellRemoveRequestSchema,
  responseSchema: configShellRemoveResponseSchema,
});

export const configShellRemoveUpgradeV10ToV11 = defineUpgradePath<
  typeof configShellRemoveV10,
  typeof configShellRemoveV11
>({
  from: configShellRemoveV10.schemaVersion,
  to: configShellRemoveV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, executableWriteGrant: null }),
  upgradeResponse: (response) => response,
});

export const configShellRevertArgsV11 = defineRpcContract({
  method: "config.shell.revertArgs",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configShellRevertArgsRequestSchema,
  responseSchema: configShellRevertArgsResponseSchema,
});

export const configShellRevertArgsUpgradeV10ToV11 = defineUpgradePath<
  typeof configShellRevertArgsV10,
  typeof configShellRevertArgsV11
>({
  from: configShellRevertArgsV10.schemaVersion,
  to: configShellRevertArgsV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, executableWriteGrant: null }),
  upgradeResponse: (response) => response,
});

export const configEnvSetV11 = defineRpcContract({
  method: "config.env.set",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configEnvSetRequestSchema,
  responseSchema: configEnvSetResponseSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const configEnvSetV12 = defineRpcContract({
  method: "config.env.set",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: lazySchema(() =>
    withSettingsSaveProposalId(configEnvSetV11.requestSchema),
  ),
  responseSchema: configEnvSetV11.responseSchema,
});

export const configEnvSetUpgradeV11ToV12 = defineUpgradePath<
  typeof configEnvSetV11,
  typeof configEnvSetV12
>({
  from: configEnvSetV11.schemaVersion,
  to: configEnvSetV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const configEnvSetUpgradeV10ToV11 = defineUpgradePath<
  typeof configEnvSetV10,
  typeof configEnvSetV11
>({
  from: configEnvSetV10.schemaVersion,
  to: configEnvSetV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, executableWriteGrant: null }),
  upgradeResponse: (response) => response,
});

// A 1.0 `config.shell.get` host has no remembered arguments, so the app states
// `defaultShellArgs(path)` and a difference waits in the review list.
//
// A 1.1 caller states no selection, so its request is upgraded with
// `not_stated`; a 1.2 request to a 1.1 host is re-parsed onto the 1.1
// request, whose non-strict object strips the key.

const NOT_STATED = { kind: "not_stated" } as const;

export const configShellGetV11 = defineRpcContract({
  method: "config.shell.get",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: configShellGetRequestSchema,
  responseSchema: configShellGetResponseSchemaV11,
});

export const configShellGetUpgradeV10ToV11 = defineUpgradePath<
  typeof configShellGetV10,
  typeof configShellGetV11
>({
  from: configShellGetV10.schemaVersion,
  to: configShellGetV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({ ...response, entries: [] }),
});

/** Names the copy its values came from, and the row each item came from (`settings-shown-copy.ts`). */
export const configShellGetV12 = defineRpcContract({
  method: "config.shell.get",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: configShellGetV11.requestSchema,
  responseSchema: lazySchema(() =>
    withSettingsShownRows(configShellGetV11.responseSchema),
  ),
});

export const configShellGetUpgradeV11ToV12 = defineUpgradePath<
  typeof configShellGetV11,
  typeof configShellGetV12
>({
  from: configShellGetV11.schemaVersion,
  to: configShellGetV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: withNoShownRows,
});

export const configShellSetV12 = defineRpcContract({
  method: "config.shell.set",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: configShellSetRequestSchemaV12,
  responseSchema: configShellSetResponseSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const configShellSetV13 = defineRpcContract({
  method: "config.shell.set",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: configShellSetRequestSchemaV13,
  responseSchema: configShellSetV12.responseSchema,
});

export const configShellSetUpgradeV12ToV13 = defineUpgradePath<
  typeof configShellSetV12,
  typeof configShellSetV13
>({
  from: configShellSetV12.schemaVersion,
  to: configShellSetV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const configShellSetUpgradeV11ToV12 = defineUpgradePath<
  typeof configShellSetV11,
  typeof configShellSetV12
>({
  from: configShellSetV11.schemaVersion,
  to: configShellSetV12.schemaVersion,
  upgradeRequest: (request) => ({ ...request, selection: NOT_STATED }),
  upgradeResponse: (response) => response,
});

export const configShellAddV12 = defineRpcContract({
  method: "config.shell.add",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: configShellAddRequestSchemaV12,
  responseSchema: configShellAddResponseSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const configShellAddV13 = defineRpcContract({
  method: "config.shell.add",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: lazySchema(() =>
    withSettingsSaveProposalId(configShellAddV12.requestSchema),
  ),
  responseSchema: configShellAddV12.responseSchema,
});

export const configShellAddUpgradeV12ToV13 = defineUpgradePath<
  typeof configShellAddV12,
  typeof configShellAddV13
>({
  from: configShellAddV12.schemaVersion,
  to: configShellAddV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const configShellAddUpgradeV11ToV12 = defineUpgradePath<
  typeof configShellAddV11,
  typeof configShellAddV12
>({
  from: configShellAddV11.schemaVersion,
  to: configShellAddV12.schemaVersion,
  upgradeRequest: (request) => ({ ...request, selection: NOT_STATED }),
  upgradeResponse: (response) => response,
});

export const configShellRemoveV12 = defineRpcContract({
  method: "config.shell.remove",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: configShellRemoveRequestSchemaV12,
  responseSchema: configShellRemoveResponseSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const configShellRemoveV13 = defineRpcContract({
  method: "config.shell.remove",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: lazySchema(() =>
    withSettingsSaveProposalId(configShellRemoveV12.requestSchema),
  ),
  responseSchema: configShellRemoveV12.responseSchema,
});

export const configShellRemoveUpgradeV12ToV13 = defineUpgradePath<
  typeof configShellRemoveV12,
  typeof configShellRemoveV13
>({
  from: configShellRemoveV12.schemaVersion,
  to: configShellRemoveV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const configShellRemoveUpgradeV11ToV12 = defineUpgradePath<
  typeof configShellRemoveV11,
  typeof configShellRemoveV12
>({
  from: configShellRemoveV11.schemaVersion,
  to: configShellRemoveV12.schemaVersion,
  upgradeRequest: (request) => ({ ...request, selection: NOT_STATED }),
  upgradeResponse: (response) => response,
});

export const configShellRevertArgsV12 = defineRpcContract({
  method: "config.shell.revertArgs",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: configShellRevertArgsRequestSchemaV12,
  responseSchema: configShellRevertArgsResponseSchema,
});

/** Carries the id the app chose for this save (`settings-save-proposal-id.ts`). */
export const configShellRevertArgsV13 = defineRpcContract({
  method: "config.shell.revertArgs",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: lazySchema(() =>
    withSettingsSaveProposalId(configShellRevertArgsV12.requestSchema),
  ),
  responseSchema: configShellRevertArgsV12.responseSchema,
});

export const configShellRevertArgsUpgradeV12ToV13 = defineUpgradePath<
  typeof configShellRevertArgsV12,
  typeof configShellRevertArgsV13
>({
  from: configShellRevertArgsV12.schemaVersion,
  to: configShellRevertArgsV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const configShellRevertArgsUpgradeV11ToV12 = defineUpgradePath<
  typeof configShellRevertArgsV11,
  typeof configShellRevertArgsV12
>({
  from: configShellRevertArgsV11.schemaVersion,
  to: configShellRevertArgsV12.schemaVersion,
  upgradeRequest: (request) => ({ ...request, selection: NOT_STATED }),
  upgradeResponse: (response) => response,
});
