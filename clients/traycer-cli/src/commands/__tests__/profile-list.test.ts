import { beforeEach, describe, expect, it, vi } from "vitest";
import { providersListUpgradeV1010ToV1011 } from "@traycer/protocol/host/registry";
import {
  providerCliStateSchema,
  providerProfileSchema,
  providersListResponseSchema,
  providersListResponseSchemaV1010Preimage,
  type ProviderCliState,
  type ProviderId,
  type ProviderProfile,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  callHostRpcWithDispatch,
  type HostRpcDispatch,
} from "../../internal/host-rpc";
import {
  taskDirectory,
  taskHost,
} from "../../internal/__tests__/task-cloud-test-support";
import { noopLogger } from "../../logger";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import type { CommandContext } from "../../runner/runner";
import { buildProfileListCommand } from "../profile-list";

const cloud = vi.hoisted(() => ({
  auth: vi.fn(),
  teams: vi.fn(),
  hosts: vi.fn(),
  managed: false,
}));
vi.mock("../../internal/host-auth", () => ({ resolveHostAuth: cloud.auth }));
vi.mock("../../internal/managed-host-auth", () => ({
  isManagedSignIn: () => cloud.managed,
}));
vi.mock("../../internal/task-placement", () => ({
  readTaskCloud: cloud.teams,
  readTaskHosts: cloud.hosts,
}));
const loggerMock = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../../logger", () => ({
  createCliLogger: () => loggerMock,
  errorFromUnknown: (value: unknown) =>
    value instanceof Error ? value : new Error(String(value)),
  noopLogger: loggerMock,
}));

vi.mock("../../internal/host-rpc", async () => {
  const actual = await vi.importActual<
    typeof import("../../internal/host-rpc")
  >("../../internal/host-rpc");
  return {
    ...actual,
    callHostRpcWithDispatch: vi.fn(),
    resolveEndpoint: () => Promise.resolve({ hostId: "host-a" }),
  };
});

const rpcMock = vi.mocked(callHostRpcWithDispatch);

const LIST_DISPATCH: HostRpcDispatch = {
  responseTimeoutMs: null,
  requiredHostMethodVersion: null,
  signal: null,
  failFast: false,
  reauthenticate: "always",
  idempotencyKey: null,
};

function makeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: "production",
      logger: noopLogger,
    },
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

interface ProfileSpec {
  readonly profileId: string;
  readonly kind: "ambient" | "managed";
  readonly label: string;
  readonly email: string | null;
  readonly authStatus: "authenticated" | "unauthenticated";
  readonly enabled: boolean;
}

function profileFixture(spec: ProfileSpec): ProviderProfile {
  return providerProfileSchema.parse({
    profileId: spec.profileId,
    kind: spec.kind,
    authType: "oauth",
    label: spec.label,
    auth: {
      status: spec.authStatus,
      badgeText: null,
      label: null,
      detail: null,
    },
    identity:
      spec.email === null
        ? null
        : { email: spec.email, tier: null, accountUuid: null },
    usageUpdatedAt: null,
    rateLimitStatus: "ok",
    enabled: spec.enabled,
  });
}

function stateFixture(
  providerId: ProviderId,
  profiles: readonly ProfileSpec[],
): ProviderCliState {
  return providerCliStateSchema.parse({
    providerId,
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    profiles: profiles.map(profileFixture),
  });
}

const CLAUDE_PROFILES: readonly ProfileSpec[] = [
  {
    profileId: "ambient",
    kind: "ambient",
    label: "Terminal login",
    email: "me@example.com",
    authStatus: "authenticated",
    enabled: true,
  },
  {
    profileId: "prof_work",
    kind: "managed",
    label: "Work",
    email: null,
    authStatus: "unauthenticated",
    enabled: false,
  },
];

const CODEX_PROFILES: readonly ProfileSpec[] = [
  {
    profileId: "prof_codex",
    kind: "managed",
    label: "Codex main",
    email: "codex@example.com",
    authStatus: "authenticated",
    enabled: true,
  },
];

function respondWith(states: readonly ProviderCliState[]): void {
  rpcMock.mockResolvedValue({ providers: [...states], native: null });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("traycer profile list", () => {
  it("lists only the providers that have profile rows when no provider is given", async () => {
    respondWith([
      stateFixture("claude-code", CLAUDE_PROFILES),
      stateFixture("opencode", []),
      stateFixture("codex", CODEX_PROFILES),
    ]);

    const result = await buildProfileListCommand({ provider: null })(makeCtx());

    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith(
      "providers.list",
      { native: null },
      LIST_DISPATCH,
    );
    expect(result.exitCode).toBe(0);
    expect(result.data).toEqual({
      providers: [
        {
          providerId: "claude-code",
          harnessId: "claude",
          profiles: [
            {
              profileId: "ambient",
              label: "Terminal login",
              kind: "ambient",
              email: "me@example.com",
              enabled: true,
              authStatus: "authenticated",
              rateLimitStatus: "ok",
            },
            {
              profileId: "prof_work",
              label: "Work",
              kind: "managed",
              email: null,
              enabled: false,
              authStatus: "unauthenticated",
              rateLimitStatus: "ok",
            },
          ],
        },
        {
          providerId: "codex",
          harnessId: "codex",
          profiles: [
            {
              profileId: "prof_codex",
              label: "Codex main",
              kind: "managed",
              email: "codex@example.com",
              enabled: true,
              authStatus: "authenticated",
              rateLimitStatus: "ok",
            },
          ],
        },
      ],
    });
    expect(result.human).toContain("claude (Claude Code)");
    expect(result.human).toContain("codex (Codex)");
    expect(result.human).not.toContain("opencode");
  });

  it("renders the human table with the account, state and sign-in columns", async () => {
    respondWith([stateFixture("claude-code", CLAUDE_PROFILES)]);

    const result = await buildProfileListCommand({ provider: null })(makeCtx());

    expect(result.human).toMatch(
      /PROFILE\s+LABEL\s+ACCOUNT\s+STATE\s+SIGN-IN\s+LIMIT/,
    );
    expect(result.human).toMatch(
      /ambient\s+Terminal login\s+me@example\.com\s+enabled\s+authenticated\s+ok/,
    );
    expect(result.human).toMatch(
      /prof_work\s+Work\s+-\s+disabled\s+unauthenticated\s+ok/,
    );
  });

  it("keeps a profile with control characters in its label on one human row and leaves data unchanged", async () => {
    const hostileLabel = "Work\n\u001b[31mred";
    respondWith([
      stateFixture("claude-code", [
        {
          profileId: "prof_work",
          kind: "managed",
          label: hostileLabel,
          email: "me@example.com",
          authStatus: "authenticated",
          enabled: true,
        },
      ]),
    ]);

    const result = await buildProfileListCommand({ provider: null })(makeCtx());

    const lines = (result.human ?? "").split("\n");
    // Provider heading, column header, and exactly one profile row.
    expect(lines).toHaveLength(3);
    const row = lines[2];
    expect(row).toContain("Work\\x0a\\x1b[31mred");
    expect(row).toContain("prof_work");
    expect(result.human).not.toContain("\u001b");
    expect(result.data).toEqual({
      providers: [
        expect.objectContaining({
          profiles: [expect.objectContaining({ label: hostileLabel })],
        }),
      ],
    });
  });

  it("says so when no provider has a profile", async () => {
    respondWith([stateFixture("claude-code", []), stateFixture("codex", [])]);

    const result = await buildProfileListCommand({ provider: null })(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(result.data).toEqual({ providers: [] });
    expect(result.human).toBe("No profiles on this host.");
  });

  it("filters to one provider", async () => {
    respondWith([
      stateFixture("claude-code", CLAUDE_PROFILES),
      stateFixture("codex", CODEX_PROFILES),
    ]);

    const result = await buildProfileListCommand({ provider: "codex" })(
      makeCtx(),
    );

    expect(result.data).toEqual({
      providers: [
        expect.objectContaining({
          providerId: "codex",
          profiles: [expect.objectContaining({ profileId: "prof_codex" })],
        }),
      ],
    });
    expect(result.human).toContain("codex (Codex)");
    expect(result.human).not.toContain("claude");
  });

  it("reports no profiles for a named provider that has none", async () => {
    respondWith([
      stateFixture("claude-code", CLAUDE_PROFILES),
      stateFixture("opencode", []),
    ]);

    const result = await buildProfileListCommand({ provider: "opencode" })(
      makeCtx(),
    );

    expect(result.exitCode).toBe(0);
    expect(result.data).toEqual({
      providers: [
        { providerId: "opencode", harnessId: "opencode", profiles: [] },
      ],
    });
    expect(result.human).toBe(
      "No profiles for opencode (OpenCode) on this host.",
    );
  });

  it("reports no profiles for a named provider the host did not list", async () => {
    respondWith([stateFixture("claude-code", CLAUDE_PROFILES)]);

    const result = await buildProfileListCommand({ provider: "codex" })(
      makeCtx(),
    );

    expect(result.data).toEqual({ providers: [] });
    expect(result.human).toBe("No profiles for codex (Codex) on this host.");
  });

  it("accepts both the harness id and the provider id", async () => {
    respondWith([
      stateFixture("claude-code", CLAUDE_PROFILES),
      stateFixture("codex", CODEX_PROFILES),
    ]);

    const byHarness = await buildProfileListCommand({ provider: "claude" })(
      makeCtx(),
    );
    const byProvider = await buildProfileListCommand({
      provider: "claude-code",
    })(makeCtx());

    expect(byHarness.data).toEqual(byProvider.data);
    expect(byHarness.data).toEqual({
      providers: [
        expect.objectContaining({
          providerId: "claude-code",
          harnessId: "claude",
        }),
      ],
    });
  });

  it("rejects an unknown provider before reaching the host", async () => {
    const error = await buildProfileListCommand({ provider: "not-a-provider" })(
      makeCtx(),
    ).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(CliError);
    if (!(error instanceof CliError)) throw new Error("unreachable");
    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(error.message).toContain("not-a-provider");
    expect(rpcMock).not.toHaveBeenCalled();
  });
});

interface ListedProfileSpec {
  readonly profileId: string;
  readonly kind: "ambient" | "managed";
  readonly label: string;
  readonly email: string | null;
  readonly authStatus: "authenticated" | "unauthenticated";
  readonly enabled: boolean;
  readonly aliases: readonly string[];
  readonly personNotice: "needs-sign-in" | "waiting" | null;
  readonly terminalOnThisComputer: boolean;
  /** Null omits the key. An empty array is a 10.11 row with nothing to print. */
  readonly otherNames: readonly string[] | null;
}

function listedProfile(spec: ListedProfileSpec): object {
  return {
    ...profileFixture({
      profileId: spec.profileId,
      kind: spec.kind,
      label: spec.label,
      email: spec.email,
      authStatus: spec.authStatus,
      enabled: spec.enabled,
    }),
    aliases: [...spec.aliases],
    personNotice: spec.personNotice,
    terminalOnThisComputer: spec.terminalOnThisComputer,
    ...(spec.otherNames === null ? {} : { otherNames: [...spec.otherNames] }),
  };
}

function listedResponse(
  providers: readonly {
    readonly providerId: ProviderId;
    readonly profiles: readonly ListedProfileSpec[];
  }[],
): ProvidersListResponse {
  return providersListResponseSchema.parse({
    providers: providers.map((provider) => ({
      providerId: provider.providerId,
      enabled: true,
      disabledBy: null,
      selected: { kind: "bundled" },
      candidates: [],
      authPending: false,
      checkedAt: null,
      apiKey: { supported: false, configured: false, source: null },
      auth: {
        status: "authenticated",
        badgeText: null,
        label: null,
        detail: null,
      },
      profiles: provider.profiles.map(listedProfile),
    })),
    native: null,
    removedProfiles: [],
  });
}

const AMBIENT_TERMINAL: ListedProfileSpec = {
  profileId: "ambient",
  kind: "ambient",
  label: "Terminal",
  email: "term@example.test",
  authStatus: "authenticated",
  enabled: true,
  aliases: [],
  personNotice: null,
  terminalOnThisComputer: true,
  otherNames: null,
};

const TEN_ELEVEN_ROWS: readonly ListedProfileSpec[] = [
  {
    profileId: "row-plain",
    kind: "managed",
    label: "Plain",
    email: null,
    authStatus: "authenticated",
    enabled: true,
    aliases: [],
    personNotice: null,
    terminalOnThisComputer: false,
    otherNames: null,
  },
  {
    profileId: "row-sign-in",
    kind: "managed",
    label: "Signed out",
    email: "work@example.test",
    authStatus: "unauthenticated",
    enabled: false,
    aliases: [],
    personNotice: "needs-sign-in",
    terminalOnThisComputer: false,
    otherNames: null,
  },
  {
    profileId: "row-waiting",
    kind: "managed",
    label: "Slow",
    email: null,
    authStatus: "unauthenticated",
    enabled: true,
    aliases: [],
    personNotice: "waiting",
    terminalOnThisComputer: false,
    otherNames: null,
  },
  {
    profileId: "row-term",
    kind: "managed",
    label: "Record",
    email: "record@example.test",
    authStatus: "authenticated",
    enabled: true,
    aliases: [],
    personNotice: null,
    terminalOnThisComputer: true,
    otherNames: null,
  },
];

describe("traycer profile list 10.11 keys", () => {
  it("prints the account status instead of a stale probe result", async () => {
    const answer = listedResponse([
      { providerId: "claude-code", profiles: TEN_ELEVEN_ROWS },
    ]);
    const original = answer.providers[0];
    const base = original.profiles[0];
    const home = {
      homeAddress: "synthetic-home",
      bindingVersion: 1,
      materialRevision: 1,
      custodyVersion: 1,
      custodyClass: "self-sufficient" as const,
      environmentPresence: null,
      handoffEnvironmentId: null,
      materialFingerprint: "synthetic",
      observation: null,
      materialMatchesBinding: "yes" as const,
      standing: {
        material: "refused-by-provider" as const,
        repairDeadline: null,
        familyVersion: null,
        authority: null,
        cause: "material-rejected",
        observation: {
          source: "custodian" as const,
          status: "answered" as const,
          capturedAt: 1,
        },
      },
    };
    rpcMock.mockResolvedValue({
      ...answer,
      providers: [
        {
          ...original,
          profiles: [
            {
              ...base,
              profileId: "revoking",
              presence: { kind: "revoking", cause: "signed-out-by-person" },
            },
            {
              ...base,
              profileId: "refused",
              credentialHome: home,
              auth: { ...base.auth, status: "unauthenticated" },
            },
            {
              ...base,
              profileId: "signed-out",
              credentialHome: {
                ...home,
                standing: {
                  ...home.standing,
                  material: "signed-out",
                  cause: "signed-out-by-person",
                },
              },
            },
            {
              ...base,
              profileId: "waiting",
              personNotice: "waiting",
              presence: { kind: "no-home" },
            },
            {
              ...base,
              profileId: "missing-home",
              auth: { ...base.auth, status: "unknown" },
              presence: { kind: "no-home" },
            },
            {
              ...base,
              profileId: "unanswered",
              credentialHome: {
                ...home,
                standing: {
                  ...home.standing,
                  material: null,
                  cause: "install-incomparable",
                  observation: {
                    ...home.standing.observation,
                    status: "unknown" as const,
                  },
                },
              },
            },
            { ...base, profileId: "healthy" },
          ],
        },
      ],
    });
    const result = await buildProfileListCommand({ provider: null })(makeCtx());
    const lines = (result.human ?? "").split("\n");
    for (const [id, word] of [
      ["revoking", "Disconnecting: signed out."],
      ["refused", "Refused by provider"],
      ["signed-out", "Signed out"],
      ["waiting", "Not ready yet"],
      ["missing-home", "Not on this device yet"],
      ["unanswered", "Unknown"],
      ["healthy", "authenticated"],
    ] as const) {
      expect(
        lines.find((line) => line.trimStart().startsWith(id)) ?? "",
      ).toContain(word);
    }
    expect(result.human).not.toContain("signed-out-by-person");
    expect(result.human).not.toContain("install-incomparable");
  });

  it("says where a missing home is when the list offers sign-ins", async () => {
    const answer = listedResponse([
      { providerId: "claude-code", profiles: TEN_ELEVEN_ROWS },
    ]);
    const original = answer.providers[0];
    const base = original.profiles[0];
    rpcMock.mockResolvedValue({
      ...answer,
      offersSignIns: true,
      providers: [
        {
          ...original,
          profiles: [
            {
              ...base,
              profileId: "missing-home",
              auth: { ...base.auth, status: "unknown" },
              presence: { kind: "no-home" },
            },
          ],
        },
      ],
    });
    const result = await buildProfileListCommand({ provider: null })(makeCtx());
    const line = (result.human ?? "")
      .split("\n")
      .find((row) => row.trimStart().startsWith("missing-home"));
    expect(line ?? "").toContain("Not on this computer yet");
  });

  it("prints each person notice in place of the sign-in word, the terminal line, and only the sparse json keys", async () => {
    const answer = listedResponse([
      { providerId: "claude-code", profiles: TEN_ELEVEN_ROWS },
      { providerId: "codex", profiles: [AMBIENT_TERMINAL] },
    ]);
    rpcMock.mockResolvedValue(answer);

    const result = await buildProfileListCommand({ provider: null })(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(result.human).toBe(
      [
        "claude (Claude Code)",
        "  PROFILE      LABEL       ACCOUNT              STATE     SIGN-IN          LIMIT",
        "  row-plain    Plain       -                    enabled   authenticated    ok",
        "  row-sign-in  Signed out  work@example.test    disabled  Needs a sign-in  ok",
        "  row-waiting  Slow        -                    enabled   Not ready yet    ok",
        "  row-term     Record      record@example.test  enabled   authenticated    ok",
        "               Local sign-in on this computer",
        "",
        "codex (Codex)",
        "  PROFILE  LABEL     ACCOUNT            STATE    SIGN-IN        LIMIT",
        "  ambient  Terminal  term@example.test  enabled  authenticated  ok",
        "           Local sign-in on this computer",
      ].join("\n"),
    );
    expect(result.data).toEqual({
      providers: [
        {
          providerId: "claude-code",
          harnessId: "claude",
          profiles: [
            {
              profileId: "row-plain",
              label: "Plain",
              kind: "managed",
              email: null,
              enabled: true,
              authStatus: "authenticated",
              rateLimitStatus: "ok",
            },
            {
              profileId: "row-sign-in",
              label: "Signed out",
              kind: "managed",
              email: "work@example.test",
              enabled: false,
              authStatus: "unauthenticated",
              rateLimitStatus: "ok",
              personNotice: "needs-sign-in",
            },
            {
              profileId: "row-waiting",
              label: "Slow",
              kind: "managed",
              email: null,
              enabled: true,
              authStatus: "unauthenticated",
              rateLimitStatus: "ok",
              personNotice: "waiting",
            },
            {
              profileId: "row-term",
              label: "Record",
              kind: "managed",
              email: "record@example.test",
              enabled: true,
              authStatus: "authenticated",
              rateLimitStatus: "ok",
              terminalOnThisComputer: true,
            },
          ],
        },
        {
          providerId: "codex",
          harnessId: "codex",
          profiles: [
            {
              profileId: "ambient",
              label: "Terminal",
              kind: "ambient",
              email: "term@example.test",
              enabled: true,
              authStatus: "authenticated",
              rateLimitStatus: "ok",
            },
          ],
        },
      ],
    });
  });

  it("prints a 10.10 answer, after the upgrade, identically to today's list", async () => {
    const today = [stateFixture("claude-code", CLAUDE_PROFILES)];
    const upgraded = providersListUpgradeV1010ToV1011.upgradeResponse(
      providersListResponseSchemaV1010Preimage.parse({
        providers: today,
        native: null,
      }),
    );
    const ambient = upgraded.providers[0]?.profiles.find(
      (profile) => profile.kind === "ambient",
    );
    const managed = upgraded.providers[0]?.profiles.find(
      (profile) => profile.kind === "managed",
    );
    expect(ambient?.terminalOnThisComputer).toBe(true);
    expect(ambient?.aliases).toEqual([]);
    expect(ambient?.personNotice).toBeNull();
    expect(ambient?.otherNames).toEqual([]);
    expect(managed?.terminalOnThisComputer).toBe(false);
    expect(managed?.personNotice).toBeNull();
    expect(managed?.otherNames).toEqual([]);
    expect(upgraded.removedProfiles).toEqual([]);

    respondWith(today);
    const current = await buildProfileListCommand({ provider: null })(
      makeCtx(),
    );
    rpcMock.mockResolvedValue(upgraded);
    const fromOlderHost = await buildProfileListCommand({ provider: null })(
      makeCtx(),
    );

    expect(fromOlderHost.exitCode).toBe(current.exitCode);
    expect(fromOlderHost.human).toBe(current.human);
    expect(fromOlderHost.data).toEqual(current.data);
  });

  it("prints Also named under a row with other names, the terminal line first, and the list only on those json rows", async () => {
    const rows: readonly ListedProfileSpec[] = [
      {
        profileId: "row-one",
        kind: "managed",
        label: "One",
        email: null,
        authStatus: "authenticated",
        enabled: true,
        aliases: [],
        personNotice: null,
        terminalOnThisComputer: false,
        otherNames: ["A"],
      },
      {
        profileId: "row-two",
        kind: "managed",
        label: "Two",
        email: null,
        authStatus: "authenticated",
        enabled: true,
        aliases: [],
        personNotice: null,
        terminalOnThisComputer: false,
        otherNames: ["A", "B"],
      },
      {
        profileId: "row-both",
        kind: "managed",
        label: "Both",
        email: null,
        authStatus: "authenticated",
        enabled: true,
        aliases: [],
        personNotice: null,
        terminalOnThisComputer: true,
        otherNames: ["A", "B"],
      },
      {
        profileId: "row-empty",
        kind: "managed",
        label: "Empty",
        email: null,
        authStatus: "authenticated",
        enabled: true,
        aliases: [],
        personNotice: null,
        terminalOnThisComputer: false,
        otherNames: [],
      },
      {
        profileId: "row-absent",
        kind: "managed",
        label: "Absent",
        email: null,
        authStatus: "authenticated",
        enabled: true,
        aliases: [],
        personNotice: null,
        terminalOnThisComputer: false,
        otherNames: null,
      },
    ];
    rpcMock.mockResolvedValue(
      listedResponse([
        { providerId: "claude-code", profiles: rows },
        { providerId: "codex", profiles: [AMBIENT_TERMINAL] },
      ]),
    );

    const result = await buildProfileListCommand({ provider: null })(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(result.human).toBe(
      [
        "claude (Claude Code)",
        "  PROFILE     LABEL   ACCOUNT  STATE    SIGN-IN        LIMIT",
        "  row-one     One     -        enabled  authenticated  ok",
        "              Also named: A",
        "  row-two     Two     -        enabled  authenticated  ok",
        "              Also named: A, B",
        "  row-both    Both    -        enabled  authenticated  ok",
        "              Local sign-in on this computer",
        "              Also named: A, B",
        "  row-empty   Empty   -        enabled  authenticated  ok",
        "  row-absent  Absent  -        enabled  authenticated  ok",
        "",
        "codex (Codex)",
        "  PROFILE  LABEL     ACCOUNT            STATE    SIGN-IN        LIMIT",
        "  ambient  Terminal  term@example.test  enabled  authenticated  ok",
        "           Local sign-in on this computer",
      ].join("\n"),
    );
    const listed = {
      profileId: "",
      label: "",
      kind: "managed" as const,
      email: null,
      enabled: true,
      authStatus: "authenticated" as const,
      rateLimitStatus: "ok" as const,
    };
    expect(result.data).toEqual({
      providers: [
        {
          providerId: "claude-code",
          harnessId: "claude",
          profiles: [
            {
              ...listed,
              profileId: "row-one",
              label: "One",
              otherNames: ["A"],
            },
            {
              ...listed,
              profileId: "row-two",
              label: "Two",
              otherNames: ["A", "B"],
            },
            {
              ...listed,
              profileId: "row-both",
              label: "Both",
              terminalOnThisComputer: true,
              otherNames: ["A", "B"],
            },
            { ...listed, profileId: "row-empty", label: "Empty" },
            { ...listed, profileId: "row-absent", label: "Absent" },
          ],
        },
        {
          providerId: "codex",
          harnessId: "codex",
          profiles: [
            {
              profileId: "ambient",
              label: "Terminal",
              kind: "ambient",
              email: "term@example.test",
              enabled: true,
              authStatus: "authenticated",
              rateLimitStatus: "ok",
            },
          ],
        },
      ],
    });
  });
});

describe("Traycer billing profiles", () => {
  // Traycer has no CLI login, so the host sends provider auth and no profile rows.
  const traycer = stateFixture("traycer", []);
  const switchedOff: ProviderCliState = {
    ...traycer,
    enabled: false,
    auth: { ...traycer.auth, status: "unknown" },
  };
  const teamA = { profileId: "traycer:team:a", label: "Atlas" };
  const accounts = [
    { profileId: "traycer:personal", label: "Personal" },
    teamA,
    { profileId: "traycer:team:b", label: "Birch\nLab" },
  ];
  beforeEach(() => {
    cloud.managed = false;
    cloud.auth.mockResolvedValue({ userId: "me" });
    cloud.teams.mockResolvedValue({
      user: {
        teamSubscriptions: [
          { team: { id: "a", slug: "Atlas" } },
          { team: { id: "b", slug: "Birch\nLab" } },
        ],
      },
    });
    cloud.hosts.mockResolvedValue(
      taskDirectory([
        taskHost("host-a", null, {
          owner: { kind: "team", id: "a", name: "Team A" },
        }),
      ]),
    );
  });
  it.each([
    {
      scope: "personal-and-seats",
      provider: traycer,
      rows: accounts,
      enabled: true,
      authStatus: "authenticated",
      lines: [
        "  PROFILE           LABEL         ACCOUNT  STATE    SIGN-IN        LIMIT",
        "  traycer:personal  Personal      -        enabled  authenticated  unknown",
        "  traycer:team:a    Atlas         -        enabled  authenticated  unknown",
        "  traycer:team:b    Birch\\x0aLab  -        enabled  authenticated  unknown",
      ],
    },
    {
      scope: "owner-team",
      provider: traycer,
      rows: [teamA],
      enabled: true,
      authStatus: "authenticated",
      lines: [
        "  PROFILE         LABEL  ACCOUNT  STATE    SIGN-IN        LIMIT",
        "  traycer:team:a  Atlas  -        enabled  authenticated  unknown",
      ],
    },
    {
      scope: "personal-and-seats",
      provider: switchedOff,
      rows: accounts,
      enabled: false,
      authStatus: "unknown",
      lines: [
        "  PROFILE           LABEL         ACCOUNT  STATE     SIGN-IN  LIMIT",
        "  traycer:personal  Personal      -        disabled  unknown  unknown",
        "  traycer:team:a    Atlas         -        disabled  unknown  unknown",
        "  traycer:team:b    Birch\\x0aLab  -        disabled  unknown  unknown",
      ],
    },
  ] as const)(
    "prints $scope payer rows with the provider's sign-in state (enabled=$enabled)",
    async ({ scope, provider, rows, enabled, authStatus, lines }) => {
      rpcMock.mockResolvedValue({
        providers: [provider],
        native: null,
        traycerProfileScope: scope,
      });
      const result = await buildProfileListCommand({ provider: "traycer" })(
        makeCtx(),
      );
      expect(result.data).toEqual({
        providers: [
          {
            providerId: "traycer",
            harnessId: "traycer",
            profiles: rows.map((row) => ({
              ...row,
              kind: "managed",
              authStatus,
              enabled,
              rateLimitStatus: "unknown",
              email: null,
            })),
          },
        ],
      });
      expect(result.human).toBe(["traycer (Traycer)", ...lines].join("\n"));
    },
  );
  it.each(["older", "all", "claude", "managed"])(
    "preserves the sign-in listing without authn for %s",
    async (kind) => {
      const provider =
        kind === "all" ? null : kind === "claude" ? "claude" : "traycer";
      const providers = [traycer, stateFixture("claude-code", CLAUDE_PROFILES)];
      respondWith(providers);
      const original = await buildProfileListCommand({ provider })(makeCtx());
      cloud.managed = kind === "managed";
      if (kind !== "older")
        rpcMock.mockResolvedValue({
          providers,
          native: null,
          traycerProfileScope: "personal-and-seats",
        });
      const result = await buildProfileListCommand({ provider })(makeCtx());
      expect(result).toEqual(original);
      if (kind === "older" || kind === "managed") {
        expect(result.data).toEqual({
          providers: [
            { providerId: "traycer", harnessId: "traycer", profiles: [] },
          ],
        });
        expect(result.human).toBe(
          "No profiles for traycer (Traycer) on this host.",
        );
      } else {
        expect(result.data).toEqual({
          providers: [
            {
              providerId: "claude-code",
              harnessId: "claude",
              profiles: CLAUDE_PROFILES.map((profile) => ({
                ...profile,
                rateLimitStatus: "ok",
              })),
            },
          ],
        });
        expect(result.human).toBe(
          [
            "claude (Claude Code)",
            "  PROFILE    LABEL           ACCOUNT         STATE     SIGN-IN          LIMIT",
            "  ambient    Terminal login  me@example.com  enabled   authenticated    ok",
            "             Local sign-in on this computer",
            "  prof_work  Work            -               disabled  unauthenticated  ok",
          ].join("\n"),
        );
      }
      expect(cloud.auth).not.toHaveBeenCalled();
      expect(cloud.teams).not.toHaveBeenCalled();
    },
  );
  it("refuses to print rows for an unidentified team computer", async () => {
    rpcMock.mockResolvedValue({
      providers: [traycer],
      native: null,
      traycerProfileScope: "owner-team",
    });
    cloud.hosts.mockResolvedValue(
      taskDirectory([
        taskHost("host-b", null, {
          owner: { kind: "team", id: "b", name: "Team B" },
        }),
      ]),
    );
    const ctx = makeCtx();
    await expect(
      buildProfileListCommand({ provider: "traycer" })(ctx),
    ).rejects.toThrow(
      "that computer can't tell yet who can pay for Traycer on it.",
    );
    expect(ctx.output.emitResult).not.toHaveBeenCalled();
  });
});
