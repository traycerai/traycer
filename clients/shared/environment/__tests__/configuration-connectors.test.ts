import { describe, expect, it } from "vitest";
import {
  ConnectorStartRefusal,
  ConnectorRevisionConflictError,
  configurationGithubPressResult,
  disconnectConfigurationGithubAccount,
  disconnectConfigurationConnectorService,
  isDirectStartProvider,
  listConfigurationConnectors,
  listConfigurationConnectorInstalls,
  listConfigurationConnectorProviders,
  startConfigurationGithubConnect,
  startConfigurationConnectorInstall,
  unlinkConfigurationGithubPerson,
} from "../configuration-connectors";
import type { GithubConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  EnvironmentCloudError,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
  type EnvironmentTransportRequest,
} from "../environment-cloud";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const ENVIRONMENT_ID = "team-a";
const MCP_SERVER_ID = "550e8400-e29b-41d4-a716-446655440000";
const INSTALL_KEY = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OWNERSHIP_GENERATION = "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b";
const GITHUB_LINK_ID = "3d9f1d7e-2bd3-4fe0-a2bb-baa594c0f4b3";
const GITHUB_PRESS_ID = "b7ef6b57-a84b-4c89-9b97-05a08e01b01a";
const SELECTION_VERSION = "a".repeat(64);
const UPDATED_AT = "2026-12-12T08:30:00.000Z";
const toolsSnapshot = {
  serverId: MCP_SERVER_ID,
  updatedAt: UPDATED_AT,
} as const;
const installSnapshot = {
  installKey: INSTALL_KEY,
  ownershipGeneration: OWNERSHIP_GENERATION,
  credentialRevision: 3,
} as const;
const OTHER_SERVER_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const noSnapshot = { tools: null, install: null } as const;
const githubSnapshot = { tools: toolsSnapshot, install: null } as const;
const githubAccount = {
  linkId: GITHUB_LINK_ID,
  installKey: `github:${"b".repeat(64)}`,
  ownershipGeneration: OWNERSHIP_GENERATION,
  revision: 4,
  accountLogin: "traycerai",
  accountType: "Organization",
  status: "connected",
  statusReason: null,
  repositorySelection: "selected",
  repositoryCount: 3,
  manageUrl:
    "https://github.com/organizations/traycerai/settings/installations/1",
  toolsServerId: null,
} as const;
const githubConnector: GithubConnectorSummary = {
  catalogueId: "github",
  tools: null,
  events: { kind: "github_accounts", status: "connected", installs: [] },
  actionSnapshot: { tools: null, install: null },
  github: {
    selectionVersion: SELECTION_VERSION,
    personLinked: true,
    accounts: [githubAccount],
  },
} as const;
const install = {
  id: "github:installation:opaque-7f4c",
  environmentId: ENVIRONMENT_ID,
  provider: "github",
  vendorAccountId: null,
  vendorAccountLabel: null,
  botAddress: null,
  status: "connected",
  statusReason: null,
} as const;
const slackInstall = {
  ...install,
  id: MCP_SERVER_ID,
  provider: "slack",
  botAddress: null,
} as const;
const slackActionSnapshot = {
  tools: toolsSnapshot,
  install: {
    installKey: MCP_SERVER_ID,
    ownershipGeneration: OWNERSHIP_GENERATION,
    credentialRevision: 3,
  },
} as const;

function cloudAnswering(
  status: number,
  body: unknown,
): {
  readonly cloud: EnvironmentCloud;
  readonly requests: EnvironmentTransportRequest[];
} {
  const requests: EnvironmentTransportRequest[] = [];
  const cloud = createEnvironmentCloud("fixture bearer");
  return {
    cloud: {
      ...cloud,
      transport: async (request) => {
        requests.push(request);
        return { status, text: JSON.stringify(body) };
      },
    },
    requests,
  };
}

function cloudReturning(body: unknown): {
  readonly cloud: EnvironmentCloud;
  readonly requests: EnvironmentTransportRequest[];
} {
  return cloudAnswering(200, body);
}

describe("listConfigurationConnectorInstalls", () => {
  it("requests the scoped install list and preserves opaque ids and status", async () => {
    const install = {
      id: "github:installation:opaque-7f4c",
      environmentId: ENVIRONMENT_ID,
      provider: "github",
      vendorAccountId: null,
      vendorAccountLabel: null,
      botAddress: null,
      status: "awaiting_approval",
      statusReason: "approval pending",
    } as const;
    const { cloud, requests } = cloudReturning({
      futurePage: true,
      installs: [{ ...install, futureInstallFact: true }],
    });

    const answer = await listConfigurationConnectorInstalls(
      cloud,
      ENVIRONMENT_ID,
    );

    expect(answer).toEqual({ installs: [install] });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(new URL(requests[0]?.url ?? "https://invalid").pathname).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs`,
    );
    expect(requests[0]?.body).toBeNull();
  });

  it("refuses a list row that names another environment", async () => {
    const { cloud, requests } = cloudReturning({
      installs: [
        {
          id: "github:installation:opaque-7f4c",
          environmentId: "team-b",
          provider: "github",
          vendorAccountId: null,
          vendorAccountLabel: null,
          botAddress: "opaque-canonical-address",
          status: "connected",
          statusReason: null,
        },
      ],
    });

    const failure = await listConfigurationConnectorInstalls(
      cloud,
      ENVIRONMENT_ID,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(1);
  });
});

describe("listConfigurationConnectorProviders", () => {
  it("requests the environment-scoped provider list and preserves server ids", async () => {
    const providers = [{ id: "github" }, { id: "webhook" }];
    const { cloud, requests } = cloudReturning({
      futurePage: true,
      providers: providers.map((provider) => ({
        ...provider,
        futureProviderFact: true,
      })),
    });

    const answer = await listConfigurationConnectorProviders(
      cloud,
      ENVIRONMENT_ID,
    );

    expect(answer.providers).toEqual(providers);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(new URL(requests[0]?.url ?? "https://invalid").pathname).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-install-providers`,
    );
    expect(requests[0]?.body).toBeNull();
  });

  it("accepts an empty server-supplied provider list", async () => {
    const { cloud } = cloudReturning({ providers: [] });

    await expect(
      listConfigurationConnectorProviders(cloud, ENVIRONMENT_ID),
    ).resolves.toEqual({ providers: [] });
  });
});

describe("listConfigurationConnectors", () => {
  it("reads GitHub selections, offered tools, and hidden Slack snapshots from the scoped route", async () => {
    const response = {
      connectors: [
        {
          catalogueId: "github",
          tools: {
            status: "connected",
            serverId: MCP_SERVER_ID,
            futureToolsFact: true,
          },
          events: {
            kind: "managed_elsewhere",
            status: "connected",
            installs: [],
          },
          actionSnapshot: githubSnapshot,
          futureConnectorFact: true,
        },
        {
          catalogueId: "linear",
          tools: { status: "disconnected", serverId: null },
          events: null,
          actionSnapshot: noSnapshot,
        },
        {
          catalogueId: "slack",
          tools: null,
          events: { status: "connected", installs: [slackInstall] },
          actionSnapshot: slackActionSnapshot,
        },
      ],
    } as const;
    const { cloud, requests } = cloudReturning({
      ...response,
      futurePage: true,
      connectors: response.connectors.map((connector) => ({
        ...connector,
        events:
          connector.events === null
            ? null
            : {
                ...connector.events,
                futureEventsFact: true,
                installs: connector.events.installs.map((row) => ({
                  ...row,
                  futureInstallFact: true,
                })),
              },
      })),
    });

    await expect(
      listConfigurationConnectors(cloud, ENVIRONMENT_ID),
    ).resolves.toEqual({
      connectors: [
        {
          catalogueId: "github",
          tools: { status: "connected", serverId: MCP_SERVER_ID },
          events: {
            kind: "managed_elsewhere",
            status: "connected",
            installs: [],
          },
          actionSnapshot: githubSnapshot,
        },
        {
          catalogueId: "linear",
          tools: { status: "disconnected", serverId: null },
          events: null,
          actionSnapshot: noSnapshot,
        },
        {
          catalogueId: "slack",
          tools: null,
          events: { status: "connected", installs: [slackInstall] },
          actionSnapshot: slackActionSnapshot,
        },
      ],
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(new URL(requests[0]?.url ?? "https://invalid").pathname).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-services`,
    );
    expect(requests[0]?.headers["x-traycer-host-capabilities"]).toBe(
      "github-connect",
    );
    expect(requests[0]?.body).toBeNull();
  });

  it("reads account-list summaries and strips additive response fields", async () => {
    const { cloud, requests } = cloudReturning({
      futurePage: true,
      connectors: [
        {
          ...githubConnector,
          futureConnectorFact: true,
          github: {
            ...githubConnector.github,
            futureGithubFact: true,
            accounts: [{ ...githubAccount, futureAccountFact: true }],
          },
        },
      ],
    });

    await expect(
      listConfigurationConnectors(cloud, ENVIRONMENT_ID),
    ).resolves.toEqual({ connectors: [githubConnector] });
    expect(requests[0]?.headers["x-traycer-host-capabilities"]).toBe(
      "github-connect",
    );
  });

  it("refuses a direct Slack install from another environment after reading its matching snapshot", async () => {
    const { cloud, requests } = cloudReturning({
      connectors: [
        {
          catalogueId: "slack",
          tools: { status: "connected", serverId: MCP_SERVER_ID },
          events: {
            status: "connected",
            installs: [{ ...slackInstall, environmentId: "team-b" }],
          },
          actionSnapshot: slackActionSnapshot,
        },
      ],
    });

    const failure = await listConfigurationConnectors(
      cloud,
      ENVIRONMENT_ID,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(1);
  });

  it("refuses a combined row that omits its action snapshot", async () => {
    const { cloud, requests } = cloudReturning({
      connectors: [
        {
          catalogueId: "github",
          tools: { status: "connected", serverId: MCP_SERVER_ID },
          events: null,
        },
      ],
    });

    const failure = await listConfigurationConnectors(
      cloud,
      ENVIRONMENT_ID,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "unavailable" });
    expect(requests).toHaveLength(1);
  });

  it("masks a removed environment as not readable", async () => {
    const { cloud, requests } = cloudAnswering(404, {
      code: "environment_not_found",
    });

    const failure = await listConfigurationConnectors(
      cloud,
      ENVIRONMENT_ID,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({
      kind: "not_readable",
      message: "Could not read connectors.",
    });
    expect(requests).toHaveLength(1);
  });

  it("keeps an unrelated 404 code invalid", async () => {
    const { cloud, requests } = cloudAnswering(404, { code: "not_found" });

    const failure = await listConfigurationConnectors(
      cloud,
      ENVIRONMENT_ID,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(1);
  });

  it.each([
    {
      catalogueId: "github",
      tools: null,
      events: null,
      actionSnapshot: noSnapshot,
    },
    {
      catalogueId: "github",
      tools: { status: "connected", serverId: MCP_SERVER_ID },
      events: null,
      actionSnapshot: {
        tools: { ...toolsSnapshot, serverId: OTHER_SERVER_ID },
        install: null,
      },
    },
    {
      catalogueId: "github",
      tools: null,
      events: { status: "connected", installs: [] },
      actionSnapshot: noSnapshot,
    },
    {
      catalogueId: "slack",
      tools: null,
      events: { status: "disconnected", installs: [slackInstall] },
      actionSnapshot: slackActionSnapshot,
    },
    {
      catalogueId: "slack",
      tools: null,
      events: {
        status: "connected",
        installs: [slackInstall, { ...slackInstall, id: OTHER_SERVER_ID }],
      },
      actionSnapshot: slackActionSnapshot,
    },
    {
      catalogueId: "slack",
      tools: { status: "disconnected", serverId: null },
      events: { status: "connected", installs: [slackInstall] },
      actionSnapshot: slackActionSnapshot,
    },
  ])(
    "rejects a combined row that violates its offered-part or event contract",
    async (connector) => {
      const { cloud, requests } = cloudReturning({ connectors: [connector] });

      const failure = await listConfigurationConnectors(
        cloud,
        ENVIRONMENT_ID,
      ).then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(EnvironmentCloudError);
      expect(failure).toMatchObject({ kind: "unavailable" });
      expect(requests).toHaveLength(1);
    },
  );
});

const githubInstallStartUrl =
  "https://github.com/apps/traycer/installations/new?state=opaque";
const githubPersonLinkUrl =
  "https://github.com/login/oauth/authorize?state=opaque";

describe("GitHub account actions", () => {
  it("posts the install press with its app origin, press id, and rendered selection version", async () => {
    const { cloud, requests } = cloudReturning({
      url: githubInstallStartUrl,
      pressId: GITHUB_PRESS_ID,
      expiresAtMs: 1_800_000_000_000,
    });

    await expect(
      startConfigurationGithubConnect(
        cloud,
        ENVIRONMENT_ID,
        { pressId: GITHUB_PRESS_ID, purpose: "install" },
        githubConnector,
      ),
    ).resolves.toEqual({
      url: githubInstallStartUrl,
      pressId: GITHUB_PRESS_ID,
      expiresAtMs: 1_800_000_000_000,
    });
    expect(requests).toHaveLength(1);
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/start`,
    );
    expect(requests[0]?.body).toEqual({
      origin: "app",
      selectionVersion: SELECTION_VERSION,
      pressId: GITHUB_PRESS_ID,
      actionSnapshot: { tools: null, install: null },
    });
    expect(requests[0]?.headers["x-traycer-host-capabilities"]).toBe(
      "github-connect",
    );
  });

  it("posts person-link as a distinct app purpose with exact press correlation", async () => {
    const { cloud, requests } = cloudReturning({
      url: githubPersonLinkUrl,
      pressId: GITHUB_PRESS_ID,
      expiresAtMs: 1_800_000_000_000,
    });

    await expect(
      startConfigurationGithubConnect(
        cloud,
        ENVIRONMENT_ID,
        { pressId: GITHUB_PRESS_ID, purpose: "person-link" },
        githubConnector,
      ),
    ).resolves.toMatchObject({
      pressId: GITHUB_PRESS_ID,
      url: githubPersonLinkUrl,
    });
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/person-link/start`,
    );
    expect(requests[0]?.body).toEqual({
      origin: "app",
      selectionVersion: SELECTION_VERSION,
      pressId: GITHUB_PRESS_ID,
    });
    expect(requests[0]?.headers["x-traycer-host-capabilities"]).toBe(
      "github-connect",
    );
  });

  it("rejects a non-GitHub destination from the dedicated start route", async () => {
    const { cloud, requests } = cloudReturning({
      url: "https://github.com.attacker.test/apps/install",
      pressId: GITHUB_PRESS_ID,
      expiresAtMs: 1_800_000_000_000,
    });
    const failure = await startConfigurationGithubConnect(
      cloud,
      ENVIRONMENT_ID,
      { pressId: GITHUB_PRESS_ID, purpose: "install" },
      githubConnector,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "unavailable" });
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/start`,
    );
  });

  it("surfaces a stale selection version as the revision conflict code", async () => {
    const { cloud, requests } = cloudAnswering(409, {
      code: "revision_conflict",
    });
    const failure = await startConfigurationGithubConnect(
      cloud,
      ENVIRONMENT_ID,
      { pressId: GITHUB_PRESS_ID, purpose: "install" },
      githubConnector,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ConnectorRevisionConflictError);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toMatchObject({
      selectionVersion: SELECTION_VERSION,
      pressId: GITHUB_PRESS_ID,
    });
  });

  it.each([
    { purpose: "install", route: "start" },
    { purpose: "person-link", route: "person-link/start" },
  ] as const)(
    "preserves connector_app_update_required for the $purpose start",
    async ({ purpose, route }) => {
      const { cloud, requests } = cloudAnswering(409, {
        code: "connector_app_update_required",
      });
      const failure = await startConfigurationGithubConnect(
        cloud,
        ENVIRONMENT_ID,
        { pressId: GITHUB_PRESS_ID, purpose },
        githubConnector,
      ).then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(ConnectorStartRefusal);
      expect(failure).toMatchObject({
        code: "connector_app_update_required",
      });
      expect(requests).toHaveLength(1);
      expect(requestPath(requests[0]?.url)).toBe(
        `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/${route}`,
      );
    },
  );

  it.each([
    { purpose: "install", route: "start" },
    { purpose: "person-link", route: "person-link/start" },
  ] as const)(
    "rejects a 503 internal_error on the GitHub $purpose start as unavailable, not as a start refusal",
    async ({ purpose, route }) => {
      const { cloud, requests } = cloudAnswering(503, {
        code: "internal_error",
      });
      const failure = await startConfigurationGithubConnect(
        cloud,
        ENVIRONMENT_ID,
        { pressId: GITHUB_PRESS_ID, purpose },
        githubConnector,
      ).then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(EnvironmentCloudError);
      expect(failure).not.toBeInstanceOf(ConnectorStartRefusal);
      expect(failure).toMatchObject({ kind: "unavailable" });
      expect(requests).toHaveLength(1);
      expect(requestPath(requests[0]?.url)).toBe(
        `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/${route}`,
      );
    },
  );

  it("reads status and cancellation by exact press id and purpose", async () => {
    const personLinkPressId = "ad7c18b0-4db3-41a3-aebd-88ac3b7a9168";
    const requests: EnvironmentTransportRequest[] = [];
    const origin = createEnvironmentCloud("fixture bearer");
    const cloud: EnvironmentCloud = {
      ...origin,
      transport: async (request) => {
        requests.push(request);
        const operation = new URL(request.url).pathname.split("/").at(-1);
        return {
          status: 200,
          text: JSON.stringify(
            operation === "status"
              ? {
                  pressId: GITHUB_PRESS_ID,
                  purpose: "install",
                  result: { kind: "pending" },
                }
              : {
                  pressId: personLinkPressId,
                  purpose: "person-link",
                  result: { kind: "cancelled" },
                },
          ),
        };
      },
    };

    await expect(
      configurationGithubPressResult(
        cloud,
        ENVIRONMENT_ID,
        { pressId: GITHUB_PRESS_ID, purpose: "install" },
        "status",
      ),
    ).resolves.toEqual({ kind: "pending" });
    await expect(
      configurationGithubPressResult(
        cloud,
        ENVIRONMENT_ID,
        { pressId: personLinkPressId, purpose: "person-link" },
        "cancel",
      ),
    ).resolves.toEqual({ kind: "cancelled" });

    expect(requests.map((request) => requestPath(request.url))).toEqual([
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/presses/${GITHUB_PRESS_ID}/status`,
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/presses/${personLinkPressId}/cancel`,
    ]);
    expect(requests.map((request) => request.body)).toEqual([
      {},
      { purpose: "person-link" },
    ]);
  });

  it("returns the exact committed tuple for an install press status", async () => {
    const committed = {
      kind: "connected",
      linkId: GITHUB_LINK_ID,
      installKey: `github:${"c".repeat(64)}`,
      ownershipGeneration: OWNERSHIP_GENERATION,
      revision: 5,
    } as const;
    const { cloud, requests } = cloudReturning({
      pressId: GITHUB_PRESS_ID,
      purpose: "install",
      result: committed,
    });

    await expect(
      configurationGithubPressResult(
        cloud,
        ENVIRONMENT_ID,
        { pressId: GITHUB_PRESS_ID, purpose: "install" },
        "status",
      ),
    ).resolves.toEqual(committed);
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/presses/${GITHUB_PRESS_ID}/status`,
    );
    expect(requests[0]?.body).toEqual({});
  });

  it("refuses a press result belonging to the other purpose", async () => {
    const { cloud, requests } = cloudReturning({
      pressId: GITHUB_PRESS_ID,
      purpose: "person-link",
      result: { kind: "linked" },
    });
    const failure = await configurationGithubPressResult(
      cloud,
      ENVIRONMENT_ID,
      { pressId: GITHUB_PRESS_ID, purpose: "install" },
      "status",
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(1);
  });

  it("refuses a press result belonging to another press id", async () => {
    const { cloud, requests } = cloudReturning({
      pressId: "ad7c18b0-4db3-41a3-aebd-88ac3b7a9168",
      purpose: "install",
      result: { kind: "pending" },
    });
    const failure = await configurationGithubPressResult(
      cloud,
      ENVIRONMENT_ID,
      { pressId: GITHUB_PRESS_ID, purpose: "install" },
      "status",
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(1);
  });

  it("disconnects one account with its link id, generation, and revision", async () => {
    const { cloud, requests } = cloudReturning({ status: "disconnected" });

    await expect(
      disconnectConfigurationGithubAccount(
        cloud,
        ENVIRONMENT_ID,
        githubAccount,
      ),
    ).resolves.toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/links/${GITHUB_LINK_ID}/disconnect`,
    );
    expect(requests[0]?.body).toEqual({
      ownershipGeneration: OWNERSHIP_GENERATION,
      revision: 4,
    });
  });

  it("reports a per-account disconnect revision conflict without retrying", async () => {
    const { cloud, requests } = cloudAnswering(409, {
      code: "revision_conflict",
    });
    const failure = await disconnectConfigurationGithubAccount(
      cloud,
      ENVIRONMENT_ID,
      githubAccount,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ConnectorRevisionConflictError);
    expect(requests).toHaveLength(1);
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/links/${GITHUB_LINK_ID}/disconnect`,
    );
    expect(requests[0]?.body).toEqual({
      ownershipGeneration: OWNERSHIP_GENERATION,
      revision: 4,
    });
  });

  it("unlinks the viewer's identity with the rendered selection version", async () => {
    const { cloud, requests } = cloudReturning({ status: "unlinked" });

    await expect(
      unlinkConfigurationGithubPerson(cloud, ENVIRONMENT_ID, SELECTION_VERSION),
    ).resolves.toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/person-link/unlink`,
    );
    expect(requests[0]?.body).toEqual({ selectionVersion: SELECTION_VERSION });
  });

  it("uses the settings refusal message for a stale unlink", async () => {
    const { cloud, requests } = cloudAnswering(409, {
      code: "revision_conflict",
    });
    const failure = await unlinkConfigurationGithubPerson(
      cloud,
      ENVIRONMENT_ID,
      SELECTION_VERSION,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ConnectorRevisionConflictError);
    expect(failure).toMatchObject({ message: SETTINGS_REFUSED_MESSAGE });
    expect(requests).toHaveLength(1);
  });

  it("uses the settings refusal message when sign-in changes during unlink", async () => {
    const requests: EnvironmentTransportRequest[] = [];
    let signedIn = true;
    const origin = createEnvironmentCloud("fixture bearer");
    const cloud: EnvironmentCloud = {
      ...origin,
      onOriginSignIn: () => signedIn,
      transport: async (request) => {
        requests.push(request);
        signedIn = false;
        return { status: 200, text: JSON.stringify({ status: "unlinked" }) };
      },
    };
    const failure = await unlinkConfigurationGithubPerson(
      cloud,
      ENVIRONMENT_ID,
      SELECTION_VERSION,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({
      kind: "no_response",
      message: SETTINGS_REFUSED_MESSAGE,
    });
    expect(requests).toHaveLength(1);
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/github/person-link/unlink`,
    );
  });
});

const slackStartUrl = "https://slack.com/oauth/v2/authorize?scope=commands";
const serviceSnapshot = {
  tools: toolsSnapshot,
  install: installSnapshot,
} as const;

function requestPath(url: string | undefined): string {
  return new URL(url ?? "https://invalid").pathname;
}

describe("connector service actions", () => {
  it("posts the combined snapshot on Slack start and returns only the page", async () => {
    const { cloud, requests } = cloudAnswering(200, { url: slackStartUrl });

    await expect(
      startConfigurationConnectorInstall(
        cloud,
        ENVIRONMENT_ID,
        "slack",
        serviceSnapshot,
      ),
    ).resolves.toEqual({ url: slackStartUrl });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/slack/start`,
    );
    expect(requests[0]?.body).toEqual({ actionSnapshot: serviceSnapshot });
  });

  it("refuses a start answer that is not the authorization page", async () => {
    const { cloud, requests } = cloudAnswering(200, { kind: "connected" });

    const failure = await startConfigurationConnectorInstall(
      cloud,
      ENVIRONMENT_ID,
      "slack",
      serviceSnapshot,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "unavailable" });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toEqual({ actionSnapshot: serviceSnapshot });
  });

  it("does not post a snapshot the start schema refuses", async () => {
    const { cloud, requests } = cloudAnswering(200, { url: slackStartUrl });

    const failure = await startConfigurationConnectorInstall(
      cloud,
      ENVIRONMENT_ID,
      "slack",
      {
        tools: { serverId: "not-a-uuid", updatedAt: UPDATED_AT },
        install: null,
      },
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({
      kind: "invalid",
      message: "Couldn't connect. Try again.",
    });
    expect(requests).toHaveLength(0);
  });

  it("posts the combined snapshot once to the service disconnect route", async () => {
    const { cloud, requests } = cloudAnswering(200, {
      status: "disconnected",
    });

    await disconnectConfigurationConnectorService(
      cloud,
      ENVIRONMENT_ID,
      "github",
      githubSnapshot,
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-services/github/disconnect`,
    );
    expect(requests[0]?.body).toEqual({ actionSnapshot: githubSnapshot });
    expect(
      requests.some((request) =>
        requestPath(request.url).includes("/connector-installs/"),
      ),
    ).toBe(false);
  });

  it("does not post a stale snapshot again after revision_conflict", async () => {
    const attempts: readonly {
      readonly snapshot: typeof serviceSnapshot | typeof githubSnapshot;
      readonly message: string;
      readonly run: (cloud: EnvironmentCloud) => Promise<unknown>;
    }[] = [
      {
        snapshot: serviceSnapshot,
        message: "Couldn't connect. Try again.",
        run: (cloud) =>
          startConfigurationConnectorInstall(
            cloud,
            ENVIRONMENT_ID,
            "slack",
            serviceSnapshot,
          ),
      },
      {
        snapshot: githubSnapshot,
        message: "Couldn't disconnect. Try again.",
        run: (cloud) =>
          disconnectConfigurationConnectorService(
            cloud,
            ENVIRONMENT_ID,
            "github",
            githubSnapshot,
          ),
      },
    ];

    for (const attempt of attempts) {
      const { cloud, requests } = cloudAnswering(409, {
        code: "revision_conflict",
      });
      const failure = await attempt.run(cloud).then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(ConnectorRevisionConflictError);
      expect(failure).toMatchObject({
        kind: "invalid",
        message: attempt.message,
      });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.body).toEqual({ actionSnapshot: attempt.snapshot });
    }
  });

  it.each([
    [
      "connect",
      "Could not connect this connector.",
      (cloud: EnvironmentCloud) =>
        startConfigurationConnectorInstall(
          cloud,
          ENVIRONMENT_ID,
          "slack",
          serviceSnapshot,
        ),
      slackStartUrl,
    ],
    [
      "disconnect",
      "Could not disconnect this connector.",
      (cloud: EnvironmentCloud) =>
        disconnectConfigurationConnectorService(
          cloud,
          ENVIRONMENT_ID,
          "github",
          githubSnapshot,
        ),
      null,
    ],
  ] as const)(
    "does not accept a %s answer after the sign-in changes",
    async (_name, message, run, url) => {
      const requests: EnvironmentTransportRequest[] = [];
      let signedIn = true;
      const origin = createEnvironmentCloud("fixture bearer");
      const cloud: EnvironmentCloud = {
        ...origin,
        onOriginSignIn: () => signedIn,
        transport: async (request) => {
          requests.push(request);
          signedIn = false;
          return {
            status: 200,
            text: JSON.stringify(
              url === null ? { status: "disconnected" } : { url },
            ),
          };
        },
      };

      const failure = await run(cloud).then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(EnvironmentCloudError);
      expect(failure).toMatchObject({ kind: "no_response", message });
      expect(requests).toHaveLength(1);
    },
  );
});

const directStartCases = [
  {
    provider: "linear",
    origin: "https://linear.app",
    foreignOrigin: "https://gitlab.com",
    url: "https://linear.app/oauth/authorize?state=linear",
  },
  {
    provider: "gitlab",
    origin: "https://gitlab.com",
    foreignOrigin: "https://linear.app",
    url: "https://gitlab.com/oauth/authorize?state=gitlab",
  },
  {
    provider: "jira",
    origin: "https://auth.atlassian.com",
    foreignOrigin: "https://identity.pagerduty.com",
    url: "https://auth.atlassian.com/authorize?state=jira",
  },
  {
    provider: "pagerduty",
    origin: "https://identity.pagerduty.com",
    foreignOrigin: "https://auth.atlassian.com",
    url: "https://identity.pagerduty.com/oauth/authorize?state=pagerduty",
  },
  {
    provider: "discord",
    origin: "https://discord.com",
    foreignOrigin: "https://login.microsoftonline.com",
    url: "https://discord.com/oauth2/authorize?state=discord",
  },
  {
    provider: "teams",
    origin: "https://login.microsoftonline.com",
    foreignOrigin: "https://discord.com",
    url: "https://login.microsoftonline.com/tenant-id/v2.0/adminconsent?state=teams",
  },
] as const;

describe("direct connector starts", () => {
  it("does not offer GitHub through the released generic direct-start path", () => {
    expect(isDirectStartProvider("github")).toBe(false);
  });

  it.each(directStartCases)(
    "posts the rendered snapshot to $provider and accepts its pinned origin",
    async ({ provider, url }) => {
      const { cloud, requests } = cloudReturning({ url });

      await expect(
        startConfigurationConnectorInstall(
          cloud,
          ENVIRONMENT_ID,
          provider,
          serviceSnapshot,
        ),
      ).resolves.toEqual({ url });

      expect(requests).toHaveLength(1);
      expect(requests[0]?.method).toBe("POST");
      expect(requestPath(requests[0]?.url)).toBe(
        `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/${provider}/start`,
      );
      expect(requests[0]?.body).toEqual({
        actionSnapshot: serviceSnapshot,
      });
    },
  );

  it.each(directStartCases)(
    "rejects a $provider start URL on another provider's origin",
    async ({ provider, foreignOrigin }) => {
      const url = `${foreignOrigin}/oauth/authorize?state=foreign`;
      const { cloud, requests } = cloudReturning({ url });

      const failure = await startConfigurationConnectorInstall(
        cloud,
        ENVIRONMENT_ID,
        provider,
        serviceSnapshot,
      ).then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(EnvironmentCloudError);
      expect(failure).toMatchObject({
        kind: "invalid",
        message: "Couldn't connect. Try again.",
      });
      expect(requests).toHaveLength(1);
      expect(requestPath(requests[0]?.url)).toBe(
        `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/${provider}/start`,
      );
      expect(requests[0]?.body).toEqual({
        actionSnapshot: serviceSnapshot,
      });
    },
  );

  it.each(directStartCases)(
    "still carries a 503 internal_error code on the $provider start",
    async ({ provider }) => {
      const { cloud, requests } = cloudAnswering(503, {
        code: "internal_error",
      });

      const failure = await startConfigurationConnectorInstall(
        cloud,
        ENVIRONMENT_ID,
        provider,
        serviceSnapshot,
      ).then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(ConnectorStartRefusal);
      expect(failure).toMatchObject({ code: "internal_error" });
      expect(requests).toHaveLength(1);
    },
  );

  it.each(directStartCases)(
    "rejects a hostile origin for $provider",
    async ({ provider }) => {
      const { cloud, requests } = cloudReturning({
        url: "https://oauth.attacker.example/authorize?state=hostile",
      });

      const failure = await startConfigurationConnectorInstall(
        cloud,
        ENVIRONMENT_ID,
        provider,
        serviceSnapshot,
      ).then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(EnvironmentCloudError);
      expect(failure).toMatchObject({ kind: "invalid" });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.body).toEqual({
        actionSnapshot: serviceSnapshot,
      });
    },
  );
});
