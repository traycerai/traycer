import { describe, expect, it } from "vitest";
import {
  ConnectorStartRefusal,
  ConnectorRevisionConflictError,
  disconnectConfigurationGithubAccount,
  disconnectConfigurationConnectorService,
  isDirectStartProvider,
  listConfigurationConnectors,
  listConfigurationConnectorInstalls,
  listConfigurationConnectorProviders,
  readConfigurationSlackService,
  readDiscordAccount,
  readGithubPersonLink,
  cancelSentryAdminRequest,
  renewSentryAdminRequest,
  startConfigurationConnectorInstall,
  PagerDutyWebhookRefusal,
  startTelegramPersonLink,
  switchOnPagerDutyWebhook,
  unlinkDiscordAccount,
  unlinkGithubPerson,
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
      "github-connect,connector-return",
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
      "github-connect,connector-return",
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

describe("readConfigurationSlackService", () => {
  const answer = {
    waiting: { requestText: "Please approve Traycer in Slack." },
    connectAgain: true,
    stillInSlack: ["Relay"],
  };

  it("reads Slack's row from the scoped route and drops keys it doesn't know", async () => {
    const { cloud, requests } = cloudAnswering(200, {
      ...answer,
      waiting: { ...answer.waiting, sinceAt: UPDATED_AT },
      workspaceName: "Acme",
    });

    expect(await readConfigurationSlackService(cloud, ENVIRONMENT_ID)).toEqual(
      answer,
    );
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-services/slack`,
    );
  });

  it("reads a server without the route as no answer", async () => {
    const { cloud } = cloudAnswering(404, {});

    expect(
      await readConfigurationSlackService(cloud, ENVIRONMENT_ID),
    ).toBeNull();
  });

  it("throws when the read fails", async () => {
    const { cloud } = cloudAnswering(503, {});

    await expect(
      readConfigurationSlackService(cloud, ENVIRONMENT_ID),
    ).rejects.toBeInstanceOf(EnvironmentCloudError);
  });
});

describe("GitHub account actions", () => {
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
});

const PERSON_LINK_PATH = "/api/v3/user/github/link";

async function thrownBy(operation: Promise<unknown>): Promise<unknown> {
  return operation.then(
    () => null,
    (error: unknown) => error,
  );
}

describe("the person's own GitHub link", () => {
  it.each([
    {
      answer: "a linked login",
      link: { login: "octocat", version: SELECTION_VERSION },
    },
    {
      answer: "a link with no login",
      link: { login: null, version: SELECTION_VERSION },
    },
    { answer: "no link", link: null },
  ])(
    "reads $answer with one GET that names no environment",
    async ({ link }) => {
      const { cloud, requests } = cloudReturning({ link });

      await expect(
        readGithubPersonLink(cloud, new AbortController().signal),
      ).resolves.toEqual(link);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.method).toBe("GET");
      expect(requestPath(requests[0]?.url)).toBe(PERSON_LINK_PATH);
    },
  );

  it("reads a server without the route as no link", async () => {
    const { cloud } = cloudAnswering(404, { code: "not_found" });

    await expect(
      readGithubPersonLink(cloud, new AbortController().signal),
    ).resolves.toBeNull();
  });

  it("throws when the read fails", async () => {
    const { cloud } = cloudAnswering(500, {});

    const failure = await thrownBy(
      readGithubPersonLink(cloud, new AbortController().signal),
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "unavailable" });
  });

  it("unlinks with one DELETE carrying the version", async () => {
    const { cloud, requests } = cloudReturning({ unlinked: true });

    await expect(
      unlinkGithubPerson(cloud, SELECTION_VERSION),
    ).resolves.toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("DELETE");
    expect(requestPath(requests[0]?.url)).toBe(PERSON_LINK_PATH);
    expect(requests[0]?.body).toEqual({ version: SELECTION_VERSION });
  });

  it("reports a link changed since the read as a revision conflict", async () => {
    const { cloud, requests } = cloudAnswering(409, {
      code: "revision_conflict",
    });

    const failure = await thrownBy(
      unlinkGithubPerson(cloud, SELECTION_VERSION),
    );

    expect(failure).toBeInstanceOf(ConnectorRevisionConflictError);
    expect(failure).toMatchObject({ message: SETTINGS_REFUSED_MESSAGE });
    expect(requests).toHaveLength(1);
  });

  it("uses the settings refusal message when sign-in changes during unlink", async () => {
    let signedIn = true;
    const origin = createEnvironmentCloud("fixture bearer");
    const cloud: EnvironmentCloud = {
      ...origin,
      onOriginSignIn: () => signedIn,
      transport: async () => {
        signedIn = false;
        return { status: 200, text: JSON.stringify({ unlinked: true }) };
      },
    };

    const failure = await thrownBy(
      unlinkGithubPerson(cloud, SELECTION_VERSION),
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({
      kind: "no_response",
      message: SETTINGS_REFUSED_MESSAGE,
    });
  });
});

const slackStartUrl = "https://slack.com/oauth/v2/authorize?scope=commands";
const serviceSnapshot = {
  tools: toolsSnapshot,
  install: installSnapshot,
} as const;

describe("the person's own Discord account", () => {
  const url = "/api/user/discord/account?environmentId=team%2Fa";

  it("reads and unlinks in the environment that the query names", async () => {
    const read = cloudReturning({ linked: true, name: "Sam Rivera", later: 1 });
    await expect(
      readDiscordAccount(read.cloud, "team/a", new AbortController().signal),
    ).resolves.toEqual({ linked: true, name: "Sam Rivera" });
    const unlink = cloudReturning({ linked: false, name: null });
    await expect(unlinkDiscordAccount(unlink.cloud, "team/a")).resolves.toEqual(
      { linked: false, name: null },
    );

    const [asked] = read.requests;
    const [unlinked] = unlink.requests;
    expect(asked.method).toBe("GET");
    expect(unlinked.method).toBe("DELETE");
    for (const request of [asked, unlinked]) {
      const { pathname, search } = new URL(request.url);
      expect(`${pathname}${search}`).toBe(url);
    }
  });

  it("reads a server without the route as none linked, which can't unlink", async () => {
    const { cloud } = cloudAnswering(404, { code: "not_found" });

    await expect(
      readDiscordAccount(cloud, ENVIRONMENT_ID, new AbortController().signal),
    ).resolves.toEqual({ linked: false, name: null });
    await expect(
      unlinkDiscordAccount(cloud, ENVIRONMENT_ID),
    ).rejects.toBeInstanceOf(EnvironmentCloudError);
  });
});

function requestPath(url: string | undefined): string {
  return new URL(url ?? "https://invalid").pathname;
}

describe("startTelegramPersonLink", () => {
  it("posts the install's key and returns the link into the bot's chat", async () => {
    const { cloud, requests } = cloudReturning({
      url: "https://t.me/triage_bot?start=me",
    });

    await expect(startTelegramPersonLink(cloud, INSTALL_KEY)).resolves.toBe(
      "https://t.me/triage_bot?start=me",
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requestPath(requests[0]?.url)).toBe(
      "/api/connector-installs/telegram/person-link/start",
    );
    expect(requests[0]?.body).toEqual({ installKey: INSTALL_KEY });
  });
});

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

  it.each([
    {
      answer: "names Sentry's uninstall page",
      field: {
        sentryUninstallUrl:
          "https://sentry.io/settings/acme/sentry-apps/traycer/",
      },
      resolved: "https://sentry.io/settings/acme/sentry-apps/traycer/",
    },
    { answer: "names no page", field: {}, resolved: null },
    {
      answer: "names some other page",
      field: {
        sentryUninstallUrl:
          "https://sentry.example/settings/acme/sentry-apps/traycer/",
      },
      resolved: null,
    },
  ])(
    "resolves a service disconnect whose answer $answer",
    async ({ field, resolved }) => {
      const { cloud } = cloudAnswering(200, {
        status: "disconnected",
        ...field,
      });

      await expect(
        disconnectConfigurationConnectorService(
          cloud,
          ENVIRONMENT_ID,
          "sentry",
          serviceSnapshot,
        ),
      ).resolves.toBe(resolved);
    },
  );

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

describe("a new link for the Sentry admin", () => {
  const approval = {
    url: "https://sentry.io/settings/acme/approve/",
    endsAt: "2026-12-19T08:30:00.000Z",
    yours: true,
  };

  it("is asked for with one POST and returned", async () => {
    const { cloud, requests } = cloudReturning({
      approval: { ...approval, later: true },
      later: true,
    });

    await expect(
      renewSentryAdminRequest(cloud, ENVIRONMENT_ID),
    ).resolves.toEqual(approval);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/sentry/request/renew`,
    );
    expect(requests[0]?.body).toEqual({});
  });

  it.each([
    [403, "forbidden"],
    [409, "invalid"],
    [500, "unavailable"],
  ])("reports a %i as %s", async (status, kind) => {
    const { cloud } = cloudAnswering(status, { code: "not_waiting" });

    const failure = await thrownBy(
      renewSentryAdminRequest(cloud, ENVIRONMENT_ID),
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind });
  });
});

describe("cancelling the request to a Sentry admin", () => {
  it.each([
    [200, {}],
    [204, null],
  ])("sends one POST and takes a %i", async (status, body) => {
    const { cloud, requests } = cloudAnswering(status, body);

    await cancelSentryAdminRequest(cloud, ENVIRONMENT_ID);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/sentry/request/cancel`,
    );
    expect(requests[0]?.body).toEqual({});
  });

  it.each([
    [403, { kind: "forbidden" }],
    [404, { kind: "invalid", message: "Couldn't cancel. Try again." }],
    [500, { kind: "unavailable" }],
  ])("reports a %i and sends nothing else", async (status, expected) => {
    const { cloud, requests } = cloudAnswering(status, {});

    const failure = await thrownBy(
      cancelSentryAdminRequest(cloud, ENVIRONMENT_ID),
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject(expected);
    expect(requests).toHaveLength(1);
  });
});

describe("switching PagerDuty's webhook on", () => {
  it("names the connection it was pressed on, and nothing else", async () => {
    const { cloud, requests } = cloudReturning({ state: "on" });

    await switchOnPagerDutyWebhook(cloud, ENVIRONMENT_ID, installSnapshot);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requestPath(requests[0]?.url)).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-services/pagerduty/webhook/switch-on`,
    );
    expect(requests[0]?.body).toEqual({
      installKey: INSTALL_KEY,
      ownershipGeneration: OWNERSHIP_GENERATION,
    });
  });

  it.each([
    [409, "connector_install_changed", true],
    [404, "connector_install_not_found", false],
    [403, "connector_provider_refused", false],
  ])(
    "tells a changed connection from a %i %s",
    async (status, code, changed) => {
      const { cloud } = cloudAnswering(status, { code });

      const failure = await thrownBy(
        switchOnPagerDutyWebhook(cloud, ENVIRONMENT_ID, installSnapshot),
      );

      expect(failure).toBeInstanceOf(EnvironmentCloudError);
      expect(failure instanceof ConnectorRevisionConflictError).toBe(changed);
    },
  );

  it("keeps the reason PagerDuty's refusal gives", async () => {
    const { cloud } = cloudAnswering(403, {
      code: "connector_provider_refused",
      reason: "webhook_limit",
    });

    const failure = await thrownBy(
      switchOnPagerDutyWebhook(cloud, ENVIRONMENT_ID, installSnapshot),
    );

    expect(failure).toBeInstanceOf(PagerDutyWebhookRefusal);
    expect(failure).toMatchObject({ reason: "webhook_limit" });
  });
});
