import { describe, expect, it } from "vitest";
import { listConfigurationConnectorInstalls } from "../configuration-connectors";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentTransportRequest,
} from "../environment-cloud";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const ENVIRONMENT_ID = "team-a";

function cloudReturning(body: unknown): {
  readonly cloud: EnvironmentCloud;
  readonly requests: EnvironmentTransportRequest[];
} {
  const requests: EnvironmentTransportRequest[] = [];
  const cloud = createEnvironmentCloud("fixture bearer");
  return {
    cloud: {
      ...cloud,
      transport: async (request) => {
        requests.push(request);
        return { status: 200, text: JSON.stringify(body) };
      },
    },
    requests,
  };
}

describe("listConfigurationConnectorInstalls", () => {
  it("requests the scoped install list and preserves opaque ids and status", async () => {
    const install = {
      id: "github:installation:opaque-7f4c",
      environmentId: ENVIRONMENT_ID,
      provider: "github",
      vendorAccountId: null,
      vendorAccountLabel: null,
      botAddress: null,
      status: "awaiting_approval",
      statusReason: "approval pending",
    } as const;
    const { cloud, requests } = cloudReturning({ installs: [install] });

    const answer = await listConfigurationConnectorInstalls(
      cloud,
      ENVIRONMENT_ID,
    );

    expect(answer.installs).toEqual([install]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(new URL(requests[0]?.url ?? "https://invalid").pathname).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs`,
    );
    expect(requests[0]?.body).toBeNull();
  });

  it("refuses a list row that names another environment", async () => {
    const { cloud, requests } = cloudReturning({
      installs: [
        {
          id: "github:installation:opaque-7f4c",
          environmentId: "team-b",
          provider: "github",
          vendorAccountId: null,
          vendorAccountLabel: null,
          botAddress: "opaque-canonical-address",
          status: "connected",
          statusReason: null,
        },
      ],
    });

    const failure = await listConfigurationConnectorInstalls(
      cloud,
      ENVIRONMENT_ID,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(1);
  });
});
