import { describe, expect, it } from "vitest";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentTransportRequest,
} from "../environment-cloud";
import { recordHostLocalIntent } from "../host-local-intent";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const TOKEN = "synthetic-test-bearer";
const OPERATION_ID = "00000000-0000-4000-8000-0000000000b1";
const INTENT = { localOperationId: OPERATION_ID, sharingGeneration: 4 };

function cloudAnswering(
  status: number,
  body: unknown,
  requests: EnvironmentTransportRequest[],
): EnvironmentCloud {
  return {
    ...createEnvironmentCloud(TOKEN),
    transport: (request) => {
      requests.push(request);
      return Promise.resolve({ status, text: JSON.stringify(body) });
    },
  };
}

describe("recordHostLocalIntent", () => {
  it("records the owner's intent for the sandbox on the person's bearer", async () => {
    const requests: EnvironmentTransportRequest[] = [];
    const answer = await recordHostLocalIntent(
      cloudAnswering(
        200,
        {
          localOperationId: OPERATION_ID,
          state: "fencing",
          sharingGeneration: 4,
        },
        requests,
      ),
      "sandbox/a",
      INTENT,
    );

    expect(answer).toEqual({
      kind: "recorded",
      localOperationId: OPERATION_ID,
      state: "fencing",
      sharingGeneration: 4,
    });
    expect(
      requests.map(({ method, url, body, headers }) => ({
        method,
        url,
        body,
        authorization: headers.Authorization,
      })),
    ).toEqual([
      {
        method: "POST",
        url: "https://authn.example.test/api/v3/hosts/sandbox%2Fa/local",
        body: INTENT,
        authorization: `Bearer ${TOKEN}`,
      },
    ]);
  });

  it.each([
    [409, "operation_open"],
    [409, "sharing_generation_stale"],
    [400, "team_owned"],
  ] as const)("answers authn's %i %s as a refusal", async (status, code) => {
    await expect(
      recordHostLocalIntent(cloudAnswering(status, { code }, []), "h", INTENT),
    ).resolves.toEqual({ kind: "refused", code });
  });

  it.each([
    [409, { code: "something_else" }, "invalid"],
    [401, { code: "operation_open" }, "unauthorized"],
    [403, null, "forbidden"],
    [503, null, "unavailable"],
  ] as const)(
    "throws a %i that names no refusal as the settings call's %s",
    async (status, body, kind) => {
      const failure = recordHostLocalIntent(
        cloudAnswering(status, body, []),
        "h",
        INTENT,
      );
      await expect(failure).rejects.toBeInstanceOf(EnvironmentCloudError);
      await expect(failure).rejects.toMatchObject({ kind });
    },
  );

  it("throws an answer whose shape authn never sends", async () => {
    await expect(
      recordHostLocalIntent(
        cloudAnswering(200, { localOperationId: OPERATION_ID }, []),
        "h",
        INTENT,
      ),
    ).rejects.toMatchObject({ kind: "unavailable" });
  });
});
