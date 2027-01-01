// The pot every wake of the team's sandboxes draws; any accepted member may read
// it. Nothing here logs.
import { z } from "zod";
import {
  parseSettings,
  sendSettings,
  type EnvironmentCloud,
} from "./environment-cloud";

const organizationBundleSchema = z.object({
  bundleSummary: z.object({ bundleRemaining: z.number() }).optional(),
});

const teamCreditsSchema = organizationBundleSchema.extend({
  organization: z.object({ id: z.string() }),
  isOrgAdmin: z.boolean(),
});

function readOrganization(cloud: EnvironmentCloud, providerHandle: string) {
  return sendSettings(
    cloud,
    "GET",
    `api/organization/${encodeURIComponent(providerHandle)}`,
    null,
  );
}

/** Null when the organization has no bundle summary (no subscription). */
export async function readTeamBundleRemaining(
  cloud: EnvironmentCloud,
  providerHandle: string,
): Promise<number | null> {
  const answer = await readOrganization(cloud, providerHandle);
  const parsed = parseSettings(answer, organizationBundleSchema);
  return parsed.bundleSummary?.bundleRemaining ?? null;
}

/** A slug can be reassigned. Only advertise the selected team's own funds and role. */
export async function readTeamCredits(
  cloud: EnvironmentCloud,
  team: { readonly id: string; readonly slug: string },
) {
  const answer = await readOrganization(cloud, team.slug);
  const { organization, bundleSummary, isOrgAdmin } = parseSettings(
    answer,
    teamCreditsSchema,
  );
  if (organization.id !== team.id || bundleSummary === undefined) return null;
  return { remaining: bundleSummary.bundleRemaining, isOrgAdmin };
}
