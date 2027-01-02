import { scopedBytes } from "@traycer/protocol/environment/__tests__/environment-operations-fixtures";
import {
  scopePreviewSchema,
  settingCommitRequestSchema,
  settingPreviewRequestSchema,
} from "@traycer/protocol/environment/settings-codecs";
import { runCommandWithExit } from "../../runner/runner";
import * as stdWrite from "../../runner/std-write";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as paths from "../../store/paths";
import {
  discoveryActionSchema,
  requestAnswerSchema,
  environmentCreateDraftSchema,
  environmentCreateSchema,
  statusRequestSchema,
} from "@traycer/protocol/environment/operation-codecs";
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

const CREATE_METHODS = [
  "scoped.environment.previewCreate",
  "scoped.environment.create",
  "scoped.operation.status",
];
const CREATE = {
  kind: "create",
  team: "acme",
  name: "Production",
  members: "me",
} as const;

function creationIdentity() {
  const user = signedInUser({});
  const directory = user.environments.directory;
  if (!directory) throw new Error("Missing fixture directory");
  const scopedMethods = new Map(METHODS);
  for (const method of CREATE_METHODS)
    scopedMethods.set(method, { major: 1, minor: 0 });
  return {
    auth,
    user: {
      ...user,
      environments: {
        ...user.environments,
        directory: {
          ...directory,
          authorized: [directory.authorized[0]],
          owners: [{ ...directory.owners[0], total: 1 }],
        },
      },
    },
    scopedMethods,
  };
}

function previewCreate(peopleCount: number) {
  mocks.transport.mockImplementationOnce(async ({ body }) => {
    const { operationId } = environmentCreateDraftSchema.parse(body);
    return {
      status: 200,
      text: JSON.stringify({
        operationId,
        previewRef: "bound-to-this-selection",
        everywhere: [],
        shared: [],
        copied: [],
        peopleCount,
        roleCounts: { editor: peopleCount },
        capabilities: ["read"],
      }),
    };
  });
}

function creationReceipt(operationId: string) {
  return {
    kind: "applied",
    operationId,
    receiptId: operationId,
    effectIds: [PRODUCTION_ID],
    environmentId: PRODUCTION_ID,
  };
}

function answerStatus() {
  mocks.transport.mockImplementationOnce(async ({ body }) => {
    const { operationId } = statusRequestSchema.parse(body);
    return { status: 200, text: JSON.stringify(creationReceipt(operationId)) };
  });
}

async function privateHome() {
  const home = await mkdtemp(join(tmpdir(), "traycer-environment-"));
  const override = vi.spyOn(paths, "cliHomeDir").mockReturnValue(home);
  return async () => {
    override.mockRestore();
    await rm(home, { recursive: true, force: true });
  };
}

describe("traycer environment create", () => {
  beforeEach(privateHome);

  it("previews me as the only Editor, submits that preview and prints the refreshed environment", async () => {
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce(creationIdentity());
    previewCreate(1);
    mocks.transport.mockImplementationOnce(async ({ body }) => {
      const { operationId } = environmentCreateSchema.parse(body);
      return {
        status: 200,
        text: JSON.stringify(creationReceipt(operationId)),
      };
    });
    const output = await buildEnvironmentCommand(CREATE)(makeCtx());
    const requests = mocks.transport.mock.calls.map(([call]) => call);
    expect(requests.map(({ method, url }) => [method, url])).toEqual([
      ["POST", AUTHN_BASE_URL + "/api/v3/environments/preview"],
      ["POST", AUTHN_BASE_URL + "/api/v3/environments"],
    ]);
    const draft = environmentCreateDraftSchema.parse(requests[0].body);
    expect(draft).toMatchObject({
      actor: { personId: PERSON_ID, seatId: "seat", actingAs: null },
      owner: TEAM_OWNER,
      name: "Production",
      expectedDirectoryRevision: "4",
      audience: "chosen",
      chosen: [],
      copyFrom: null,
      initialLimit: null,
    });
    expect(requests[1].body).toEqual({
      ...draft,
      previewRef: "bound-to-this-selection",
    });
    expect(output).toEqual({
      data: {
        environmentId: PRODUCTION_ID,
        operationId: draft.operationId,
        role: "editor",
        name: "Production",
        owner: TEAM_OWNER,
        peopleCount: 1,
      },
      human: PRODUCTION_ID + "   Acme / Production    Editor · 1 member",
      exitCode: 0,
    });
  });

  it("checks the original receipt after both the create and first status answers are lost, even after the directory revision advances", async () => {
    const before = creationIdentity();
    const after = signedInUser({});
    const directory = after.environments.directory;
    if (!directory) throw new Error("Missing fixture directory");
    const advanced = {
      ...before,
      user: {
        ...after,
        environments: {
          ...after.environments,
          directory: {
            ...directory,
            owners: directory.owners.map((row) => ({
              ...row,
              directoryRevision: "5",
            })),
            authorized: directory.authorized.map((row) => ({
              ...row,
              directoryRevision: "5",
            })),
          },
        },
      },
    };
    mocks.storedSignInAsAuthnTakesIt
      .mockResolvedValueOnce(before)
      .mockResolvedValue(advanced);
    previewCreate(1);
    mocks.transport
      .mockRejectedValueOnce(new Error("reply lost"))
      .mockRejectedValueOnce(new Error("offline"));
    const first = buildEnvironmentCommand(CREATE)(makeCtx());
    await expect(first).rejects.toMatchObject({
      code: "E_HOST_REQUEST_OUTCOME_UNKNOWN",
    });
    const { operationId, actor, fingerprint } = environmentCreateSchema.parse(
      mocks.transport.mock.calls[1][0].body,
    );
    await expect(first).rejects.toMatchObject({
      message: "traycer environment status " + operationId,
      details: { operationId, kind: "unknown" },
    });
    answerStatus();
    await expect(
      buildEnvironmentCommand(CREATE)(makeCtx()),
    ).resolves.toMatchObject({
      data: { operationId, environmentId: PRODUCTION_ID },
    });
    answerStatus();
    await expect(
      buildEnvironmentCommand({ kind: "status", operationId })(makeCtx()),
    ).resolves.toEqual({
      data: creationReceipt(operationId),
      human: operationId + "   applied",
      exitCode: 0,
    });
    const requests = mocks.transport.mock.calls.slice(2).map(([call]) => ({
      method: call.method,
      url: call.url,
      body: call.body,
    }));
    expect(requests).toEqual(
      Array.from({ length: 3 }, () => ({
        method: "POST",
        url: AUTHN_BASE_URL + "/api/v3/environments/operations/status",
        body: { operationId, actor, fingerprint },
      })),
    );
  });

  it("does not request the original receipt from a replacement seat", async () => {
    const before = creationIdentity();
    const replacement = creationIdentity();
    replacement.user.environments.directory.owners[0].seatId = "replacement";
    mocks.storedSignInAsAuthnTakesIt
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(replacement);
    previewCreate(1);
    mocks.transport
      .mockRejectedValueOnce(new Error("lost"))
      .mockRejectedValueOnce(new Error("offline"));
    await expect(
      buildEnvironmentCommand(CREATE)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_HOST_REQUEST_OUTCOME_UNKNOWN" });
    const { operationId } = environmentCreateSchema.parse(
      mocks.transport.mock.calls[1][0].body,
    );
    await expect(
      buildEnvironmentCommand({ kind: "status", operationId })(makeCtx()),
    ).rejects.toMatchObject({ code: "E_FORBIDDEN" });
    expect(mocks.transport).toHaveBeenCalledTimes(3);
  });

  it("uses the Personal owner with no seat when team is omitted", async () => {
    const { scopedMethods } = creationIdentity();
    const user = signedInUser({ includePersonalDefault: true });
    const directory = user.environments.directory;
    if (!directory) throw new Error("Missing fixture directory");
    const owner = directory.owners.find(
      (item) => item.owner.kind === "personal",
    );
    if (!owner) throw new Error("Missing Personal fixture");
    const withRight = { ...owner, capabilities: ["createEnvironment"] };
    const personal = directory.authorized.find(
      (item) => item.owner.kind === "personal",
    );
    if (!personal) throw new Error("Missing Personal Default");
    const next = {
      ...personal,
      environmentId: EXTRA_ID,
      name: "Research",
      orderKey: "b",
      isDefault: false,
    };
    const before = {
      ...user,
      environments: {
        ...user.environments,
        directory: { ...directory, owners: [directory.owners[0], withRight] },
      },
    };
    const after = {
      ...user,
      environments: {
        ...user.environments,
        directory: {
          ...directory,
          owners: [directory.owners[0], { ...withRight, total: 2 }],
          authorized: [...directory.authorized, next],
        },
      },
    };
    mocks.storedSignInAsAuthnTakesIt
      .mockResolvedValueOnce({ auth, scopedMethods, user: before })
      .mockResolvedValueOnce({ auth, scopedMethods, user: after });
    mocks.transport
      .mockImplementationOnce(async ({ body }) => {
        const { operationId } = environmentCreateDraftSchema.parse(body);
        return {
          status: 200,
          text: JSON.stringify({
            operationId,
            previewRef: "personal-preview",
            everywhere: [],
            shared: [],
            copied: [],
            peopleCount: 1,
            roleCounts: { owner: 1 },
            capabilities: ["read"],
          }),
        };
      })
      .mockImplementationOnce(async ({ body }) => {
        const { operationId } = environmentCreateSchema.parse(body);
        return {
          status: 200,
          text: JSON.stringify({
            ...creationReceipt(operationId),
            environmentId: EXTRA_ID,
            effectIds: [EXTRA_ID],
          }),
        };
      });
    const result = await buildEnvironmentCommand({
      ...CREATE,
      team: null,
      name: "Research",
    })(makeCtx());
    expect(mocks.transport.mock.calls[1][0].body).toMatchObject({
      owner: PERSONAL_OWNER,
      actor: { personId: PERSON_ID, seatId: null, actingAs: null },
      audience: "personal",
      previewRef: "personal-preview",
    });
    expect(result.human).toBe(
      EXTRA_ID + "   Personal / Research    Owner · 1 member",
    );
  });

  it.each(CREATE_METHODS)(
    "sends no preview or mutation without %s",
    async (method) => {
      const identity = creationIdentity();
      identity.scopedMethods.delete(method);
      mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce(identity);
      await expect(
        buildEnvironmentCommand(CREATE)(makeCtx()),
      ).rejects.toMatchObject({
        details: { kind: "upgradeRequired", capability: method },
      });
      expect(mocks.transport).not.toHaveBeenCalled();
    },
  );

  it("rejects a missing owner right and a different membership choice before dispatch", async () => {
    const identity = creationIdentity();
    identity.user.environments.directory.owners[0].capabilities = [];
    mocks.storedSignInAsAuthnTakesIt
      .mockResolvedValueOnce(identity)
      .mockResolvedValueOnce(creationIdentity());
    await expect(
      buildEnvironmentCommand(CREATE)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_FORBIDDEN" });
    await expect(
      buildEnvironmentCommand({ ...CREATE, members: "everyone" })(makeCtx()),
    ).rejects.toMatchObject({ code: "E_INVALID_ARGUMENT" });
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("does not submit a preview that includes another person", async () => {
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce(creationIdentity());
    previewCreate(2);
    await expect(
      buildEnvironmentCommand(CREATE)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_CLOUD_UNREACHABLE" });
    expect(mocks.transport).toHaveBeenCalledTimes(1);
  });

  it("surfaces a stale preview without replaying a write", async () => {
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce(creationIdentity());
    previewCreate(1);
    mocks.transport.mockResolvedValueOnce({ status: 409, text: null });
    await expect(
      buildEnvironmentCommand(CREATE)(makeCtx()),
    ).rejects.toMatchObject({ details: { kind: "stalePreview" } });
    expect(mocks.transport).toHaveBeenCalledTimes(2);
  });
});

const ASK = { kind: "request", environment: EXTRA_ID } as const;
const REQUEST_STATUS = { kind: "requestStatus", requestId: "req_15" } as const;
const APPROVE = {
  kind: "approve",
  requestId: "req_16",
  role: "viewer",
  revision: "8",
} as const;
const pendingRequest = {
  requestId: "req_16",
  seatId: "seat-kai",
  environmentId: PRODUCTION_ID,
  state: "pending",
  name: "Kai",
};
const waiting = {
  ...eligible(EXTRA_ID, "Finance"),
  ownRequest: "pending",
  ownRequestId: "req_15",
};
const peoplePath = AUTHN_BASE_URL + "/api/v3/environments/" + PRODUCTION_ID;

function peopleIdentity() {
  const user = signedInUser({
    productionCapabilities: ["read", "readPeople", "answerRequests"],
  });
  const directory = user.environments.directory;
  if (!directory) throw new Error("Missing fixture directory");
  directory.authorized[1].rosterRevision = "8";
  const scopedMethods = new Map(METHODS);
  for (const method of [
    "scoped.directory.discovery",
    "scoped.environment.request",
    "scoped.environment.members",
    "scoped.operation.status",
  ])
    scopedMethods.set(method, { major: 1, minor: 0 });
  const identity = { user, auth, scopedMethods };
  mocks.storedSignInAsAuthnTakesIt.mockResolvedValue(identity);
  return { directory, identity };
}

describe("traycer environment requests and access", () => {
  beforeEach(privateHome);
  it("keeps a declined request distinct from a later approval on the same seat after admission", async () => {
    const { directory } = peopleIdentity();
    respondWith([eligible(EXTRA_ID, "Finance")]);
    mocks.transport.mockImplementationOnce(async ({ body }) => {
      const { operationId } = discoveryActionSchema.parse(body);
      return {
        status: 200,
        text: JSON.stringify({ operationId, kind: "pending" }),
      };
    });
    respondWith([waiting]);
    const result = await buildEnvironmentCommand(ASK)(makeCtx());
    const post = mocks.transport.mock.calls[1][0];
    expect(post).toMatchObject({
      method: "POST",
      url: AUTHN_BASE_URL + "/api/v3/environments/" + EXTRA_ID + "/discovery",
      body: {
        kind: "askToJoin",
        environmentId: EXTRA_ID,
        actor: { personId: PERSON_ID, seatId: "seat", actingAs: null },
      },
    });
    const { operationId } = discoveryActionSchema.parse(post.body);
    expect(result).toEqual({
      exitCode: 0,
      human: "req_15   Acme / Finance    Waiting for an Editor",
      data: {
        environmentId: EXTRA_ID,
        status: "pending",
        requestId: "req_15",
        operationId,
      },
    });
    respondWith([waiting]);
    expect(
      (await buildEnvironmentCommand(REQUEST_STATUS)(makeCtx())).data,
    ).toEqual({
      requestId: "req_15",
      environmentId: EXTRA_ID,
      status: "pending",
    });
    respondWith([{ ...waiting, ownRequest: "declined" }]);
    expect(
      (await buildEnvironmentCommand(REQUEST_STATUS)(makeCtx())).human,
    ).toBe("req_15   Acme / Finance    Declined");
    const second = { ...REQUEST_STATUS, requestId: "req_17" };
    respondWith([{ ...waiting, ownRequestId: second.requestId }]);
    expect(
      (await buildEnvironmentCommand(second)(makeCtx())).data,
    ).toMatchObject({ status: "pending" });
    directory.owners[0].total++;
    directory.authorized.push({
      ...directory.authorized[1],
      name: "Finance",
      environmentId: EXTRA_ID,
      orderKey: "c",
    });

    const decision = { seatId: "seat", environmentId: EXTRA_ID };
    respondWith([]);
    respondWith({
      ...decision,
      requestId: REQUEST_STATUS.requestId,
      state: "declined",
    });
    expect(await buildEnvironmentCommand(REQUEST_STATUS)(makeCtx())).toEqual({
      exitCode: 0,
      data: {
        requestId: "req_15",
        environmentId: EXTRA_ID,
        status: "declined",
      },
      human: "req_15   Acme / Finance    Declined",
    });
    respondWith([]);
    respondWith({
      ...decision,
      requestId: second.requestId,
      state: "approved",
      role: "viewer",
    });
    expect(await buildEnvironmentCommand(second)(makeCtx())).toEqual({
      exitCode: 0,
      data: {
        requestId: "req_17",
        environmentId: EXTRA_ID,
        status: "approved",
        role: "viewer",
      },
      human: "req_17   Acme / Finance    Approved as a Viewer",
    });
    expect(
      mocks.transport.mock.calls
        .filter(([call]) => call.url.includes("/requests/"))
        .map(([call]) => [call.method, call.url]),
    ).toEqual(
      ["req_15", "req_17"].map((id) => [
        "GET",
        AUTHN_BASE_URL + "/api/v3/environments/" + EXTRA_ID + "/requests/" + id,
      ]),
    );
    respondWith([]);
    await expect(
      buildEnvironmentCommand({ ...REQUEST_STATUS, requestId: "req_missing" })(
        makeCtx(),
      ),
    ).rejects.toMatchObject({ code: "E_NOT_FOUND" });
    directory.owners[0].seatId = "replacement";
    respondWith([]);
    await expect(
      buildEnvironmentCommand(REQUEST_STATUS)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_NOT_FOUND" });
  });

  it("reads the exact granted role when discovery reports an approval", async () => {
    peopleIdentity();
    respondWith([{ ...waiting, ownRequest: "approved" }]);
    respondWith({
      requestId: REQUEST_STATUS.requestId,
      environmentId: EXTRA_ID,
      seatId: "seat",
      state: "approved",
      role: "editor",
    });
    expect(await buildEnvironmentCommand(REQUEST_STATUS)(makeCtx())).toEqual({
      exitCode: 0,
      human: "req_15   Acme / Finance    Approved as an Editor",
      data: {
        requestId: "req_15",
        environmentId: EXTRA_ID,
        status: "approved",
        role: "editor",
      },
    });
  });

  it.each([
    ["cancelled", "Cancelled"],
    ["expired", "Expired"],
  ])("omits the role for a %s request", async (state, label) => {
    peopleIdentity();
    respondWith([{ ...waiting, ownRequest: state }]);
    const result = await buildEnvironmentCommand(REQUEST_STATUS)(makeCtx());
    expect(result.data).toEqual({
      requestId: REQUEST_STATUS.requestId,
      environmentId: EXTRA_ID,
      status: state,
    });
    expect(result.human).toBe("req_15   Acme / Finance    " + label);
  });

  it.each([
    { requestId: "another" },
    { environmentId: PRODUCTION_ID },
    { seatId: "replacement" },
    { role: "unknown" },
  ])("rejects invalid requester evidence %o", async (mismatch) => {
    peopleIdentity();
    respondWith([waiting]);
    await buildEnvironmentCommand(REQUEST_STATUS)(makeCtx());
    respondWith([{ ...waiting, ownRequestId: "later" }]);
    respondWith({
      requestId: REQUEST_STATUS.requestId,
      environmentId: EXTRA_ID,
      seatId: "seat",
      state: "approved",
      role: "viewer",
      ...mismatch,
    });
    await expect(
      buildEnvironmentCommand(REQUEST_STATUS)(makeCtx()),
    ).rejects.toMatchObject({ details: { kind: "unavailable" } });
  });
  it("does not infer approval when the exact lookup is unavailable or unnegotiated", async () => {
    const { identity } = peopleIdentity();
    respondWith([waiting]);
    await buildEnvironmentCommand(REQUEST_STATUS)(makeCtx());
    respondWith([eligible(EXTRA_ID, "Finance")]);
    mocks.transport.mockResolvedValueOnce({ status: 404, text: null });
    await expect(
      buildEnvironmentCommand(REQUEST_STATUS)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_NOT_FOUND" });
    identity.scopedMethods.delete("scoped.environment.request");
    respondWith([eligible(EXTRA_ID, "Finance")]);
    await expect(
      buildEnvironmentCommand(REQUEST_STATUS)(makeCtx()),
    ).rejects.toMatchObject({
      details: {
        kind: "upgradeRequired",
        capability: "scoped.environment.request",
      },
    });
    expect(
      mocks.transport.mock.calls.filter(([call]) =>
        call.url.includes("/requests/"),
      ),
    ).toHaveLength(1);
  });
  it("recovers a dropped request response by operation status without creating another request", async () => {
    peopleIdentity();
    respondWith([eligible(EXTRA_ID, "Finance")]);
    mocks.transport.mockRejectedValueOnce(new Error("reply lost"));
    mocks.transport.mockImplementationOnce(async ({ body }) => {
      const { operationId } = statusRequestSchema.parse(body);
      return {
        status: 200,
        text: JSON.stringify({ kind: "pending", operationId }),
      };
    });
    respondWith([waiting]);
    const result = await buildEnvironmentCommand(ASK)(makeCtx());
    expect(result.data).toMatchObject({ requestId: "req_15" });
    const { operationId, actor, fingerprint } = discoveryActionSchema.parse(
      mocks.transport.mock.calls[1][0].body,
    );
    expect(mocks.transport.mock.calls[2][0]).toMatchObject({
      url: AUTHN_BASE_URL + "/api/v3/environments/operations/status",
      body: { operationId, actor, fingerprint },
    });
    respondWith({ operationId, kind: "pending" });
    expect(
      (
        await buildEnvironmentCommand({ kind: "status", operationId })(
          makeCtx(),
        )
      ).data,
    ).toEqual({ operationId, kind: "pending" });
    expect(
      mocks.transport.mock.calls.filter(
        ([call]) => call.method === "POST" && call.url.endsWith("/discovery"),
      ),
    ).toHaveLength(1);
  });

  it("replays the identical ask only when a fresh status check confirms no receipt", async () => {
    peopleIdentity();
    const eligibleRows = [eligible(EXTRA_ID, "Finance")];
    respondWith(eligibleRows);
    mocks.transport.mockRejectedValueOnce(new Error("never delivered"));
    mocks.transport.mockResolvedValueOnce({ status: 404, text: null });
    await expect(buildEnvironmentCommand(ASK)(makeCtx())).rejects.toMatchObject(
      { code: "E_HOST_REQUEST_OUTCOME_UNKNOWN" },
    );
    const original = mocks.transport.mock.calls[1][0];
    const { operationId, actor, fingerprint } = discoveryActionSchema.parse(
      original.body,
    );
    respondWith(eligibleRows);
    mocks.transport.mockResolvedValueOnce({ status: 503, text: null });
    await expect(buildEnvironmentCommand(ASK)(makeCtx())).rejects.toMatchObject(
      { details: { kind: "unknown", operationId } },
    );
    respondWith(eligibleRows);
    mocks.transport.mockResolvedValueOnce({ status: 404, text: null });
    respondWith({ operationId, kind: "pending" });
    respondWith([waiting]);
    const result = await buildEnvironmentCommand(ASK)(makeCtx());
    expect(result.data).toMatchObject({
      operationId,
      requestId: waiting.ownRequestId,
      status: "pending",
    });
    const posts = mocks.transport.mock.calls
      .map(([call]) => call)
      .filter((call) => call.method === "POST")
      .map(({ url, body }) => ({ url, body }));
    const lookup = {
      url: AUTHN_BASE_URL + "/api/v3/environments/operations/status",
      body: { operationId, actor, fingerprint },
    };
    const ask = { url: original.url, body: original.body };
    expect(posts).toEqual([ask, lookup, lookup, lookup, ask]);
  });

  it("reports a lost stale approval as a refusal when recovered by operation status", async () => {
    peopleIdentity();
    respondWith([pendingRequest]);
    mocks.transport.mockRejectedValueOnce(new Error("lost approval reply"));
    mocks.transport.mockRejectedValueOnce(
      new Error("lost immediate status reply"),
    );
    await expect(
      buildEnvironmentCommand(APPROVE)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_HOST_REQUEST_OUTCOME_UNKNOWN" });
    const { operationId } = requestAnswerSchema.parse(
      mocks.transport.mock.calls[1][0].body,
    );
    const receipt = {
      operationId,
      kind: "stalePreview",
      changed: ["rosterRevision"],
    };
    respondWith(receipt);
    await expect(
      buildEnvironmentCommand({ kind: "status", operationId })(makeCtx()),
    ).rejects.toMatchObject({
      code: "E_INVALID_ARGUMENT",
      message: "Review the changes and try again.",
      exitCode: 1,
      details: receipt,
    });
    expect(mocks.transport.mock.calls[3][0]).toMatchObject({
      url: AUTHN_BASE_URL + "/api/v3/environments/operations/status",
      body: mocks.transport.mock.calls[2][0].body,
    });
  });
  it("lists authorized names and only pending requests for an Editor", async () => {
    peopleIdentity();
    respondWith([]);
    respondWith(
      ["Ravi", "Meera", "Jon", "Asha", "Lena"].map((name, i) => ({
        memberId: "user-" + i,
        seatId: "seat-" + i,
        teamRole: "member",
        name,
        role: i < 3 ? "editor" : "viewer",
        provenance: "explicit",
      })),
    );
    respondWith([
      pendingRequest,
      { ...pendingRequest, requestId: "old", state: "declined" },
    ]);
    const result = await buildEnvironmentCommand({
      kind: "access",
      environment: "Acme / Production",
    })(makeCtx());
    expect(result.human).toBe(
      "Acme / Production · 5 people · revision 8\nEditors   Ravi, Meera, Jon\nViewers   Asha, Lena\nPending   Kai (req_16)",
    );
    expect(result.data).toMatchObject({ pending: [pendingRequest] });
    expect(
      mocks.transport.mock.calls.slice(1).map(([call]) => call.url),
    ).toEqual([peoplePath + "/roster", peoplePath + "/requests"]);
  });

  it("does not read requests or accept approvals on a Viewer grant", async () => {
    const { directory } = peopleIdentity();
    directory.authorized[1].capabilities = ["read", "readPeople"];
    directory.authorized[1].role = "viewer";
    respondWith([]);
    await buildEnvironmentCommand({
      kind: "access",
      environment: PRODUCTION_ID,
    })(makeCtx());
    await expect(
      buildEnvironmentCommand(APPROVE)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_FORBIDDEN" });
    expect(mocks.transport.mock.calls.map(([call]) => call.url)).toEqual([
      peoplePath + "/roster",
    ]);
  });

  it("approves the exact pending request at the roster revision and reports the refreshed revision", async () => {
    const { directory } = peopleIdentity();
    respondWith([pendingRequest]);
    mocks.transport.mockImplementationOnce(async ({ body }) => {
      const { operationId } = requestAnswerSchema.parse(body);
      directory.authorized[1].rosterRevision = "9";
      return {
        status: 200,
        text: JSON.stringify({
          kind: "applied",
          operationId,
          receiptId: "event",
          effectIds: [PRODUCTION_ID],
        }),
      };
    });
    const result = await buildEnvironmentCommand(APPROVE)(makeCtx());
    expect(result.human).toBe(
      "Kai joined Acme / Production as a Viewer. Revision 9.",
    );
    expect(mocks.transport.mock.calls[1][0]).toMatchObject({
      method: "POST",
      url: peoplePath + "/requests/req_16",
      body: {
        requestId: "req_16",
        role: "viewer",
        answer: "approve",
        target: {
          environmentId: PRODUCTION_ID,
          rosterRevision: "8",
          owner: TEAM_OWNER,
        },
      },
    });
    const { operationId } = requestAnswerSchema.parse(
      mocks.transport.mock.calls[1][0].body,
    );
    const receipt = {
      kind: "applied",
      operationId,
      receiptId: "event",
      effectIds: [PRODUCTION_ID],
    };
    respondWith(receipt);
    expect(
      (
        await buildEnvironmentCommand({ kind: "status", operationId })(
          makeCtx(),
        )
      ).data,
    ).toEqual(receipt);
  });
  it("does not overwrite a stale roster or a competing Editor's answer", async () => {
    peopleIdentity();
    respondWith([pendingRequest]);
    await expect(
      buildEnvironmentCommand({ ...APPROVE, revision: "7" })(makeCtx()),
    ).rejects.toMatchObject({ details: { kind: "stalePreview" } });
    respondWith([pendingRequest]);
    mocks.transport.mockImplementationOnce(async ({ body }) => {
      const { operationId } = requestAnswerSchema.parse(body);
      return {
        status: 200,
        text: JSON.stringify({ kind: "alreadyAnswered", operationId }),
      };
    });
    await expect(
      buildEnvironmentCommand(APPROVE)(makeCtx()),
    ).rejects.toMatchObject({ details: { kind: "alreadyAnswered" } });
    expect(mocks.transport.mock.calls.map(([call]) => call.method)).toEqual([
      "GET",
      "GET",
      "POST",
    ]);
  });
  it.each(["scoped.environment.request", "scoped.operation.status"])(
    "does not post an ask without %s",
    async (method) => {
      peopleIdentity().identity.scopedMethods.delete(method);
      respondWith([eligible(EXTRA_ID, "Finance")]);
      await expect(
        buildEnvironmentCommand(ASK)(makeCtx()),
      ).rejects.toMatchObject({
        details: { kind: "upgradeRequired", capability: method },
      });
      expect(mocks.transport.mock.calls.map(([call]) => call.method)).toEqual([
        "GET",
      ]);
    },
  );
});

describe("environment spend and limit", () => {
  beforeEach(privateHome);
  const totals = {
    monthUtc: "2027-01",
    resetAtMs: Date.parse("2027-02-01T00:00:00Z"),
    total: "500000000",
    sandboxes: "370000000",
    models: "106000000",
    storage: "24000000",
    limit: "500000000",
    postingRevision: "4",
    spendPolicyRevision: "12",
  };

  const methods = new Map(METHODS)
    .set("scoped.credit.usage", { major: 1, minor: 0 })
    .set("scoped.credit.policy", { major: 1, minor: 0 });
  const limit = buildEnvironmentCommand({
    kind: "limit",
    environment: PRODUCTION_ID,
    revision: "12",
    credits: "600",
  });
  function editor() {
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce({
      user: signedInUser({
        productionCapabilities: ["readSpendSummary", "setSpendLimit"],
      }),
      auth,
      scopedMethods: methods,
    });
  }
  beforeEach(() => {
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValue({
      user: signedInUser({}),
      auth,
      scopedMethods: methods,
    });
  });
  it("uses identical writes across a lost response, pending settlement and process restart", async () => {
    editor();
    respondWith(totals);
    mocks.transport.mockRejectedValueOnce(new Error("lost reply"));
    mocks.transport.mockImplementationOnce(async ({ body }) => ({
      status: 200,
      text: JSON.stringify({
        kind: "pendingRecovery",
        operationId: discoveryActionSchema.parse(body).operationId,
      }),
    }));
    await expect(limit(makeCtx())).rejects.toMatchObject({
      details: { kind: "unknown" },
    });
    editor();
    mocks.transport.mockImplementationOnce(async (request) => {
      const { operationId } = discoveryActionSchema.parse(request.body);
      return {
        status: 200,
        text: JSON.stringify({
          kind: "applied",
          receiptId: "receipt",
          operationId,
          effectIds: [PRODUCTION_ID],
        }),
      };
    });
    respondWith({ ...totals, limit: "600000000", spendPolicyRevision: "13" });
    const result = await buildEnvironmentCommand({
      kind: "limit",
      environment: PRODUCTION_ID,
      revision: "12",
      credits: "600",
    })(makeCtx());
    const writes = mocks.transport.mock.calls
      .map(([request]) => request)
      .filter((request) => request.method === "POST");
    const sent = discoveryActionSchema.parse(writes[0].body);
    expect(sent).toMatchObject({
      environmentId: PRODUCTION_ID,
      kind: "setSpendLimit",
      spendPolicyRevision: "12",
      limit: "600000000",
    });

    expect(writes).toHaveLength(3);
    for (const write of writes) {
      expect(write.url).toBe(
        AUTHN_BASE_URL + "/api/environments/" + PRODUCTION_ID + "/spend/limit",
      );
      expect(write.body).toEqual(sent);
    }
    expect(result.human).toBe(
      "Acme / Production · 500 of 600 credits used · revision 13 · " +
        sent.operationId,
    );
  });
  it("refuses a billing reader and a stale policy before writes", async () => {
    await expect(limit(makeCtx())).rejects.toMatchObject({
      details: { kind: "denied" },
    });
    expect(mocks.transport).not.toHaveBeenCalled();
    editor();
    respondWith({ ...totals, spendPolicyRevision: "13" });
    await expect(limit(makeCtx())).rejects.toMatchObject({
      details: { kind: "stalePreview" },
    });
    expect(mocks.transport).toHaveBeenCalledTimes(1);
  });

  it("rejects a receipt for another environment without displaying a limit change", async () => {
    editor();
    respondWith(totals);
    mocks.transport.mockImplementationOnce(async ({ body }) => ({
      status: 200,
      text: JSON.stringify({
        kind: "applied",
        operationId: discoveryActionSchema.parse(body).operationId,
        effectIds: [DEFAULT_ID],
        receiptId: "receipt",
      }),
    }));
    await expect(limit(makeCtx())).rejects.toMatchObject({
      details: { kind: "unknown" },
    });
    expect(mocks.transport).toHaveBeenCalledTimes(2);
  });
  it("leaves a missing month unavailable and never assumes zero usage", async () => {
    mocks.transport.mockResolvedValueOnce({ status: 503, text: null });
    await expect(
      buildEnvironmentCommand({ kind: "spend", environment: PRODUCTION_ID })(
        makeCtx(),
      ),
    ).rejects.toMatchObject({ details: { kind: "unavailable" } });
  });
  it("shows the first counted date and exact overshoot on an upgraded Default", async () => {
    respondWith({
      ...totals,
      countedFromUtc: "2027-01-02",
      limit: "499999999",
    });
    const result = await buildEnvironmentCommand({
      kind: "spend",
      environment: PRODUCTION_ID,
    })(makeCtx());
    expect(result.human).toContain(
      "Spend since 2 January (UTC)\n500 of 499.999999 credits used · 0.000001 over",
    );
    expect(result.data).toMatchObject({ remaining: "0", overshoot: "1" });
  });
  it("shows the revision needed to set the first limit", async () => {
    const uncapped = { ...totals, limit: null };
    respondWith(uncapped);
    const result = await buildEnvironmentCommand({
      kind: "spend",
      environment: PRODUCTION_ID,
    })(makeCtx());
    expect(result.human).toContain("500 credits used · no limit · revision 12");
    expect(result.data).toEqual({
      environmentId: PRODUCTION_ID,
      totals: uncapped,
      remaining: null,
      overshoot: "0",
    });
  });
  it("prints the UTC spend totals from the environment spend command", async () => {
    respondWith(totals);

    const result = await buildEnvironmentCommand({
      kind: "spend",
      environment: "Acme / Production",
    })(makeCtx());

    expect(result.human).toBe(
      "Acme / Production · January 2027 UTC\n" +
        "500 of 500 credits used · 0 left · revision 12\n" +
        "Sandboxes 370 · Models 106 · Storage 24",
    );
    expect(result.data).toMatchObject({
      environmentId: PRODUCTION_ID,
      remaining: "0",
      overshoot: "0",
    });
    expect(mocks.transport).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        url: `${AUTHN_BASE_URL}/api/environments/${PRODUCTION_ID}/spend/month`,
      }),
    );
  });
});

const ITEM_PATH =
  AUTHN_BASE_URL + "/api/v3/environments/" + PRODUCTION_ID + "/settings";
const SETTINGS_METHODS = [
  "scoped.item.list",
  "scoped.item.preview",
  "scoped.item.commit",
  "scoped.item.status",
];
const EDIT_RIGHTS = [
  "read",
  "readSettings",
  "shareFrom",
  "shareInto",
  "changeSettings",
];
const sample = scopePreviewSchema.parse(JSON.parse(scopedBytes.scope));
const key = "DATABASE_URL";
const fixed = { kind: "fixed", environmentIds: [DEFAULT_ID, PRODUCTION_ID] };
const secret = {
  kind: "secret",
  os: "any",
  key,
  itemRevision: "7",
  state: "following",
  source: { ...sample.source, scope: fixed },
};
const REVIEW = {
  kind: "scope",
  environment: PRODUCTION_ID,
  key,
  revision: "7",
} as const;

function settingsIdentity() {
  const user = signedInUser({ productionCapabilities: EDIT_RIGHTS });
  const directory = user.environments.directory;
  if (!directory) throw new Error("Missing fixture directory");
  const [other, here] = directory.authorized;
  other.role = "editor";
  other.capabilities.push(
    "readSettings",
    "shareInto",
    "shareFrom",
    "changeSettings",
  );
  const scopedMethods = new Map(METHODS);
  for (const method of SETTINGS_METHODS)
    scopedMethods.set(method, { major: 1, minor: 0 });
  mocks.storedSignInAsAuthnTakesIt.mockResolvedValue({
    kind: "valid",
    user,
    auth,
    scopedMethods,
  });
  return { other, here, scopedMethods, directory };
}

async function reviewScope(which: "fixed" | "here") {
  const shared = which === "fixed";
  const scope = shared ? fixed : { kind: "here", environmentId: PRODUCTION_ID };
  const source = {
    ...secret.source,
    scope,
    scopeGeneration: shared ? "2" : "3",
  };
  // Another edit has advanced the setting before the second, no-op review.
  const revision = shared ? "7" : "12";
  const previewRef = "review-" + revision;
  respondWith({ items: [{ ...secret, source, itemRevision: revision }] });
  const index = mocks.transport.mock.calls.length + 1;
  mocks.transport.mockImplementationOnce(async ({ body }) => {
    const { operation } = settingPreviewRequestSchema.parse(body);
    const here = {
      ...sample.after[0],
      key,
      target: operation.target,
      itemRevision: revision,
      environmentRevision: revision,
      computers: [],
      capabilities: EDIT_RIGHTS,
    };
    const other = {
      ...here,
      target: { ...here.target, environmentId: DEFAULT_ID },
      environmentRevision: "15",
      computers: [teamHost.hostId],
    };
    return {
      status: 200,
      text: JSON.stringify({
        previewRef,
        preview: {
          ...sample,
          operation,
          source,
          previousScope: scope,
          capabilities: EDIT_RIGHTS,
          before: shared ? [other, here] : [here],
          after: shared
            ? [
                {
                  ...other,
                  state: "absent",
                  itemRevision: "16",
                  environmentRevision: "16",
                },
                { ...here, itemRevision: "8", environmentRevision: "8" },
              ]
            : [here],
        },
      }),
    };
  });
  if (shared)
    respondWith({ hosts: [{ ...teamHost, displayName: "Acme build server" }] });
  const result = await buildEnvironmentCommand({ ...REVIEW, revision })(
    makeCtx(),
  );
  const sent = settingPreviewRequestSchema.parse(
    mocks.transport.mock.calls[index][0].body,
  );
  const { operationId } = sent.operation;
  const receipt = {
    operationId,
    kind: "applied",
    effectIds: [source.sourceId],
    receiptId: "receipt-" + revision,
  };
  const confirm = { kind: "confirmScope", operationId, revision } as const;
  const status = { kind: "status", operationId } as const;
  return { result, receipt, confirm, status, commit: { ...sent, previewRef } };
}

describe("traycer settings", () => {
  beforeEach(privateHome);

  it("lists the authorized destinations and permits no scope change for a Viewer", async () => {
    const { here } = settingsIdentity();
    here.role = "viewer";
    here.capabilities = ["read", "readSettings"];
    respondWith({
      items: [secret, { ...secret, key: "OLD", state: "absent" }],
    });
    const list = await buildEnvironmentCommand({
      kind: "settings",
      environment: "Acme / Production",
    })(makeCtx());
    expect(list).toEqual({
      human: "DATABASE_URL   Shared with Production and Default · revision 7",
      data: {
        environmentId: PRODUCTION_ID,
        items: [
          {
            key,
            kind: "secret",
            os: "any",
            revision: "7",
            scope: "fixed",
            destinations: [
              { environmentId: PRODUCTION_ID, name: "Production" },
              { environmentId: DEFAULT_ID, name: "Default" },
            ],
          },
        ],
      },
      exitCode: 0,
    });
    await expect(
      buildEnvironmentCommand(REVIEW)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_FORBIDDEN" });
    expect(mocks.transport).toHaveBeenCalledTimes(1);
  });

  it("confirms only the reviewed revision and retains the first receipt after a second, no-op share", async () => {
    settingsIdentity();
    const first = await reviewScope("fixed");
    const { operationId } = first.confirm;
    expect(first.commit).toMatchObject({
      action: "share",
      scope: { kind: "here", environmentId: PRODUCTION_ID },
      operation: {
        actor: { personId: PERSON_ID, seatId: "seat", actingAs: null },
        target: { owner: TEAM_OWNER, environmentId: PRODUCTION_ID },
      },
    });
    expect(first.result).toEqual({
      exitCode: 0,
      human:
        "Keep in Production. Remove from Default on Acme build server.\nReview " +
        operationId +
        " before confirming.",
      data: {
        operationId,
        environmentId: PRODUCTION_ID,
        key,
        revision: "7",
        removed: [
          {
            environmentId: DEFAULT_ID,
            name: "Default",
            computers: [teamHost.hostId],
          },
        ],
      },
    });
    await expect(
      buildEnvironmentCommand({ ...first.confirm, revision: "6" })(makeCtx()),
    ).rejects.toMatchObject({ details: { kind: "stalePreview" } });
    expect(
      mocks.transport.mock.calls.map(([call]) => [call.method, call.url]),
    ).toEqual([
      ["GET", ITEM_PATH],
      ["POST", ITEM_PATH + "/preview"],
      ["GET", AUTHN_BASE_URL + "/api/v3/hosts?include=sandboxState,owner"],
    ]);
    respondWith(first.receipt);
    const updated = await buildEnvironmentCommand(first.confirm)(makeCtx());
    expect(updated).toEqual({
      exitCode: 0,
      data: { environmentId: PRODUCTION_ID, key, operationId, revision: "8" },
      human: "Updated DATABASE_URL · revision 8 · " + operationId,
    });
    const second = await reviewScope("here");
    expect(second.confirm.operationId).not.toBe(operationId);
    respondWith(second.receipt);
    expect(
      (await buildEnvironmentCommand(second.confirm)(makeCtx())).human,
    ).toBe(
      "Updated DATABASE_URL · revision 12 · " + second.confirm.operationId,
    );
    respondWith(first.receipt);
    expect(await buildEnvironmentCommand(first.confirm)(makeCtx())).toEqual(
      updated,
    );
    const commits = mocks.transport.mock.calls
      .filter(([call]) => call.url === ITEM_PATH + "/commit")
      .map(([call]) => settingCommitRequestSchema.parse(call.body));
    expect(commits).toEqual([first.commit, second.commit, first.commit]);
    for (const original of [second, first]) {
      respondWith(original.receipt);
      expect(await buildEnvironmentCommand(original.status)(makeCtx())).toEqual(
        {
          data: original.receipt,
          human: original.confirm.operationId + "   applied",
          exitCode: 0,
        },
      );
      expect(mocks.transport.mock.calls.at(-1)?.[0]).toMatchObject({
        method: "POST",
        url: ITEM_PATH + "/status",
        body: { operationId: original.confirm.operationId },
      });
    }
  });

  it("prints one permission refusal and saves no confirmation when narrowing would affect a private environment", async () => {
    const { directory } = settingsIdentity();
    directory.authorized.pop();
    const owner = directory.owners[0];
    owner.total = 1;
    owner.capabilities.push("shareWithFuture");
    respondWith({
      items: [
        {
          ...secret,
          kind: "variable",
          key: "REGION",
          source: { ...sample.source, kind: "variable" },
        },
      ],
    });
    mocks.transport.mockResolvedValueOnce({
      status: 403,
      text: JSON.stringify({
        statusCode: 403,
        code: "environment_action_forbidden",
        error: "write is not allowed here environment=" + DEFAULT_ID,
      }),
    });
    const errors: string[] = [];
    const stderr = vi
      .spyOn(stdWrite, "writeStderr")
      .mockImplementation((text) => {
        errors.push(text);
      });
    const stdout = vi
      .spyOn(stdWrite, "writeStdout")
      .mockImplementation(() => undefined);
    const exits: number[] = [];
    try {
      await runCommandWithExit(
        buildEnvironmentCommand({
          ...REVIEW,
          key: "REGION",
          environment: DEFAULT_ID,
        }),
        { json: false, quiet: false, noProgress: true, noBootstrap: false },
        async (code) => {
          exits.push(code);
        },
      );
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
      stdout.mockRestore();
    }
    expect(exits).toEqual([1]);
    expect(errors).toEqual([
      process.stderr.isTTY
        ? "error: This change needs permission.\n"
        : "error: This change needs permission. [code=E_FORBIDDEN]\n",
    ]);
    const url =
      AUTHN_BASE_URL + "/api/v3/environments/" + DEFAULT_ID + "/settings";
    expect(
      mocks.transport.mock.calls.map(([call]) => [call.method, call.url]),
    ).toEqual([
      ["GET", url],
      ["POST", url + "/preview"],
    ]);
    expect(await readdir(paths.cliHomeDir(undefined))).not.toContain(
      "environment-operations",
    );
  });

  it("leaves a native variable in the sole Personal Default without creating a source or confirmation", async () => {
    const { scopedMethods } = settingsIdentity();
    const user = signedInUser({ includePersonalDefault: true });
    const here = user.environments.directory?.authorized.find(
      (item) => item.environmentId === PERSONAL_DEFAULT_ID,
    );
    if (!here) throw new Error("Missing Personal fixture");
    here.capabilities.push(
      "readSettings",
      "changeSettings",
      "shareFrom",
      "shareInto",
    );
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValue({
      kind: "valid",
      user,
      auth,
      scopedMethods,
    });
    const variable = {
      ...secret,
      kind: "variable",
      key: "REGION",
      source: null,
    };
    respondWith({ items: [variable] });
    const input = {
      ...REVIEW,
      environment: PERSONAL_DEFAULT_ID,
      key: variable.key,
    };
    expect(await buildEnvironmentCommand(input)(makeCtx())).toEqual({
      data: {
        environmentId: PERSONAL_DEFAULT_ID,
        key: variable.key,
        revision: "7",
        changed: false,
      },
      human: "REGION is already limited to Default.",
      exitCode: 0,
    });
    expect(
      mocks.transport.mock.calls.map(([call]) => [call.method, call.url]),
    ).toEqual([
      [
        "GET",
        AUTHN_BASE_URL +
          "/api/v3/environments/" +
          PERSONAL_DEFAULT_ID +
          "/settings",
      ],
    ]);
    expect(await readdir(paths.cliHomeDir(undefined))).not.toContain(
      "environment-operations",
    );
    respondWith({ items: [variable] });
    await expect(
      buildEnvironmentCommand({ ...input, revision: "6" })(makeCtx()),
    ).rejects.toMatchObject({
      details: { kind: "stalePreview" },
    });
  });

  it("uses item status alone after a lost commit response and refuses a receipt for another source", async () => {
    settingsIdentity();
    const { confirm, receipt, status } = await reviewScope("fixed");
    mocks.transport.mockRejectedValueOnce(new Error("reply lost"));
    respondWith(receipt);
    expect((await buildEnvironmentCommand(confirm)(makeCtx())).data).toEqual({
      key,
      environmentId: PRODUCTION_ID,
      operationId: confirm.operationId,
      revision: "8",
    });
    expect(
      mocks.transport.mock.calls.slice(3).map(([call]) => call.url),
    ).toEqual([ITEM_PATH + "/commit", ITEM_PATH + "/status"]);
    respondWith({ ...receipt, effectIds: ["other-source"] });
    await expect(
      buildEnvironmentCommand(status)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_HOST_REQUEST_OUTCOME_UNKNOWN" });
  });

  it("requires the current destination right again but allows receipt lookup with readSettings alone", async () => {
    const { other, here } = settingsIdentity();
    const { confirm, status } = await reviewScope("fixed");
    other.capabilities = ["read", "readSettings"];
    await expect(
      buildEnvironmentCommand(confirm)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_FORBIDDEN" });
    here.capabilities = ["read", "readSettings"];
    respondWith({ operationId: status.operationId, kind: "unknown" });
    expect((await buildEnvironmentCommand(status)(makeCtx())).data).toEqual({
      operationId: status.operationId,
      kind: "unknown",
    });
    here.capabilities = ["read"];
    await expect(
      buildEnvironmentCommand(status)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_FORBIDDEN" });
    expect(
      mocks.transport.mock.calls.slice(3).map(([call]) => call.url),
    ).toEqual([ITEM_PATH + "/status"]);
  });

  it("does not share a local exception or narrow an all-future share without the owner capability", async () => {
    settingsIdentity();
    respondWith({ items: [{ ...secret, state: "exception" }] });
    await expect(
      buildEnvironmentCommand(REVIEW)(makeCtx()),
    ).rejects.toMatchObject({ details: { kind: "stalePreview" } });
    respondWith({ items: [{ ...secret, source: sample.source }] });
    await expect(
      buildEnvironmentCommand(REVIEW)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_FORBIDDEN" });
    expect(mocks.transport.mock.calls.map(([call]) => call.url)).toEqual([
      ITEM_PATH,
      ITEM_PATH,
    ]);
  });

  it.each(SETTINGS_METHODS)(
    "requires %s before starting a review",
    async (method) => {
      settingsIdentity().scopedMethods.delete(method);
      await expect(
        buildEnvironmentCommand(REVIEW)(makeCtx()),
      ).rejects.toMatchObject({
        details: { kind: "upgradeRequired", capability: method },
      });
      expect(mocks.transport).not.toHaveBeenCalled();
    },
  );

  it("keeps a terminal stale preview separate from an unknown response", async () => {
    settingsIdentity();
    const { confirm, status } = await reviewScope("fixed");
    const stale = {
      operationId: confirm.operationId,
      kind: "stalePreview",
      changed: ["settings"],
    };
    respondWith(stale);
    await expect(
      buildEnvironmentCommand(confirm)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_INVALID_ARGUMENT", details: stale });
    expect(
      mocks.transport.mock.calls.slice(3).map(([call]) => call.url),
    ).toEqual([ITEM_PATH + "/commit"]);
    respondWith(stale);
    await expect(
      buildEnvironmentCommand(status)(makeCtx()),
    ).rejects.toMatchObject({
      code: "E_INVALID_ARGUMENT",
      message: "Review the changes and try again.",
      details: stale,
    });
  });

  it("propagates a denied commit without retrying or accepting an earlier receipt", async () => {
    settingsIdentity();
    const { confirm } = await reviewScope("fixed");
    mocks.transport.mockResolvedValueOnce({ status: 403, text: null });
    await expect(
      buildEnvironmentCommand(confirm)(makeCtx()),
    ).rejects.toMatchObject({ code: "E_FORBIDDEN" });
    expect(
      mocks.transport.mock.calls.slice(3).map(([call]) => call.url),
    ).toEqual([ITEM_PATH + "/commit"]);
  });
});

describe("environment history", () => {
  function historyIdentity(rights: string[]) {
    mocks.storedSignInAsAuthnTakesIt.mockResolvedValueOnce({
      auth,
      user: signedInUser({ productionCapabilities: rights }),
      scopedMethods: new Map(METHODS).set("scoped.directory.history", {
        major: 1,
        minor: 0,
      }),
    });
  }
  it("prints History through the negotiated method for a qualified environment", async () => {
    historyIdentity(["read", "readHistory"]);
    respondWith([
      {
        eventId: "evt_14",
        itemId: "secret_8",
        operationId: "op_52",
        actorRef: "user_meera",
        action: "scope.changed",
        atMs: Date.parse("2027-01-01T13:12:00Z"),
        visibleChanges: [
          {
            environmentId: PRODUCTION_ID,
            before: "7",
            after: "8",
          },
        ],
      },
    ]);

    const result = await buildEnvironmentCommand({
      kind: "history",
      environment: "Acme / Production",
    })(makeCtx());

    expect(result.data).toMatchObject({
      environmentId: PRODUCTION_ID,
      entries: [
        {
          id: "evt_14",
          operationId: "op_52",
          actorId: "user_meera",
          action: "scope.changed",
          itemId: "secret_8",
          beforeRevision: 7,
          afterRevision: 8,
          at: "2027-01-01T13:12:00Z",
        },
      ],
      nextCursor: null,
    });
    expect(mocks.transport).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        url: `${AUTHN_BASE_URL}/api/v3/environments/${PRODUCTION_ID}/activity`,
      }),
    );
  });

  it("shows the recorded limit change separately from policy revisions", async () => {
    historyIdentity(["read", "readHistory"]);
    const event = {
      eventId: "evt_13",
      operationId: "op_13",
      actorRef: null,
      action: "setSpendLimit",
      atMs: Date.parse("2027-01-01T13:12:00Z"),
      visibleChanges: [
        { environmentId: PRODUCTION_ID, before: "5", after: "6" },
      ],
    };
    const title = "Monthly spending limit changed";
    const detail = "50 credits → 20 credits";
    respondWith([
      { ...event, title, detail },
      {
        ...event,
        eventId: "evt_12",
        operationId: "op_12",
        visibleChanges: [
          { environmentId: PRODUCTION_ID, before: "4", after: "5" },
        ],
      },
    ]);
    const result = await buildEnvironmentCommand({
      kind: "history",
      environment: PRODUCTION_ID,
    })(makeCtx());
    expect(result.human).toBe(
      [
        "2027-01-01T13:12:00Z   " + title + "   " + detail + "   op_13",
        "2027-01-01T13:12:00Z   setSpendLimit   op_12",
      ].join("\n"),
    );
    expect(result.data).toMatchObject({
      entries: [
        { title, detail, beforeRevision: 5, afterRevision: 6 },
        { beforeRevision: 4, afterRevision: 5 },
      ],
    });
  });

  it("withholds actor and item details and private events without readHistory", async () => {
    historyIdentity(["read"]);
    const event = {
      eventId: "evt_9",
      operationId: "op_5",
      actorRef: "user_meera",
      itemId: "item_1",
      action: "environment.rename",
      atMs: Date.parse("2027-01-01T13:12:00Z"),
      visibleChanges: [
        { environmentId: PRODUCTION_ID, before: "7", after: "8" },
      ],
    };
    respondWith([
      event,
      { ...event, action: "scope.changed", eventId: "evt_10" },
      {
        ...event,
        action: "setSpendLimit",
        eventId: "evt_11",
        title: "Monthly spending limit changed",
        detail: "0 credits → No limit",
      },
    ]);
    const result = await buildEnvironmentCommand({
      kind: "history",
      environment: PRODUCTION_ID,
    })(makeCtx());
    expect(result.human).toBe(
      "2027-01-01T13:12:00Z   environment.rename   op_5",
    );
    expect(result.data).toEqual({
      environmentId: PRODUCTION_ID,
      entries: [
        {
          id: "evt_9",
          operationId: "op_5",
          actorId: null,
          action: event.action,
          beforeRevision: 7,
          afterRevision: 8,
          at: "2027-01-01T13:12:00Z",
        },
      ],
      nextCursor: null,
    });
  });
  it("rejects changes for a different environment", async () => {
    historyIdentity(["read", "readHistory"]);
    respondWith([
      {
        eventId: "evt_9",
        operationId: "op_5",
        actorRef: null,
        action: "environment.rename",
        atMs: 1,
        visibleChanges: [
          { environmentId: DEFAULT_ID, before: "7", after: "8" },
        ],
      },
    ]);
    await expect(
      buildEnvironmentCommand({ kind: "history", environment: PRODUCTION_ID })(
        makeCtx(),
      ),
    ).rejects.toMatchObject({ details: { kind: "unavailable" } });
  });
});
