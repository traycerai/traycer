// The app pairs an edit with the live revision it read itself, never one a host
// reported. For a stated item (shell `selection`, pack `policy`) the host proposes
// what it computes and never the stated value; a difference waits in review.
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import type {
  ConfigBrowserSetRequest,
  ConfigEnvDeleteRequest,
  ConfigEnvSetRequest,
  ConfigShellAddRequestV12,
  ConfigShellRemoveRequestV12,
  ConfigShellResetRequest,
  ConfigShellRevertArgsRequestV12,
  ConfigShellSelection,
  ConfigShellSetRequestV12,
} from "@traycer/protocol/host/config";
import {
  environmentItemKindSchema,
  environmentOsSchema,
  type EnvironmentOs,
  type EnvironmentSetupPutRequest,
} from "@traycer/protocol/host/environment-schemas";
import type { ProvidersFallbackPolicySetRequest } from "@traycer/protocol/host/fallback-policy";
import type {
  ProviderProfileActionV22,
  ProvidersDeleteEnvOverrideRequest,
  ProvidersListEnvironmentItems,
  ProvidersNativeMutateRequestV14,
  ProvidersPackPolicyStatement,
  ProvidersSetEnabledRequestV22,
  ProvidersSetEnvOverrideRequest,
  ProvidersSetPackPolicyRequestV11,
  ProvidersUsePackVersionRequestV12,
} from "@traycer/protocol/host/provider-schemas";
import { chooseEnvOverrideRow } from "@traycer/protocol/host/environment/env-override-key";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
import {
  settingValueSchema,
  type SettingValue,
} from "@traycer/protocol/host/environment/settings-proposals";

export type SettingsSave =
  | {
      readonly method: "config.shell.set";
      readonly request: ConfigShellSetRequestV12;
    }
  | {
      readonly method: "config.shell.reset";
      readonly request: ConfigShellResetRequest;
    }
  | {
      readonly method: "config.shell.add";
      readonly request: ConfigShellAddRequestV12;
    }
  | {
      readonly method: "config.shell.remove";
      readonly request: ConfigShellRemoveRequestV12;
    }
  | {
      readonly method: "config.shell.revertArgs";
      readonly request: ConfigShellRevertArgsRequestV12;
    }
  | { readonly method: "config.env.set"; readonly request: ConfigEnvSetRequest }
  | {
      readonly method: "config.env.delete";
      readonly request: ConfigEnvDeleteRequest;
    }
  | {
      readonly method: "config.browser.set";
      readonly request: ConfigBrowserSetRequest;
    }
  | {
      readonly method: "providers.setEnvOverride";
      readonly request: ProvidersSetEnvOverrideRequest;
    }
  | {
      readonly method: "providers.deleteEnvOverride";
      readonly request: ProvidersDeleteEnvOverrideRequest;
    }
  | {
      readonly method: "providers.usePackVersion";
      readonly request: ProvidersUsePackVersionRequestV12;
    }
  | {
      readonly method: "providers.setPackPolicy";
      readonly request: ProvidersSetPackPolicyRequestV11;
    }
  | {
      readonly method: "providers.setEnabled";
      readonly request: ProvidersSetEnabledRequestV22;
    }
  | {
      readonly method: "providers.fallbackPolicy.set";
      readonly request: ProvidersFallbackPolicySetRequest;
    }
  | {
      readonly method: "providers.nativeMutate";
      readonly request: ProvidersNativeMutateRequestV14;
    }
  | {
      readonly method: "environment.setup.put";
      readonly request: EnvironmentSetupPutRequest;
    };

export type SettingsSaveMethod = SettingsSave["method"];

const editAddressFields = {
  kind: environmentItemKindSchema,
  key: lazySchema(() => z.string().min(1).max(3072)),
  /** Null for a kind with no per-OS rows. */
  os: lazySchema(() => environmentOsSchema.nullable()),
} as const;

/** A put carries its value and its canonical text; a delete carries neither. */
export const settingsItemEditSchema = lazySchema(() =>
  z.discriminatedUnion("operation", [
    z.object({
      ...editAddressFields,
      operation: z.literal("put"),
      value: settingValueSchema,
      canonicalValue: z.string(),
    }),
    z.object({
      ...editAddressFields,
      operation: z.literal("delete"),
      value: z.null(),
      canonicalValue: z.null(),
    }),
  ]),
);
export type SettingsItemEdit = z.infer<typeof settingsItemEditSchema>;

/** Closed: every method maps to a proposal, to nothing, or to one of these. */
export const SETTINGS_SAVE_UNMAPPED_REASONS = [
  "key_from_host_state",
  "host_os_unknown",
] as const;
export type SettingsSaveUnmappedReason =
  (typeof SETTINGS_SAVE_UNMAPPED_REASONS)[number];

export type SettingsSaveMapping =
  | { readonly kind: "proposal"; readonly edit: SettingsItemEdit }
  | { readonly kind: "local_only" }
  /** Either way there is no proposal and no hold. */
  | { readonly kind: "retired_item_delete" }
  /** Its form is not settled; nothing is built on it. */
  | { readonly kind: "mcp_promotion" }
  | { readonly kind: "unmapped"; readonly reason: SettingsSaveUnmappedReason };

export interface SettingsItemAddress {
  readonly kind: string;
  readonly key: string;
}

export interface SettingsBaseRow {
  /** Null for a kind with no per-OS rows. */
  readonly os: EnvironmentOs | null;
  readonly value: SettingValue;
  /** Stored item key when a kind can carry legacy key aliases (`env_override`). */
  readonly key?: string;
  /** Stored row revision used to choose between aliased rows at the same OS. */
  readonly revision?: number | string | null;
}

/** The app passes rows it read from authn, never rows a host returned; when they differ nothing is applied silently. */
export interface SettingsSaveBase {
  readonly rows: readonly SettingsBaseRow[];
  readonly hostOs: HostOs | null;
}

const LOCAL_ONLY: SettingsSaveMapping = { kind: "local_only" };

function unmapped(reason: SettingsSaveUnmappedReason): SettingsSaveMapping {
  return { kind: "unmapped", reason };
}

function put(
  address: SettingsItemAddress,
  os: EnvironmentOs | null,
  value: SettingValue,
): SettingsSaveMapping {
  return {
    kind: "proposal",
    edit: {
      ...address,
      os,
      operation: "put",
      value,
      canonicalValue: canonicalSettingValue(value),
    },
  };
}

function remove(
  address: SettingsItemAddress,
  os: EnvironmentOs | null,
): SettingsSaveMapping {
  return {
    kind: "proposal",
    edit: {
      ...address,
      os,
      operation: "delete",
      value: null,
      canonicalValue: null,
    },
  };
}

/** Every object's own keys in code-unit order at every depth, `__proto__` included; no whitespace. */
export function canonicalSettingValue(value: SettingValue): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalSettingValue).join(",")}]`;
  }
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const keys = Object.keys(value).sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  const members: string[] = [];
  for (const key of keys) {
    const child = value[key];
    if (child !== undefined) {
      members.push(`${JSON.stringify(key)}:${canonicalSettingValue(child)}`);
    }
  }
  return `{${members.join(",")}}`;
}

function objectOf(value: SettingValue): Record<string, SettingValue> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
}

/** This host's own OS's row when the environment holds one, else the `any` row. */
function perOsRow(base: SettingsSaveBase): EnvironmentOs | null {
  const hostOs = base.hostOs;
  if (hostOs === null) return null;
  return base.rows.some((row) => row.os === hostOs) ? hostOs : "any";
}

function singleRow(base: SettingsSaveBase): SettingsBaseRow | null {
  return base.rows.find((row) => row.os === null || row.os === "any") ?? null;
}

/**
 * Resolves the stored `env_override` row an edit or remove targets: own OS
 * beats `any`, then higher revision, then canonical `claude:NAME`. Creates
 * a new variable under `canonicalKey` at `"any"` when no row applies.
 */
function envOverrideTargetRow(
  canonicalKey: string,
  base: SettingsSaveBase,
): {
  readonly key: string;
  readonly os: EnvironmentOs;
} | null {
  const hostOs = base.hostOs;
  if (hostOs === null) return null;
  const winner = chooseEnvOverrideRow(
    base.rows.map((row) => ({
      key: row.key ?? canonicalKey,
      os: row.os,
      revision: row.revision ?? null,
    })),
    hostOs,
  );
  if (winner === null) return { key: canonicalKey, os: "any" };
  return {
    key: winner.key,
    os: winner.os === null ? "any" : winner.os,
  };
}

function perOsPut(
  address: SettingsItemAddress,
  base: SettingsSaveBase,
  value: SettingValue,
): SettingsSaveMapping {
  const os = perOsRow(base);
  return os === null ? unmapped("host_os_unknown") : put(address, os, value);
}

function perOsRemove(
  address: SettingsItemAddress,
  base: SettingsSaveBase,
): SettingsSaveMapping {
  const os = perOsRow(base);
  return os === null ? unmapped("host_os_unknown") : remove(address, os);
}

const SHELL: SettingsItemAddress = { kind: "shell", key: "shell" };

function shellEdit(
  selection: ConfigShellSelection,
  base: SettingsSaveBase,
): SettingsSaveMapping {
  switch (selection.kind) {
    case "shell":
      return perOsPut(SHELL, base, {
        path: selection.path,
        args: selection.args,
      });
    case "system_default":
      return perOsRemove(SHELL, base);
    case "not_stated":
      return LOCAL_ONLY;
  }
}

function packPolicyEdit(
  packId: string,
  policy: ProvidersPackPolicyStatement,
): SettingsSaveMapping {
  if (policy === null) return LOCAL_ONLY;
  return put({ kind: "pack_policy", key: packId }, null, {
    pinnedVersion: policy.pinnedVersion,
    autoDownload: policy.autoDownload,
  });
}

/** null for a removal (its key is the host's alone), an acknowledgement, or no environment profile named. */
function profileAddress(
  request: ProvidersSetEnabledRequestV22,
  action: ProviderProfileActionV22,
): SettingsItemAddress | null {
  if (action.type !== "rename" && action.type !== "recolor") return null;
  if (action.environmentProfileId === null) return null;
  return {
    kind: "managed_profile",
    key: `${harnessIdOfProvider(request.providerId)}:${action.environmentProfileId}`,
  };
}

function profileEdit(
  request: ProvidersSetEnabledRequestV22,
  base: SettingsSaveBase,
): SettingsSaveMapping {
  const action = request.profileAction;
  if (action === null || action.type === "acknowledgeAmbientDrift") {
    return LOCAL_ONLY;
  }
  if (action.type === "remove") return unmapped("key_from_host_state");
  const address = profileAddress(request, action);
  // With no environment profile named, the profile is this computer's own.
  if (address === null) return LOCAL_ONLY;
  return profileRelabel(address, action, base);
}

/** Every other field is kept, `enabled` and the broker's fields included. */
function profileRelabel(
  address: SettingsItemAddress,
  action: Extract<ProviderProfileActionV22, { type: "rename" | "recolor" }>,
  base: SettingsSaveBase,
): SettingsSaveMapping {
  const row = singleRow(base);
  const item = row === null ? null : objectOf(row.value);
  if (item === null) return LOCAL_ONLY;
  return put(
    address,
    null,
    action.type === "rename"
      ? { ...item, name: action.label }
      : { ...item, color: action.accentColor },
  );
}

export function settingsSaveBaseAddress(
  save: SettingsSave,
): SettingsItemAddress | null {
  switch (save.method) {
    case "config.shell.set":
    case "config.shell.reset":
    case "config.shell.add":
    case "config.shell.remove":
    case "config.shell.revertArgs":
      return SHELL;
    case "config.env.set":
    case "config.env.delete":
      return { kind: "variable", key: save.request.key };
    case "providers.setEnvOverride":
    case "providers.deleteEnvOverride":
      return {
        kind: "env_override",
        key: `${harnessIdOfProvider(save.request.providerId)}:${save.request.key}`,
      };
    case "providers.nativeMutate": {
      const mutation = save.request.mutation;
      if (save.request.providerId === "antigravity") return null;
      if (mutation.kind !== "mcp" || mutation.scope !== "global") return null;
      const action = mutation.mutation;
      if (action.action === "toggleTool")
        return { kind: "mcp_server", key: action.serverName };
      if (action.action === "remove")
        return { kind: "mcp_server", key: action.name };
      return null;
    }
    case "providers.setEnabled": {
      const action = save.request.profileAction;
      return action === null ? null : profileAddress(save.request, action);
    }
    case "providers.usePackVersion":
    case "providers.setPackPolicy":
      return { kind: "pack_policy", key: save.request.packId };
    case "config.browser.set":
    case "providers.fallbackPolicy.set":
    case "environment.setup.put":
      return null;
  }
}

function nativeMutateEdit(
  request: ProvidersNativeMutateRequestV14,
  base: SettingsSaveBase,
): SettingsSaveMapping {
  const mutation = request.mutation;
  if (mutation.kind === "promoteToPersonal") {
    return mutation.entryKind === "mcp"
      ? { kind: "mcp_promotion" }
      : LOCAL_ONLY;
  }
  if (mutation.scope !== "global") return LOCAL_ONLY;
  if (mutation.kind === "skills") {
    return mutation.mutation.action === "remove"
      ? { kind: "retired_item_delete" }
      : LOCAL_ONLY;
  }
  if (mutation.kind !== "mcp") return LOCAL_ONLY;
  if (request.providerId === "antigravity") return LOCAL_ONLY;
  const action = mutation.mutation;
  if (action.action === "remove") {
    return mcpEdit(request.providerId, action, action.name, base);
  }
  if (action.action === "toggleTool") {
    return mcpEdit(request.providerId, action, action.serverName, base);
  }
  return LOCAL_ONLY;
}

type McpServerAction = Extract<
  Extract<
    ProvidersNativeMutateRequestV14["mutation"],
    { kind: "mcp" }
  >["mutation"],
  { action: "remove" | "toggleTool" }
>;

/** A global MCP server's remove or tool toggle on the item `key`; with no item there, the server is this host's own. */
function mcpEdit(
  providerId: ProvidersNativeMutateRequestV14["providerId"],
  action: McpServerAction,
  key: string,
  base: SettingsSaveBase,
): SettingsSaveMapping {
  const row = singleRow(base);
  if (row === null) return LOCAL_ONLY;
  if (action.action === "remove") {
    return remove({ kind: "mcp_server", key }, null);
  }
  const item = objectOf(row.value);
  if (item === null) return LOCAL_ONLY;
  const toggles = objectOf(item["toolToggles"] ?? {});
  if (toggles === null) return LOCAL_ONLY;
  const harnessId = harnessIdOfProvider(providerId);
  const harnessToggles = objectOf(toggles[harnessId] ?? {});
  if (harnessToggles === null) return LOCAL_ONLY;
  return put({ kind: "mcp_server", key }, null, {
    ...item,
    toolToggles: {
      ...toggles,
      [harnessId]: { ...harnessToggles, [action.toolName]: action.enabled },
    },
  });
}

function rowAt(
  base: SettingsSaveBase,
  os: EnvironmentOs | null,
  key: string | null,
): SettingsBaseRow | null {
  const matchesKey = (row: SettingsBaseRow): boolean =>
    key === null || row.key === undefined || row.key === key;
  return os === null
    ? (base.rows.find(
        (row) => (row.os === null || row.os === "any") && matchesKey(row),
      ) ?? null)
    : (base.rows.find((row) => row.os === os && matchesKey(row)) ?? null);
}

function unlessUnchanged(
  mapping: SettingsSaveMapping,
  base: SettingsSaveBase,
): SettingsSaveMapping {
  if (mapping.kind !== "proposal") return mapping;
  const edit = mapping.edit;
  const row = rowAt(
    base,
    edit.os,
    edit.kind === "env_override" ? edit.key : null,
  );
  if (edit.operation === "delete") return row === null ? LOCAL_ONLY : mapping;
  return row !== null &&
    canonicalSettingValue(row.value) === edit.canonicalValue
    ? LOCAL_ONLY
    : mapping;
}

/**
 * Never a promise the host proposes it: a null `proposal` in the save answer lets
 * the app forget the edit. A value is never taken from a receipt.
 */
export function settingsSaveItemEdit(
  save: SettingsSave,
  base: SettingsSaveBase,
): SettingsSaveMapping {
  const mapping = itemEditOf(save, base);
  // Only a save built over an item's rows can be compared with them.
  return settingsSaveBaseAddress(save) === null
    ? mapping
    : unlessUnchanged(mapping, base);
}

/** A save whose item, if it edits one, only its computer can name. */
export type ComputerNamedSave = Extract<
  SettingsSave,
  { method: "providers.setEnabled" | "providers.nativeMutate" }
>;

/**
 * The item a computer names for a save's act (`providers.list`'s
 * `environmentItems`): an account's remove, and its rename or colour where the
 * computer edits the item for them; a provider's global MCP server remove, and
 * its tool toggle where the computer edits the item for it. Null when the act
 * is the computer's own.
 */
export function settingsSaveNamedItem(
  save: ComputerNamedSave,
  items: ProvidersListEnvironmentItems,
): SettingsItemAddress | null {
  const providerId = save.request.providerId;
  if (save.method === "providers.setEnabled") {
    const action = save.request.profileAction;
    if (action === null || action.type === "acknowledgeAmbientDrift") {
      return null;
    }
    const entry = items.profiles.find(
      (profile) =>
        profile.providerId === providerId &&
        profile.profileId === action.profileId,
    );
    return entry !== undefined && (action.type === "remove" || entry.renames)
      ? { kind: "managed_profile", key: entry.itemKey }
      : null;
  }
  const mutation = save.request.mutation;
  if (mutation.kind !== "mcp" || mutation.scope !== "global") return null;
  const action = mutation.mutation;
  if (action.action !== "remove" && action.action !== "toggleTool") return null;
  const name = action.action === "remove" ? action.name : action.serverName;
  const entry = items.mcpServers.find(
    (server) => server.providerId === providerId && server.name === name,
  );
  return entry !== undefined &&
    (action.action === "remove" || entry.togglesTools)
    ? { kind: "mcp_server", key: entry.itemKey }
    : null;
}

/**
 * The edit a save makes of the item {@link settingsSaveNamedItem} named, keyed
 * `key`. Made even when it changes nothing: the computer refuses to save it
 * either way.
 */
export function settingsSaveNamedItemEdit(
  save: ComputerNamedSave,
  key: string,
  base: SettingsSaveBase,
): SettingsSaveMapping {
  if (save.method === "providers.setEnabled") {
    const action = save.request.profileAction;
    if (action === null || action.type === "acknowledgeAmbientDrift") {
      return LOCAL_ONLY;
    }
    const address = { kind: "managed_profile", key };
    if (action.type !== "remove") return profileRelabel(address, action, base);
    return singleRow(base) === null ? LOCAL_ONLY : remove(address, null);
  }
  const mutation = save.request.mutation;
  if (mutation.kind !== "mcp" || mutation.scope !== "global") return LOCAL_ONLY;
  const action = mutation.mutation;
  if (action.action !== "remove" && action.action !== "toggleTool") {
    return LOCAL_ONLY;
  }
  return mcpEdit(save.request.providerId, action, key, base);
}

/**
 * The put a save makes of the value its item already holds, which
 * {@link settingsSaveItemEdit} answers as no edit; null for any other save.
 */
export function settingsSaveUnchangedPut(
  save: SettingsSave,
  base: SettingsSaveBase,
): SettingsItemEdit | null {
  if (settingsSaveBaseAddress(save) === null) return null;
  const mapping = itemEditOf(save, base);
  if (mapping.kind !== "proposal" || mapping.edit.operation !== "put")
    return null;
  return unlessUnchanged(mapping, base).kind === "proposal"
    ? null
    : mapping.edit;
}

function itemEditOf(
  save: SettingsSave,
  base: SettingsSaveBase,
): SettingsSaveMapping {
  switch (save.method) {
    case "config.shell.set":
    case "config.shell.add":
    case "config.shell.remove":
    case "config.shell.revertArgs":
      return shellEdit(save.request.selection, base);
    case "config.shell.reset":
      return perOsRemove(SHELL, base);
    case "providers.usePackVersion":
    case "providers.setPackPolicy":
      return packPolicyEdit(save.request.packId, save.request.policy);
    case "config.env.set":
      return perOsPut({ kind: "variable", key: save.request.key }, base, {
        value: save.request.value,
      });
    case "config.env.delete":
      return perOsRemove({ kind: "variable", key: save.request.key }, base);
    case "providers.setEnvOverride": {
      if (save.request.value === null) return LOCAL_ONLY;
      const canonicalKey = `${harnessIdOfProvider(save.request.providerId)}:${save.request.key}`;
      const target = envOverrideTargetRow(canonicalKey, base);
      return target === null
        ? unmapped("host_os_unknown")
        : put({ kind: "env_override", key: target.key }, target.os, {
            value: save.request.value,
          });
    }
    case "providers.deleteEnvOverride": {
      const canonicalKey = `${harnessIdOfProvider(save.request.providerId)}:${save.request.key}`;
      const target = envOverrideTargetRow(canonicalKey, base);
      return target === null
        ? unmapped("host_os_unknown")
        : remove({ kind: "env_override", key: target.key }, target.os);
    }
    case "config.browser.set":
      return put({ kind: "browser_agent_access", key: "browser" }, null, {
        enabled: save.request.agentAccess,
      });
    case "providers.setEnabled":
      return profileEdit(save.request, base);
    case "providers.fallbackPolicy.set":
      return put(
        { kind: "fallback_policy", key: "fallback" },
        null,
        settingValueSchema.parse(
          JSON.parse(JSON.stringify({ document: save.request.policy })),
        ),
      );
    case "providers.nativeMutate":
      return nativeMutateEdit(save.request, base);
    case "environment.setup.put":
      return put({ kind: "setup_script", key: "setup" }, save.request.os, {
        text: save.request.text,
      });
  }
}
