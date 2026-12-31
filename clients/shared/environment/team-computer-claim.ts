import { z } from "zod";
import { sendSettings, type EnvironmentCloud } from "./environment-cloud";
import type { TeamComputerReleaseResult } from "../host-client/team-computer-release";

const generation = z.number().int().nonnegative();
const offer = z.object({ personalAt: generation.nullable() });
const placement = z.object({
  state: z.enum(["local", "wanted", "refused", "personal"]),
  generation,
});
export type ClaimPlacement = z.infer<typeof placement>;

function path(hostId: string): string {
  return `api/v3/hosts/${encodeURIComponent(hostId)}/team-release`;
}

export async function personalClaimOffer(
  cloud: EnvironmentCloud,
  hostId: string,
  environmentId: string,
): Promise<number | null> {
  const answer = await sendSettings(
    cloud,
    "GET",
    `${path(hostId)}?environmentId=${encodeURIComponent(environmentId)}`,
    null,
  );
  if (answer.status !== 200) return null;
  return offer.parse(answer.body).personalAt;
}

export async function claimForPersonal(
  cloud: EnvironmentCloud,
  hostId: string,
  environmentId: string,
  personalAt: number,
): Promise<TeamComputerReleaseResult> {
  const answer = await sendSettings(cloud, "POST", path(hostId), {
    environmentId,
    personalAt,
  });
  if (answer.status === 204) return { kind: "ok" };
  if (answer.status === 404) return { kind: "not-found" };
  if (answer.status === 401 || answer.status === 403)
    return { kind: "unauthorized" };
  return { kind: "network-error" };
}

export async function claimPlacement(
  cloud: EnvironmentCloud,
  hostId: string,
  cancelAt: number | null,
): Promise<ClaimPlacement | null> {
  const answer =
    cancelAt === null
      ? await sendSettings(cloud, "GET", path(hostId) + "/join", null)
      : await sendSettings(cloud, "POST", path(hostId) + "/keep-local", {
          generation: cancelAt,
        });
  if (answer.status === 404 && cancelAt === null) return null;
  if (answer.status !== 200)
    throw new Error("Couldn't check this computer. Try again.");
  return placement.parse(answer.body);
}
