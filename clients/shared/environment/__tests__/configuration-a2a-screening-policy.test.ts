import { describe, expect, it } from "vitest";
import type { EnvironmentA2aScreeningPolicy } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  putA2aScreeningPolicy,
  readA2aScreeningPolicy,
} from "../configuration-settings";
import type {
  EnvironmentCloud,
  EnvironmentTransport,
  EnvironmentTransportRequest,
} from "../environment-cloud";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const ENVIRONMENT_ID = "env-1";
const PATH = `/api/v3/environments/${ENVIRONMENT_ID}/a2a-screening-policy`;

const POLICY: EnvironmentA2aScreeningPolicy = {
  mode: "auto",
  guide: "No customer data.",
  revision: "4",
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

const change = { kind: "mode", mode: "human" } as const;
const putRequest = { environmentId: ENVIRONMENT_ID, revision: "4", change };

describe("readA2aScreeningPolicy", () => {
  it("reads the policy from authn's route", async () => {
    const { cloud, requests } = answering(200, POLICY);
    await expect(
      readA2aScreeningPolicy(cloud, ENVIRONMENT_ID),
    ).resolves.toEqual(POLICY);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(new URL(requests[0]?.url ?? "").pathname).toBe(PATH);
  });

  it("reads a non-admin's 403 as forbidden", async () => {
    const { cloud } = answering(403, {});
    await expect(
      readA2aScreeningPolicy(cloud, ENVIRONMENT_ID),
    ).rejects.toMatchObject({ kind: "forbidden" });
  });

  it("reads a vanished environment as not readable", async () => {
    const { cloud } = answering(404, { code: "environment_not_found" });
    await expect(
      readA2aScreeningPolicy(cloud, ENVIRONMENT_ID),
    ).rejects.toMatchObject({ kind: "not_readable" });
  });

  it("reads an unparseable policy as unavailable", async () => {
    const { cloud } = answering(200, { mode: "manual" });
    await expect(
      readA2aScreeningPolicy(cloud, ENVIRONMENT_ID),
    ).rejects.toMatchObject({ kind: "unavailable" });
  });
});

describe("putA2aScreeningPolicy", () => {
  it("sends the revision and the change to authn's route and saves", async () => {
    const saved = { ...POLICY, mode: "human", revision: "5" };
    const { cloud, requests } = answering(200, saved);
    await expect(putA2aScreeningPolicy(cloud, putRequest)).resolves.toEqual({
      outcome: "saved",
      policy: saved,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("PUT");
    expect(new URL(requests[0]?.url ?? "").pathname).toBe(PATH);
    expect(requests[0]?.body).toEqual({ revision: "4", change });
  });

  it("saves a change that altered nothing, with the revision unchanged", async () => {
    const { cloud } = answering(200, POLICY);
    await expect(putA2aScreeningPolicy(cloud, putRequest)).resolves.toEqual({
      outcome: "saved",
      policy: POLICY,
    });
  });

  it("answers stale with the policy as it stands", async () => {
    const { cloud } = answering(409, {
      code: "a2a_screening_policy_stale",
      current: POLICY,
    });
    await expect(putA2aScreeningPolicy(cloud, putRequest)).resolves.toEqual({
      outcome: "stale",
      current: POLICY,
    });
  });

  it.each([
    ["a 403", 403, {}, { outcome: "forbidden" }],
    [
      "a Personal environment",
      409,
      { code: "a2a_screening_policy_team_only" },
      { outcome: "refused", reason: "team_only" },
    ],
    [
      "a change authn does not take",
      400,
      { code: "a2a_screening_policy_invalid" },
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
    await expect(putA2aScreeningPolicy(cloud, putRequest)).resolves.toEqual(
      expected,
    );
  });

  it("throws on a 5xx, a stale answer without its policy and an uncoded 409", async () => {
    for (const [status, body, kind] of [
      [503, {}, "unavailable"],
      [409, { code: "a2a_screening_policy_stale" }, "invalid"],
      [409, {}, "invalid"],
    ] as const) {
      const { cloud } = answering(status, body);
      await expect(
        putA2aScreeningPolicy(cloud, putRequest),
      ).rejects.toMatchObject({ kind });
    }
  });
});
