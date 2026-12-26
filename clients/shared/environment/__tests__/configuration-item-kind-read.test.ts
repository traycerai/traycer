import { describe, expect, it } from "vitest";
import { type EnvironmentCloud } from "../environment-cloud";
import { readConfigurationItemKind } from "../configuration-settings";

describe("readConfigurationItemKind", () => {
  it("sends nothing when a single-kind read starts on an already-aborted signal", async () => {
    let bearerReads = 0;
    let transportCalls = 0;
    const cloud: EnvironmentCloud = {
      authnBaseUrl: "https://authn.test",
      bearer: {
        kind: "cloud",
        getBearerToken: () => {
          bearerReads += 1;
          return "synthetic-bearer";
        },
      },
      onOriginSignIn: () => true,
      transport: async () => {
        transportCalls += 1;
        return { status: 200, text: JSON.stringify({ items: [] }) };
      },
    };
    const controller = new AbortController();
    const reason = new DOMException("Cancelled before send.", "AbortError");
    controller.abort(reason);

    await expect(
      readConfigurationItemKind(
        cloud,
        "environment-a",
        "sandbox_defaults",
        [],
        controller.signal,
      ),
    ).rejects.toBe(reason);

    expect(bearerReads).toBe(0);
    expect(transportCalls).toBe(0);
  });
});
