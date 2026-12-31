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

/** Null when the organization has no bundle summary (no subscription). */
export async function readTeamBundleRemaining(
  cloud: EnvironmentCloud,
  providerHandle: string,
): Promise<number | null> {
  const answer = await sendSettings(
    cloud,
    "GET",
    `api/organization/${encodeURIComponent(providerHandle)}`,
    null,
  );
  const parsed = parseSettings(answer, organizationBundleSchema);
  if (parsed.bundleSummary === undefined) return null;
  return (
    parsed.bundleSummary.bundleRemaining + (parsed.sandboxOfferRemaining ?? 0)
  );
}
