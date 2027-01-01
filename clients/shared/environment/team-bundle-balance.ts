// The pot every wake of the team's sandboxes draws: its bundles, and what is
// left of the offers it claimed that pay a sandbox's running time. Any accepted
// member may read it. Nothing here logs.
import { z } from "zod";
import {
  parseSettings,
  sendSettings,
  type EnvironmentCloud,
} from "./environment-cloud";

const organizationBundleSchema = z.object({
  bundleSummary: z.object({ bundleRemaining: z.number() }).optional(),
  sandboxOfferRemaining: z.number().nonnegative().optional().catch(undefined),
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
  return sandboxPotOf(parseSettings(answer, organizationBundleSchema));
}

function sandboxPotOf({
  bundleSummary,
  sandboxOfferRemaining,
}: z.infer<typeof organizationBundleSchema>): number | null {
  return bundleSummary === undefined
    ? null
    : bundleSummary.bundleRemaining + (sandboxOfferRemaining ?? 0);
}

/** A slug can be reassigned. Only advertise the selected team's own funds and role. */
export async function readTeamCredits(
  cloud: EnvironmentCloud,
  team: { readonly id: string; readonly slug: string },
) {
  const answer = await readOrganization(cloud, team.slug);
  const parsed = parseSettings(answer, teamCreditsSchema);
  const remaining = sandboxPotOf(parsed);
  if (parsed.organization.id !== team.id || remaining === null) return null;
  return { remaining, isOrgAdmin: parsed.isOrgAdmin };
}
