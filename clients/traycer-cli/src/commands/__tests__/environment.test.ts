import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticatedUserResponseRecordV310 } from "@traycer/protocol/auth/registry";
import { user31Bytes } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import type { AuthenticatedUser31 } from "@traycer/protocol/environment/multi-environment";
import { validateAuthTokenIdentityAccessOnly } from "@traycer-clients/shared/auth/auth-validation";
import type { EnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostAuth } from "../../internal/host-auth";
import { makeCtx } from "./command-test-helpers";
import { buildEnvironmentCommand } from "../environment";

const mocks = vi.hoisted(() => ({
  resolveHostAuth: vi.fn(),
  storedSignInAsAuthnTakesIt: vi.fn(),
  createCliEnvironmentCloud: vi.fn(),
  transport: vi.fn<EnvironmentTransport>(),
}));

vi.mock("../../internal/host-auth", () => ({
  resolveHostAuth: mocks.resolveHostAuth,
}));
vi.mock("../../internal/sign-in-environments", () => ({
  storedSignInAsAuthnTakesIt: mocks.storedSignInAsAuthnTakesIt,
}));
vi.mock("../../internal/cli-environment-cloud", () => ({
  createCliEnvironmentCloud: mocks.createCliEnvironmentCloud,
}));

const AUTHN_BASE_URL = "https://authn.example.test";
const PERSON_ID = "person";
const TEAM_ID = "team";
const DEFAULT_ID = "env_00000000000000000000000001";
const PRODUCTION_ID = "env_00000000000000000000000002";
const PERSONAL_DEFAULT_ID = "env_00000000000000000000000003";
const EXTRA_ID = "env_00000000000000000000000004";
const LIST_METHOD = "scoped.directory.list@1.0";
const TEAM_OWNER = { kind: "team", teamId: TEAM_ID } as const;
const PERSONAL_OWNER = { kind: "personal", userId: PERSON_ID } as const;
const METHODS = new Map([
  ["scoped.directory.list", { major: 1, minor: 0 }],
  ["scoped.host.directory", { major: 1, minor: 0 }],
]);

const auth: HostAuth = {
  token: "test-token",
  authnBaseUrl: AUTHN_BASE_URL,
  userId: PERSON_ID,
};

function signedInUser(options: {
  readonly productionCapabilities?: readonly string[];
  readonly includePersonalDefault?: boolean;
}) {
  const base = authenticatedUserResponseRecordV310.schema.parse(
    JSON.parse(user31Bytes),
  );
  const directory = base.environments.directory;
  if (!directory) throw new Error("3.1 fixture needs an inline directory");
  const teamDefault = {
    ...directory.authorized[0],
    environmentId: DEFAULT_ID,
    name: "Default",
    isDefault: true,
    orderKey: "a",
    capabilities: ["read", "readPeople", "readHistory", "useComputer"],
  };
  const production = {
    ...teamDefault,
    environmentId: PRODUCTION_ID,
    name: "Production",
    isDefault: false,
    orderKey: "b",
    role: "editor",
    capabilities: options.productionCapabilities ?? [
      "read",
      "readPeople",
      "readHistory",
      "useComputer",
      "readSpendSummary",
    ],
  };
  const personalDefault = {
    ...teamDefault,
    owner: PERSONAL_OWNER,
    environmentId: PERSONAL_DEFAULT_ID,
    generation: "1",
    directoryRevision: "2",
    rosterRevision: "1",
    audienceRevision: "1",
    accessRevision: "1",
    name: "Default",
    isDefault: true,
    role: "owner",
    orderKey: "a",
    capabilities: ["read", "readPeople", "readHistory"],
    audience: "personal",
  };
  const owners = [
    ...directory.owners.map((owner) => ({
      ...owner,
      owner: TEAM_OWNER,
      total: 2,
    })),
    ...(options.includePersonalDefault
      ? [
          {
            owner: PERSONAL_OWNER,
            capabilities: [],
            total: 1,
            directoryRevision: "2",
            seatId: null,
          },
        ]
      : []),
  ];
  return authenticatedUserResponseRecordV310.schema.parse({
    ...base,
    actingAs: null,
    teamSubscriptions: [
      {
        id: "team-subscription",
        userID: PERSON_ID,
        orgID: null,
        teamID: TEAM_ID,
        customerId: "customer",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        subscriptionExpiry: null,
        trialEndsAt: null,
        subscriptionStatus: "PRO",
        hasPaymentMethod: false,
        isInTrial: false,
        bundleSummary: {
          bundleTotal: 0,
          bundleConsumed: 0,
          bundleRemaining: 0,
        },
        totalPlanCredits: 0,
        rechargeRateSeconds: 0,
        hasActiveBundle: false,
        team: {
          id: TEAM_ID,
          slug: "Acme",
          avatarUrl: null,
          privacyMode: false,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      },
    ],
    environments: {
      ...base.environments,
      teams: [{ teamId: TEAM_ID, environmentId: DEFAULT_ID }],
      personal: options.includePersonalDefault ? PERSONAL_DEFAULT_ID : null,
      directory: {
        authorized: [
          teamDefault,
          production,
          ...(options.includePersonalDefault ? [personalDefault] : []),
        ],
        owners,
        nextCursor: null,
      },
    },
  });
}

function respondWith(body: unknown): void {
  mocks.transport.mockResolvedValueOnce({
    status: 200,
    text: JSON.stringify(body),
  });
}

function signInWithDiscovery(): void {
  mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce({
    kind: "valid",
    auth,
    user: signedInUser({}),
    scopedMethods: new Map(METHODS).set("scoped.directory.discovery", {
      major: 1,
      minor: 0,
    }),
  });
}

function signInWithFirstPage(): void {
  const user = signedInUser({});
  const directory = user.environments.directory;
  if (!directory) throw new Error("Missing fixture directory");
  mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce({
    kind: "valid",
    auth,
    scopedMethods: METHODS,
    user: {
      ...user,
      environments: {
        ...user.environments,
        directory: {
          ...directory,
          authorized: [directory.authorized[0]],
          nextCursor: "more",
        },
      },
    },
  });
}

function negotiated(user: AuthenticatedUser31, methods: string): Response {
  return Response.json(user, {
    headers: {
      "x-traycer-user-record-version": "3.1",
      "x-traycer-scoped-methods": methods,
    },
  });
}

function restartWith(user: AuthenticatedUser31, methods: string) {
  signInWithFirstPage();
  const fetchPage = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(negotiated(user, methods));
  vi.stubGlobal("fetch", fetchPage);
  return fetchPage;
}

function eligible(environmentId: string, name: string) {
  return {
    environmentId,
    name,
    ownRequest: "eligible",
    ownRequestId: null,
    capabilities: ["discover", "askToJoin"],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.transport.mockReset();
  const cloud = {
    authnBaseUrl: AUTHN_BASE_URL,
    bearer: { kind: "cloud", getBearerToken: () => "test-token" },
    transport: mocks.transport,
    onOriginSignIn: () => true,
  };
  mocks.resolveHostAuth.mockResolvedValue(auth);
  mocks.storedSignInAsAuthnTakesIt.mockImplementation(async () => ({
    user: signedInUser({}),
    auth,
    scopedMethods: METHODS,
  }));
  mocks.createCliEnvironmentCloud.mockReturnValue({ cloud });
});

afterEach(() => vi.unstubAllGlobals());

describe("traycer environment commands", () => {
  it("lists real authorized environments with their qualified owner names", async () => {
    mocks.storedSignInAsAuthnTakesIt.mockImplementationOnce(async () => ({
      user: signedInUser({ includePersonalDefault: true }),
      auth,
      scopedMethods: METHODS,
    }));

    const result = await buildEnvironmentCommand({ kind: "list" })(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(result.human).toContain("Acme / Default");
    expect(result.human).toContain("Acme / Production");
    expect(result.human).toContain("Personal / Default");
    expect(result.data).toMatchObject({
      environments: [
        { environmentId: DEFAULT_ID, label: "Acme / Default", role: "viewer" },
        {
          environmentId: PRODUCTION_ID,
          label: "Acme / Production",
          role: "editor",
        },
        {
          environmentId: PERSONAL_DEFAULT_ID,
          label: "Personal / Default",
          role: "owner",
        },
      ],
    });
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("includes the last page before listing environments", async () => {
    const user = signedInUser({});
    const directory = user.environments.directory;
    if (!directory) throw new Error("Missing fixture directory");
    const [first, last] = directory.authorized;
    const fetchPage = vi
      .fn()
      .mockResolvedValue(Response.json({ ...directory, authorized: [last] }));
    vi.stubGlobal("fetch", fetchPage);
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce({
      kind: "valid",
      auth,
      scopedMethods: METHODS,
      user: {
        ...user,
        environments: {
          ...user.environments,
          directory: { ...directory, authorized: [first], nextCursor: "a+b" },
        },
      },
    });
    const result = await buildEnvironmentCommand({ kind: "list" })(makeCtx());
    expect(result.data).toMatchObject({
      environments: [
        { environmentId: DEFAULT_ID },
        { environmentId: PRODUCTION_ID },
      ],
    });
    expect(fetchPage).toHaveBeenCalledWith(
      AUTHN_BASE_URL + "/api/v3/environments/directory?cursor=a%2Bb",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("refuses a first-page ID after a failed continuation", async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetchPage);
    signInWithFirstPage();
    await expect(
      buildEnvironmentCommand({ kind: "hostList", environment: DEFAULT_ID })(
        makeCtx(),
      ),
    ).rejects.toMatchObject({ details: { kind: "unavailable" } });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("refuses a partial directory without negotiated continuation", async () => {
    const fetchPage = vi.fn();
    vi.stubGlobal("fetch", fetchPage);
    const user = signedInUser({});
    const directory = user.environments.directory;
    if (!directory) throw new Error("Missing fixture directory");
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce({
      kind: "valid",
      auth,
      scopedMethods: new Map(),
      user: {
        ...user,
        environments: {
          ...user.environments,
          directory: { ...directory, nextCursor: "more" },
        },
      },
    });
    await expect(
      buildEnvironmentCommand({ kind: "hostList", environment: PRODUCTION_ID })(
        makeCtx(),
      ),
    ).rejects.toMatchObject({ details: { kind: "unavailable" } });
    expect(fetchPage).not.toHaveBeenCalled();
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("checks newly negotiated discovery for a qualified name collision after a cursor restart", async () => {
    const fetchPage = restartWith(
      signedInUser({}),
      LIST_METHOD + ",scoped.host.directory@1.0,scoped.directory.discovery@1.0",
    );
    respondWith([eligible(EXTRA_ID, "Default")]);

    await expect(
      buildEnvironmentCommand({
        kind: "hostList",
        environment: "Acme / Default",
      })(makeCtx()),
    ).rejects.toMatchObject({
      code: "E_INVALID_ARGUMENT",
      details: { kind: "ambiguous", environmentIds: [DEFAULT_ID, EXTRA_ID] },
    });
    expect(fetchPage.mock.calls.map(([url]) => url)).toEqual([
      AUTHN_BASE_URL + "/api/v3/environments/directory?cursor=more",
      AUTHN_BASE_URL + "/api/v3/user/negotiated",
    ]);
    expect(mocks.transport.mock.calls.map(([request]) => request.url)).toEqual([
      AUTHN_BASE_URL + "/api/v3/teams/team/environments/discovery",
    ]);
  });

  it("does not reuse a host method withdrawn on restart", async () => {
    restartWith(signedInUser({}), LIST_METHOD);
    await expect(
      buildEnvironmentCommand({ kind: "hostList", environment: PRODUCTION_ID })(
        makeCtx(),
      ),
    ).rejects.toMatchObject({
      details: { kind: "upgradeRequired", capability: "scoped.host.directory" },
    });
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("uses the replacement subscriptions to label a team joined during pagination", async () => {
    const user = signedInUser({});
    const directory = user.environments.directory;
    if (!directory) throw new Error("Missing fixture directory");
    const subscription = user.teamSubscriptions[0];
    const teamId = "second";
    const owner = { kind: "team", teamId } as const;
    restartWith(
      {
        ...user,
        teamSubscriptions: [
          ...user.teamSubscriptions,
          {
            ...subscription,
            id: "second-subscription",
            teamID: teamId,
            team: { ...subscription.team, id: teamId, slug: "Orbit" },
          },
        ],
        environments: {
          ...user.environments,
          teams: [
            ...user.environments.teams,
            { teamId, environmentId: EXTRA_ID },
          ],
          directory: {
            ...directory,
            owners: [
              ...directory.owners,
              {
                ...directory.owners[0],
                owner,
                seatId: "second-seat",
                total: 1,
              },
            ],
            authorized: [
              ...directory.authorized,
              { ...directory.authorized[0], owner, environmentId: EXTRA_ID },
            ],
          },
        },
      },
      LIST_METHOD,
    );

    const result = await buildEnvironmentCommand({ kind: "list" })(makeCtx());
    expect(result.human).toContain("Orbit / Default");
    expect(result.data).toMatchObject({
      environments: [
        { environmentId: DEFAULT_ID },
        { environmentId: PRODUCTION_ID },
        { environmentId: EXTRA_ID, owner, label: "Orbit / Default" },
      ],
    });
  });

  it("advises retry when a negotiated 3.1 identity lacks the advertised directory", async () => {
    const user = signedInUser({});
    const response = negotiated(
      {
        ...user,
        environments: { personal: null, teams: user.environments.teams },
      },
      LIST_METHOD,
    );
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response));
    const identity = await validateAuthTokenIdentityAccessOnly(
      AUTHN_BASE_URL,
      auth.token,
      null,
    );
    if (identity.kind !== "valid") throw new Error("Expected a valid sign-in");
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce({
      ...identity,
      auth,
    });

    await expect(
      buildEnvironmentCommand({ kind: "list" })(makeCtx()),
    ).rejects.toMatchObject({
      code: "E_CLOUD_UNREACHABLE",
      message:
        "Cloud service is temporarily unavailable. Please try again shortly.",
      details: { kind: "unavailable" },
    });
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("replaces Editor access and its revisions with the newer discovery-only result", async () => {
    signInWithDiscovery();
    respondWith([eligible(PRODUCTION_ID, "Production")]);
    const result = await buildEnvironmentCommand({ kind: "list" })(makeCtx());

    expect(result.human).toContain("Ask to join");
    expect(result.human).not.toContain("Editor");
    expect(result.data).toStrictEqual({
      environments: [
        expect.objectContaining({ environmentId: DEFAULT_ID }),
        {
          environmentId: PRODUCTION_ID,
          name: "Production",
          owner: TEAM_OWNER,
          label: "Acme / Production",
          role: null,
          capabilities: ["discover", "askToJoin"],
          status: "eligible",
          requestId: null,
        },
      ],
    });
  });

  it("does not read placements after discovery withdraws access to the named environment", async () => {
    signInWithDiscovery();
    respondWith([eligible(PRODUCTION_ID, "Production")]);
    await expect(
      buildEnvironmentCommand({
        kind: "hostList",
        environment: "Acme / Production",
      })(makeCtx()),
    ).rejects.toMatchObject({ details: { kind: "denied" } });
    expect(mocks.transport.mock.calls.map(([request]) => request.url)).toEqual([
      AUTHN_BASE_URL + "/api/v3/teams/team/environments/discovery",
    ]);
  });

  it("includes pending requests from discovery in the list", async () => {
    const environmentId = EXTRA_ID;
    const requestId = "req_15";
    signInWithDiscovery();
    respondWith([
      {
        environmentId,
        name: "Finance",
        ownRequest: "pending",
        ownRequestId: requestId,
        capabilities: ["discover"],
      },
    ]);
    const result = await buildEnvironmentCommand({ kind: "list" })(makeCtx());
    expect(result.data).toMatchObject({
      environments: [
        { environmentId: DEFAULT_ID },
        { environmentId: PRODUCTION_ID },
        {
          environmentId,
          requestId,
          status: "pending",
          label: "Acme / Finance",
        },
      ],
    });
    expect(result.human).toContain("Waiting for an Editor");
    expect(mocks.transport).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        url: AUTHN_BASE_URL + "/api/v3/teams/team/environments/discovery",
      }),
    );
  });

  function serveTeamComputers(hostIds: string[]): void {
    respondWith({
      bindings: hostIds.map((hostId) => ({
        owner: TEAM_OWNER,
        environmentId: PRODUCTION_ID,
        generation: "1",
        hostId,
        kind: "personal",
        mode: "team",
        boundEnvironmentId: PRODUCTION_ID,
        sharingGeneration: 1,
        remoteAccessEpoch: 0,
        movingAcceptanceId: null,
      })),
    });
    const teamHost = {
      hostId: "host_12",
      displayName: "Acme Linux",
      platform: "linux",
      kind: "personal",
      publicKey: "host-key",
      createdAt: "2026-01-01T00:00:00.000Z",
      status: {
        connectivity: "connectable",
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "1.0.0",
        lastSeenAt: "2026-01-01T00:00:00.000Z",
      },
      commandInterpreter: null,
      sandboxState: null,
      sandboxFrozen: null,
      profile: null,
      owner: { kind: "team", id: TEAM_ID, name: "Acme" },
      updatePolicy: "manual",
    };
    mocks.transport.mockImplementationOnce(({ url }) => {
      const includes = new URL(url).searchParams
        .getAll("include")
        .flatMap((value) => value.split(","));
      const hosts = includes.includes("owner") ? [teamHost] : [];
      return Promise.resolve({ status: 200, text: JSON.stringify({ hosts }) });
    });
  }

  it("uses an exact qualified environment for host list and renders the approved columns", async () => {
    serveTeamComputers(["host_12"]);

    const result = await buildEnvironmentCommand({
      kind: "hostList",
      environment: "Acme / Production",
    })(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(result.human).toContain(
      `host_12  Acme Linux    ${PRODUCTION_ID}    Online`,
    );
    expect(result.data).toMatchObject({
      environmentId: PRODUCTION_ID,
      hosts: [
        {
          hostId: "host_12",
          name: "Acme Linux",
          status: "connectable",
        },
      ],
    });
    const requests = mocks.transport.mock.calls.map(([request]) => ({
      method: request.method,
      url: request.url,
    }));
    expect(requests).toEqual([
      {
        method: "GET",
        url: `${AUTHN_BASE_URL}/api/v3/hosts/placements?environmentId=${PRODUCTION_ID}`,
      },
      {
        method: "GET",
        url: `${AUTHN_BASE_URL}/api/v3/hosts?include=sandboxState,owner`,
      },
    ]);
  });

  it("keeps authorized placements missing from a partial host inventory", async () => {
    serveTeamComputers(["host_12", "host_13"]);
    const result = await buildEnvironmentCommand({
      kind: "hostList",
      environment: PRODUCTION_ID,
    })(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(result.human).toContain("host_13  host_13");
    expect(result.data).toEqual({
      environmentId: PRODUCTION_ID,
      hosts: [
        {
          hostId: "host_12",
          environmentId: PRODUCTION_ID,
          name: "Acme Linux",
          status: "connectable",
        },
        {
          hostId: "host_13",
          environmentId: PRODUCTION_ID,
          name: "host_13",
          status: "unknown",
        },
      ],
    });
  });

  it("does not guess when an unqualified name collides across owners", async () => {
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce({
      user: signedInUser({ includePersonalDefault: true }),
      auth,
      scopedMethods: METHODS,
    });
    await expect(
      buildEnvironmentCommand({
        kind: "hostList",
        environment: "Default",
      })(makeCtx()),
    ).rejects.toMatchObject({
      details: {
        kind: "ambiguous",
        environmentIds: [DEFAULT_ID, PERSONAL_DEFAULT_ID],
      },
    });
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("refuses a host list when the environment does not grant read", async () => {
    mocks.storedSignInAsAuthnTakesIt.mockImplementationOnce(async () => ({
      user: signedInUser({
        productionCapabilities: ["discover", "useComputer"],
      }),
      auth,
      scopedMethods: METHODS,
    }));

    await expect(
      buildEnvironmentCommand({
        kind: "hostList",
        environment: PRODUCTION_ID,
      })(makeCtx()),
    ).rejects.toMatchObject({ details: { kind: "denied" } });
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("refuses to list computers with read permission alone", async () => {
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce({
      user: signedInUser({ productionCapabilities: ["read"] }),
      auth,
      scopedMethods: METHODS,
    });
    await expect(
      buildEnvironmentCommand({ kind: "hostList", environment: PRODUCTION_ID })(
        makeCtx(),
      ),
    ).rejects.toMatchObject({ details: { kind: "denied" } });
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("reports the missing host directory negotiation without making a request", async () => {
    mocks.storedSignInAsAuthnTakesIt.mockImplementationOnce(async () => ({
      user: signedInUser({}),
      auth,
      scopedMethods: new Map([
        ["scoped.directory.list", { major: 1, minor: 0 }],
      ]),
    }));

    await expect(
      buildEnvironmentCommand({
        kind: "hostList",
        environment: PRODUCTION_ID,
      })(makeCtx()),
    ).rejects.toMatchObject({
      details: { kind: "upgradeRequired", capability: "scoped.host.directory" },
    });
    expect(mocks.transport).not.toHaveBeenCalled();
  });
});
