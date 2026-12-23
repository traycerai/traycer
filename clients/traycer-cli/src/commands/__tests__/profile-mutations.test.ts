import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { providersListUpgradeV1010ToV1011 } from "@traycer/protocol/host/registry";
import {
  providerCliStateSchema,
  providerMutationCliStateSchemaV21,
  providersAnswerProfileNameRequestSchema,
  providersAnswerProfileNameResponseSchema,
  providersListResponseSchema,
  providersListResponseSchemaV1010Preimage,
  type ProviderMutationCliStateV21,
  type ProvidersAnswerProfileNameResponse,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { HostRpcError } from "../../../../shared/host-transport/host-messenger";
import {
  callHostRpcAtResolvedEndpoint,
  callHostRpcWithDispatch,
  callHostRpcWithDispatchAndAuth,
  createManagedHostRequest,
  resolveEndpoint,
  type HostRpcDispatch,
} from "../../internal/host-rpc";
import { resolveHostAuth } from "../../internal/host-auth";
import { readSignInEnvironmentLabel } from "../../internal/sign-in-environments";
import { noopLogger } from "../../logger";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import type { CommandContext, CommandResult } from "../../runner/runner";
import {
  buildProfileRemoveCommand,
  buildProfileRenameCommand,
  buildProfileSetEnabledCommand,
} from "../profile-mutations";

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

const promptMock = vi.hoisted(() => ({
  question: vi.fn<(query: string) => Promise<string>>(),
  close: vi.fn<() => void>(),
}));

vi.mock("node:readline/promises", () => ({
  createInterface: () => promptMock,
}));

vi.mock("../../internal/host-rpc", async () => {
  const actual = await vi.importActual<
    typeof import("../../internal/host-rpc")
  >("../../internal/host-rpc");
  return {
    ...actual,
    callHostRpcAtResolvedEndpoint: vi.fn(),
    resolveEndpoint: vi.fn(),
    callHostRpcWithDispatch: vi.fn(),
    callHostRpcWithDispatchAndAuth: vi.fn(),
    createManagedHostRequest: vi.fn(),
  };
});

vi.mock("../../internal/host-auth", () => ({ resolveHostAuth: vi.fn() }));

const authMode = vi.hoisted(() => ({ managed: false }));

// These commands start in personal mode. Only the fake run slot can change.
vi.mock("../../internal/managed-host-auth", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../internal/managed-host-auth")
  >()),
  currentCliAuthMode: () => (authMode.managed ? "managed" : "interactive"),
  isManagedCliAuth: () => authMode.managed,
  isManagedSignIn: () => authMode.managed,
}));

vi.mock("../../internal/sign-in-environments", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../internal/sign-in-environments")
  >()),
  readSignInEnvironmentLabel: vi.fn(),
}));

const LISTED_AUTH = {
  authnBaseUrl: "https://authn.example.test",
  token: "fixture-session",
  userId: "fixture-person",
};

const dispatchMock = vi.fn<typeof callHostRpcWithDispatch>();

const HOST_ENDPOINT = { hostId: "fixture-host", websocketUrl: null };

function makeCtx(json: boolean, nonInteractive: boolean): CommandContext {
  return {
    runtime: {
      json,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive,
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

function mutationState(): ProviderMutationCliStateV21 {
  return providerMutationCliStateSchemaV21.parse({
    providerId: "claude-code",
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
    profiles: [],
  });
}

const PLAIN_DISPATCH: HostRpcDispatch = {
  responseTimeoutMs: null,
  requiredHostMethodVersion: null,
  signal: null,
  failFast: false,
  reauthenticate: "always",
  idempotencyKey: null,
};

const PERSONAL_DISPATCH: HostRpcDispatch = {
  ...PLAIN_DISPATCH,
  requirePersonalSignIn: true,
};

const PROFILE_ACTION_DISPATCH: HostRpcDispatch = {
  ...PERSONAL_DISPATCH,
  requiredHostMethodVersion: {
    method: "providers.setEnabled",
    version: { major: 2, minor: 1 },
  },
};

async function failureOf(run: Promise<unknown>): Promise<CliError> {
  const error = await run.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(CliError);
  if (!(error instanceof CliError)) throw new Error("unreachable");
  return error;
}

const EMPTY_LIST = providersListResponseSchema.parse({
  providers: [],
  native: null,
});

let listed: ProvidersListResponse = EMPTY_LIST;
let mutationAnswer: object = { state: mutationState() };
let nameAnswer: ProvidersAnswerProfileNameResponse | null = null;
let nameRefusal: HostRpcError | null = null;

function installHost(): void {
  dispatchMock.mockImplementation((method) => {
    if (method === "providers.list") return Promise.resolve(listed);
    if (method === "providers.answerProfileName") {
      if (nameRefusal !== null) return Promise.reject(nameRefusal);
      if (nameAnswer !== null) return Promise.resolve(nameAnswer);
      return Promise.reject(
        new Error("unexpected providers.answerProfileName"),
      );
    }
    return Promise.resolve(mutationAnswer);
  });
}

type DispatchCall = (typeof dispatchMock.mock.calls)[number];

function onlyCallTo(method: string): DispatchCall {
  const calls = dispatchMock.mock.calls.filter((call) => call[0] === method);
  expect(calls).toHaveLength(1);
  const call = calls[0];
  if (call === undefined) throw new Error(`unreachable: no ${method} call`);
  return call;
}

beforeEach(() => {
  vi.clearAllMocks();
  authMode.managed = false;
  listed = EMPTY_LIST;
  mutationAnswer = { state: mutationState() };
  nameAnswer = null;
  nameRefusal = null;
  vi.mocked(callHostRpcWithDispatchAndAuth).mockImplementation(
    async (method, params, dispatch) => ({
      response: await dispatchMock(method, params, dispatch),
      auth: LISTED_AUTH,
    }),
  );
  vi.mocked(readSignInEnvironmentLabel).mockResolvedValue("Personal");
  vi.mocked(resolveEndpoint).mockResolvedValue(HOST_ENDPOINT);
  installHost();
});

afterEach(() => {
  expect(callHostRpcWithDispatch).not.toHaveBeenCalled();
  expect(createManagedHostRequest).not.toHaveBeenCalled();
});

describe("traycer profile rename", () => {
  it("renames through providers.setEnabled with the 2.1 floor", async () => {
    const result = await buildProfileRenameCommand({
      provider: "claude",
      profile: "prof_work",
      label: "Work account",
    })(makeCtx(false, false));

    expect(dispatchMock).toHaveBeenCalledTimes(2);
    expect(dispatchMock).toHaveBeenCalledWith(
      "providers.setEnabled",
      {
        providerId: "claude-code",
        enabled: true,
        profileAction: {
          type: "rename",
          profileId: "prof_work",
          label: "Work account",
          environmentProfileId: null,
        },
      },
      PROFILE_ACTION_DISPATCH,
    );
    expect(result.exitCode).toBe(0);
    expect(result.data).toEqual({
      providerId: "claude-code",
      profileId: "prof_work",
      label: "Work account",
    });
    expect(result.human).toBe(
      'Renamed claude (Claude Code) profile prof_work to "Work account".',
    );
  });

  it("escapes control characters in the human line and sends the label unchanged", async () => {
    const label = "Work\u001b[31m";

    const result = await buildProfileRenameCommand({
      provider: "claude",
      profile: "prof_work",
      label,
    })(makeCtx(false, false));

    expect(onlyCallTo("providers.setEnabled")[1]).toEqual(
      expect.objectContaining({
        profileAction: expect.objectContaining({ label }),
      }),
    );
    expect(result.data).toEqual(expect.objectContaining({ label }));
    expect(result.human).toBe(
      'Renamed claude (Claude Code) profile prof_work to "Work\\x1b[31m".',
    );
    expect(result.human).not.toContain("\u001b");
  });

  it("trims the label before sending it", async () => {
    await buildProfileRenameCommand({
      provider: "claude-code",
      profile: "prof_work",
      label: "  Work  ",
    })(makeCtx(false, false));

    expect(onlyCallTo("providers.setEnabled")[1]).toEqual(
      expect.objectContaining({
        profileAction: expect.objectContaining({ label: "Work" }),
      }),
    );
  });

  it("can rename the ambient profile", async () => {
    await buildProfileRenameCommand({
      provider: "claude",
      profile: "ambient",
      label: "Terminal",
    })(makeCtx(false, false));

    expect(onlyCallTo("providers.setEnabled")[1]).toEqual(
      expect.objectContaining({
        profileAction: {
          type: "rename",
          profileId: "ambient",
          label: "Terminal",
          environmentProfileId: null,
        },
      }),
    );
  });

  it("rejects an empty or whitespace-only label before any RPC", async () => {
    for (const label of ["", "   "]) {
      const error = await failureOf(
        buildProfileRenameCommand({
          provider: "claude",
          profile: "prof_work",
          label,
        })(makeCtx(false, false)),
      );
      expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    }
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("rejects a label over 64 characters before any RPC, and accepts exactly 64", async () => {
    const error = await failureOf(
      buildProfileRenameCommand({
        provider: "claude",
        profile: "prof_work",
        label: "x".repeat(65),
      })(makeCtx(false, false)),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(dispatchMock).not.toHaveBeenCalled();

    await buildProfileRenameCommand({
      provider: "claude",
      profile: "prof_work",
      label: "x".repeat(64),
    })(makeCtx(false, false));
    expect(dispatchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects an unknown provider and an empty profile before any RPC", async () => {
    const unknownProvider = await failureOf(
      buildProfileRenameCommand({
        provider: "nope",
        profile: "prof_work",
        label: "Work",
      })(makeCtx(false, false)),
    );
    const emptyProfile = await failureOf(
      buildProfileRenameCommand({
        provider: "claude",
        profile: "  ",
        label: "Work",
      })(makeCtx(false, false)),
    );

    expect(unknownProvider.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(emptyProfile.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(dispatchMock).not.toHaveBeenCalled();
  });
});

describe("traycer profile enable / disable", () => {
  it("sends providers.setProfileEnabled with enabled true", async () => {
    mutationAnswer = { profileId: "prof_work", enabled: true };

    const result = await buildProfileSetEnabledCommand({
      provider: "claude",
      profile: "prof_work",
      enabled: true,
    })(makeCtx(false, false));

    expect(dispatchMock).toHaveBeenCalledWith(
      "providers.setProfileEnabled",
      { providerId: "claude-code", profileId: "prof_work", enabled: true },
      PERSONAL_DISPATCH,
    );
    expect(result.exitCode).toBe(0);
    expect(result.data).toEqual({
      providerId: "claude-code",
      profileId: "prof_work",
      enabled: true,
    });
    expect(result.human).toBe(
      "Enabled claude (Claude Code) profile prof_work.",
    );
  });

  it("sends providers.setProfileEnabled with enabled false", async () => {
    mutationAnswer = { profileId: "prof_work", enabled: false };

    const result = await buildProfileSetEnabledCommand({
      provider: "claude-code",
      profile: "prof_work",
      enabled: false,
    })(makeCtx(false, false));

    expect(dispatchMock).toHaveBeenCalledWith(
      "providers.setProfileEnabled",
      { providerId: "claude-code", profileId: "prof_work", enabled: false },
      PERSONAL_DISPATCH,
    );
    expect(result.human).toBe(
      "Disabled claude (Claude Code) profile prof_work.",
    );
  });

  it("reports the state the host answered, not the one requested", async () => {
    mutationAnswer = { profileId: "prof_work", enabled: true };

    const result = await buildProfileSetEnabledCommand({
      provider: "claude",
      profile: "prof_work",
      enabled: false,
    })(makeCtx(false, false));

    expect(result.data).toEqual(expect.objectContaining({ enabled: true }));
    expect(result.human).toContain("Enabled");
  });

  it("can disable the ambient profile", async () => {
    mutationAnswer = { profileId: "ambient", enabled: false };

    await buildProfileSetEnabledCommand({
      provider: "claude",
      profile: "ambient",
      enabled: false,
    })(makeCtx(false, false));

    expect(onlyCallTo("providers.setProfileEnabled")[1]).toEqual({
      providerId: "claude-code",
      profileId: "ambient",
      enabled: false,
    });
  });
});

describe("traycer profile remove", () => {
  it("refuses the ambient profile before any RPC, even with --yes", async () => {
    const error = await failureOf(
      buildProfileRemoveCommand({
        provider: "claude",
        profile: "ambient",
        yes: true,
      })(makeCtx(false, false)),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(error.message).toBe(
      "traycer: the local sign-in cannot be removed. Use 'traycer profile disable' to stop Traycer using it.",
    );
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it.each([
    { json: true, nonInteractive: false },
    { json: false, nonInteractive: true },
  ])(
    "requires --yes when a local removal cannot prompt (%o)",
    async ({ json, nonInteractive }) => {
      const error = await failureOf(
        buildProfileRemoveCommand({
          provider: "claude",
          profile: "prof_work",
          yes: false,
        })(makeCtx(json, nonInteractive)),
      );

      expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
      expect(error.message).toBe(
        "traycer: removing a profile deletes its stored sign-in - pass --yes to confirm.",
      );
      expect(dispatchMock.mock.calls.map(([method]) => method)).toEqual([
        "providers.list",
      ]);
    },
  );

  it("describes the reach of record removals when requiring --yes", async () => {
    installRecord(null);
    const error = await failureOf(
      buildProfileRemoveCommand({
        provider: "claude",
        profile: "old-id",
        yes: false,
      })(makeCtx(true, false)),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(error.message).toBe(
      "traycer: removing this profile removes it from every list in the environment - pass --yes to confirm.",
    );
    expect(dispatchMock.mock.calls.map(([method]) => method)).toEqual([
      "providers.list",
    ]);
  });

  it("removes through providers.setEnabled with the 2.1 floor when --yes is given", async () => {
    const result = await buildProfileRemoveCommand({
      provider: "claude",
      profile: "prof_work",
      yes: true,
    })(makeCtx(true, true));

    expect(dispatchMock).toHaveBeenCalledTimes(2);
    expect(dispatchMock).toHaveBeenCalledWith(
      "providers.setEnabled",
      {
        providerId: "claude-code",
        enabled: true,
        profileAction: { type: "remove", profileId: "prof_work" },
      },
      PROFILE_ACTION_DISPATCH,
    );
    expect(result.exitCode).toBe(0);
    expect(result.data).toEqual({
      providerId: "claude-code",
      profileId: "prof_work",
      removed: true,
    });
    expect(result.human).toBe(
      "Removed claude (Claude Code) profile prof_work.",
    );
  });

  describe("at the prompt", () => {
    const stdinTtyBefore = Object.getOwnPropertyDescriptor(
      process.stdin,
      "isTTY",
    );

    function removeAtPrompt(): Promise<unknown> {
      return buildProfileRemoveCommand({
        provider: "claude",
        profile: "prof_work",
        yes: false,
      })(makeCtx(false, false));
    }

    beforeEach(() => {
      Object.defineProperty(process.stdin, "isTTY", {
        value: true,
        configurable: true,
        writable: true,
      });
    });

    afterEach(() => {
      if (stdinTtyBefore === undefined) {
        Reflect.deleteProperty(process.stdin, "isTTY");
      } else {
        Object.defineProperty(process.stdin, "isTTY", stdinTtyBefore);
      }
    });

    it("sends no write through either route when the slot becomes managed at the prompt", async () => {
      publishList([{ ...ALIAS_ROW, profileId: "prof_work" }], []);
      promptMock.question.mockImplementationOnce(async () => {
        authMode.managed = true;
        return "y";
      });

      const error = await failureOf(removeAtPrompt());

      expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
      expect(promptMock.question).toHaveBeenCalledTimes(1);
      expect(dispatchMock.mock.calls.map(([method]) => method)).toEqual([
        "providers.list",
      ]);
    });

    it("reports a failed list read before asking for confirmation", async () => {
      const listFailure = new HostRpcError({
        code: "RPC_ERROR",
        message: "Provider list unavailable.",
        method: "providers.list",
        requestId: "fixture-request",
        fatalDetails: null,
      });
      dispatchMock.mockRejectedValueOnce(listFailure);

      const error = await failureOf(removeAtPrompt());

      expect(error.message).toBe("Provider list unavailable.");
      expect(dispatchMock.mock.calls.map(([method]) => method)).toEqual([
        "providers.list",
      ]);
      expect(promptMock.question).not.toHaveBeenCalled();
    });

    it("treats a rejected question (Ctrl+C or a closed stdin) as no, and removes nothing", async () => {
      promptMock.question.mockRejectedValue(new Error("readline was closed"));

      const error = await failureOf(removeAtPrompt());

      expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
      expect(error.message).toBe("traycer: profile not removed.");
      expect(promptMock.close).toHaveBeenCalledTimes(1);
      expect(dispatchMock.mock.calls.map(([method]) => method)).toEqual([
        "providers.list",
      ]);
    });

    it("treats an answer other than yes as no, and removes nothing", async () => {
      promptMock.question.mockResolvedValue("n");

      const error = await failureOf(removeAtPrompt());

      expect(error.message).toBe("traycer: profile not removed.");
      expect(dispatchMock.mock.calls.map(([method]) => method)).toEqual([
        "providers.list",
      ]);
    });

    it("asks to remove a synced record from every list before sending a write", async () => {
      installRecord(null);
      promptMock.question.mockResolvedValue("n");

      const error = await failureOf(
        buildProfileRemoveCommand({
          provider: "claude",
          profile: "old-id",
          yes: false,
        })(makeCtx(false, false)),
      );

      expect(error.message).toBe("traycer: profile not removed.");
      expect(promptMock.question).toHaveBeenCalledExactlyOnceWith(
        "Remove Work from every list in Personal. Running work finishes first. [y/N] ",
      );
      expect(dispatchMock.mock.calls.map(([method]) => method)).toEqual([
        "providers.list",
      ]);
      expect(resolveHostAuth).not.toHaveBeenCalled();
    });

    it("refuses a confirmed synced removal if the stored sign-in changed", async () => {
      installRecord(null);
      const fetchMock = vi.fn<typeof fetch>(async () => Response.error());
      vi.stubGlobal("fetch", fetchMock);
      try {
        promptMock.question.mockImplementationOnce(async () => {
          vi.mocked(resolveHostAuth).mockResolvedValue({
            ...LISTED_AUTH,
            userId: "different-fixture-person",
          });
          return "y";
        });

        const error = await failureOf(
          buildProfileRemoveCommand({
            provider: "claude",
            profile: "old-id",
            yes: false,
          })(makeCtx(false, false)),
        );

        expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("removes the profile on a yes", async () => {
      promptMock.question.mockResolvedValue("y");

      await removeAtPrompt();

      const questionAt = promptMock.question.mock.invocationCallOrder[0];
      const listAt = dispatchMock.mock.invocationCallOrder[0];
      const removalAt = dispatchMock.mock.invocationCallOrder[1];
      if (
        questionAt === undefined ||
        listAt === undefined ||
        removalAt === undefined
      ) {
        throw new Error("unreachable");
      }
      expect(dispatchMock.mock.calls.map((call) => call[0])).toEqual([
        "providers.list",
        "providers.setEnabled",
      ]);
      expect(promptMock.question).toHaveBeenCalledExactlyOnceWith(
        "Remove claude (Claude Code) profile prof_work and its stored sign-in? [y/N] ",
      );
      expect(listAt).toBeLessThan(questionAt);
      expect(questionAt).toBeLessThan(removalAt);
      expect(promptMock.close).toHaveBeenCalledTimes(1);
    });
  });

  it("validates the provider before anything else", async () => {
    const error = await failureOf(
      buildProfileRemoveCommand({
        provider: "nope",
        profile: "prof_work",
        yes: true,
      })(makeCtx(false, false)),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(dispatchMock).not.toHaveBeenCalled();
  });
});

interface ListedRowSpec {
  readonly profileId: string;
  readonly aliases: readonly string[];
  readonly environmentProfileId?: string;
  /** Null omits the key. An empty array is a row rename still sends as today. */
  readonly otherNames: readonly string[] | null;
}

interface RemovedSpec {
  readonly providerId: string;
  readonly profileId: string;
  readonly aliases: readonly string[];
}

function profileRecord(row: {
  readonly profileId: string;
  readonly kind: "ambient" | "managed";
  readonly label: string;
  readonly email: string;
}): object {
  return {
    profileId: row.profileId,
    kind: row.kind,
    authType: "oauth",
    label: row.label,
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: { email: row.email, tier: null, accountUuid: null },
    usageUpdatedAt: null,
    rateLimitStatus: "ok",
    enabled: true,
  };
}

function claudeProvider(profiles: readonly object[]): object {
  return {
    providerId: "claude-code",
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
    profiles,
  };
}

function publishList(
  profiles: readonly ListedRowSpec[],
  removedProfiles: readonly RemovedSpec[],
): void {
  listed = providersListResponseSchema.parse({
    providers: [
      claudeProvider(
        profiles.map((row) => ({
          ...profileRecord({
            profileId: row.profileId,
            kind: "managed",
            label: "Work",
            email: "work@example.test",
          }),
          aliases: [...row.aliases],
          environmentProfileId: row.environmentProfileId,
          personNotice: null,
          terminalOnThisComputer: false,
          ...(row.otherNames === null
            ? {}
            : { otherNames: [...row.otherNames] }),
        })),
      ),
    ],
    native: null,
    removedProfiles: removedProfiles.map((entry) => ({
      providerId: entry.providerId,
      profileId: entry.profileId,
      aliases: [...entry.aliases],
    })),
  });
}

const ALIAS_ROW: ListedRowSpec = {
  profileId: "row-own",
  aliases: ["old-id"],
  otherNames: null,
};

function installRecord(otherNames: readonly string[] | null): void {
  publishList(
    [{ ...ALIAS_ROW, environmentProfileId: ALIAS_ROW.profileId, otherNames }],
    [],
  );
  listed = { ...listed, profileRecordsEnvironmentId: "fixture-environment" };
  vi.mocked(resolveHostAuth).mockResolvedValue(LISTED_AUTH);
  dispatchMock.mockImplementation(async (method) => {
    if (method === "providers.list") return listed;
    if (method === "environment.host.read")
      return {
        environment: { environmentId: "different-environment", label: "Team" },
      };
    throw new HostRpcError({
      code: "binding-changed",
      message: "This connection changed. Refresh and try again.",
      method,
      requestId: "fixture-request",
      fatalDetails: null,
    });
  });
}

function recordActionResponse() {
  return {
    profileId: ALIAS_ROW.profileId,
    harnessId: "claude",
    recordRevision: "1",
  };
}

const RECORDS_PATH = "/api/v3/environments/fixture-environment/profile-records";
const ITEMS_PATH = "/api/v3/environments/fixture-environment/items";

describe("synced profile mutations", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("requests a host update when the listed record has no environment witness", async () => {
    installRecord(null);
    listed = { ...listed, profileRecordsEnvironmentId: undefined };

    const error = await failureOf(renameProfile("old-id", "Chosen"));

    expect(error.code).toBe(CLI_ERROR_CODES.HOST_INCOMPATIBLE);
    expect(error.message).toBe(
      "The host is out of date. Reinstall the latest host with 'traycer host update'.",
    );
    expect(dispatchMock.mock.calls.map(([method]) => method)).toEqual([
      "providers.list",
    ]);
    expect(resolveHostAuth).not.toHaveBeenCalled();
  });

  it.each(["GET", "PUT"] as const)(
    "reports a missing synced environment when authn returns 404 to %s",
    async (method) => {
      installRecord(null);
      const fetchMock = vi.fn<typeof fetch>(async (_url, init) =>
        init?.method === method
          ? new Response(null, { status: 404 })
          : Response.json({
              items: [
                {
                  kind: "managed_profile",
                  key: "claude:row-own",
                  value: { enabled: true },
                  revision: 5,
                },
              ],
            }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const error = await failureOf(
        buildProfileSetEnabledCommand({
          provider: "claude",
          profile: "old-id",
          enabled: false,
        })(makeCtx(false, false)),
      );

      expect(error.code).toBe(CLI_ERROR_CODES.NOT_FOUND);
      expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual(
        method === "GET" ? ["GET"] : ["GET", "PUT"],
      );
    },
  );

  it("reports a cloud refusal without trying a local mutation", async () => {
    installRecord(null);
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json(
        {
          statusCode: 403,
          error: "Forbidden",
          code: "environment_action_forbidden",
        },
        { status: 403 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const error = await failureOf(
      buildProfileRemoveCommand({
        provider: "claude",
        profile: "old-id",
        yes: true,
      })(makeCtx(true, true)),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.FORBIDDEN);
    expect(error.details).toEqual({ reason: "environment_action_forbidden" });
    expect(dispatchMock.mock.calls.map(([method]) => method)).toEqual([
      "providers.list",
    ]);
  });

  it.each(
    [
      {
        verb: "remove",
        run: () =>
          buildProfileRemoveCommand({
            provider: "claude",
            profile: "old-id",
            yes: true,
          })(makeCtx(true, true)),
      },
      { verb: "rename", run: () => renameProfile("old-id", "Chosen") },
      {
        verb: "enable",
        run: () =>
          buildProfileSetEnabledCommand({
            provider: "claude",
            profile: "old-id",
            enabled: true,
          })(makeCtx(false, false)),
      },
      {
        verb: "disable",
        run: () =>
          buildProfileSetEnabledCommand({
            provider: "claude",
            profile: "old-id",
            enabled: false,
          })(makeCtx(false, false)),
      },
    ].flatMap((write) => [
      {
        ...write,
        caller: "an agent session",
        agentId: "fixture-agent",
        initiator: undefined,
      },
      {
        ...write,
        caller: "a Desktop-run CLI",
        agentId: undefined,
        initiator: "desktop",
      },
    ]),
  )(
    "hands the host the listed environment once authn accepts a synced $verb from $caller",
    async ({ run, agentId, initiator }) => {
      vi.stubEnv("TRAYCER_AGENT_ID", agentId);
      vi.stubEnv("TRAYCER_HOST_UPDATE_INITIATOR", initiator);
      installRecord(null);
      const item = {
        kind: "managed_profile",
        key: "claude:row-own",
        value: { enabled: true, name: "Work" },
        revision: 5,
      };
      const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
        if (init?.method === "GET") return Response.json({ items: [item] });
        if (init?.method === "PUT")
          return Response.json({ item: { ...item, revision: 6 } });
        return Response.json(
          String(url).endsWith("/name")
            ? { ...recordActionResponse(), name: "Chosen" }
            : recordActionResponse(),
        );
      });
      vi.stubGlobal("fetch", fetchMock);

      await run();

      expect(callHostRpcAtResolvedEndpoint).toHaveBeenCalledExactlyOnceWith(
        "environment.readNow",
        { environmentId: "fixture-environment" },
        HOST_ENDPOINT,
        LISTED_AUTH,
        PLAIN_DISPATCH,
      );
      const lastWrite = Math.max(...fetchMock.mock.invocationCallOrder);
      expect(
        vi.mocked(callHostRpcAtResolvedEndpoint).mock.invocationCallOrder[0],
      ).toBeGreaterThan(lastWrite);
    },
  );

  it("hands the host nothing when authn refuses the write", async () => {
    installRecord(null);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        Response.json(
          {
            statusCode: 403,
            error: "Forbidden",
            code: "environment_action_forbidden",
          },
          { status: 403 },
        ),
      ),
    );

    await failureOf(
      buildProfileRemoveCommand({
        provider: "claude",
        profile: "old-id",
        yes: true,
      })(makeCtx(true, true)),
    );

    expect(callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
  });

  it("succeeds when the host cannot be asked to read an accepted write", async () => {
    installRecord(null);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => Response.json(recordActionResponse())),
    );
    vi.mocked(callHostRpcAtResolvedEndpoint).mockRejectedValueOnce(
      new Error("host unreachable"),
    );

    const result = await buildProfileRemoveCommand({
      provider: "claude",
      profile: "old-id",
      yes: true,
    })(makeCtx(true, true));

    expect(result.data).toMatchObject({ removed: true });
    expect(callHostRpcAtResolvedEndpoint).toHaveBeenCalledOnce();
  });

  it("renames a synced account even when its local backing row is unreadable", async () => {
    installRecord(["Previous"]);
    listed = {
      ...listed,
      providers: listed.providers.map((provider) => ({
        ...provider,
        profiles: provider.profiles.map((profile) => ({
          ...profile,
          readability: {
            kind: "unreadable",
            reason: "Local profile record could not be read",
          },
        })),
      })),
    };
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({
        ...recordActionResponse(),
        profileId: "merged-row",
        name: "Settled",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await renameProfile("old-id", "Chosen");

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      new URL(`${RECORDS_PATH}/row-own/name`, "https://authn.example.test"),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ harnessId: "claude", name: "Chosen" }),
      }),
    );
    expect(result.data).toEqual({
      providerId: "claude-code",
      profileId: "merged-row",
      label: "Settled",
    });
    expect(result.human).toBe(
      'Renamed claude (Claude Code) profile merged-row to "Settled".',
    );
  });

  it("removes the record in the listed environment and reports the id authn confirms", async () => {
    installRecord(null);
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ ...recordActionResponse(), profileId: "merged-row" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await buildProfileRemoveCommand({
      provider: "claude",
      profile: "old-id",
      yes: true,
    })(makeCtx(true, true));

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      new URL(`${RECORDS_PATH}/row-own/remove`, "https://authn.example.test"),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ harnessId: "claude" }),
      }),
    );
    expect(result.data).toEqual({
      providerId: "claude-code",
      profileId: "merged-row",
      removed: true,
    });
    expect(result.human).toBe(
      "Removed claude (Claude Code) profile merged-row.",
    );
  });

  it.each([
    { enabled: true, verb: "Enabled" },
    { enabled: false, verb: "Disabled" },
  ])(
    "$verb the record identified by the alias via the revision-checked item",
    async ({ enabled, verb }) => {
      installRecord(null);
      const item = {
        kind: "managed_profile",
        key: "claude:row-own",
        value: { enabled: !enabled, name: "Work" },
        revision: 5,
      };
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ items: [item] }))
        .mockResolvedValueOnce(
          Response.json({
            item: { ...item, value: { ...item.value, enabled }, revision: 6 },
          }),
        );
      vi.stubGlobal("fetch", fetchMock);

      const result = await buildProfileSetEnabledCommand({
        provider: "claude",
        profile: "old-id",
        enabled,
      })(makeCtx(false, false));

      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        new URL(
          `${ITEMS_PATH}?kind=managed_profile`,
          "https://authn.example.test",
        ),
        expect.objectContaining({ method: "GET" }),
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        new URL(`${ITEMS_PATH}/managed_profile`, "https://authn.example.test"),
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            key: item.key,
            os: null,
            value: { ...item.value, enabled },
            revision: item.revision,
            upload: null,
          }),
        }),
      );
      expect(result.data).toEqual({
        providerId: "claude-code",
        profileId: "row-own",
        enabled,
      });
      expect(result.human).toBe(
        `${verb} claude (Claude Code) profile row-own.`,
      );
    },
  );
});

describe("alias look-up", () => {
  it("sends an unknown id as typed from rename, remove, enable and disable", async () => {
    publishList([ALIAS_ROW], []);
    const typed = "missing-id";

    const renamed = await buildProfileRenameCommand({
      provider: "claude",
      profile: typed,
      label: "Renamed",
    })(makeCtx(false, false));
    expect(onlyCallTo("providers.setEnabled")[1]).toEqual(
      expect.objectContaining({
        profileAction: {
          type: "rename",
          profileId: typed,
          label: "Renamed",
          environmentProfileId: null,
        },
      }),
    );
    expect(renamed.data).toEqual(expect.objectContaining({ profileId: typed }));

    dispatchMock.mockClear();
    const removed = await buildProfileRemoveCommand({
      provider: "claude",
      profile: typed,
      yes: true,
    })(makeCtx(true, true));
    expect(onlyCallTo("providers.setEnabled")[1]).toEqual(
      expect.objectContaining({
        profileAction: { type: "remove", profileId: typed },
      }),
    );
    expect(removed.data).toEqual(expect.objectContaining({ profileId: typed }));

    dispatchMock.mockClear();
    mutationAnswer = { profileId: typed, enabled: true };
    const enabled = await buildProfileSetEnabledCommand({
      provider: "claude",
      profile: typed,
      enabled: true,
    })(makeCtx(false, false));
    expect(onlyCallTo("providers.setProfileEnabled")[1]).toEqual({
      providerId: "claude-code",
      profileId: typed,
      enabled: true,
    });
    expect(enabled.data).toEqual(
      expect.objectContaining({ profileId: typed, enabled: true }),
    );

    dispatchMock.mockClear();
    mutationAnswer = { profileId: typed, enabled: false };
    const disabled = await buildProfileSetEnabledCommand({
      provider: "claude",
      profile: typed,
      enabled: false,
    })(makeCtx(false, false));
    expect(onlyCallTo("providers.setProfileEnabled")[1]).toEqual({
      providerId: "claude-code",
      profileId: typed,
      enabled: false,
    });
    expect(disabled.data).toEqual(
      expect.objectContaining({ profileId: typed, enabled: false }),
    );
  });

  it("sends an id found only in removedProfiles as typed", async () => {
    publishList(
      [ALIAS_ROW],
      [
        {
          providerId: "claude-code",
          profileId: "gone-id",
          aliases: ["gone-alias"],
        },
      ],
    );

    await buildProfileRenameCommand({
      provider: "claude",
      profile: "gone-id",
      label: "Renamed",
    })(makeCtx(false, false));
    expect(onlyCallTo("providers.setEnabled")[1]).toEqual(
      expect.objectContaining({
        profileAction: expect.objectContaining({ profileId: "gone-id" }),
      }),
    );

    dispatchMock.mockClear();
    await buildProfileRenameCommand({
      provider: "claude",
      profile: "gone-alias",
      label: "Renamed",
    })(makeCtx(false, false));
    expect(onlyCallTo("providers.setEnabled")[1]).toEqual(
      expect.objectContaining({
        profileAction: expect.objectContaining({ profileId: "gone-alias" }),
      }),
    );

    dispatchMock.mockClear();
    await buildProfileRemoveCommand({
      provider: "claude",
      profile: "gone-id",
      yes: true,
    })(makeCtx(true, true));
    expect(onlyCallTo("providers.setEnabled")[1]).toEqual(
      expect.objectContaining({
        profileAction: { type: "remove", profileId: "gone-id" },
      }),
    );

    dispatchMock.mockClear();
    mutationAnswer = { profileId: "gone-id", enabled: true };
    await buildProfileSetEnabledCommand({
      provider: "claude",
      profile: "gone-id",
      enabled: true,
    })(makeCtx(false, false));
    expect(onlyCallTo("providers.setProfileEnabled")[1]).toEqual(
      expect.objectContaining({ profileId: "gone-id", enabled: true }),
    );

    dispatchMock.mockClear();
    mutationAnswer = { profileId: "gone-id", enabled: false };
    await buildProfileSetEnabledCommand({
      provider: "claude",
      profile: "gone-id",
      enabled: false,
    })(makeCtx(false, false));
    expect(onlyCallTo("providers.setProfileEnabled")[1]).toEqual(
      expect.objectContaining({ profileId: "gone-id", enabled: false }),
    );
  });

  it("does not guess an id listed in two rows' aliases", async () => {
    publishList(
      [
        { profileId: "row-a", aliases: ["shared-id"], otherNames: null },
        { profileId: "row-b", aliases: ["shared-id"], otherNames: null },
      ],
      [],
    );

    await buildProfileRenameCommand({
      provider: "claude",
      profile: "shared-id",
      label: "Renamed",
    })(makeCtx(false, false));
    expect(onlyCallTo("providers.setEnabled")[1]).toEqual(
      expect.objectContaining({
        profileAction: expect.objectContaining({ profileId: "shared-id" }),
      }),
    );

    dispatchMock.mockClear();
    await buildProfileRemoveCommand({
      provider: "claude",
      profile: "shared-id",
      yes: true,
    })(makeCtx(true, true));
    expect(onlyCallTo("providers.setEnabled")[1]).toEqual(
      expect.objectContaining({
        profileAction: { type: "remove", profileId: "shared-id" },
      }),
    );

    dispatchMock.mockClear();
    mutationAnswer = { profileId: "shared-id", enabled: true };
    await buildProfileSetEnabledCommand({
      provider: "claude",
      profile: "shared-id",
      enabled: true,
    })(makeCtx(false, false));
    expect(onlyCallTo("providers.setProfileEnabled")[1]).toEqual(
      expect.objectContaining({ profileId: "shared-id", enabled: true }),
    );

    dispatchMock.mockClear();
    mutationAnswer = { profileId: "shared-id", enabled: false };
    await buildProfileSetEnabledCommand({
      provider: "claude",
      profile: "shared-id",
      enabled: false,
    })(makeCtx(false, false));
    expect(onlyCallTo("providers.setProfileEnabled")[1]).toEqual(
      expect.objectContaining({ profileId: "shared-id", enabled: false }),
    );
  });

  it("sends an id that one row owns and another row lists as an alias as typed", async () => {
    publishList(
      [
        { profileId: "shared-id", aliases: [], otherNames: ["Other"] },
        { profileId: "row-b", aliases: ["shared-id"], otherNames: null },
      ],
      [],
    );

    await buildProfileRenameCommand({
      provider: "claude",
      profile: "shared-id",
      label: "Renamed",
    })(makeCtx(false, false));

    expect(onlyCallTo("providers.setEnabled")[1]).toEqual(
      expect.objectContaining({
        profileAction: {
          type: "rename",
          profileId: "shared-id",
          label: "Renamed",
          environmentProfileId: null,
        },
      }),
    );
    expect(
      dispatchMock.mock.calls.filter(
        (call) => call[0] === "providers.answerProfileName",
      ),
    ).toHaveLength(0);
  });
});

function upgradedV1010List(): ProvidersListResponse {
  const provider = providerCliStateSchema.parse(
    claudeProvider([
      profileRecord({
        profileId: "ambient",
        kind: "ambient",
        label: "Terminal",
        email: "term@example.test",
      }),
      profileRecord({
        profileId: "prof_work",
        kind: "managed",
        label: "Work",
        email: "work@example.test",
      }),
    ]),
  );
  return providersListUpgradeV1010ToV1011.upgradeResponse(
    providersListResponseSchemaV1010Preimage.parse({
      providers: [provider],
      native: null,
    }),
  );
}

describe("a 10.10 answer", () => {
  it("leaves rename, remove, enable and disable output, data and the typed id unchanged", async () => {
    const upgraded = upgradedV1010List();
    const provider = upgraded.providers[0];
    if (provider === undefined) throw new Error("unreachable");
    const ambient = provider.profiles.find(
      (profile) => profile.kind === "ambient",
    );
    const managed = provider.profiles.find(
      (profile) => profile.profileId === "prof_work",
    );
    expect(ambient?.terminalOnThisComputer).toBe(true);
    expect(ambient?.aliases).toEqual([]);
    expect(managed?.terminalOnThisComputer).toBe(false);
    expect(managed?.aliases).toEqual([]);
    expect(managed?.personNotice).toBeNull();
    expect(upgraded.removedProfiles).toEqual([]);

    const compare = async (
      run: () => Promise<CommandResult>,
      method: string,
      payload: object,
    ): Promise<void> => {
      listed = EMPTY_LIST;
      dispatchMock.mockClear();
      const today = await run();
      listed = upgraded;
      dispatchMock.mockClear();
      const fromOlderHost = await run();
      expect(fromOlderHost.exitCode).toBe(today.exitCode);
      expect(fromOlderHost.human).toBe(today.human);
      expect(fromOlderHost.data).toEqual(today.data);
      expect(onlyCallTo(method)[1]).toEqual(payload);
    };

    await compare(
      () =>
        buildProfileRenameCommand({
          provider: "claude",
          profile: "prof_work",
          label: "Work account",
        })(makeCtx(false, false)),
      "providers.setEnabled",
      {
        providerId: "claude-code",
        enabled: true,
        profileAction: {
          type: "rename",
          profileId: "prof_work",
          label: "Work account",
          environmentProfileId: null,
        },
      },
    );

    await compare(
      () =>
        buildProfileRemoveCommand({
          provider: "claude",
          profile: "prof_work",
          yes: true,
        })(makeCtx(true, true)),
      "providers.setEnabled",
      {
        providerId: "claude-code",
        enabled: true,
        profileAction: { type: "remove", profileId: "prof_work" },
      },
    );

    mutationAnswer = { profileId: "prof_work", enabled: true };
    await compare(
      () =>
        buildProfileSetEnabledCommand({
          provider: "claude",
          profile: "prof_work",
          enabled: true,
        })(makeCtx(false, false)),
      "providers.setProfileEnabled",
      { providerId: "claude-code", profileId: "prof_work", enabled: true },
    );

    mutationAnswer = { profileId: "prof_work", enabled: false };
    await compare(
      () =>
        buildProfileSetEnabledCommand({
          provider: "claude",
          profile: "prof_work",
          enabled: false,
        })(makeCtx(false, false)),
      "providers.setProfileEnabled",
      { providerId: "claude-code", profileId: "prof_work", enabled: false },
    );
  });
});

const NAMED_ROW: ListedRowSpec = {
  profileId: "row-own",
  aliases: ["old-id"],
  otherNames: ["A", "B"],
};

function answeredName(label: string): ProvidersAnswerProfileNameResponse {
  return providersAnswerProfileNameResponseSchema.parse({ label });
}

function renameProfile(profile: string, label: string): Promise<CommandResult> {
  return buildProfileRenameCommand({
    provider: "claude",
    profile,
    label,
  })(makeCtx(false, false));
}

function expectAnswerProfileName(profileId: string, label: string): void {
  const call = onlyCallTo("providers.answerProfileName");
  const request = providersAnswerProfileNameRequestSchema.parse(call[1]);
  expect(call[1]).toEqual({ providerId: "claude-code", profileId, label });
  expect(request).toEqual(call[1]);
  expect(call[2]).toEqual(PERSONAL_DISPATCH);
  expect(dispatchMock.mock.calls.map((entry) => entry[0])).toEqual([
    "providers.list",
    "providers.answerProfileName",
  ]);
}

describe("rename on a row with other names", () => {
  it("sends providers.answerProfileName for the row's own id and does not rename", async () => {
    publishList([NAMED_ROW], []);
    nameAnswer = answeredName("Chosen");

    const result = await renameProfile("row-own", "Chosen");

    expectAnswerProfileName("row-own", "Chosen");
    expect(result.exitCode).toBe(0);
    expect(result.human).toBe(
      'Renamed claude (Claude Code) profile row-own to "Chosen".',
    );
    expect(result.data).toEqual({
      providerId: "claude-code",
      profileId: "row-own",
      label: "Chosen",
    });
  });

  it("addressed to an alias still sends the row's own id", async () => {
    publishList([NAMED_ROW], []);
    nameAnswer = answeredName("Chosen");

    const result = await renameProfile("old-id", "Chosen");

    expectAnswerProfileName("row-own", "Chosen");
    expect(result.exitCode).toBe(0);
    expect(result.human).toBe(
      'Renamed claude (Claude Code) profile row-own to "Chosen".',
    );
    expect(result.data).toEqual({
      providerId: "claude-code",
      profileId: "row-own",
      label: "Chosen",
    });
  });

  it("prints the label the host answered when someone else chose just after", async () => {
    publishList([NAMED_ROW], []);
    nameAnswer = answeredName("Settled");

    const result = await renameProfile("row-own", "Chosen");

    expectAnswerProfileName("row-own", "Chosen");
    expect(result.exitCode).toBe(0);
    expect(result.human).toBe(
      'Renamed claude (Claude Code) profile row-own to "Settled".',
    );
    expect(result.data).toEqual({
      providerId: "claude-code",
      profileId: "row-own",
      label: "Settled",
    });
  });

  it("renames a row with no other names through providers.setEnabled", async () => {
    publishList(
      [
        {
          profileId: "row-plain",
          aliases: [],
          otherNames: [],
        },
      ],
      [],
    );

    const result = await renameProfile("row-plain", "Chosen");

    expect(onlyCallTo("providers.setEnabled")).toEqual([
      "providers.setEnabled",
      {
        providerId: "claude-code",
        enabled: true,
        profileAction: {
          type: "rename",
          profileId: "row-plain",
          label: "Chosen",
          environmentProfileId: null,
        },
      },
      PROFILE_ACTION_DISPATCH,
    ]);
    expect(dispatchMock.mock.calls.map((entry) => entry[0])).toEqual([
      "providers.list",
      "providers.setEnabled",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.human).toBe(
      'Renamed claude (Claude Code) profile row-plain to "Chosen".',
    );
    expect(result.data).toEqual({
      providerId: "claude-code",
      profileId: "row-plain",
      label: "Chosen",
    });
  });

  it("rejects with HOST_UNSUPPORTED when the host refuses the method, and does not rename", async () => {
    publishList([NAMED_ROW], []);
    const message =
      "This host does not support 'providers.answerProfileName'. Upgrade the host to use this feature.";
    nameRefusal = new HostRpcError({
      code: "E_HOST_UNSUPPORTED",
      message,
      requestId: "req-1",
      method: "providers.answerProfileName",
      fatalDetails: null,
    });

    const error = await failureOf(renameProfile("row-own", "Chosen"));

    expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNSUPPORTED);
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe(`traycer: ${message}`);
    expect(error.details).toEqual({
      hostShouldUpgrade: true,
      method: "providers.answerProfileName",
    });
    expect(dispatchMock.mock.calls.map((entry) => entry[0])).toEqual([
      "providers.list",
      "providers.answerProfileName",
    ]);
  });
});
