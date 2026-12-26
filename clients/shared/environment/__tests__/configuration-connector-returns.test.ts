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
import { CONNECTOR_RETRY_LINK_CAPABILITY } from "@traycer/protocol/environment/connector-installs";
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

const GITHUB_LINK = {
  linkId: "3d9f1d7e-2bd3-4fe0-a2bb-baa594c0f4b3",
  ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
  revision: 7,
  installKey: `github:${"b".repeat(64)}`,
} as const;
function coded(statusCode: number, code: string, reason: string | undefined) {
  return {
    statusCode,
    error: "private remote copy",
    code,
    ...(reason === undefined ? {} : { reason }),
  };
}
const CAPABILITIES_HEADER = "x-traycer-host-capabilities";
const githubTarget = { ...target, provider: "github" } as const;
const githubSelection = {
  catalogueId: "github",
  part: "events",
  offer: { tools: null, events: "disconnected" },
  actionSnapshot: { tools: null, install: null },
  serverId: null,
  selectionVersion: "a".repeat(64),
} as const;
const githubSelectionWithoutVersion = {
  catalogueId: "github",
  part: "events",
  offer: { tools: null, events: "disconnected" },
  actionSnapshot: { tools: null, install: null },
  serverId: null,
} as const;
const githubPrepare = {
  attemptId: ATTEMPT_ID,
  challenge: PROOF,
  scheme: null,
  purpose: "install",
  selection: githubSelection,
} as const;
const githubAuthorize = {
  kind: "authorize",
  url: "https://github.com/apps/traycer/installations/new",
  launchNonce: PROOF,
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
      fixedMcpCatalogueIds: [],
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
        "github",
        true,
        null,
      ),
    ).resolves.toMatchObject({ provider: "github" });
    expect(requests).toHaveLength(2);

    const absent = fakeCloud(() => ({
      version: 1,
      providers: ["mcp"],
      fixedMcpCatalogueIds: [],
    }));
    await expect(
      requireConnectorReturnCapability(
        absent.cloud,
        ENVIRONMENT_ID,
        "github",
        true,
        null,
      ),
    ).rejects.toMatchObject({ kind: "unavailable" });
    expect(absent.requests).toHaveLength(1);
  });

  it("never admits GitHub through the generic MCP route, even when advertised", async () => {
    const { cloud, requests } = fakeCloud(() => ({
      version: 1,
      providers: ["github", "mcp"],
      fixedMcpCatalogueIds: ["github"],
    }));
    await expect(
      requireConnectorReturnCapability(
        cloud,
        ENVIRONMENT_ID,
        "mcp",
        true,
        "github",
      ),
    ).rejects.toMatchObject({ kind: "unavailable" });
    expect(requests).toHaveLength(0);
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
      "asana",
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
            fixedMcpCatalogueIds: ["asana"],
          }
        : { attemptId: ATTEMPT_ID, expiresAtMs: 1_800_000_000_000 },
    );
    const admission = await requireConnectorReturnCapability(
      configured.cloud,
      ENVIRONMENT_ID,
      "mcp",
      false,
      "asana",
    );
    await prepareConnectorReturn(admission, {
      attemptId: ATTEMPT_ID,
      challenge: PROOF,
      scheme: null,
      purpose: "tools",
      selection: {
        catalogueId: "asana",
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
    const githubSwitch = {
      kind: "github-switch",
      from: "octocat",
      to: "hubot",
      loss: { accounts: [], partial: [], requests: [], recognition: true },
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
      {
        provider: "linear",
        operation: "status",
        result: { kind: "github-accounts" },
      },
      { provider: "linear", operation: "status", result: githubSwitch },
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
      {
        provider: "linear",
        operation: "status",
        result: {
          kind: "connected",
          actionSnapshot: noStamps,
          githubLink: GITHUB_LINK,
        },
      },
      {
        provider: "mcp",
        operation: "status",
        result: {
          kind: "connected",
          actionSnapshot: noStamps,
          githubLink: GITHUB_LINK,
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

  it("projects GitHub's committed link separately from direct snapshots", async () => {
    const actionSnapshot = { tools: null, install: null };
    const { cloud, requests } = fakeCloud(() =>
      envelope(
        {
          kind: "connected",
          actionSnapshot,
          githubLink: { ...GITHUB_LINK, vendorAccountId: "private" },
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
      githubLink: GITHUB_LINK,
    });
    expect(requests).toHaveLength(1);
  });

  it("refuses a GitHub link that is not a committed stamp", async () => {
    for (const githubLink of [
      { ...GITHUB_LINK, linkId: "link-1" },
      { ...GITHUB_LINK, revision: 0 },
      { ...GITHUB_LINK, installKey: "00000000-0000-4000-8000-000000000001" },
      { ownershipGeneration: GITHUB_LINK.ownershipGeneration, revision: 7 },
    ]) {
      const { cloud, requests } = fakeCloud(() =>
        envelope(
          {
            kind: "connected",
            actionSnapshot: { tools: null, install: null },
            githubLink,
          },
          PHASE_ID,
        ),
      );
      await expect(
        readConnectorReturnStatus(
          cloud,
          { ...target, provider: "github" },
          { verifier: PROOF },
        ),
      ).rejects.toMatchObject({ kind: "unavailable" });
      expect(requests).toHaveLength(1);
    }
  });

  it("retains the verified Authn timestamp on the MCP server read", async () => {
    const listedServer = {
      ...MCP_SERVER_BODY.server,
      updatedAt: 1_800_000_000_000,
    };
    const { cloud, requests } = fakeCloud((request) => {
      const pathname = new URL(request.url).pathname;
      if (pathname.endsWith("/mcp-servers")) return { servers: [listedServer] };
      return { items: [] };
    });
    const answer = await listConfigurationMcpServers(cloud, ENVIRONMENT_ID);
    expect(answer.servers[0]?.updatedAt).toBe(1_800_000_000_000);
    expect(requests).toHaveLength(2);
    expect(requests.map((request) => new URL(request.url).pathname)).toContain(
      "/api/v3/environments/team%20%2F%20one/mcp-servers",
    );
  });
});

describe("GitHub connector return requests", () => {
  function otherAuthorize(url: string) {
    if (url.includes("/mcp/"))
      return {
        url: "https://mcp.example.test/authorize",
        authorizationEndpoint: "https://mcp.example.test/authorize",
      };
    if (url.includes("/linear/"))
      return { url: "https://linear.app/oauth/authorize" };
    if (url.includes("/teams/"))
      return {
        url: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
      };
    return {};
  }

  function githubResponder(request: EnvironmentTransportRequest): unknown {
    const operation = new URL(request.url).pathname.split("/").pop();
    switch (operation) {
      case "capabilities":
        return {
          version: 1,
          providers: ["github", "linear", "mcp", "teams"],
          fixedMcpCatalogueIds: [],
        };
      case "prepare":
        return { attemptId: ATTEMPT_ID, expiresAtMs: 1_800_000_000_000 };
      case "start":
        return envelope(
          { ...githubAuthorize, ...otherAuthorize(request.url) },
          PHASE_ID,
        );
      case "relaunch":
        return envelope(githubAuthorize, NEXT_PHASE_ID);
      case "preview":
        return envelope({ kind: "preview", workspaceLabel: "Team" }, PHASE_ID);
      default:
        return envelope({ kind: "waiting" }, PHASE_ID);
    }
  }

  it("sends the GitHub capability header on prepare and start only", async () => {
    const { cloud, requests } = fakeCloud(githubResponder);
    const admission = await requireConnectorReturnCapability(
      cloud,
      ENVIRONMENT_ID,
      "github",
      true,
      null,
    );
    await prepareConnectorReturn(admission, githubPrepare);
    await startConnectorReturn(admission, {
      attemptId: ATTEMPT_ID,
      verifier: PROOF,
    });
    await readConnectorReturnStatus(cloud, githubTarget, { verifier: PROOF });
    await cancelConnectorReturn(cloud, githubTarget, { verifier: PROOF });
    await redeemConnectorReturn(cloud, githubTarget, {
      verifier: PROOF,
      proof: { kind: "receipt", receipt: PROOF },
    });
    await chooseConnectorReturn(cloud, githubTarget, {
      verifier: PROOF,
      phaseId: PHASE_ID,
      choice: { kind: "github-switch" },
    });
    await relaunchConnectorReturn(cloud, githubTarget, {
      verifier: PROOF,
      phaseId: PHASE_ID,
    });
    await previewConnectorReturn(cloud, githubTarget, {
      verifier: PROOF,
      phaseId: PHASE_ID,
      code: "AB3D5FGH",
    });

    const headerByOperation = requests.map((request) => [
      new URL(request.url).pathname.split("/").pop(),
      request.headers[CAPABILITIES_HEADER],
    ]);
    expect(headerByOperation).toEqual([
      ["capabilities", undefined],
      [
        "prepare",
        `github-connect,github-account-list,${CONNECTOR_RETRY_LINK_CAPABILITY}`,
      ],
      [
        "start",
        `github-connect,github-account-list,${CONNECTOR_RETRY_LINK_CAPABILITY}`,
      ],
      ["status", undefined],
      ["cancel", undefined],
      ["redeem", undefined],
      ["choose", undefined],
      ["relaunch", undefined],
      ["preview", undefined],
    ]);
    expect(requests[1]?.body).toEqual(githubPrepare);
  });

  it.each([
    ["linear", CONNECTOR_RETRY_LINK_CAPABILITY],
    ["mcp", CONNECTOR_RETRY_LINK_CAPABILITY],
    ["teams", `teams-sign-in-first,${CONNECTOR_RETRY_LINK_CAPABILITY}`],
  ] as const)(
    "sends %s the capability header %s on prepare and start",
    async (provider, header) => {
      const { cloud, requests } = fakeCloud(githubResponder);
      const admission = await requireConnectorReturnCapability(
        cloud,
        ENVIRONMENT_ID,
        provider,
        false,
        null,
      );
      // A server somebody added signs in for its tools alone.
      const custom = provider === "mcp";
      await prepareConnectorReturn(admission, {
        ...githubPrepare,
        purpose: custom ? "tools" : "install",
        selection: {
          catalogueId: custom ? null : provider,
          part: custom ? "tools" : "events",
          offer: custom
            ? { tools: "disconnected", events: null }
            : { tools: null, events: "disconnected" },
          actionSnapshot: {
            tools: custom
              ? { serverId: PHASE_ID, updatedAt: "2026-12-12T08:30:00.000Z" }
              : null,
            install: null,
          },
          serverId: custom ? PHASE_ID : null,
        },
      });
      await startConnectorReturn(admission, {
        attemptId: ATTEMPT_ID,
        verifier: PROOF,
      });
      expect(
        requests.map((request) => request.headers[CAPABILITIES_HEADER]),
      ).toEqual([undefined, header, header]);
    },
  );

  it("refuses any GitHub selection but events or person before a second request", async () => {
    const { cloud, requests } = fakeCloud(githubResponder);
    const admission = await requireConnectorReturnCapability(
      cloud,
      ENVIRONMENT_ID,
      "github",
      true,
      null,
    );
    const serverId = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
    const refused = [
      {
        ...githubPrepare,
        purpose: "tools",
        selection: {
          catalogueId: "github",
          part: "tools",
          offer: { tools: "disconnected", events: null },
          actionSnapshot: {
            tools: { serverId, updatedAt: "2026-12-20T00:00:00.000Z" },
            install: null,
          },
          serverId,
        },
      },
      {
        ...githubPrepare,
        selection: { ...githubSelection, catalogueId: "linear" },
      },
      {
        ...githubPrepare,
        selection: githubSelectionWithoutVersion,
      },
    ] as const;
    for (const body of refused) {
      await expect(
        prepareConnectorReturn(admission, body),
      ).rejects.toMatchObject({ kind: "invalid" });
    }
    expect(requests).toHaveLength(1);
  });

  it.each([
    { loss: "a thrown transport", kind: "no_response" },
    { loss: "an HTTP 401", kind: "unauthorized" },
  ] as const)(
    "dispatches GitHub prepare and start exactly once after $loss",
    async ({ loss, kind }) => {
      for (const operation of ["prepare", "start"] as const) {
        const requests: EnvironmentTransportRequest[] = [];
        const cloud: EnvironmentCloud = {
          ...createEnvironmentCloud("fixture token"),
          transport: async (request) => {
            requests.push(request);
            if (request.url.endsWith("/capabilities"))
              return {
                status: 200,
                text: JSON.stringify(githubResponder(request)),
              };
            if (loss === "a thrown transport")
              throw new Error("opaque transport failure");
            return { status: 401, text: "" };
          },
        };
        const admission = await requireConnectorReturnCapability(
          cloud,
          ENVIRONMENT_ID,
          "github",
          true,
          null,
        );
        await expect(
          operation === "prepare"
            ? prepareConnectorReturn(admission, githubPrepare)
            : startConnectorReturn(admission, {
                attemptId: ATTEMPT_ID,
                verifier: PROOF,
              }),
        ).rejects.toMatchObject({ kind });
        expect(requests.map((request) => request.method)).toEqual([
          "GET",
          "POST",
        ]);
        expect(requests[1]?.url.endsWith(`/github/${operation}`)).toBe(true);
      }
    },
  );

  it("does not offer GitHub's installation page to a non-GitHub start", async () => {
    const { cloud, requests } = fakeCloud((request) =>
      request.url.endsWith("/capabilities")
        ? { version: 1, providers: ["linear"], fixedMcpCatalogueIds: [] }
        : envelope(githubAuthorize, PHASE_ID),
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

  it("reads a GitHub user's account list and switch question, dropping what it doesn't know", async () => {
    const loss = {
      accounts: ["octo-org"],
      partial: [{ accountLogin: "octocat", lost: 1, total: 3 }],
      requests: [],
      recognition: true,
    };
    for (const [result, read] of [
      [{ kind: "github-accounts", future: true }, { kind: "github-accounts" }],
      [
        {
          kind: "github-switch",
          from: "octocat",
          to: "hubot",
          loss: {
            ...loss,
            partial: [{ ...loss.partial[0], token: "private" }],
          },
        },
        { kind: "github-switch", from: "octocat", to: "hubot", loss },
      ],
    ] as const) {
      const { cloud } = fakeCloud(() => envelope(result, PHASE_ID));
      const answer = await redeemConnectorReturn(cloud, githubTarget, {
        verifier: PROOF,
        proof: { kind: "receipt", receipt: PROOF },
      });
      expect(answer.result).toEqual(read);
    }
  });

  it("allows only a GitHub choice on a GitHub attempt, never a Jira one", async () => {
    const { cloud, requests } = fakeCloud(() =>
      envelope({ kind: "waiting" }, PHASE_ID),
    );
    await expect(
      chooseConnectorReturn(cloud, githubTarget, {
        verifier: PROOF,
        phaseId: PHASE_ID,
        choice: { kind: "jira", cloudId: "cloud" },
      }),
    ).rejects.toMatchObject({ kind: "invalid" });
    await expect(
      chooseConnectorReturn(
        cloud,
        { ...target, provider: "jira" },
        {
          verifier: PROOF,
          phaseId: PHASE_ID,
          choice: { kind: "github-switch" },
        },
      ),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(0);
  });
});

describe("connector return server failures", () => {
  function failingAfterCapabilities(
    provider: "github" | "linear",
    status: number,
    body: unknown,
  ): { cloud: EnvironmentCloud; requests: EnvironmentTransportRequest[] } {
    const requests: EnvironmentTransportRequest[] = [];
    return {
      requests,
      cloud: {
        ...createEnvironmentCloud("fixture token"),
        transport: async (request) => {
          requests.push(request);
          return request.url.endsWith("/capabilities")
            ? {
                status: 200,
                text: JSON.stringify({
                  version: 1,
                  providers: [provider],
                  fixedMcpCatalogueIds: [],
                }),
              }
            : { status, text: JSON.stringify(body) };
        },
      },
    };
  }
  const linearPrepare = {
    ...githubPrepare,
    selection: {
      catalogueId: "linear",
      part: "events",
      offer: { tools: null, events: "disconnected" },
      actionSnapshot: { tools: null, install: null },
      serverId: null,
    },
  } as const;
  const start = { attemptId: ATTEMPT_ID, verifier: PROOF };

  it.each([
    {
      operation: "prepare",
      status: 503,
      body: coded(503, "internal_error", undefined),
    },
    {
      operation: "start",
      status: 503,
      body: coded(503, "internal_error", undefined),
    },
    { operation: "prepare", status: 503, body: { code: "internal_error" } },
    { operation: "start", status: 503, body: { code: "internal_error" } },
    { operation: "prepare", status: 503, body: null },
    { operation: "start", status: 503, body: null },
    {
      operation: "start",
      status: 502,
      body: coded(502, "bad_gateway", undefined),
    },
  ] as const)(
    "reports a GitHub $operation answered $status as plain unavailable, not as a typed refusal",
    async ({ operation, status, body }) => {
      const { cloud, requests } = failingAfterCapabilities(
        "github",
        status,
        body,
      );
      const admission = await requireConnectorReturnCapability(
        cloud,
        ENVIRONMENT_ID,
        "github",
        true,
        null,
      );
      const failure = await (
        operation === "prepare"
          ? prepareConnectorReturn(admission, githubPrepare)
          : startConnectorReturn(admission, start)
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(EnvironmentCloudError);
      expect(failure).not.toBeInstanceOf(ConnectorReturnRefusal);
      expect(failure).toMatchObject({ kind: "unavailable" });
      expect(requests.map((request) => request.method)).toEqual([
        "GET",
        "POST",
      ]);
      expect(new URL(requests[1]?.url ?? "https://invalid").pathname).toBe(
        `/api/v3/environments/team%20%2F%20one/connector-returns/github/${operation}`,
      );
    },
  );

  it.each(["prepare", "start"] as const)(
    "keeps a coded GitHub %s refusal below 500 typed",
    async (operation) => {
      const { cloud, requests } = failingAfterCapabilities(
        "github",
        409,
        coded(409, "revision_conflict", "selection_changed"),
      );
      const admission = await requireConnectorReturnCapability(
        cloud,
        ENVIRONMENT_ID,
        "github",
        true,
        null,
      );
      const failure = await (
        operation === "prepare"
          ? prepareConnectorReturn(admission, githubPrepare)
          : startConnectorReturn(admission, start)
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ConnectorReturnRefusal);
      expect(failure).toMatchObject({
        code: "revision_conflict",
        reason: "selection_changed",
      });
      expect(requests).toHaveLength(2);
    },
  );

  it.each(["prepare", "start"] as const)(
    "keeps a coded non-GitHub %s 503 typed with its code",
    async (operation) => {
      const { cloud, requests } = failingAfterCapabilities(
        "linear",
        503,
        coded(503, "internal_error", undefined),
      );
      const admission = await requireConnectorReturnCapability(
        cloud,
        ENVIRONMENT_ID,
        "linear",
        false,
        null,
      );
      const failure = await (
        operation === "prepare"
          ? prepareConnectorReturn(admission, linearPrepare)
          : startConnectorReturn(admission, start)
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ConnectorReturnRefusal);
      expect(failure).toMatchObject({
        kind: "unavailable",
        code: "internal_error",
        reason: null,
      });
      expect(requests).toHaveLength(2);
    },
  );

  it("keeps a coded 503 on a GitHub status read typed", async () => {
    const { cloud, requests } = failingAfterCapabilities(
      "github",
      503,
      coded(503, "internal_error", undefined),
    );
    const failure = await readConnectorReturnStatus(cloud, githubTarget, {
      verifier: PROOF,
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ConnectorReturnRefusal);
    expect(failure).toMatchObject({ code: "internal_error" });
    expect(requests).toHaveLength(1);
  });
});

describe("GitHub refusal labels", () => {
  const mismatch = {
    kind: "refused",
    code: "github_identity_mismatch",
    reason: null,
    linkedLogin: "traycer-ai",
  } as const;
  const ownerRequired = {
    kind: "refused",
    code: "github_owner_required",
    reason: null,
    accountLogin: "traycerai",
  } as const;
  const bare = (result: { code: string; reason: string | null }) => ({
    kind: "refused",
    code: result.code,
    reason: result.reason,
  });

  it.each([
    { operation: "redeem", result: mismatch },
    { operation: "redeem", result: ownerRequired },
    { operation: "choose", result: mismatch },
    { operation: "choose", result: ownerRequired },
  ] as const)(
    "keeps the $result.code label returned by GitHub $operation",
    async ({ operation, result }) => {
      const { cloud } = fakeCloud(() => envelope(result, PHASE_ID));
      const answer =
        operation === "redeem"
          ? await redeemConnectorReturn(cloud, githubTarget, {
              verifier: PROOF,
              proof: { kind: "receipt", receipt: PROOF },
            })
          : await chooseConnectorReturn(cloud, githubTarget, {
              verifier: PROOF,
              phaseId: PHASE_ID,
              choice: { kind: "github-another" },
            });
      expect(answer.result).toEqual(result);
    },
  );

  it("drops the label from every other GitHub operation and keeps the refusal", async () => {
    for (const result of [mismatch, ownerRequired]) {
      const { cloud } = fakeCloud(() => envelope(result, PHASE_ID));
      const answers = [
        await readConnectorReturnStatus(cloud, githubTarget, {
          verifier: PROOF,
        }),
        await cancelConnectorReturn(cloud, githubTarget, { verifier: PROOF }),
        await previewConnectorReturn(cloud, githubTarget, {
          verifier: PROOF,
          phaseId: PHASE_ID,
          code: "AB3D5FGH",
        }),
      ];
      for (const answer of answers) {
        expect(answer.result).toEqual(bare(result));
        expect(JSON.stringify(answer)).not.toContain("traycer");
      }
    }
  });

  it("drops the label from a non-GitHub provider's refusal", async () => {
    const { cloud } = fakeCloud(() => envelope(mismatch, PHASE_ID));
    const answer = await redeemConnectorReturn(cloud, target, {
      verifier: PROOF,
      proof: { kind: "receipt", receipt: PROOF },
    });
    expect(answer.result).toEqual(bare(mismatch));
  });

  it("keeps the accounts, the place and the approval link of a service's refusal", async () => {
    const refusal = {
      kind: "refused",
      code: "connector_provider_refused",
      reason: "app_not_installed",
      workspaceLabel: "Acme",
      approvalUrl: "https://pagerduty.example/install",
      accounts: { signedIn: "globex", connected: "acme" },
    };
    const { cloud } = fakeCloud(() => envelope(refusal, PHASE_ID));
    const answer = await redeemConnectorReturn(cloud, target, {
      verifier: PROOF,
      proof: { kind: "receipt", receipt: PROOF },
    });
    expect(answer.result).toEqual(refusal);
  });

  it("keeps the refusal when the label is misplaced or not a GitHub login", async () => {
    for (const result of [
      { ...mismatch, accountLogin: "traycerai" },
      { ...ownerRequired, linkedLogin: "traycerai" },
      { ...mismatch, code: "github_owner_required", accountLogin: undefined },
      { ...mismatch, code: "connector_access_denied" },
      { ...mismatch, linkedLogin: "https://github.com/traycerai" },
      { ...mismatch, linkedLogin: "-leading" },
      { ...ownerRequired, accountLogin: "has space" },
      { ...ownerRequired, accountLogin: "a".repeat(40) },
    ]) {
      const { cloud } = fakeCloud(() => envelope(result, PHASE_ID));
      const answer = await redeemConnectorReturn(cloud, githubTarget, {
        verifier: PROOF,
        proof: { kind: "receipt", receipt: PROOF },
      });
      expect(answer.result.kind).toBe("refused");
      expect(answer.result).toMatchObject({ code: result.code });
      expect(JSON.stringify(answer.result)).not.toContain("github.com/");
      expect(JSON.stringify(answer.result)).not.toContain("has space");
      expect(JSON.stringify(answer.result)).not.toContain("leading");
    }
  });
});
