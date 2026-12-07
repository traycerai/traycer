import { describe, expect, it } from "vitest";
import { putConfigurationItem } from "../configuration-settings";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "../environment-cloud";

const PUT_PATH = "/api/v3/environments/env-1/items/variable";

function recordingCloud(): {
  readonly cloud: EnvironmentCloud;
  readonly bodies: unknown[];
} {
  const bodies: unknown[] = [];
  return {
    bodies,
    cloud: {
      authnBaseUrl: "https://authn.example.test",
      bearer: { kind: "cloud", getBearerToken: () => "token" },
      onOriginSignIn: () => true,
      transport: async (request: EnvironmentTransportRequest) => {
        expect(new URL(request.url).pathname).toBe(PUT_PATH);
        bodies.push(request.body);
        return {
          status: 200,
          text: JSON.stringify({
            item: null,
            replayed: false,
            revision: 5,
          }),
        };
      },
    },
  };
}

const REQUEST = {
  environmentId: "env-1",
  kind: "variable",
  key: "NEXT_ENV",
  os: null,
  value: { value: "development" },
  revision: null,
} as const;

describe("putConfigurationItem rename body", () => {
  it("leaves `from` out of the body when it is null, so an older authn still accepts it", async () => {
    const { cloud, bodies } = recordingCloud();

    await putConfigurationItem(cloud, { ...REQUEST, from: null });

    expect(bodies).toStrictEqual([
      {
        key: "NEXT_ENV",
        os: null,
        value: { value: "development" },
        revision: null,
        upload: null,
      },
    ]);
  });

  it("sends `from` unchanged when the put renames a row", async () => {
    const { cloud, bodies } = recordingCloud();
    const from = { key: "NODE_ENV", os: null, revision: 3 };

    await putConfigurationItem(cloud, { ...REQUEST, from });

    expect(bodies).toEqual([
      {
        key: "NEXT_ENV",
        os: null,
        value: { value: "development" },
        revision: null,
        upload: null,
        from,
      },
    ]);
  });
});
