import type { EnvironmentCandidate } from "@traycer/protocol/environment/environment-operations";
import { environmentCandidatesSchema } from "@traycer/protocol/environment/operation-codecs";
import {
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  scopedAuthn,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";

export async function teamCandidates(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  teamId: string,
): Promise<EnvironmentCandidate[]> {
  const path =
    "api/v3/teams/" + encodeURIComponent(teamId) + "/environments/candidates";
  const people: EnvironmentCandidate[] = [];
  const seen = new Set<string>();
  const seats = new Set<string>();
  let after = "";
  for (;;) {
    const page = await scopedAuthn(cloud, identity, {
      method: "scoped.environment.members",
      path: after ? path + "?after=" + encodeURIComponent(after) : path,
      schema: environmentCandidatesSchema,
    });
    for (const candidate of page) {
      if (seen.has(candidate.memberId) || seats.has(candidate.seatId))
        throw new Error(SETTINGS_REFUSED_MESSAGE);
      seen.add(candidate.memberId);
      seats.add(candidate.seatId);
      people.push(candidate);
      after = candidate.memberId;
    }
    if (page.length < 40) return people;
  }
}
