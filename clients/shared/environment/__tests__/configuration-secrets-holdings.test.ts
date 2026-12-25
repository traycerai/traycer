import { afterEach, describe, expect, it, vi } from "vitest";
import { listSecretHoldings } from "../configuration-secrets-broker";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const CURRENT = {
  id: "30000000-0000-4000-8000-000000000001",
  name: "STRIPE_KEY",
  kind: "api_key",
  protocol: "https",
  hosts: ["api.stripe.com"],
  variables: [{ name: "STRIPE_KEY" }],
  currentVersionId: "version-1",
  heldBy: [{ hostId: "host-a" }],
};

const ACCESS = {
  accessMode: "environment",
  destinationPatterns: ["api.stripe.com"],
  computerRelease: "released",
};

afterEach(() => {
  vi.restoreAllMocks();
});

function answerWith(body: unknown): string[] {
  const urls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    urls.push(input instanceof Request ? input.url : input.toString());
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
  return urls;
}

describe("the holdings read of a requested secret", () => {
  it("asks for the access fields without the removed keys, and keeps who holds what, where it may go and whether computers get it", async () => {
    const urls = answerWith({
      secrets: [{ ...CURRENT, ...ACCESS, updatedAt: 1 }],
    });

    const holdings = await listSecretHoldings(
      createEnvironmentCloud("test-bearer"),
      "team-a",
    );

    expect(urls).toEqual([
      "https://authn.example.test/api/v3/environments/team-a/secrets?include=access,computers&omit=removed",
    ]);
    expect(holdings).toEqual([{ ...CURRENT, ...ACCESS }]);
  });

  it("reads an older server's row without its variables as giving none", async () => {
    const { variables: _left, ...older } = CURRENT;
    answerWith({ secrets: [older] });

    await expect(
      listSecretHoldings(createEnvironmentCloud("test-bearer"), "team-a"),
    ).resolves.toEqual([{ ...CURRENT, variables: [] }]);
  });

  it("reads an older server's rows, which have no access fields", async () => {
    answerWith({ secrets: [CURRENT], removed: [] });

    await expect(
      listSecretHoldings(createEnvironmentCloud("test-bearer"), "team-a"),
    ).resolves.toEqual([CURRENT]);
  });
});
