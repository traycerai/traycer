import { afterEach, describe, expect, it } from "vitest";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import type { EnvironmentCandidate } from "@traycer/protocol/environment/environment-operations";
import { useAuthStore } from "@/stores/auth/auth-store";
import { teamCandidates } from "../team-candidates";

const TEAM_ID = "team-acme";
const originalAuth = useAuthStore.getState();

function candidate(index: number): EnvironmentCandidate {
  return {
    seatId: `seat-${index}`,
    memberId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    name: `Person ${index}`,
    teamRole: "editor",
    environmentNames: [],
  };
}

function session(answer: (request: EnvironmentTransportRequest) => unknown) {
  const page = directoryPageSchema.parse(directory);
  const scopedMethods = new Map([
    ["scoped.environment.members", { major: 1, minor: 0 }],
  ]);
  const identity = {
    directory: page,
    scopedMethods,
    userId: "person",
    username: "Meera",
  };
  useAuthStore.setState({ status: "signed-in", contextMetadata: identity });
  const requests: EnvironmentTransportRequest[] = [];
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://example.invalid",
    bearer: { kind: "cloud", getBearerToken: () => "test-token" },
    onOriginSignIn: () => true,
    transport: (request) => {
      requests.push(request);
      return Promise.resolve({
        status: 200,
        text: JSON.stringify(answer(request)),
      });
    },
  };
  return { cloud, identity, requests };
}

afterEach(() => useAuthStore.setState(originalAuth, true));

describe("team environment candidates", () => {
  it("follows a full page with the last member id and returns the next page", async () => {
    const first = Array.from({ length: 40 }, (_unused, index) =>
      candidate(index),
    );
    const last = candidate(40);
    const { cloud, identity, requests } = session((request) =>
      new URL(request.url).searchParams.has("after") ? [last] : first,
    );

    const result = await teamCandidates(cloud, identity, TEAM_ID);

    expect(result).toEqual([...first, last]);
    expect(requests).toHaveLength(2);
    expect(new URL(requests[0].url).pathname).toBe(
      `/api/v3/teams/${TEAM_ID}/environments/candidates`,
    );
    expect(requests[1].url).toContain("after=" + first[39].memberId);
  });

  it("refuses a duplicate member id across candidate pages", async () => {
    const first = Array.from({ length: 40 }, (_unused, index) =>
      candidate(index),
    );
    const duplicate = { ...candidate(41), memberId: first[0].memberId };
    const { cloud, identity, requests } = session((request) =>
      new URL(request.url).searchParams.has("after") ? [duplicate] : first,
    );

    await expect(teamCandidates(cloud, identity, TEAM_ID)).rejects.toThrow();
    expect(requests).toHaveLength(2);
  });
});
