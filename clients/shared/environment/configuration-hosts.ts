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
type AuthnHostRow = z.infer<typeof authnHostRowSchema>;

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
    `${environmentPath(environmentId)}/hosts?include=localRow,binding,inventory`,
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

/** `environment.host.list`: every host of the environment but one being purged. */
export async function readConfigurationHostList(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<EnvironmentHostListResponseV13> {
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
          ...inventoryOf(row),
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

/** The `include=inventory` fields authn sent, each left out when it sent none. */
function inventoryOf(
  row: AuthnHostRow,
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
