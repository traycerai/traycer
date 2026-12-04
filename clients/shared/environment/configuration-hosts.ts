// `environment.host.list` and `environment.history` answered by authn
// directly: no host has to be asked. A computer with Remote access off is
// listed only in the app running on it, so each answer keeps every host and
// its host list and host states are read only through `shown`, with this app's
// computer as it is then. The reading covers those lists only: a history
// entry's actor label, which names whoever made a change (a computer
// included), is passed on as authn sent it.
import { z } from "zod";
import type {
  EnvironmentHostItemApply,
  EnvironmentHostListResponseV12,
  EnvironmentHostRecordV12,
} from "@traycer/protocol/host/environment/contracts";
import {
  environmentHistoryResponseSchema,
  environmentHostRemoteAccessSchema,
  type EnvironmentHistoryEntry,
  type EnvironmentHistoryRequest,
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
function namedHere(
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

/**
 * What says whether a host runs the configuration, and never its name: all a
 * hidden row carries.
 */
export type ConfigurationHostRunFacts = Pick<
  EnvironmentHostRecordV12,
  "hostId" | "kind" | "hasLocalRow" | "lastReportedAt"
>;

/**
 * The environment's host list as this app may show it: `hosts` the rows it
 * may name (`namedHere`), `hidden` the rest, which no reader may name or add
 * back from another source.
 */
export interface ShownConfigurationHostList extends EnvironmentHostListResponseV12 {
  readonly hidden: readonly ConfigurationHostRunFacts[];
}

/**
 * authn's whole answer for an environment's hosts. Its rows are reachable
 * only through `shown`, or `sandboxes`, which need no reading: a sandbox has
 * no Remote access switch and every app names it.
 */
export class ConfigurationHostAnswer {
  readonly #rows: readonly ConfigurationHostRecord[];

  constructor(rows: readonly ConfigurationHostRecord[]) {
    this.#rows = rows;
  }

  /** The list with `ownHostId` as this app's own computer, null where it runs on none. */
  shown(ownHostId: string | null): ShownConfigurationHostList {
    const hosts: EnvironmentHostRecordV12[] = [];
    const hidden: ConfigurationHostRunFacts[] = [];
    for (const row of this.#rows) {
      if (namedHere(row.hostId, row.remoteAccess, ownHostId)) hosts.push(row);
      else
        hidden.push({
          hostId: row.hostId,
          kind: row.kind,
          hasLocalRow: row.hasLocalRow,
          lastReportedAt: row.lastReportedAt,
        });
    }
    return { hosts, hidden };
  }

  /** The environment's sandboxes. */
  sandboxes(): EnvironmentHostRecordV12[] {
    return this.#rows.filter((row) => row.kind === "sandbox");
  }
}

/** authn's whole history answer; its `hostStates` are reachable only through `shown`. */
export class ConfigurationHistoryAnswer {
  readonly #history: EnvironmentHistoryResponse;

  constructor(history: EnvironmentHistoryResponse) {
    this.#history = history;
  }

  /**
   * The history's events, newest first, for a reader that needs no host's
   * state. Each actor label is as authn sent it, a computer's name included.
   */
  entries(): readonly EnvironmentHistoryEntry[] {
    return this.#history.entries;
  }

  /** The history with `hostStates` cut to the hosts this app may name, judged by the answer's own `remoteAccess`. */
  shown(ownHostId: string | null): EnvironmentHistoryResponse {
    return {
      ...this.#history,
      hostStates: this.#history.hostStates.filter((host) =>
        namedHere(host.hostId, host.remoteAccess ?? null, ownHostId),
      ),
    };
  }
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

/** `environment.host.list`: every host of the environment but one being purged. */
export async function readConfigurationHostAnswer(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<ConfigurationHostAnswer> {
  const hosts = await readHostRows(cloud, environmentId);
  return new ConfigurationHostAnswer(
    hosts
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
  );
}

/** `environment.history`, newest first. */
export async function readConfigurationHistoryAnswer(
  cloud: EnvironmentCloud,
  request: EnvironmentHistoryRequest,
): Promise<ConfigurationHistoryAnswer> {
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
  return new ConfigurationHistoryAnswer({
    ...history,
    entries: history.entries.toSorted((a, b) => b.at - a.at),
  });
}
