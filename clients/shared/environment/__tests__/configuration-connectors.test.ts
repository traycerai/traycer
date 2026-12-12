import { describe, expect, it } from "vitest";
import {
  disconnectConfigurationConnectorService,
  listConfigurationConnectors,
  listConfigurationConnectorInstalls,
  listConfigurationConnectorProviders,
  startConfigurationConnectorInstall,
  startSentryConnectorInstall,
} from "../configuration-connectors";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentTransportRequest,
} from "../environment-cloud";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const ENVIRONMENT_ID = "team-a";
const MCP_SERVER_ID = "550e8400-e29b-41d4-a716-446655440000";
const INSTALL_KEY = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OWNERSHIP_GENERATION = "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b";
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
const noSnapshot = { tools: null, install: null } as const;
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
  it("requests combined connector status from the scoped environment route", async () => {
    const slackInstall = {
      ...install,
      id: INSTALL_KEY,
      provider: "slack",
    };
    const { cloud, requests } = cloudReturning({
      futurePage: true,
      connectors: [
        {
          catalogueId: "github",
          tools: {
            status: "connected",
            serverId: MCP_SERVER_ID,
            futureToolsFact: true,
          },
          events: null,
          actionSnapshot: {
            tools: { ...toolsSnapshot, futureToolsSnapshot: true },
            install: null,
          },
          futureConnectorFact: true,
        },
        {
          catalogueId: "slack",
          tools: null,
          events: {
            status: "connected",
            futureEventsFact: true,
            installs: [{ ...slackInstall, futureInstallFact: true }],
          },
          actionSnapshot: {
            tools: null,
            install: { ...installSnapshot, futureInstallSnapshot: true },
          },
        },
        {
          catalogueId: "linear",
          tools: { status: "disconnected", serverId: null },
          events: null,
          actionSnapshot: noSnapshot,
        },
      ],
    });

    await expect(
      listConfigurationConnectors(cloud, ENVIRONMENT_ID),
    ).resolves.toEqual({
      connectors: [
        {
          catalogueId: "github",
          tools: { status: "connected", serverId: MCP_SERVER_ID },
          events: null,
          actionSnapshot: { tools: toolsSnapshot, install: null },
        },
        {
          catalogueId: "slack",
          tools: null,
          events: { status: "connected", installs: [slackInstall] },
          actionSnapshot: { tools: null, install: installSnapshot },
        },
        {
          catalogueId: "linear",
          tools: { status: "disconnected", serverId: null },
          events: null,
          actionSnapshot: noSnapshot,
        },
      ],
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(new URL(requests[0]?.url ?? "https://invalid").pathname).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-services`,
    );
    expect(requests[0]?.body).toBeNull();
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

  it("refuses a nested install scoped to another environment", async () => {
    const { cloud, requests } = cloudReturning({
      connectors: [
        {
          catalogueId: "slack",
          tools: null,
          events: {
            status: "connected",
            installs: [
              {
                ...install,
                id: INSTALL_KEY,
                provider: "slack",
                environmentId: "team-b",
              },
            ],
          },
          actionSnapshot: { tools: null, install: installSnapshot },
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
      tools: { status: "connected", serverId: null },
      events: null,
      actionSnapshot: { tools: toolsSnapshot, install: null },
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
      events: {
        status: "disconnected",
        installs: [{ ...install, id: INSTALL_KEY, provider: "slack" }],
      },
      actionSnapshot: { tools: null, install: installSnapshot },
    },
    {
      catalogueId: "slack",
      tools: null,
      events: {
        status: "connected",
        installs: [
          { ...install, id: INSTALL_KEY, provider: "slack" },
          {
            ...install,
            id: "github:installation:second",
            provider: "slack",
          },
        ],
      },
      actionSnapshot: { tools: null, install: installSnapshot },
    },
  ])(
    "rejects a combined row that violates the offered-part contract",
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

const slackStartUrl = "https://slack.com/oauth/v2/authorize?scope=commands";
const sentryStartUrl = "https://sentry.io/oauth/authorize?installationId=abc";
const sentryUninstallUrl =
  "https://sentry.io/settings/acme-org/sentry-apps/traycer/";
const serviceSnapshot = {
  tools: toolsSnapshot,
  install: installSnapshot,
} as const;
const githubSnapshot = { tools: toolsSnapshot, install: null } as const;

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

  it("posts the combined snapshot on Sentry start and returns the consent page", async () => {
    const { cloud, requests } = cloudAnswering(200, {
      kind: "authorization_required",
      url: sentryStartUrl,
    });

    await expect(
      startSentryConnectorInstall(cloud, ENVIRONMENT_ID, serviceSnapshot),
    ).resolves.toEqual({
      kind: "authorization_required",
      url: sentryStartUrl,
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/sentry/start`,
    );
    expect(requests[0]?.body).toEqual({ actionSnapshot: serviceSnapshot });
  });

  it("returns a connected Sentry start with no page", async () => {
    const { cloud, requests } = cloudAnswering(200, { kind: "connected" });

    await expect(
      startSentryConnectorInstall(cloud, ENVIRONMENT_ID, serviceSnapshot),
    ).resolves.toEqual({ kind: "connected" });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toEqual({ actionSnapshot: serviceSnapshot });
  });

  it.each([
    ["an off-origin page", { kind: "authorization_required", url: slackStartUrl }],
    ["a bare url with no kind", { url: sentryStartUrl }],
  ])("refuses a Sentry start answering %s", async (_name, answer) => {
    const { cloud, requests } = cloudAnswering(200, answer);

    const failure = await startSentryConnectorInstall(
      cloud,
      ENVIRONMENT_ID,
      serviceSnapshot,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "unavailable" });
    expect(requests).toHaveLength(1);
  });

  it("does not post a Sentry start again after revision_conflict", async () => {
    const { cloud, requests } = cloudAnswering(409, {
      code: "revision_conflict",
    });

    const failure = await startSentryConnectorInstall(
      cloud,
      ENVIRONMENT_ID,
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
  });

  it("returns the Sentry uninstall page a valid disconnect answer carries", async () => {
    const { cloud, requests } = cloudAnswering(200, {
      status: "disconnected",
      sentryUninstallUrl,
    });

    await expect(
      disconnectConfigurationConnectorService(
        cloud,
        ENVIRONMENT_ID,
        "sentry",
        serviceSnapshot,
      ),
    ).resolves.toEqual({ status: "disconnected", sentryUninstallUrl });

    expect(requests).toHaveLength(1);
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-services/sentry/disconnect`,
    );
    expect(requests[0]?.body).toEqual({ actionSnapshot: serviceSnapshot });
  });

  it.each([
    ["off sentry.io", "https://evil.example/settings/acme-org/sentry-apps/traycer/"],
    ["not a settings path", "https://sentry.io/organizations/acme-org/"],
    ["not a string", 42],
  ])(
    "omits an invalid Sentry uninstall page (%s) and still succeeds",
    async (_name, invalid) => {
      const { cloud } = cloudAnswering(200, {
        status: "disconnected",
        sentryUninstallUrl: invalid,
      });

      const answer = await disconnectConfigurationConnectorService(
        cloud,
        ENVIRONMENT_ID,
        "sentry",
        serviceSnapshot,
      );

      expect(answer).toEqual({ status: "disconnected" });
      expect(Object.keys(answer)).not.toContain("sentryUninstallUrl");
    },
  );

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

      expect(failure).toBeInstanceOf(EnvironmentCloudError);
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
