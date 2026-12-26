import { describe, expect, it } from "vitest";
import type { EnvironmentArtifactSharingPolicy } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  putArtifactSharingPolicy,
  readArtifactSharingPolicy,
} from "../configuration-settings";
import type {
  EnvironmentCloud,
  EnvironmentTransport,
  EnvironmentTransportRequest,
} from "../environment-cloud";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const ENVIRONMENT_ID = "env-1";
const PATH = `/api/v3/environments/${ENVIRONMENT_ID}/artifact-sharing-policy`;

const POLICY: EnvironmentArtifactSharingPolicy = {
  enabled: true,
  revision: "4",
  verdict: { allowed: true, reason: "allowed" },
};

function answering(
  status: number,
  body: unknown,
): {
  readonly cloud: EnvironmentCloud;
  readonly requests: EnvironmentTransportRequest[];
} {
  const requests: EnvironmentTransportRequest[] = [];
  const transport: EnvironmentTransport = async (request) => {
    requests.push(request);
    return { status, text: JSON.stringify(body) };
  };
  return {
    cloud: { ...createEnvironmentCloud("token"), transport },
    requests,
  };
}

const putRequest = {
  environmentId: ENVIRONMENT_ID,
  revision: "4",
  enabled: false,
};

describe("readArtifactSharingPolicy", () => {
  it("reads the policy from authn's route", async () => {
    const { cloud, requests } = answering(200, POLICY);
    await expect(
      readArtifactSharingPolicy(cloud, ENVIRONMENT_ID),
    ).resolves.toEqual(POLICY);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(new URL(requests[0]?.url ?? "").pathname).toBe(PATH);
  });

  it("reads a vanished environment as not readable", async () => {
    const { cloud } = answering(404, { code: "environment_not_found" });
    await expect(
      readArtifactSharingPolicy(cloud, ENVIRONMENT_ID),
    ).rejects.toMatchObject({ kind: "not_readable" });
  });
});

describe("putArtifactSharingPolicy", () => {
  it("sends the revision and the setting to authn's route and saves", async () => {
    const { cloud, requests } = answering(200, POLICY);
    await expect(putArtifactSharingPolicy(cloud, putRequest)).resolves.toEqual({
      outcome: "saved",
      policy: POLICY,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("PUT");
    expect(new URL(requests[0]?.url ?? "").pathname).toBe(PATH);
    expect(requests[0]?.body).toEqual({ revision: "4", enabled: false });
  });

  it.each([
    [
      "stale with the policy as it stands",
      409,
      { code: "artifact_sharing_policy_stale", current: POLICY },
      { outcome: "stale", current: POLICY },
    ],
    ["a 403", 403, {}, { outcome: "forbidden" }],
    [
      "a Personal environment",
      409,
      { code: "artifact_sharing_policy_team_only" },
      { outcome: "refused", reason: "team_only" },
    ],
    [
      "a change authn does not take",
      400,
      { code: "artifact_sharing_policy_invalid" },
      { outcome: "refused", reason: "invalid" },
    ],
    [
      "an environment that no longer resolves",
      404,
      { code: "environment_not_found" },
      { outcome: "refused", reason: "environment_not_found" },
    ],
    ["a 401", 401, {}, { outcome: "refused", reason: "unauthorized" }],
  ])("answers %s", async (_name, status, body, expected) => {
    const { cloud } = answering(status, body);
    await expect(putArtifactSharingPolicy(cloud, putRequest)).resolves.toEqual(
      expected,
    );
  });

  it("throws on an uncoded 409", async () => {
    const { cloud } = answering(409, {});
    await expect(
      putArtifactSharingPolicy(cloud, putRequest),
    ).rejects.toMatchObject({ kind: "invalid" });
  });
});
