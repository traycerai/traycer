// `environment.host.list` answered by authn directly: no host has to be asked.
import { z } from "zod";
import type {
  EnvironmentHostItemApply,
  EnvironmentHostListResponseV12,
} from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentHistoryRequest,
  EnvironmentHistoryResponse,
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
import { readConfigurationHistory } from "./configuration-settings";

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
  remoteAccess: z.object({ enabled: z.boolean() }).nullable().optional(),
});
const authnHostsSchema = z.object({ hosts: z.array(authnHostRowSchema) });
type AuthnHostRow = z.infer<typeof authnHostRowSchema>;

/**
 * Whether this app may name the host: a computer with Remote access off is
 * named only in the app running on it (`ownHostId`, this app's own computer,
 * null where the app runs on none). Every read of an environment's hosts here
 * applies it, so no surface names or counts such a computer on another device.
 */
function namedHere(row: AuthnHostRow, ownHostId: string | null): boolean {
  return row.remoteAccess?.enabled !== false || row.hostId === ownHostId;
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

/** The environment's hosts this app may name (`namedHere`). */
export async function listConfigurationHosts(
  cloud: EnvironmentCloud,
  environmentId: string,
  ownHostId: string | null,
): Promise<EnvironmentHostListResponseV12> {
  const hosts = await readHostRows(cloud, environmentId);
  return {
    hosts: hosts
      .filter((row) => !row.purgePending && namedHere(row, ownHostId))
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
 * The environment's history with `hostStates` cut to the hosts this app may
 * name (`namedHere`). authn's history does not say a host's Remote access, so
 * its host list is read beside it; a failure of either fails the read.
 */
export async function readShownConfigurationHistory(
  cloud: EnvironmentCloud,
  request: EnvironmentHistoryRequest,
  ownHostId: string | null,
): Promise<EnvironmentHistoryResponse> {
  const [history, hosts] = await Promise.all([
    readConfigurationHistory(cloud, request),
    readHostRows(cloud, request.environmentId),
  ]);
  const hidden = new Set(
    hosts.filter((row) => !namedHere(row, ownHostId)).map((row) => row.hostId),
  );
  return {
    ...history,
    hostStates: history.hostStates.filter((host) => !hidden.has(host.hostId)),
  };
}
