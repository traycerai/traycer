// `environment.host.list` answered by authn directly: no host has to be asked.
import { z } from "zod";
import type {
  EnvironmentHostItemApply,
  EnvironmentHostListResponseV12,
  EnvironmentHostRecordV12,
} from "@traycer/protocol/host/environment/contracts";
import {
  environmentHostRemoteAccessSchema,
  type EnvironmentHistoryResponse,
  type EnvironmentHostRemoteAccess,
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
} from "./environment-cloud";

// The binding fields come only with `include=binding`; an older authn sends none
// and each reads null.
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
  // Null for a sandbox, which has no switch; an older authn sends none.
  remoteAccess: environmentHostRemoteAccessSchema.nullable().optional(),
});
const authnHostsSchema = z.object({ hosts: z.array(authnHostRowSchema) });
type AuthnHostRow = z.infer<typeof authnHostRowSchema>;

/**
 * Whether this app may name the host: a computer whose Remote access is off
 * is named only in the app running on it (`ownHostId`, this app's own
 * computer, null where the app runs on none). A sandbox, and a host whose
 * answer does not say (`null`), is named.
 */
export function namedHere(
  hostId: string,
  remoteAccess: EnvironmentHostRemoteAccess | null,
  ownHostId: string | null,
): boolean {
  return remoteAccess?.enabled !== false || hostId === ownHostId;
}

/** A row of the environment's host list, with its Remote access as authn answered it. */
export type ConfigurationHostRecord = EnvironmentHostRecordV12 & {
  readonly remoteAccess: EnvironmentHostRemoteAccess | null;
};

export interface ConfigurationHostList {
  readonly hosts: readonly ConfigurationHostRecord[];
}

function reportedItemState(
  status: "applied" | "pending" | "failed" | "unsupported",
  hostKind: "personal" | "sandbox",
  online: boolean,
): EnvironmentHostItemApply["state"] {
  if (status === "applied") return "applied";
  if (status !== "pending") return "not_applied";
  return !online && hostKind === "sandbox" ? "waiting_resume" : "received";
}

/**
 * authn's 404 `environment_not_found` and 403 `environment_action_forbidden` are
 * `not_readable`, so the last list is not kept through them; the same statuses
 * without the code are a malformed request and a plain `forbidden`.
 */
async function readHostRows(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<readonly AuthnHostRow[]> {
  const answer = await sendSettings(
    cloud,
    "GET",
    `${environmentPath(environmentId)}/hosts?include=localRow,binding`,
    null,
  );
  const code = errorBodyCode(answer.body);
  if (answer.status === 404 && code === "environment_not_found") {
    throw new EnvironmentCloudError("not_readable", SETTINGS_REFUSED_MESSAGE);
  }
  if (answer.status === 403 && code === "environment_action_forbidden") {
    throw new EnvironmentCloudError("not_readable", NEEDS_PERMISSION_MESSAGE);
  }
  return parseSettings(answer, authnHostsSchema).hosts;
}

/**
 * Every host of the environment, each with its Remote access. A reader
 * applies {@link shownConfigurationHosts} with this app's computer as it is
 * when it reads, so no answer is shaped by the id at the time it was sent.
 */
export async function listConfigurationHosts(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<ConfigurationHostList> {
  const hosts = await readHostRows(cloud, environmentId);
  return {
    hosts: hosts
      .filter((row) => !row.purgePending)
      .map((row) => {
        const reportedAt = row.reportedAt;
        return {
          hostId: row.hostId,
          hostLabel: row.hostName,
          hostPlatform: row.hostPlatform ?? null,
          enrolledByUserId: row.enrolledByUserId ?? null,
          kind: row.hostKind,
          boundAt: row.boundAt ?? null,
          reachable: row.online,
          lastReportedAt: reportedAt,
          hasLocalRow: row.hasLocalRow ?? null,
          remoteAccess: row.remoteAccess ?? null,
          applied:
            reportedAt === null
              ? []
              : row.items.map((item) => {
                  const state = reportedItemState(
                    item.status,
                    row.hostKind,
                    row.online,
                  );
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

/**
 * `list` as this app may show it: `hosts` the rows it may name
 * (`namedHere`), `hiddenHostIds` the rest, which no reader may add back from
 * another source.
 */
export interface ShownConfigurationHostList
  extends EnvironmentHostListResponseV12 {
  readonly hiddenHostIds: readonly string[];
}

export function shownConfigurationHosts(
  list: ConfigurationHostList,
  ownHostId: string | null,
): ShownConfigurationHostList {
  const hosts: ConfigurationHostRecord[] = [];
  const hiddenHostIds: string[] = [];
  for (const row of list.hosts) {
    if (namedHere(row.hostId, row.remoteAccess, ownHostId)) hosts.push(row);
    else hiddenHostIds.push(row.hostId);
  }
  return { hosts, hiddenHostIds };
}

/**
 * `history` with `hostStates` cut to the hosts this app may name
 * (`namedHere`), each judged by the history's own answer.
 */
export function shownConfigurationHistory(
  history: EnvironmentHistoryResponse,
  ownHostId: string | null,
): EnvironmentHistoryResponse {
  return {
    ...history,
    hostStates: history.hostStates.filter((host) =>
      namedHere(host.hostId, host.remoteAccess ?? null, ownHostId),
    ),
  };
}
