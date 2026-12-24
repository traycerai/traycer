import { z } from "zod";
import {
  enrichConfigurationList,
  type ConfigurationListFacts,
} from "@traycer/protocol/host/environment/configuration-list";
import type {
  EnvironmentDescriptor,
  EnvironmentDescriptorV11,
} from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentDirectoryResult } from "../host-client/environment-directory";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  EnvironmentCloudError,
  errorBodyCode,
  environmentPath,
  NEEDS_CONNECTION_MESSAGE,
  parseSettings,
  sendSettings,
  SIGN_IN_AGAIN_MESSAGE,
  type EnvironmentCloud,
} from "./environment-cloud";
import { authnOwnSeatSchema } from "./authn-environment-schemas";

// Older authn ignores the view and answers with the full list.
const hostCountSchema = z.union([
  z.object({ count: z.number().int().nonnegative() }),
  z.object({ hosts: z.array(z.object({ purgePending: z.boolean() })) }),
]);

export interface EnvironmentListTeam {
  readonly id: string;
  readonly slug: string;
}

export function environmentDirectoryRows(
  result: EnvironmentDirectoryResult,
): readonly EnvironmentDescriptor[] {
  switch (result.kind) {
    case "ok":
      return result.list.environments;
    case "unauthorized":
      throw new EnvironmentCloudError(
        "unauthorized",
        SIGN_IN_AGAIN_MESSAGE.settings,
      );
    case "unavailable":
      throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
    case "no_response":
      throw new EnvironmentCloudError(
        "no_response",
        NEEDS_CONNECTION_MESSAGE.settings,
      );
  }
}

export type SettingsEnvironment = EnvironmentDescriptorV11 & {
  /** Present only on servers with the aggregate read. */
  readonly memberCount?: number | null;
};

const settingsSummarySchema = z.object({
  version: z.literal(1),
  summaries: z.array(
    z.object({
      environmentId: z.string().min(1),
      hostCount: z.number().int().nonnegative(),
      effectiveRole: z.enum(["owner", "admin", "editor", "viewer"]),
      memberCount: z.number().int().nonnegative().nullable(),
    }),
  ),
});

/** Join only directory entries. An authoritative omission revokes a team. */
export async function readSettingsEnvironmentList(
  cloud: EnvironmentCloud,
  directory: readonly EnvironmentDescriptor[],
  teams: readonly EnvironmentListTeam[],
  rowFailed: ConfigurationListFacts["rowFailed"],
): Promise<SettingsEnvironment[]> {
  if (directory.length === 0) return [];
  const answer = await sendSettings(
    cloud,
    "GET",
    "api/v3/environments/me/settings-summary",
    null,
  );
  const code = errorBodyCode(answer.body);
  if (
    answer.status === 404 &&
    (code === null || code === "FST_ERR_NOT_FOUND")
  ) {
    return readEnvironmentList(cloud, directory, teams, rowFailed);
  }
  const { summaries } = parseSettings(answer, settingsSummarySchema);
  const byId = new Map(summaries.map((row) => [row.environmentId, row]));
  if (byId.size !== summaries.length)
    throw new EnvironmentCloudError("invalid", CLOUD_UNAVAILABLE_MESSAGE);
  const handles = new Map(teams.map((team) => [team.id, team.slug]));
  const result: SettingsEnvironment[] = [];
  for (const entry of directory) {
    const row = byId.get(entry.environmentId);
    if (row === undefined) continue;
    const personal = entry.ownerKind === "user";
    if (personal !== (row.effectiveRole === "owner"))
      throw new EnvironmentCloudError("invalid", CLOUD_UNAVAILABLE_MESSAGE);
    const providerHandle = personal
      ? null
      : (handles.get(entry.ownerId) ?? null);
    result.push({
      ...entry,
      kind: personal ? "personal" : "team",
      effectiveRole:
        !personal && providerHandle === null ? "viewer" : row.effectiveRole,
      hostCount: row.hostCount,
      memberCount: row.memberCount,
      providerHandle,
    });
  }
  return result;
}

export function readEnvironmentList(
  cloud: EnvironmentCloud,
  directory: readonly EnvironmentDescriptor[],
  teams: readonly EnvironmentListTeam[],
  rowFailed: ConfigurationListFacts["rowFailed"],
): Promise<EnvironmentDescriptorV11[]> {
  return enrichConfigurationList(directory, {
    hosts: async (environmentId) => {
      const answer = parseSettings(
        await sendSettings(
          cloud,
          "GET",
          `${environmentPath(environmentId)}/hosts?view=count`,
          null,
        ),
        hostCountSchema,
      );
      return "count" in answer ? answer.count : answer.hosts;
    },
    team: async (environment) => {
      // Organization routes name a team by its slug from the person's own account,
      // never the environment's id or label.
      const team = teams.find((row) => row.id === environment.ownerId);
      if (team === undefined) {
        throw new EnvironmentCloudError("invalid", "This team is unavailable.");
      }
      const page = parseSettings(
        await sendSettings(
          cloud,
          "GET",
          `${environmentPath(environment.environmentId)}/members`,
          null,
        ),
        authnOwnSeatSchema,
      );
      return {
        providerHandle: team.slug,
        effectiveRole: page.viewer.effectiveRole,
      };
    },
    rowFailed,
  });
}
