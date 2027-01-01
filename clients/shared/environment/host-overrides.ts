// What one host does differently from its environment, answered by authn
// directly on the person's sign-in: no host is asked, so an offline computer
// or a suspended sandbox is read and edited without being dialed.
//
// Mirrors `packages/common/src/environments/host-overrides.ts` in the internal
// repository. Non-strict, so a field a newer authn adds still parses.
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { GITHUB_CONNECT_CAPABILITY } from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentConfigurationItemPutRequest } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  ITEM_OS_VALUES,
  authnMcpServersResponseSchema,
  hasMcpServerOwnCredential,
  isMcpServerOAuthConnected,
} from "./authn-environment-schemas";
import {
  EnvironmentCloudError,
  NEEDS_PERMISSION_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
  environmentPath,
  errorBodyCode,
  isSuccess,
  parseSettings,
  readSettings,
  sendSettings,
  settingsRefusal,
  type EnvironmentAnswer,
  type EnvironmentCloud,
} from "./environment-cloud";
import { isHostNotBound } from "./expected-host";

export const HOST_OVERRIDE_KINDS = [
  "variable",
  "shell",
  "env_override",
  "provider_auto_judge",
  "provider_options",
  "model_provider_config",
  "mcp_server_toggle",
  "cli_path",
  "host_variable",
  "host_env_override",
  "host_mcp_server",
] as const;
export type HostOverrideKind = (typeof HOST_OVERRIDE_KINDS)[number];

/** Kinds that hold one provider's value; their key starts `<harnessId>`. */
const PROVIDER_SCOPED_KINDS: ReadonlySet<HostOverrideKind> = new Set([
  "env_override",
  "provider_auto_judge",
  "provider_options",
  "model_provider_config",
  "mcp_server_toggle",
  "cli_path",
  "host_env_override",
  "host_mcp_server",
]);

export function isHostOverrideKind(value: string): value is HostOverrideKind {
  return HOST_OVERRIDE_KINDS.some((kind) => kind === value);
}

/** The provider an override belongs to, or null for a variable or the shell. */
export function harnessIdOfOverride(
  kind: HostOverrideKind,
  key: string,
): string | null {
  if (!PROVIDER_SCOPED_KINDS.has(kind)) return null;
  const sep = key.indexOf(":");
  return sep === -1 ? key : key.slice(0, sep);
}

/** The part of an override's key after `<harnessId>:`, or the key itself. */
export function overrideKeyName(kind: HostOverrideKind, key: string): string {
  if (!PROVIDER_SCOPED_KINDS.has(kind)) return key;
  const sep = key.indexOf(":");
  return sep === -1 ? key : key.slice(sep + 1);
}

/** A per-row revision: authn's decimal string of a bigint. */
const revisionSchema = lazySchema(() =>
  z.string().regex(/^(0|[1-9][0-9]{0,18})$/u),
);

const hostOverrideRowSchema = lazySchema(() =>
  z.object({
    hostId: z.string().min(1),
    kind: z.enum(HOST_OVERRIDE_KINDS),
    key: z.string().min(1),
    origin: z.literal("provider_config").optional(),
    value: z.json(),
    revision: revisionSchema,
    updatedAt: z.string().min(1),
  }),
);
export type HostOverrideRow = z.infer<typeof hostOverrideRowSchema>;

/** A provider's own connectors travel with it. A separate host toggle still counts. */
export function isOwnHostSetting(
  row: Pick<HostOverrideRow, "kind" | "origin">,
): boolean {
  return row.kind !== "host_mcp_server" || row.origin !== "provider_config";
}

const hostOverridesListSchema = lazySchema(() =>
  z.object({ overrides: z.array(z.unknown()) }),
);

const hostOverrideSummaryEntrySchema = lazySchema(() =>
  z.object({
    origin: z.literal("provider_config").optional(),
    kind: z.string().min(1),
    key: z.string().min(1),
    /**
     * For `variable`, `shell` and `env_override`: the environment's OS row the
     * host inherits (`any` when the environment has none for the host's OS).
     */
    effectiveEnvOs: z.enum(ITEM_OS_VALUES).nullable(),
  }),
);

const hostOverrideSummaryHostSchema = lazySchema(() =>
  z.object({
    hostId: z.string().min(1),
    overrideRevision: revisionSchema,
    entries: z.array(z.unknown()),
  }),
);

const hostOverrideSummarySchema = lazySchema(() =>
  z.object({ hosts: z.array(hostOverrideSummaryHostSchema) }),
);

export interface HostOverrideSummaryEntryRead {
  readonly origin?: "provider_config";
  readonly kind: HostOverrideKind;
  readonly key: string;
  readonly effectiveEnvOs: (typeof ITEM_OS_VALUES)[number] | null;
}

export interface HostOverrideSummaryHostRead {
  readonly hostId: string;
  readonly overrideRevision: string;
  readonly entries: readonly HostOverrideSummaryEntryRead[];
}

/** An entry or row of a kind newer than this client is left out, never a parse failure. */
function knownRows<T>(rows: readonly unknown[], schema: z.ZodType<T>): T[] {
  return rows.flatMap((row) => {
    const parsed = schema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

/** authn's `environment_not_found` / `environment_action_forbidden` on a read. */
export function throwIfNotReadable(answer: EnvironmentAnswer): void {
  const code = errorBodyCode(answer.body);
  if (answer.status === 404 && code === "environment_not_found")
    throw new EnvironmentCloudError("not_readable", SETTINGS_REFUSED_MESSAGE);
  if (answer.status === 403 && code === "environment_action_forbidden")
    throw new EnvironmentCloudError("not_readable", NEEDS_PERMISSION_MESSAGE);
}

export interface HostOverridesFilter {
  readonly hostId: string | null;
  readonly kind: HostOverrideKind | null;
}

/** `GET …/host-overrides`: one host's rows, or the environment's. */
export async function listHostOverrides(
  cloud: EnvironmentCloud,
  environmentId: string,
  filter: HostOverridesFilter,
): Promise<readonly HostOverrideRow[]> {
  const query = new URLSearchParams();
  if (filter.hostId !== null) query.set("hostId", filter.hostId);
  if (filter.kind !== null) query.set("kind", filter.kind);
  const answer = await sendSettings(
    cloud,
    "GET",
    `${environmentPath(environmentId)}/host-overrides${query.size === 0 ? "" : `?${query.toString()}`}`,
    null,
  );
  throwIfNotReadable(answer);
  return knownRows(
    parseSettings(answer, hostOverridesListSchema).overrides,
    hostOverrideRowSchema,
  );
}

/**
 * `GET …/host-overrides/summary`: every host that differs and what it differs
 * in. authn leaves out a provider the environment switched off and a deleted
 * skill.
 */
export async function readHostOverridesSummary(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<readonly HostOverrideSummaryHostRead[]> {
  const answer = await sendSettings(
    cloud,
    "GET",
    `${environmentPath(environmentId)}/host-overrides/summary`,
    null,
  );
  throwIfNotReadable(answer);
  return parseSettings(answer, hostOverrideSummarySchema).hosts.map((host) => ({
    hostId: host.hostId,
    overrideRevision: host.overrideRevision,
    entries: knownRows(host.entries, hostOverrideSummaryEntrySchema).flatMap(
      (entry) =>
        isHostOverrideKind(entry.kind)
          ? [
              {
                ...(entry.origin === undefined ? {} : { origin: entry.origin }),
                kind: entry.kind,
                key: entry.key,
                effectiveEnvOs: entry.effectiveEnvOs,
              },
            ]
          : [],
    ),
  }));
}

export interface HostOverrideAddress {
  readonly environmentId: string;
  readonly hostId: string;
  readonly kind: HostOverrideKind;
  readonly key: string;
}

export interface HostOverridePut extends HostOverrideAddress {
  readonly value: EnvironmentConfigurationItemPutRequest["value"];
  /** The row's revision the editor read; null creates. */
  readonly revision: string | null;
}

export interface HostOverrideDelete extends HostOverrideAddress {
  readonly revision: string;
}

/**
 * `saved` with the row as written (null for a delete); `conflict` when the row
 * moved since the revision the editor read, with the row as it stands or null
 * when it is gone; `forbidden` for a reader who may not change it;
 * `host_not_bound` when the host has left the environment.
 */
export type HostOverrideWriteAnswer =
  | { readonly outcome: "saved"; readonly row: HostOverrideRow | null }
  | { readonly outcome: "conflict"; readonly current: HostOverrideRow | null }
  | { readonly outcome: "forbidden" }
  | { readonly outcome: "host_not_bound" };

const putAnswerSchema = lazySchema(() =>
  z.object({ override: hostOverrideRowSchema }),
);
const conflictSchema = lazySchema(() =>
  z.object({
    code: z.literal("revision_conflict"),
    current: hostOverrideRowSchema.nullable(),
  }),
);

function overridePath(address: HostOverrideAddress): string {
  return `${environmentPath(address.environmentId)}/host-overrides/${encodeURIComponent(address.hostId)}/${encodeURIComponent(address.kind)}`;
}

function writeRefusal(
  answer: EnvironmentAnswer,
): HostOverrideWriteAnswer | null {
  if (answer.status === 403) return { outcome: "forbidden" };
  if (isHostNotBound(answer.status, answer.body))
    return { outcome: "host_not_bound" };
  if (answer.status === 409) {
    const conflict = conflictSchema.safeParse(answer.body);
    if (conflict.success)
      return { outcome: "conflict", current: conflict.data.current };
  }
  if (!isSuccess(answer)) throw settingsRefusal(answer);
  return null;
}

/** `PUT …/host-overrides/:hostId/:kind`, against the row revision the editor read. */
export async function putHostOverride(
  cloud: EnvironmentCloud,
  write: HostOverridePut,
): Promise<HostOverrideWriteAnswer> {
  const answer = await sendSettings(cloud, "PUT", overridePath(write), {
    key: write.key,
    value: write.value,
    revision: write.revision,
  });
  const refused = writeRefusal(answer);
  if (refused !== null) return refused;
  return {
    outcome: "saved",
    row: parseSettings(answer, putAnswerSchema).override,
  };
}

/** `DELETE …/host-overrides/:hostId/:kind`: the host uses its environment's value again. */
export async function deleteHostOverride(
  cloud: EnvironmentCloud,
  write: HostOverrideDelete,
): Promise<HostOverrideWriteAnswer> {
  const answer = await sendSettings(cloud, "DELETE", overridePath(write), {
    key: write.key,
    revision: write.revision,
  });
  return writeRefusal(answer) ?? { outcome: "saved", row: null };
}

export interface McpServerName {
  readonly id: string;
  readonly name: string;
  readonly oauthDisconnected: boolean;
}

/** The environment's connectors by id, for naming a host's connector switch. */
export async function listMcpServerNames(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<readonly McpServerName[]> {
  const answer = await readSettings(
    cloud,
    `${environmentPath(environmentId)}/mcp-servers?include=delivery`,
    [GITHUB_CONNECT_CAPABILITY],
    null,
  );
  throwIfNotReadable(answer);
  return parseSettings(answer, authnMcpServersResponseSchema)
    .servers.filter((server) => !server.omittedFromComputers)
    .map((server) => ({
      id: server.id,
      name: server.name,
      oauthDisconnected:
        server.authType === "OAUTH" &&
        !isMcpServerOAuthConnected(server) &&
        !hasMcpServerOwnCredential(server),
    }));
}
