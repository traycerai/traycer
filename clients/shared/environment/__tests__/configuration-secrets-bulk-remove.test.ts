import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readSecretsCapabilities,
  removeSecrets,
  type SecretRemoveTarget,
} from "../configuration-secrets-broker";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const cloud = createEnvironmentCloud("SYNTH_BULK_BEARER_a1b2c3");
const CAPABILITIES = { environmentSecretsWrite: true, networkPolicy: null };

function respond(body: unknown) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("removing several secrets on the environment wire", () => {
  it.each([
    { server: "that removes several", bulk: { bulkRemove: { max: 25 } } },
    { server: "that does not", bulk: {} },
  ])("reads the capabilities of a server $server", async ({ bulk }) => {
    respond({ ...CAPABILITIES, ...bulk });

    expect(await readSecretsCapabilities(cloud, "env-a")).toStrictEqual({
      ...CAPABILITIES,
      ...bulk,
    });
  });

  it("sends only each secret's id and version, and reads all four outcomes", async () => {
    const results = [
      { secretId: "a", outcome: "revoked" },
      { secretId: "b", outcome: "stale" },
      { secretId: "c", outcome: "not_found" },
      { secretId: "d", outcome: "refused", code: "version_current" },
    ];
    const fetchMock = respond({ results });
    const named: Array<SecretRemoveTarget & { readonly name: string }> = [
      "a",
      "b",
      "c",
      "d",
    ].map((secretId) => ({
      secretId,
      versionId: `${secretId}-1`,
      name: `KEY_${secretId}`,
    }));

    expect(await removeSecrets(cloud, "env-a", named)).toStrictEqual(results);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toMatch(/\/environments\/env-a\/secrets\/remove$/);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toStrictEqual({
      secrets: [
        { secretId: "a", versionId: "a-1" },
        { secretId: "b", versionId: "b-1" },
        { secretId: "c", versionId: "c-1" },
        { secretId: "d", versionId: "d-1" },
      ],
    });
  });
});
