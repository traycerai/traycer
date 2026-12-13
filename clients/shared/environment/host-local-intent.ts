// The owner's intent to switch a sandbox to Local, recorded by authn on the
// person's session before the sandbox is asked to switch. The sandbox commits
// the switch only against an open intent. A repeat with the same operation id
// answers the same operation.
import { z } from "zod";
import {
  errorBodyCode,
  parseSettings,
  sendSettings,
  type EnvironmentCloud,
} from "./environment-cloud";

export interface HostLocalIntent {
  readonly localOperationId: string;
  /** The sharing arrangement the switch ends, as the sandbox reported it. */
  readonly sharingGeneration: number;
}

export const HOST_LOCAL_REFUSALS = [
  "not_owner",
  "team_owned",
  "not_personal_environment",
  "already_local",
  "sharing_generation_stale",
  "host_not_capable",
  "operation_open",
  "operation_not_found",
  "operation_stale",
  "cleanup_unconfirmed",
] as const;
export type HostLocalRefusal = (typeof HOST_LOCAL_REFUSALS)[number];

const intentAnswerSchema = z.object({
  localOperationId: z.uuid(),
  state: z.enum(["fencing", "done", "abandoned"]),
  sharingGeneration: z.number().int().nonnegative(),
});
export type HostLocalIntentState = z.infer<typeof intentAnswerSchema>["state"];

/** `sharingGeneration` is the host row's current one. */
export type HostLocalIntentAnswer =
  | {
      readonly kind: "recorded";
      readonly localOperationId: string;
      readonly state: HostLocalIntentState;
      readonly sharingGeneration: number;
    }
  | { readonly kind: "refused"; readonly code: HostLocalRefusal };

function hostLocalRefusal(code: string | null): HostLocalRefusal | null {
  return HOST_LOCAL_REFUSALS.find((refusal) => refusal === code) ?? null;
}

/**
 * Records the intent. A refusal authn names is answered; any other failure
 * throws the settings call's error.
 */
export async function recordHostLocalIntent(
  cloud: EnvironmentCloud,
  hostId: string,
  intent: HostLocalIntent,
): Promise<HostLocalIntentAnswer> {
  const answer = await sendSettings(
    cloud,
    "POST",
    `api/v3/hosts/${encodeURIComponent(hostId)}/local`,
    {
      localOperationId: intent.localOperationId,
      sharingGeneration: intent.sharingGeneration,
    },
  );
  if (answer.status === 400 || answer.status === 409) {
    const code = hostLocalRefusal(errorBodyCode(answer.body));
    if (code !== null) return { kind: "refused", code };
  }
  return { kind: "recorded", ...parseSettings(answer, intentAnswerSchema) };
}
