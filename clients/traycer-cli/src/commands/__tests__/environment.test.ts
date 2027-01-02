import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticatedUserResponseRecordV310 } from "@traycer/protocol/auth/registry";
import { user31Bytes } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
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

beforeEach(() => {
  vi.clearAllMocks();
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
    const user = signedInUser({});
    const directory = user.environments.directory;
    if (!directory) throw new Error("Missing fixture directory");
    const fetchPage = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetchPage);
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

  it("includes pending requests from discovery in the list", async () => {
    const environmentId = "env_00000000000000000000000004";
    const requestId = "req_15";
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce({
      kind: "valid",
      auth,
      user: signedInUser({}),
      scopedMethods: new Map(METHODS).set("scoped.directory.discovery", {
        major: 1,
        minor: 0,
      }),
    });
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

  it("uses an exact qualified environment for host list and renders the approved columns", async () => {
    respondWith({
      bindings: [
        {
          owner: TEAM_OWNER,
          environmentId: PRODUCTION_ID,
          generation: "1",
          hostId: "host_12",
          kind: "personal",
          mode: "team",
          boundEnvironmentId: PRODUCTION_ID,
          sharingGeneration: 1,
          remoteAccessEpoch: 0,
          movingAcceptanceId: null,
        },
      ],
    });
    respondWith({
      hosts: [
        {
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
        },
      ],
    });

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
        url: `${AUTHN_BASE_URL}/api/v3/hosts?include=sandboxState`,
      },
    ]);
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
