// `environment.host.list` and `environment.history` answered by authn
// directly: no host has to be asked.
import { z } from "zod";
import type {
  EnvironmentHostItemApply,
  EnvironmentHostListResponseV13,
  EnvironmentHostRecordV13,
} from "@traycer/protocol/host/environment/contracts";
import {
  environmentHistoryResponseSchema,
  type EnvironmentHistoryRequest,
  type EnvironmentHistoryResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import {
  EnvironmentCloudError,
  NEEDS_PERMISSION_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
  environmentPath,
  errorBodyCode,
  parseSettings,
  sendSettings,
  type EnvironmentCloud,
  type EnvironmentAnswer,
} from "./environment-cloud";

// The binding fields come only with `include=binding`, and the version, update
// policy, sandbox state and override count only with `include=inventory`; an
// older authn sends none and each is left out.
const authnHostRowSchema = z.object({
  hostId: z.string().min(1),
  hostName: z.string().nullable(),
  hostKind: z.enum(["personal", "sandbox"]),
  reportedAt: z.number().int().nonnegative().nullable(),
  online: z.boolean(),
  purgePending: z.boolean(),
  items: z.array(
    z.object({
      kind: z.string(),
      key: z.string(),
      status: z.enum(["applied", "pending", "failed", "unsupported"]),
      code: z.string().min(1).max(64),
    }),
  ),
  hasLocalRow: z.boolean().nullable().optional(),
  enrolledByUserId: z.string().min(1).nullable().optional(),
  boundAt: z.number().int().nullable().optional(),
  hostPlatform: z.string().nullable().optional(),
  appVersion: z.string().nullable().optional(),
  desiredVersion: z.string().nullable().optional(),
  updatePolicy: z.enum(["manual", "auto"]).optional(),
  updatesExternallyManaged: z.boolean().optional(),
  sandboxState: z.string().nullable().optional(),
  overrideCount: z.number().int().nonnegative().optional(),
  latestAvailableVersion: z.string().nullable().optional(),
});
const authnHostsSchema = z.object({ hosts: z.array(authnHostRowSchema) });
const summaryRowSchema = authnHostRowSchema.omit({
  items: true,
  purgePending: true,
});
type SummaryRow = z.infer<typeof summaryRowSchema>;
// The compact view omits defaults and sends the release version once.
// Both the fleet controls and the host list use these inventory fields.
export const compactHostSummariesSchema = z
  .object({
    latestAvailableVersion: z.string().nullable(),
    summaries: z.array(summaryRowSchema),
  })
  .transform((result) => ({
    hosts: result.summaries.map((row) => ({
      ...row,
      purgePending: false,
      appVersion: row.appVersion ?? null,
      desiredVersion: row.desiredVersion ?? null,
      updatePolicy: row.updatePolicy ?? ("manual" as const),
      updatesExternallyManaged: row.updatesExternallyManaged ?? false,
      sandboxState: row.sandboxState ?? null,
      overrideCount: row.overrideCount ?? 0,
      latestAvailableVersion: result.latestAvailableVersion,
    })),
  }));

const summariesSchema = z.union([
  compactHostSummariesSchema,
  // Older authn ignores view=summary. Skip parsing its per-item reports.
  z.object({ hosts: z.array(authnHostRowSchema.omit({ items: true })) }),
]);

export type EnvironmentHostSummary = Omit<EnvironmentHostRecordV13, "applied">;
export interface EnvironmentHostSummaries {
  readonly hosts: EnvironmentHostSummary[];
}

function reportedItemState(
  status: "applied" | "pending" | "failed" | "unsupported",
): EnvironmentHostItemApply["state"] {
  if (status === "applied") return "applied";
  return status === "pending" ? "received" : "not_applied";
}

/**
 * Whether a list carries the sandboxes that have been idle for 14 days. The
 * Settings pages leave them out. A move can still pick one, and its chats are
 * named by it.
 */
export type IdleSandboxes = "listed" | "left-out";

/**
 * authn's 404 `environment_not_found` and 403 `environment_action_forbidden` are
 * `not_readable`, so the last list is not kept through them; the same statuses
 * without the code are a malformed request and a plain `forbidden`.
 */
async function requestHostRows(
  cloud: EnvironmentCloud,
  environmentId: string,
  suffix: string,
): Promise<EnvironmentAnswer> {
  const answer = await sendSettings(
    cloud,
    "GET",
    `${environmentPath(environmentId)}/hosts?include=localRow,binding,inventory${suffix}`,
    null,
  );
  const code = errorBodyCode(answer.body);
  if (answer.status === 404 && code === "environment_not_found") {
    throw new EnvironmentCloudError("not_readable", SETTINGS_REFUSED_MESSAGE);
  }
  if (answer.status === 403 && code === "environment_action_forbidden") {
    throw new EnvironmentCloudError("not_readable", NEEDS_PERMISSION_MESSAGE);
  }
  return answer;
}

function summaryOf(row: SummaryRow): EnvironmentHostSummary {
  return {
    hostId: row.hostId,
    hostLabel: row.hostName,
    hostPlatform: row.hostPlatform ?? null,
    enrolledByUserId: row.enrolledByUserId ?? null,
    kind: row.hostKind,
    boundAt: row.boundAt ?? null,
    reachable: row.online,
    lastReportedAt: row.reportedAt,
    hasLocalRow: row.hasLocalRow ?? null,
    ...inventoryOf(row),
  };
}

export async function readConfigurationHostSummaries(
  cloud: EnvironmentCloud,
  environmentId: string,
  idleSandboxes: IdleSandboxes,
): Promise<EnvironmentHostSummaries> {
  const omit = idleSandboxes === "left-out" ? "&omit=idleSandboxes" : "";
  const result = parseSettings(
    await requestHostRows(cloud, environmentId, `&view=summary${omit}`),
    summariesSchema,
  );
  return {
    hosts: result.hosts.filter((row) => !row.purgePending).map(summaryOf),
  };
}

/** Why a computer lacks a secret it should have. */
const computerSecretMissingCodeSchema = z.enum([
  "unreadable",
  "too_large",
  "not_text",
]);
export type ComputerSecretMissingCode = z.infer<
  typeof computerSecretMissingCodeSchema
>;

const hostVariablesSchema = z.object({
  hostId: z.string().min(1),
  kind: authnHostRowSchema.shape.hostKind,
  hasLocalRow: z.boolean().nullable(),
  variableNames: z.array(z.string()),
  /**
   * The secrets this computer says it lacks. Null from a host that takes no
   * secrets, or an authn that doesn't say.
   */
  computerSecrets: z
    .object({
      /** The set of secrets it holds; null while it holds none. */
      set: z.string().nullable(),
      missing: z.array(
        z.object({
          secretId: z.string().min(1),
          /** Null for a reason this build doesn't know. */
          code: computerSecretMissingCodeSchema.nullable().catch(null),
        }),
      ),
    })
    .nullable()
    .catch(null),
});
export type HostVariables = z.infer<typeof hostVariablesSchema>;
const variablesResponseSchema = z.union([
  z.object({ host: hostVariablesSchema.nullable() }),
  authnHostsSchema,
]);

export async function readHostVariables(
  cloud: EnvironmentCloud,
  environmentId: string,
  hostId: string,
): Promise<HostVariables | null> {
  const result = parseSettings(
    await requestHostRows(
      cloud,
      environmentId,
      `&view=variables&hostId=${encodeURIComponent(hostId)}`,
    ),
    variablesResponseSchema,
  );
  if ("host" in result)
    return result.host?.hostId === hostId ? result.host : null;
  const row = result.hosts.find(
    (host) => host.hostId === hostId && !host.purgePending,
  );
  if (row === undefined) return null;
  return {
    hostId,
    kind: row.hostKind,
    hasLocalRow: row.hasLocalRow ?? null,
    variableNames:
      row.reportedAt === null
        ? []
        : row.items
            .filter(
              (item) => item.kind === "variable" && item.status === "applied",
            )
            .map((item) => item.key),
    computerSecrets: null,
  };
}

/** `environment.host.list`: every host of the environment but one being purged. */
export async function readConfigurationHostList(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<EnvironmentHostListResponseV13> {
  const { hosts } = parseSettings(
    await requestHostRows(cloud, environmentId, ""),
    authnHostsSchema,
  );
  return {
    hosts: hosts
      .filter((row) => !row.purgePending)
      .map((row) => {
        const reportedAt = row.reportedAt;
        return {
          ...summaryOf(row),
          applied:
            reportedAt === null
              ? []
              : row.items.map((item) => {
                  const state = reportedItemState(item.status);
                  return {
                    itemKey: `${item.kind}:${item.key}`,
                    state,
                    reason:
                      state === "not_applied" && item.code !== "ok"
                        ? item.code
                        : null,
                    at: reportedAt,
                  };
                }),
        };
      }),
  };
}

/** The `include=inventory` fields authn sent, each left out when it sent none. */
function inventoryOf(
  row: SummaryRow,
): Pick<
  EnvironmentHostRecordV13,
  | "appVersion"
  | "desiredVersion"
  | "updatePolicy"
  | "updatesExternallyManaged"
  | "sandboxState"
  | "overrideCount"
  | "latestAvailableVersion"
> {
  return {
    ...(row.appVersion === undefined ? {} : { appVersion: row.appVersion }),
    ...(row.desiredVersion === undefined
      ? {}
      : { desiredVersion: row.desiredVersion }),
    ...(row.updatePolicy === undefined
      ? {}
      : { updatePolicy: row.updatePolicy }),
    ...(row.updatesExternallyManaged === undefined
      ? {}
      : { updatesExternallyManaged: row.updatesExternallyManaged }),
    ...(row.sandboxState === undefined
      ? {}
      : { sandboxState: row.sandboxState }),
    ...(row.overrideCount === undefined
      ? {}
      : { overrideCount: row.overrideCount }),
    ...(row.latestAvailableVersion === undefined
      ? {}
      : { latestAvailableVersion: row.latestAvailableVersion }),
  };
}

/** `environment.history`, newest first. */
export async function readConfigurationHistory(
  cloud: EnvironmentCloud,
  request: EnvironmentHistoryRequest,
): Promise<EnvironmentHistoryResponse> {
  const query = new URLSearchParams();
  if (request.subject !== null) {
    query.set("subject", `${request.subject.kind}:${request.subject.key}`);
  }
  const history = parseSettings(
    await sendSettings(
      cloud,
      "GET",
      `${environmentPath(request.environmentId)}/history${query.size === 0 ? "" : `?${query.toString()}`}`,
      null,
    ),
    environmentHistoryResponseSchema,
  );
  // The contract is newest first; authn lists oldest first. `toSorted` is stable.
  return {
    ...history,
    entries: history.entries.toSorted((a, b) => b.at - a.at),
  };
}
