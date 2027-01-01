import { describe, expect, it } from "vitest";
import { ITEM_ROUTE_KINDS } from "../authn-environment-schemas";
import { type EnvironmentCloud } from "../environment-cloud";
import { readConfigurationItemKind } from "../configuration-settings";

describe("readConfigurationItemKind", () => {
  it("distinguishes unsupported bot messages from an empty list without changing full reads", async () => {
    const cloud: EnvironmentCloud = {
      authnBaseUrl: "https://authn.test",
      bearer: { kind: "cloud", getBearerToken: () => "synthetic-bearer" },
      onOriginSignIn: () => true,
      transport: async () => ({
        status: 400,
        text: JSON.stringify({ code: "kind_not_item_route" }),
      }),
    };
    expect(ITEM_ROUTE_KINDS).not.toContain("bot_messages");
    await expect(
      readConfigurationItemKind(
        cloud,
        "environment-a",
        "storage_policy",
        [],
        null,
      ),
    ).resolves.toEqual({ items: [] });
    await expect(
      readConfigurationItemKind(
        cloud,
        "environment-a",
        "bot_messages",
        [],
        null,
      ),
    ).rejects.toThrow();
  });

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
