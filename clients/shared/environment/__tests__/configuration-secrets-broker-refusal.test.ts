import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSecretValue,
  putSecretAccess,
  readSecretAccess,
  environmentSecretsWriteEnabled,
  isSandboxSecretsCapabilitiesV2,
  readSecretsCapabilitiesIfPresent,
} from "../configuration-secrets-broker";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const SYNTH_BEARER = "SYNTH_BROKER_BEARER_a1b2c3";
const SYNTH_VALUE = "SYNTH_BROKER_VALUE_d4e5f6";
const GENERIC_REFUSED = "Your environment did not accept this change.";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("configuration-secrets-broker environment wire", () => {
  it("detects v2 capabilities with environmentSecrets", () => {
    const v2 = {
      version: 2 as const,
      canWrite: true,
      values: true,
      scopedAccess: true,
      domainPatterns: true,
      requestResolve: true,
      githubConfigured: false,
      environmentSecrets: true,
      networkPolicy: null,
      rules: [],
    };
    expect(isSandboxSecretsCapabilitiesV2(v2)).toBe(true);
    expect(environmentSecretsWriteEnabled(v2)).toBe(true);
  });

  it("accepts environment value create and parses environment response", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          secretId: "00000000-0000-4000-8000-000000000010",
          name: "API_KEY",
          versionId: "00000000-0000-4000-8000-000000000011",
          accessMode: "environment",
          accessRevision: 1,
          status: "active",
          hostId: null,
          hostName: null,
          patterns: [],
          replayed: false,
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await createSecretValue(
      createEnvironmentCloud(SYNTH_BEARER),
      "env-a",
      {
        accessMode: "environment",
        name: "API_KEY",
        value: SYNTH_VALUE,
        operationId: "00000000-0000-4000-8000-000000000020",
        patterns: [],
      },
    );

    expect(result.outcome).toBe("created");
    if (result.outcome === "created") {
      expect(result.body.accessMode).toBe("environment");
      expect(result.body.hostId).toBeNull();
    }
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.body).toContain("environment");
  });

  it("passes environment access PUT with hostId null and empty patterns", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          access: {
            secretId: "00000000-0000-4000-8000-000000000010",
            name: "API_KEY",
            versionId: "00000000-0000-4000-8000-000000000011",
            accessMode: "environment",
            accessRevision: 2,
            editable: true,
            status: "active",
            hostId: null,
            hostName: null,
            patterns: [],
            hosts: [],
            heldBy: [],
          },
          replayed: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await putSecretAccess(
      createEnvironmentCloud(SYNTH_BEARER),
      "env-a",
      "sec-1",
      {
        accessMode: "environment",
        operationId: "00000000-0000-4000-8000-000000000021",
        versionId: "00000000-0000-4000-8000-000000000011",
        accessRevision: 1,
        hostId: null,
        patterns: [],
      },
    );

    expect(result.outcome).toBe("saved");
    const body = fetchMock.mock.calls[0]?.[1]?.body;
    expect(typeof body).toBe("string");
    expect(body).toContain('"accessMode":"environment"');
  });

  it("requests capabilities with ?version=2 for negotiated reads", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          version: 2,
          canWrite: true,
          values: true,
          scopedAccess: true,
          domainPatterns: true,
          requestResolve: true,
          githubConfigured: false,
          environmentSecrets: true,
          networkPolicy: null,
          rules: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const caps = await readSecretsCapabilitiesIfPresent(
      createEnvironmentCloud(SYNTH_BEARER),
      "env-a",
    );
    expect(caps?.version).toBe(2);
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("capabilities?version=2");
  });

  it("accepts strict v1 body from versioned GET on legacy servers", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          version: 1,
          canWrite: false,
          values: false,
          scopedAccess: false,
          domainPatterns: false,
          requestResolve: false,
          githubConfigured: false,
          rules: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const caps = await readSecretsCapabilitiesIfPresent(
      createEnvironmentCloud(SYNTH_BEARER),
      "env-a",
    );
    expect(caps?.version).toBe(1);
    expect(environmentSecretsWriteEnabled(caps!)).toBe(false);
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("capabilities?version=2");
  });
});

describe("configuration-secrets-broker refusal mapping", () => {
  it("withholds bearer and submitted value from a 422 error body", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: `echo ${SYNTH_BEARER} then ${SYNTH_VALUE}`,
        }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(
      createSecretValue(createEnvironmentCloud(SYNTH_BEARER), "env-a", {
        name: "API_KEY",
        value: SYNTH_VALUE,
        operationId: "00000000-0000-4000-8000-000000000001",
      }),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: GENERIC_REFUSED,
    });
  });

  it("keeps authn words when they do not echo bearer or value", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ error: "The role cannot make this change." }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(
      createSecretValue(createEnvironmentCloud(SYNTH_BEARER), "env-a", {
        name: "API_KEY",
        value: SYNTH_VALUE,
        operationId: "00000000-0000-4000-8000-000000000002",
      }),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: "The role cannot make this change.",
    });
  });

  it("maps 403 on access read to forbidden with permission copy", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }),
    );

    await expect(
      readSecretAccess(createEnvironmentCloud(SYNTH_BEARER), "env-a", "sec-1"),
    ).rejects.toMatchObject({
      kind: "forbidden",
      message: "This change needs permission.",
    });
  });

  it("withholds bearer from scoped access PUT 422 bodies", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: `token ${SYNTH_BEARER}` }), {
        status: 422,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await expect(
      putSecretAccess(createEnvironmentCloud(SYNTH_BEARER), "env-a", "sec-1", {
        operationId: "00000000-0000-4000-8000-000000000004",
        versionId: "00000000-0000-4000-8000-000000000005",
        accessRevision: 0,
        hostId: "44444444-4444-4444-8444-444444444444",
        patterns: ["api.example.com"],
      }),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: GENERIC_REFUSED,
    });
  });

  it("maps 403 to forbidden, not unauthorized", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }),
    );

    await expect(
      createSecretValue(createEnvironmentCloud(SYNTH_BEARER), "env-a", {
        name: "API_KEY",
        value: SYNTH_VALUE,
        operationId: "00000000-0000-4000-8000-000000000003",
      }),
    ).rejects.toMatchObject({
      kind: "forbidden",
      message: "This change needs permission.",
    });
  });
});
