import { describe, expect, it } from "vitest";
import {
  cancelConnectorReturn,
  chooseConnectorReturn,
  ConnectorReturnRefusal,
  normalizeConnectorReturnCode,
  prepareConnectorReturn,
  previewConnectorReturn,
  readConnectorReturnStatus,
  redeemConnectorReturn,
  relaunchConnectorReturn,
  requireConnectorReturnCapability,
  startConnectorReturn,
} from "../configuration-connector-returns";
import { listConfigurationMcpServers } from "../configuration-settings";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentTransportRequest,
} from "../environment-cloud";
import {
  createEnvironmentCloud,
  MCP_SERVER_BODY,
} from "./environment-cloud-test-support";

const ENVIRONMENT_ID = "team / one";
const ATTEMPT_ID = "550e8400-e29b-41d4-a716-446655440000";
const PHASE_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const NEXT_PHASE_ID = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
const PROOF = "A".repeat(43);
const target = {
  environmentId: ENVIRONMENT_ID,
  provider: "linear",
  attemptId: ATTEMPT_ID,
} as const;
const selection = {
  catalogueId: "linear",
  part: "events",
  offer: { tools: null, events: "disconnected" },
  actionSnapshot: { tools: null, install: null },
  serverId: null,
} as const;

function envelope(result: unknown, phaseId: string) {
  return {
    attemptId: ATTEMPT_ID,
    phaseId,
    expiresAtMs: 1_800_000_000_000,
    result,
  };
}

function fakeCloud(answer: (request: EnvironmentTransportRequest) => unknown): {
  cloud: EnvironmentCloud;
  requests: EnvironmentTransportRequest[];
} {
  const requests: EnvironmentTransportRequest[] = [];
  const base = createEnvironmentCloud("fixture token");
  return {
    cloud: {
      ...base,
      transport: async (request) => {
        requests.push(request);
        const value = answer(request);
        if (value instanceof Error) throw value;
        return { status: 200, text: JSON.stringify(value) };
      },
    },
    requests,
  };
}

describe("connector return capability and admission", () => {
  it("gates each deliberate start and requires GitHub's separate list capability", async () => {
    const { cloud, requests } = fakeCloud(() => ({
      version: 1,
      providers: ["github", "mcp"],
      fixedMcpCatalogueIds: ["github"],
    }));
    await expect(
      requireConnectorReturnCapability(
        cloud,
        ENVIRONMENT_ID,
        "github",
        false,
        null,
      ),
    ).rejects.toMatchObject({ kind: "unavailable" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "GET", body: null });
    expect(new URL(requests[0]?.url ?? "https://invalid").pathname).toBe(
      "/api/v3/environments/team%20%2F%20one/connector-returns/capabilities",
    );
    await expect(
      requireConnectorReturnCapability(
        cloud,
        ENVIRONMENT_ID,
        "mcp",
        false,
        "github",
      ),
    ).resolves.toMatchObject({ provider: "mcp" });
    expect(requests).toHaveLength(2);
  });

  it("posts the exact prepare and start path and body after capability admission", async () => {
    const { cloud, requests } = fakeCloud((request) => {
      if (request.url.endsWith("/capabilities"))
        return { version: 1, providers: ["linear"], fixedMcpCatalogueIds: [] };
      if (request.url.endsWith("/prepare"))
        return { attemptId: ATTEMPT_ID, expiresAtMs: 1_800_000_000_000 };
      return envelope(
        {
          kind: "authorize",
          url: "https://linear.app/oauth/authorize?state=x",
          launchNonce: PROOF,
        },
        PHASE_ID,
      );
    });
    const admission = await requireConnectorReturnCapability(
      cloud,
      ENVIRONMENT_ID,
      "linear",
      false,
      null,
    );
    const prepare = {
      attemptId: ATTEMPT_ID,
      challenge: PROOF,
      scheme: "traycer-staging",
      purpose: "install",
      selection,
    } as const;
    await prepareConnectorReturn(admission, prepare);
    const start = { attemptId: ATTEMPT_ID, verifier: PROOF };
    await startConnectorReturn(admission, start);

    expect(requests).toHaveLength(3);
    expect(requests[1]).toMatchObject({
      method: "POST",
      url: `https://authn.example.test/api/v3/environments/team%20%2F%20one/connector-returns/linear/prepare`,
    });
    expect(requests[1]?.body).toEqual(prepare);
    expect(requests[2]).toMatchObject({
      method: "POST",
      url: `https://authn.example.test/api/v3/environments/team%20%2F%20one/connector-returns/linear/start`,
    });
    expect(requests[2]?.body).toEqual(start);
  });

  it("does not prepare after a missing capability and never repeats a failed request", async () => {
    const { cloud, requests } = fakeCloud(() => ({
      version: 1,
      providers: [],
      fixedMcpCatalogueIds: [],
    }));
    await expect(
      requireConnectorReturnCapability(
        cloud,
        ENVIRONMENT_ID,
        "teams",
        false,
        null,
      ),
    ).rejects.toBeInstanceOf(EnvironmentCloudError);
    expect(requests).toHaveLength(1);
  });

  it("refuses an unconfigured MCP catalogue before prepare and accepts a fixed client match", async () => {
    const { cloud, requests } = fakeCloud((request) =>
      request.url.endsWith("/capabilities")
        ? { version: 1, providers: ["mcp"], fixedMcpCatalogueIds: [] }
        : { attemptId: ATTEMPT_ID, expiresAtMs: 1_800_000_000_000 },
    );
    const refusal = await requireConnectorReturnCapability(
      cloud,
      ENVIRONMENT_ID,
      "mcp",
      false,
      "github",
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(ConnectorReturnRefusal);
    expect(refusal).toMatchObject({
      kind: "unavailable",
      code: "oauth_client_unconfigured",
      reason: null,
    });
    expect(requests).toHaveLength(1);

    const configured = fakeCloud((request) =>
      request.url.endsWith("/capabilities")
        ? {
            version: 1,
            providers: ["mcp"],
            fixedMcpCatalogueIds: ["github"],
          }
        : { attemptId: ATTEMPT_ID, expiresAtMs: 1_800_000_000_000 },
    );
    const admission = await requireConnectorReturnCapability(
      configured.cloud,
      ENVIRONMENT_ID,
      "mcp",
      false,
      "github",
    );
    await prepareConnectorReturn(admission, {
      attemptId: ATTEMPT_ID,
      challenge: PROOF,
      scheme: null,
      purpose: "tools",
      selection: {
        catalogueId: "github",
        part: "tools",
        offer: { tools: "disconnected", events: null },
        actionSnapshot: {
          tools: {
            serverId: "6ba7b810-9dad-41d1-80b4-00c04fd430c8",
            updatedAt: "2026-12-20T00:00:00.000Z",
          },
          install: null,
        },
        serverId: "6ba7b810-9dad-41d1-80b4-00c04fd430c8",
      },
    });
    expect(configured.requests).toHaveLength(2);
  });

  it("keeps MCP catalogue binding exact while Slack combined starts ignore the fixed-client list", async () => {
    const { cloud, requests } = fakeCloud((request) =>
      request.url.endsWith("/capabilities")
        ? {
            version: 1,
            providers: ["mcp", "slack"],
            fixedMcpCatalogueIds: [],
          }
        : { attemptId: ATTEMPT_ID, expiresAtMs: 1_800_000_000_000 },
    );
    const mcpAdmission = await requireConnectorReturnCapability(
      cloud,
      ENVIRONMENT_ID,
      "mcp",
      false,
      null,
    );
    await expect(
      prepareConnectorReturn(mcpAdmission, {
        attemptId: ATTEMPT_ID,
        challenge: PROOF,
        scheme: null,
        purpose: "tools",
        selection: {
          catalogueId: "different_mcp_row",
          part: "tools",
          offer: { tools: "disconnected", events: null },
          actionSnapshot: {
            tools: {
              serverId: "6ba7b810-9dad-41d1-80b4-00c04fd430c8",
              updatedAt: "2026-12-20T00:00:00.000Z",
            },
            install: null,
          },
          serverId: "6ba7b810-9dad-41d1-80b4-00c04fd430c8",
        },
      }),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(1);

    const slackAdmission = await requireConnectorReturnCapability(
      cloud,
      ENVIRONMENT_ID,
      "slack",
      false,
      null,
    );
    await prepareConnectorReturn(slackAdmission, {
      attemptId: ATTEMPT_ID,
      challenge: PROOF,
      scheme: null,
      purpose: "install",
      selection: {
        catalogueId: "slack",
        part: "combined",
        offer: { tools: "disconnected", events: "disconnected" },
        actionSnapshot: { tools: null, install: null },
        serverId: null,
      },
    });
    expect(requests).toHaveLength(3);
    expect(requests[2]?.url).toContain("/slack/prepare");
  });
});

describe("connector return recovery requests", () => {
  it("normalizes only a complete ASCII manual alias and locally refuses malformed input", async () => {
    expect(normalizeConnectorReturnCode("ab3d-5fgh")).toBe("AB3D5FGH");
    expect(normalizeConnectorReturnCode("ı2345678")).toBeNull();
    expect(normalizeConnectorReturnCode("ABCD")).toBeNull();
    expect(normalizeConnectorReturnCode("abcd-0iou")).toBeNull();
    const { cloud, requests } = fakeCloud(() =>
      envelope({ kind: "waiting" }, PHASE_ID),
    );
    await expect(
      redeemConnectorReturn(cloud, target, {
        verifier: PROOF,
        proof: { kind: "code", code: "ı2345678", phaseId: PHASE_ID },
      }),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(0);

    const valid = fakeCloud(() => envelope({ kind: "waiting" }, PHASE_ID));
    await redeemConnectorReturn(valid.cloud, target, {
      verifier: PROOF,
      proof: { kind: "code", code: "ab3d-5fgh", phaseId: PHASE_ID },
    });
    expect(valid.requests).toHaveLength(1);
    expect(valid.requests[0]?.body).toEqual({
      verifier: PROOF,
      proof: { kind: "code", code: "AB3D5FGH", phaseId: PHASE_ID },
    });
  });

  it("sends preview and relaunch once with the frozen phase, then reconciles without capability admission", async () => {
    const { cloud, requests } = fakeCloud((request) =>
      request.url.endsWith("/preview")
        ? envelope({ kind: "preview", workspaceLabel: "Team" }, PHASE_ID)
        : envelope(
            {
              kind: "authorize",
              url: "https://linear.app/oauth/authorize",
              launchNonce: PROOF,
            },
            NEXT_PHASE_ID,
          ),
    );
    await previewConnectorReturn(cloud, target, {
      verifier: PROOF,
      phaseId: PHASE_ID,
      code: "ab3d-5fgh",
    });
    await relaunchConnectorReturn(cloud, target, {
      verifier: PROOF,
      phaseId: PHASE_ID,
    });
    expect(requests).toHaveLength(2);
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      `/api/v3/environments/team%20%2F%20one/connector-returns/${ATTEMPT_ID}/preview`,
      `/api/v3/environments/team%20%2F%20one/connector-returns/${ATTEMPT_ID}/relaunch`,
    ]);
    expect(requests[0]?.body).toEqual({
      verifier: PROOF,
      phaseId: PHASE_ID,
      code: "AB3D5FGH",
    });
    expect(requests[1]?.body).toEqual({ verifier: PROOF, phaseId: PHASE_ID });
  });

  it("refuses stale relaunch and preview results for their mismatched phases", async () => {
    const linearAuthorize = {
      kind: "authorize",
      url: "https://linear.app/oauth/authorize",
      launchNonce: PROOF,
    };
    const relaunchCases = [
      { result: linearAuthorize, phaseId: PHASE_ID },
      { result: { kind: "waiting" }, phaseId: NEXT_PHASE_ID },
    ];
    for (const { result, phaseId } of relaunchCases) {
      const attempt = fakeCloud(() => envelope(result, phaseId));
      await expect(
        relaunchConnectorReturn(attempt.cloud, target, {
          verifier: PROOF,
          phaseId: PHASE_ID,
        }),
      ).rejects.toMatchObject({ kind: "unavailable" });
      expect(attempt.requests).toHaveLength(1);
    }

    const preview = fakeCloud(() =>
      envelope({ kind: "preview", workspaceLabel: "Team" }, NEXT_PHASE_ID),
    );
    await expect(
      previewConnectorReturn(preview.cloud, target, {
        verifier: PROOF,
        phaseId: PHASE_ID,
        code: "AB3D5FGH",
      }),
    ).rejects.toMatchObject({ kind: "unavailable" });
    expect(preview.requests).toHaveLength(1);
  });

  it("rejects result kinds and committed stamps that do not match the request", async () => {
    const linearAuthorize = {
      kind: "authorize",
      url: "https://linear.app/oauth/authorize",
      launchNonce: PROOF,
    };
    const site = {
      kind: "choose-site",
      sites: [
        { cloudId: "cloud", name: "Site", url: "https://site.atlassian.net" },
      ],
    };
    const githubChoice = {
      kind: "choose-github",
      candidates: [],
      allowAnother: true,
    };
    const noStamps = { tools: null, install: null };
    const negativeCases = [
      { provider: "linear", operation: "status", result: linearAuthorize },
      { provider: "linear", operation: "cancel", result: linearAuthorize },
      { provider: "linear", operation: "preview", result: linearAuthorize },
      {
        provider: "linear",
        operation: "redeem",
        result: { kind: "preview", workspaceLabel: "Team" },
      },
      {
        provider: "linear",
        operation: "status",
        result: { kind: "preview", workspaceLabel: "Team" },
      },
      { provider: "linear", operation: "status", result: site },
      { provider: "linear", operation: "status", result: githubChoice },
      { provider: "linear", operation: "status", result: { kind: "linked" } },
      {
        provider: "github",
        operation: "status",
        result: {
          kind: "connected",
          actionSnapshot: noStamps,
          githubLink: null,
        },
      },
      {
        provider: "mcp",
        operation: "status",
        result: {
          kind: "connected",
          actionSnapshot: noStamps,
          githubLink: null,
        },
      },
      {
        provider: "linear",
        operation: "status",
        result: {
          kind: "connected",
          actionSnapshot: noStamps,
          githubLink: null,
        },
      },
    ] as const;

    for (const { provider, operation, result } of negativeCases) {
      const attempt = fakeCloud(() => envelope(result, PHASE_ID));
      const requestTarget = { ...target, provider };
      const response =
        operation === "cancel"
          ? cancelConnectorReturn(attempt.cloud, requestTarget, {
              verifier: PROOF,
            })
          : operation === "preview"
            ? previewConnectorReturn(attempt.cloud, requestTarget, {
                verifier: PROOF,
                phaseId: PHASE_ID,
                code: "AB3D5FGH",
              })
            : operation === "redeem"
              ? redeemConnectorReturn(attempt.cloud, requestTarget, {
                  verifier: PROOF,
                  proof: { kind: "receipt", receipt: PROOF },
                })
              : readConnectorReturnStatus(attempt.cloud, requestTarget, {
                  verifier: PROOF,
                });
      await expect(response).rejects.toMatchObject({ kind: "unavailable" });
      expect(attempt.requests).toHaveLength(1);
    }
  });

  it("uses the exact status, cancel, redeem, and choice bodies without replay", async () => {
    const { cloud, requests } = fakeCloud((request) => {
      if (request.url.endsWith("/choose"))
        return envelope(
          {
            kind: "choose-site",
            sites: [
              {
                cloudId: "cloud",
                name: "Site",
                url: "https://site.atlassian.net",
              },
            ],
          },
          PHASE_ID,
        );
      return envelope({ kind: "waiting" }, PHASE_ID);
    });
    await readConnectorReturnStatus(cloud, target, { verifier: PROOF });
    await cancelConnectorReturn(cloud, target, { verifier: PROOF });
    await redeemConnectorReturn(cloud, target, {
      verifier: PROOF,
      proof: { kind: "receipt", receipt: PROOF },
    });
    await chooseConnectorReturn(
      cloud,
      { ...target, provider: "jira" },
      {
        verifier: PROOF,
        phaseId: PHASE_ID,
        choice: { kind: "jira", cloudId: "cloud" },
      },
    );
    expect(requests).toHaveLength(4);
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      `/api/v3/environments/team%20%2F%20one/connector-returns/${ATTEMPT_ID}/status`,
      `/api/v3/environments/team%20%2F%20one/connector-returns/${ATTEMPT_ID}/cancel`,
      `/api/v3/environments/team%20%2F%20one/connector-returns/${ATTEMPT_ID}/redeem`,
      `/api/v3/environments/team%20%2F%20one/connector-returns/${ATTEMPT_ID}/choose`,
    ]);
    expect(requests[0]?.body).toEqual({ verifier: PROOF });
    expect(requests[2]?.body).toEqual({
      verifier: PROOF,
      proof: { kind: "receipt", receipt: PROOF },
    });
    expect(requests[3]?.body).toEqual({
      verifier: PROOF,
      phaseId: PHASE_ID,
      choice: { kind: "jira", cloudId: "cloud" },
    });
  });

  it("returns typed safe refusals and maps auth or transport loss to one no_response", async () => {
    const refusalRequests: EnvironmentTransportRequest[] = [];
    const refusalCloud: EnvironmentCloud = {
      ...createEnvironmentCloud("fixture token"),
      transport: async (request) => {
        refusalRequests.push(request);
        return {
          status: 409,
          text: JSON.stringify({
            statusCode: 409,
            error: "private text",
            code: "revision_conflict",
            reason: "selection_changed",
          }),
        };
      },
    };
    const failure = await readConnectorReturnStatus(refusalCloud, target, {
      verifier: PROOF,
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ConnectorReturnRefusal);
    expect(failure).toMatchObject({
      code: "revision_conflict",
      reason: "selection_changed",
      message: "Couldn't connect. Try again.",
    });
    expect(refusalRequests).toHaveLength(1);

    let signedIn = true;
    const lostRequests: EnvironmentTransportRequest[] = [];
    const signInCloud: EnvironmentCloud = {
      ...createEnvironmentCloud("fixture token"),
      onOriginSignIn: () => signedIn,
      transport: async (request) => {
        lostRequests.push(request);
        signedIn = false;
        return {
          status: 200,
          text: JSON.stringify(envelope({ kind: "waiting" }, PHASE_ID)),
        };
      },
    };
    await expect(
      redeemConnectorReturn(signInCloud, target, {
        verifier: PROOF,
        proof: { kind: "receipt", receipt: PROOF },
      }),
    ).rejects.toMatchObject({ kind: "no_response" });
    expect(lostRequests).toHaveLength(1);

    const transportLost = fakeCloud(() => new Error("do not expose"));
    await expect(
      readConnectorReturnStatus(transportLost.cloud, target, {
        verifier: PROOF,
      }),
    ).rejects.toMatchObject({
      kind: "no_response",
      message: "Couldn't connect. Try again.",
    });
    expect(transportLost.requests).toHaveLength(1);
  });

  it("rejects a cross-provider or unsafe authorize URL before returning it", async () => {
    const { cloud, requests } = fakeCloud((request) =>
      request.url.endsWith("/capabilities")
        ? { version: 1, providers: ["linear"], fixedMcpCatalogueIds: [] }
        : envelope(
            {
              kind: "authorize",
              url: "https://login.microsoftonline.com.attacker.test/organizations/v2.0/adminconsent",
              launchNonce: PROOF,
            },
            PHASE_ID,
          ),
    );
    const admission = await requireConnectorReturnCapability(
      cloud,
      ENVIRONMENT_ID,
      "linear",
      false,
      null,
    );
    await expect(
      startConnectorReturn(admission, {
        attemptId: ATTEMPT_ID,
        verifier: PROOF,
      }),
    ).rejects.toMatchObject({ kind: "unavailable" });
    expect(requests).toHaveLength(2);
  });

  it("rejects a response for another attempt", async () => {
    const { cloud, requests } = fakeCloud(() => ({
      attemptId: NEXT_PHASE_ID,
      phaseId: PHASE_ID,
      expiresAtMs: 1_800_000_000_000,
      result: { kind: "waiting" },
    }));
    await expect(
      readConnectorReturnStatus(cloud, target, { verifier: PROOF }),
    ).rejects.toMatchObject({ kind: "unavailable" });
    expect(requests).toHaveLength(1);
  });

  it("does not send a request when the signed-in session is already gone", async () => {
    const { cloud, requests } = fakeCloud(() =>
      envelope({ kind: "waiting" }, PHASE_ID),
    );
    const signedOut: EnvironmentCloud = {
      ...cloud,
      onOriginSignIn: () => false,
    };
    await expect(
      readConnectorReturnStatus(signedOut, target, { verifier: PROOF }),
    ).rejects.toMatchObject({ kind: "no_response" });
    expect(requests).toHaveLength(0);
  });

  it("does not replay a redemption after HTTP authentication refusal or lost response", async () => {
    const body = {
      verifier: PROOF,
      proof: { kind: "receipt", receipt: PROOF },
    } as const;
    const unauthorizedRequests: EnvironmentTransportRequest[] = [];
    const unauthorizedCloud: EnvironmentCloud = {
      ...createEnvironmentCloud("fixture token"),
      transport: async (request) => {
        unauthorizedRequests.push(request);
        return { status: 401, text: "" };
      },
    };
    await expect(
      redeemConnectorReturn(unauthorizedCloud, target, body),
    ).rejects.toMatchObject({ kind: "unauthorized" });
    expect(unauthorizedRequests).toHaveLength(1);

    const lost = fakeCloud(() => new Error("opaque transport failure"));
    await expect(
      redeemConnectorReturn(lost.cloud, target, body),
    ).rejects.toMatchObject({ kind: "no_response" });
    expect(lost.requests).toHaveLength(1);
  });

  it("projects GitHub's committed ownership stamp separately from direct snapshots", async () => {
    const actionSnapshot = { tools: null, install: null };
    const githubLink = {
      linkId: "link-1",
      ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
      revision: 7,
    };
    const { cloud, requests } = fakeCloud(() =>
      envelope(
        {
          kind: "connected",
          actionSnapshot,
          githubLink,
        },
        PHASE_ID,
      ),
    );
    const result = await readConnectorReturnStatus(
      cloud,
      { ...target, provider: "github" },
      { verifier: PROOF },
    );
    expect(result.result).toEqual({
      kind: "connected",
      actionSnapshot,
      githubLink,
    });
    expect(requests).toHaveLength(1);
  });

  it("retains the verified Authn timestamp on the MCP server read", async () => {
    const listedServer = {
      ...MCP_SERVER_BODY.server,
      updatedAt: 1_800_000_000_000,
    };
    const { cloud, requests } = fakeCloud((request) => {
      const pathname = new URL(request.url).pathname;
      if (pathname.endsWith("/mcp-servers")) return { servers: [listedServer] };
      if (pathname.endsWith("/secrets")) return { secrets: [] };
      return { items: [] };
    });
    const answer = await listConfigurationMcpServers(cloud, ENVIRONMENT_ID);
    expect(answer.servers[0]?.updatedAt).toBe(1_800_000_000_000);
    expect(requests).toHaveLength(3);
    expect(requests.map((request) => new URL(request.url).pathname)).toContain(
      "/api/v3/environments/team%20%2F%20one/mcp-servers",
    );
  });
});
