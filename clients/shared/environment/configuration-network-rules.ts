import { z } from "zod";
import {
  environmentPath,
  errorBodyCode,
  parseSettings,
  readSettings,
  sendSettings,
  type EnvironmentCloud,
} from "./environment-cloud";

const networkRulesSchema = z.object({
  /** A connection to a host not on `allow` is made (`warn`) or refused (`enforce`). */
  mode: z.enum(["warn", "enforce"]),
  allow: z.array(z.string()),
});
export type NetworkRules = z.infer<typeof networkRulesSchema>;

const networkRulesReadSchema = z.object({
  policy: networkRulesSchema,
  /** Moves with every change, and with nothing else. */
  policyRevision: z.number().int().nonnegative(),
});
export type NetworkRulesRead = z.infer<typeof networkRulesReadSchema>;

const invalidRulesSchema = z.object({ entries: z.array(z.string()) });

export type NetworkRulesWriteAnswer =
  | { readonly outcome: "saved"; readonly read: NetworkRulesRead }
  /**
   * Nothing was saved. `entries` are the lines that are not a host or an
   * address range, as they were sent; none when the list itself is too long,
   * or a line is.
   */
  | { readonly outcome: "invalid"; readonly entries: readonly string[] };

function networkRulesPath(environmentId: string): string {
  return `${environmentPath(environmentId)}/egress-policy?policyTarget=1`;
}

/** Where an environment's sandboxes may connect. */
export async function readNetworkRules(
  cloud: EnvironmentCloud,
  environmentId: string,
  signal: AbortSignal | null,
): Promise<NetworkRulesRead> {
  return parseSettings(
    await readSettings(cloud, networkRulesPath(environmentId), [], signal),
    networkRulesReadSchema,
  );
}

/** Replaces the rules whatever they are: the service compares no revision. */
export async function writeNetworkRules(
  cloud: EnvironmentCloud,
  environmentId: string,
  rules: NetworkRules,
): Promise<NetworkRulesWriteAnswer> {
  const answer = await sendSettings(
    cloud,
    "PUT",
    networkRulesPath(environmentId),
    rules,
  );
  if (
    answer.status === 400 &&
    errorBodyCode(answer.body) === "egress_policy_invalid"
  ) {
    return {
      outcome: "invalid",
      entries: invalidRulesSchema.safeParse(answer.body).data?.entries ?? [],
    };
  }
  return {
    outcome: "saved",
    read: parseSettings(answer, networkRulesReadSchema),
  };
}
