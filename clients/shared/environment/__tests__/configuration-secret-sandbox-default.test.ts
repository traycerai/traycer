import { afterEach, describe, expect, it, vi } from "vitest";
import { listSecrets, setSecretSandboxDefault } from "../configuration-secrets";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

afterEach(() => {
  vi.restoreAllMocks();
});

function answer(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const ROW = {
  id: "secret-a",
  name: "STRIPE_KEY",
  kind: "api_key",
  protocol: "https",
  hosts: ["api.stripe.com"],
  currentVersionId: "version-1",
  updatedAt: 1,
};

describe("a saved secret's Every sandbox gets it", () => {
  it("sends the setting alone to the secret's own route and returns what authn holds", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        answer(
          { secret: { ...ROW, sandboxesByDefault: false }, rotation: null },
          200,
        ),
      );

    await expect(
      setSecretSandboxDefault(createEnvironmentCloud("test-bearer"), "team-a", {
        environmentId: "team-a",
        secretId: "secret-a",
        sandboxesByDefault: false,
      }),
    ).resolves.toEqual({ sandboxesByDefault: false });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      "https://authn.example.test/api/v3/environments/team-a/secrets/secret-a",
    );
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({
      sandboxesByDefault: false,
    });
  });

  it("keeps authn's words when it refuses the change", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      answer(
        {
          code: "policy_not_supported",
          message: "a github secret is managed by its own flow",
        },
        400,
      ),
    );

    await expect(
      setSecretSandboxDefault(createEnvironmentCloud("test-bearer"), "team-a", {
        environmentId: "team-a",
        secretId: "secret-a",
        sandboxesByDefault: true,
      }),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: "a github secret is managed by its own flow",
    });
  });

  it("lists each secret's setting, and none for an authn that does not say", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      answer(
        {
          secrets: [
            { ...ROW, sandboxesByDefault: true },
            { ...ROW, id: "secret-b", name: "OLD_KEY" },
          ],
          removed: [],
        },
        200,
      ),
    );

    const listed = await listSecrets(
      createEnvironmentCloud("test-bearer"),
      "team-a",
    );

    expect(listed.secrets.map((secret) => secret.sandboxesByDefault)).toEqual([
      true,
      undefined,
    ]);
  });
});
