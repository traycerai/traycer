import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Command } from "commander";
import { A2A_PERMISSION_MODE_INSTRUCTION } from "@traycer/protocol/agent/agent-selection-guide-format";
import { agentCreateDowngradeV33ToV20 } from "@traycer/protocol/host/agent/contracts";
import {
  AGENT_CONFIGURE_SERVICE_TIER_REQUIRED_HOST_VERSION,
  AGENT_CREATE_SERVICE_TIER_REQUIRED_HOST_VERSION,
  AGENT_CREATE_TARGET_HOST_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host/registry";
import { createAgentRequestSchemaV32 } from "@traycer/protocol/host/agent/shared";
import { buildProgram } from "../../index";
import { buildAgentConfigureCommand } from "../agent-configure";
import { buildAgentCreateCommand } from "../agent-create";
import { buildAgentListProfilesCommand } from "../agent-list-profiles";
import { buildAgentProfileRateLimitsCommand } from "../agent-profile-rate-limits";
import {
  parseConcreteProfileSelection,
  parseCreateProfileSelection,
} from "../../internal/profile-selection";
import {
  callAgentHostRpc,
  callAgentHostRpcWithDispatch,
} from "../../internal/host-rpc";
import { HostRpcError } from "../../../../shared/host-transport/host-messenger";
import { noopLogger } from "../../logger";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import type { CommandContext } from "../../runner/runner";
import type { RuntimeContext } from "../../runner/runtime";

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
    callAgentHostRpc: vi.fn(),
    callAgentHostRpcWithDispatch: vi.fn(),
  };
});

const rpcMock = vi.mocked(callAgentHostRpc);
const dispatchMock = vi.mocked(callAgentHostRpcWithDispatch);
const PREV_ENV = {
  epic: process.env.TRAYCER_EPIC_ID,
  agent: process.env.TRAYCER_AGENT_ID,
};

function makeRuntime(): RuntimeContext {
  return {
    json: false,
    quiet: false,
    noProgress: false,
    noBootstrap: false,
    nonInteractive: false,
    environment: "production",
    logger: noopLogger,
  };
}

function makeCtx(): CommandContext {
  return {
    runtime: makeRuntime(),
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

function createOpts(profile: string | null) {
  return {
    epicId: "epic_1",
    host: null,
    senderAgentId: "agent_parent",
    name: null,
    surface: "gui",
    harness: "codex",
    model: null,
    reasoningEffort: null,
    fast: false,
    serviceTier: null,
    permissionMode: null,
    profile,
    cwd: null,
    workspacePaths: [],
    workspaceEntries: [],
  };
}

function findSubcommand(parent: Command, name: string): Command | null {
  return parent.commands.find((child) => child.name() === name) ?? null;
}

function expectAgentCommand(name: string): Command {
  const agent = findSubcommand(buildProgram(), "agent");
  expect(agent, "expected the 'agent' command group").not.toBeNull();
  if (agent === null) throw new Error("unreachable: no agent command group");
  const command = findSubcommand(agent, name);
  expect(
    command,
    `expected 'traycer agent ${name}' to be registered`,
  ).not.toBeNull();
  if (command === null) {
    throw new Error(`unreachable: 'agent ${name}' not registered`);
  }
  return command;
}

function optionFlags(command: Command): readonly (string | undefined)[] {
  return command.options.map((option) => option.long);
}

function optionDescription(command: Command, longFlag: string): string {
  const option = command.options.find((entry) => entry.long === longFlag);
  if (option === undefined) {
    throw new Error(`expected ${command.name()} to register ${longFlag}`);
  }
  return option.description;
}

// `mandatory` is commander's flag for `.requiredOption(...)` - the option must
// be SUPPLIED. (`required` only means the option takes a value argument, which
// every `--profile <ambient|id>` does whether or not it is mandatory.)
function requiredOptionFlags(
  command: Command,
): readonly (string | undefined)[] {
  return command.options
    .filter((option) => option.mandatory)
    .map((option) => option.long);
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.TRAYCER_EPIC_ID;
  delete process.env.TRAYCER_AGENT_ID;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  if (PREV_ENV.epic === undefined) delete process.env.TRAYCER_EPIC_ID;
  else process.env.TRAYCER_EPIC_ID = PREV_ENV.epic;
  if (PREV_ENV.agent === undefined) delete process.env.TRAYCER_AGENT_ID;
  else process.env.TRAYCER_AGENT_ID = PREV_ENV.agent;
});

describe("--profile parsing", () => {
  it("maps omission to ambient and keeps an explicit managed id distinguishable", () => {
    expect(parseCreateProfileSelection(null)).toEqual({ kind: "ambient" });
    expect(parseCreateProfileSelection("ambient")).toEqual({ kind: "ambient" });
    expect(parseCreateProfileSelection("prof_work")).toEqual({
      kind: "profile",
      profileId: "prof_work",
    });
  });

  it("has no last-used arm where a concrete selection is required", () => {
    expect(parseConcreteProfileSelection("ambient")).toEqual({
      kind: "ambient",
    });
    expect(parseConcreteProfileSelection(" prof_work ")).toEqual({
      kind: "profile",
      profileId: "prof_work",
    });
    expect(() => parseConcreteProfileSelection("  ")).toThrow(CliError);
  });
});

describe("agent create profile selection", () => {
  it("defaults permission mode to full access and forwards an override", async () => {
    rpcMock.mockResolvedValue({ agentId: "agent_child", warnings: [] });

    await buildAgentCreateCommand(createOpts(null))(makeCtx());
    expect(rpcMock).toHaveBeenLastCalledWith(
      "agent.create",
      expect.objectContaining({ permissionMode: "full_access" }),
    );

    await buildAgentCreateCommand({
      ...createOpts(null),
      permissionMode: "supervised",
    })(makeCtx());
    expect(rpcMock).toHaveBeenLastCalledWith(
      "agent.create",
      expect.objectContaining({ permissionMode: "supervised" }),
    );
  });

  it("sends ambient when --profile is omitted", async () => {
    rpcMock.mockResolvedValue({ agentId: "agent_child", warnings: [] });

    await buildAgentCreateCommand(createOpts(null))(makeCtx());

    expect(rpcMock).toHaveBeenCalledWith(
      "agent.create",
      expect.objectContaining({ profileSelection: { kind: "ambient" } }),
    );
  });

  it("sends the ambient selection for --profile ambient", async () => {
    rpcMock.mockResolvedValue({ agentId: "agent_child", warnings: [] });

    await buildAgentCreateCommand(createOpts("ambient"))(makeCtx());

    expect(rpcMock).toHaveBeenCalledWith(
      "agent.create",
      expect.objectContaining({ profileSelection: { kind: "ambient" } }),
    );
    expect(rpcMock.mock.calls[0]?.[1]).not.toHaveProperty(
      "targetDefaultProfile",
    );
  });

  it("forwards a foreign OS absolute workspace for a placed create with explicit ambient profile", async () => {
    dispatchMock.mockResolvedValue({ agentId: "agent_child", warnings: [] });
    const windowsWorkspace = String.raw`D:\src\traycer`;

    await buildAgentCreateCommand({
      ...createOpts("ambient"),
      host: "Build box",
      workspacePaths: [windowsWorkspace],
    })(makeCtx());

    expect(dispatchMock).toHaveBeenCalledWith(
      "agent.create",
      expect.objectContaining({
        targetHost: "Build box",
        profileSelection: { kind: "ambient" },
        workspace: {
          entries: [{ path: windowsWorkspace, workspacePath: null }],
        },
      }),
      expect.any(Object),
    );
    expect(dispatchMock.mock.calls[0]?.[1]).not.toHaveProperty(
      "targetDefaultProfile",
    );
  });

  it("rejects a relative workspace path for a placed create before RPC", async () => {
    const error = await buildAgentCreateCommand({
      ...createOpts("ambient"),
      host: "Build box",
      workspacePaths: ["relative/workspace"],
    })(makeCtx()).then(
      () => {
        throw new Error("expected a relative workspace path to be rejected");
      },
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(CliError);
    expect(error).toMatchObject({ code: CLI_ERROR_CODES.INVALID_ARGUMENT });
    expect(dispatchMock).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("sends a managed selection for any other --profile value", async () => {
    rpcMock.mockResolvedValue({ agentId: "agent_child", warnings: [] });

    await buildAgentCreateCommand(createOpts("prof_work"))(makeCtx());

    expect(rpcMock).toHaveBeenCalledWith(
      "agent.create",
      expect.objectContaining({
        profileSelection: { kind: "profile", profileId: "prof_work" },
      }),
    );
  });

  it("sends a named service tier and requires create@3.2", async () => {
    dispatchMock.mockResolvedValue({ agentId: "agent_child", warnings: [] });
    await buildAgentCreateCommand({
      ...createOpts(null),
      serviceTier: "priority",
    })(makeCtx());
    expect(dispatchMock).toHaveBeenCalledWith(
      "agent.create",
      expect.objectContaining({ serviceTier: "priority" }),
      expect.objectContaining({
        requiredHostMethodVersion:
          AGENT_CREATE_SERVICE_TIER_REQUIRED_HOST_VERSION,
      }),
    );
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("sends --host as targetHost and requires create@3.3", async () => {
    dispatchMock.mockResolvedValue({ agentId: "agent_child", warnings: [] });

    await buildAgentCreateCommand({
      ...createOpts(null),
      host: "Build box",
    })(makeCtx());

    expect(dispatchMock).toHaveBeenCalledWith(
      "agent.create",
      expect.objectContaining({
        targetHost: "Build box",
        targetDefaultProfile: true,
      }),
      expect.objectContaining({
        requiredHostMethodVersion:
          AGENT_CREATE_TARGET_HOST_REQUIRED_HOST_VERSION,
      }),
    );
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("never sends the legacy profileId field", async () => {
    rpcMock.mockResolvedValue({ agentId: "agent_child", warnings: [] });

    await buildAgentCreateCommand(createOpts("prof_work"))(makeCtx());

    expect(rpcMock.mock.calls[0]?.[1]).not.toHaveProperty("profileId");
  });
});

describe("agent create surface and harness validation", () => {
  async function expectInvalidArgument(
    opts: Parameters<typeof buildAgentCreateCommand>[0],
  ): Promise<CliError> {
    const error = await buildAgentCreateCommand(opts)(makeCtx()).then(
      () => null,
      (rejection: unknown) => rejection,
    );
    expect(error).toBeInstanceOf(CliError);
    if (!(error instanceof CliError)) throw new Error("unreachable");
    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(rpcMock).not.toHaveBeenCalled();
    expect(dispatchMock).not.toHaveBeenCalled();
    return error;
  }

  it("rejects --surface without --harness locally", async () => {
    const error = await expectInvalidArgument({
      ...createOpts(null),
      surface: "gui",
      harness: null,
    });
    expect(error.message).toContain("--harness");
    expect(error.message).toContain("codex");
  });

  it("rejects a harness the chosen surface does not support, naming the supported ones", async () => {
    const error = await expectInvalidArgument({
      ...createOpts(null),
      surface: "tui",
      harness: "kimi",
    });
    expect(error.message).toContain("kimi");
    expect(error.message).toContain("(one of: claude)");
  });

  // The host only admits a terminal child it can message (`claude`), so the
  // other terminal ids in the protocol schema are refused by the host with an
  // untyped error. The CLI offers and accepts exactly the host's set.
  it.each(["codex", "opencode", "cursor"])(
    "rejects --surface tui --harness %s locally",
    async (harness) => {
      const error = await expectInvalidArgument({
        ...createOpts(null),
        surface: "tui",
        harness,
      });
      expect(error.message).toContain(`'${harness}'`);
      expect(error.message).toContain("(one of: claude)");
    },
  );

  it("lists only the host-admitted terminal harness when --harness is missing", async () => {
    const error = await expectInvalidArgument({
      ...createOpts(null),
      surface: "tui",
      harness: null,
    });
    expect(error.message).toContain("(one of: claude)");
  });

  it("still sends --surface tui --harness claude to the host", async () => {
    rpcMock.mockResolvedValue({ agentId: "agent_child", warnings: [] });

    await buildAgentCreateCommand({
      ...createOpts(null),
      surface: "tui",
      harness: "claude",
    })(makeCtx());

    expect(rpcMock).toHaveBeenCalledWith(
      "agent.create",
      expect.objectContaining({ surface: "tui", harnessId: "claude" }),
    );
  });
});

describe("agent list-profiles", () => {
  const response = {
    providerId: "codex",
    profiles: [
      {
        selection: { kind: "ambient" },
        label: "Terminal login",
        authStatus: "authenticated",
        rateLimitStatus: "ok",
        usageUpdatedAt: 1_752_400_000_000,
        isEffectiveLastUsed: true,
      },
    ],
  };

  it("requests the harness's profiles with the caller's epic and agent context", async () => {
    rpcMock.mockResolvedValue(response);

    const result = await buildAgentListProfilesCommand({
      epicId: "epic_1",
      senderAgentId: "agent_1",
      harnessId: "codex",
    })(makeCtx());

    expect(rpcMock).toHaveBeenCalledWith("agent.listProviderProfiles", {
      epicId: "epic_1",
      senderAgentId: "agent_1",
      harnessId: "codex",
    });
    expect(result.exitCode).toBe(0);
  });

  it("passes the RPC DTO through unchanged for --json", async () => {
    rpcMock.mockResolvedValue(response);

    const result = await buildAgentListProfilesCommand({
      epicId: "epic_1",
      senderAgentId: "agent_1",
      harnessId: "codex",
    })(makeCtx());

    expect(result.data).toEqual(response);
  });

  it("keeps the reusable --profile token in human output", async () => {
    rpcMock.mockResolvedValue(response);

    const result = await buildAgentListProfilesCommand({
      epicId: "epic_1",
      senderAgentId: "agent_1",
      harnessId: "codex",
    })(makeCtx());

    expect(result.human).toContain("--profile ambient - Terminal login");
    expect(result.human).toContain("[last-used]");
  });
});

describe("agent profile-rate-limits", () => {
  const response = {
    rateLimits: {
      provider: "codex",
      available: false,
      reason: "cli_not_found",
    },
    usageUpdatedAt: null,
  };

  it("requires a concrete profile selection on the wire", async () => {
    rpcMock.mockResolvedValue(response);

    await buildAgentProfileRateLimitsCommand({
      epicId: "epic_1",
      senderAgentId: "agent_1",
      harnessId: "codex",
      profile: "prof_work",
    })(makeCtx());

    expect(rpcMock).toHaveBeenCalledWith("agent.getProviderProfileRateLimits", {
      epicId: "epic_1",
      senderAgentId: "agent_1",
      harnessId: "codex",
      profileSelection: { kind: "profile", profileId: "prof_work" },
    });
  });

  it("reports an unavailable provider read without failing the command", async () => {
    rpcMock.mockResolvedValue(response);

    const result = await buildAgentProfileRateLimitsCommand({
      epicId: "epic_1",
      senderAgentId: "agent_1",
      harnessId: "codex",
      profile: "ambient",
    })(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(result.data).toEqual(response);
    expect(result.human).toContain("unavailable (cli_not_found)");
  });
});

describe("agent configure", () => {
  const response = {
    settings: {
      harnessId: "codex",
      model: "gpt-5.6-codex",
      profileSelection: { kind: "ambient" },
      reasoningEffort: "high",
      fastMode: false,
      serviceTier: null,
      permissionMode: "supervised",
      // `agent.configure@3.0` is released and its baseline requires this on the
      // response, so the CLI still has to decode it - see the schema comment in
      // `protocol/src/host/agent/profiles.ts`.
      agentMode: "regular",
    },
    warnings: ["Fast mode is not available for 'gpt-5.6-codex'."],
  };

  it("sends the complete future run tuple the RPC requires", async () => {
    rpcMock.mockResolvedValue(response);

    const result = await buildAgentConfigureCommand({
      epicId: "epic_1",
      senderAgentId: "agent_1",
      agentId: "agent_target",
      harness: "codex",
      model: "gpt-5.6-codex",
      profile: "ambient",
      reasoningEffort: "high",
      fast: false,
      serviceTier: null,
      permissionMode: "supervised",
    })(makeCtx());

    expect(rpcMock).toHaveBeenCalledWith("agent.configure", {
      epicId: "epic_1",
      senderAgentId: "agent_1",
      agentId: "agent_target",
      harnessId: "codex",
      model: "gpt-5.6-codex",
      profileSelection: { kind: "ambient" },
      reasoningEffort: "high",
      fastMode: false,
      permissionMode: "supervised",
      routing: null,
    });
    expect(result.data).toEqual(response);
    expect(result.human).toContain("profile: --profile ambient");
    expect(result.human).toContain(
      "- Fast mode is not available for 'gpt-5.6-codex'.",
    );
  });

  it("sends a named service tier and requires configure@7.2", async () => {
    dispatchMock.mockResolvedValue(response);
    await buildAgentConfigureCommand({
      epicId: "epic_1",
      senderAgentId: "agent_1",
      agentId: "agent_target",
      harness: "codex",
      model: "gpt-5.6-codex",
      profile: "ambient",
      reasoningEffort: null,
      fast: false,
      serviceTier: "priority",
      permissionMode: null,
    })(makeCtx());
    expect(dispatchMock).toHaveBeenCalledWith(
      "agent.configure",
      expect.objectContaining({ serviceTier: "priority", fastMode: false }),
      expect.objectContaining({
        requiredHostMethodVersion:
          AGENT_CONFIGURE_SERVICE_TIER_REQUIRED_HOST_VERSION,
      }),
    );
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("sends the omitted reasoning-effort and fast-mode inputs explicitly", async () => {
    rpcMock.mockResolvedValue(response);

    await buildAgentConfigureCommand({
      epicId: "epic_1",
      senderAgentId: "agent_1",
      agentId: "agent_target",
      harness: "codex",
      model: "gpt-5.6-codex",
      profile: "prof_work",
      reasoningEffort: null,
      fast: false,
      serviceTier: null,
      permissionMode: null,
    })(makeCtx());

    expect(rpcMock).toHaveBeenCalledWith(
      "agent.configure",
      expect.objectContaining({
        reasoningEffort: null,
        fastMode: false,
        permissionMode: "full_access",
      }),
    );
  });

  it("rejects a non-GUI harness before reaching the host", async () => {
    await expect(
      buildAgentConfigureCommand({
        epicId: "epic_1",
        senderAgentId: "agent_1",
        agentId: "agent_target",
        harness: "not-a-harness",
        model: "gpt-5.6-codex",
        profile: "ambient",
        reasoningEffort: null,
        fast: false,
        serviceTier: null,
        permissionMode: null,
      })(makeCtx()),
    ).rejects.toBeInstanceOf(CliError);
    expect(rpcMock).not.toHaveBeenCalled();
  });
});

describe("version skew", () => {
  function unsupportedMethodError(method: string): HostRpcError {
    return new HostRpcError({
      code: "E_HOST_UNSUPPORTED",
      message: `This host does not support '${method}'. Upgrade the host to use this feature.`,
      requestId: "req_1",
      method,
      fatalDetails: {
        code: "E_HOST_UNSUPPORTED",
        reason: `This host does not support '${method}'.`,
        incompatibleMethods: null,
        upgradeGuidance: {
          clientShouldUpgrade: false,
          hostShouldUpgrade: true,
        },
      },
    });
  }

  it("turns an absent optional method into host-upgrade guidance", async () => {
    rpcMock.mockRejectedValue(
      unsupportedMethodError("agent.listProviderProfiles"),
    );

    const error = await buildAgentListProfilesCommand({
      epicId: "epic_1",
      senderAgentId: "agent_1",
      harnessId: "codex",
    })(makeCtx()).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(CliError);
    if (!(error instanceof CliError)) throw new Error("unreachable");
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNSUPPORTED);
    expect(error.message).toContain("Upgrade the host");
    expect(error.details).toEqual({
      hostShouldUpgrade: true,
      method: "agent.listProviderProfiles",
    });
  });

  it("surfaces upgrade guidance for configure against a host without it", async () => {
    rpcMock.mockRejectedValue(unsupportedMethodError("agent.configure"));

    const error = await buildAgentConfigureCommand({
      epicId: "epic_1",
      senderAgentId: "agent_1",
      agentId: "agent_target",
      harness: "codex",
      model: "gpt-5.6-codex",
      profile: "ambient",
      reasoningEffort: null,
      fast: false,
      serviceTier: null,
      permissionMode: null,
    })(makeCtx()).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(CliError);
    if (!(error instanceof CliError)) throw new Error("unreachable");
    expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNSUPPORTED);
  });

  // The requests the CLI actually builds, run through the REAL v3→v2 create
  // downgrade a host-v1.1.7 manifest triggers in the transport. Every profile
  // selection must fail because released v2.0 cannot carry permission intent.
  function cliCreateRequest(profile: string | null) {
    return createAgentRequestSchemaV32.parse({
      senderAgentId: "agent_parent",
      epicId: "epic_1",
      name: null,
      surface: "gui",
      harnessId: "codex",
      model: null,
      // v3.0 is released, so its request still requires the field.
      agentMode: "regular",
      reasoningEffort: null,
      fastMode: null,
      permissionMode: "full_access",
      workspace: null,
      profileSelection: parseCreateProfileSelection(profile),
      routing: null,
    });
  }

  it("refuses to downgrade an omitted --profile onto an old host", () => {
    const downgraded = agentCreateDowngradeV33ToV20.downgradeRequest(
      cliCreateRequest(null),
    );

    expect(downgraded.ok).toBe(false);
    if (downgraded.ok) throw new Error("unreachable");
    expect(downgraded.error.code).toBe("DOWNGRADE_UNSUPPORTED");
    expect(downgraded.error.message).toContain("Upgrade the host");
  });

  it("refuses to downgrade an explicit --profile ambient onto an old host", () => {
    const downgraded = agentCreateDowngradeV33ToV20.downgradeRequest(
      cliCreateRequest("ambient"),
    );

    expect(downgraded.ok).toBe(false);
    if (downgraded.ok) throw new Error("unreachable");
    expect(downgraded.error.message).toMatch(/upgrade the host/i);
  });

  it("refuses to drop full-access permissions on an old host even for a managed profile", () => {
    const downgraded = agentCreateDowngradeV33ToV20.downgradeRequest(
      cliCreateRequest("prof_work"),
    );

    expect(downgraded.ok).toBe(false);
    if (downgraded.ok) throw new Error("unreachable");
    expect(downgraded.error.message).toContain("permission mode");
  });
});

describe("command registration", () => {
  it("registers the profile-aware agent commands alongside the existing family", () => {
    expect(optionFlags(expectAgentCommand("create"))).toContain("--profile");
    expect(optionFlags(expectAgentCommand("create"))).toContain(
      "--service-tier",
    );
    expect(optionFlags(expectAgentCommand("create"))).toContain(
      "--permission-mode",
    );
    expect(optionFlags(expectAgentCommand("list-profiles"))).not.toContain(
      "--epic-id",
    );
    expect(
      requiredOptionFlags(expectAgentCommand("profile-rate-limits")),
    ).toContain("--profile");
    expect(requiredOptionFlags(expectAgentCommand("configure"))).toEqual(
      expect.arrayContaining([
        "--agent-id",
        "--harness",
        "--model",
        "--profile",
      ]),
    );
    expect(optionFlags(expectAgentCommand("configure"))).toEqual(
      expect.arrayContaining([
        "--reasoning-effort",
        "--fast",
        "--service-tier",
        "--permission-mode",
        "--json",
      ]),
    );
  });

  it("does not make --profile required on create, where omission defaults to ambient", () => {
    const create = expectAgentCommand("create");
    expect(requiredOptionFlags(create)).not.toContain("--profile");
    const description = optionDescription(create, "--profile");
    expect(description).toContain("Omit to use 'ambient'");
    expect(description).not.toContain("last-used");
  });

  it("requires full access in create and configure help unless the guide explicitly overrides it", () => {
    for (const commandName of ["create", "configure"]) {
      const description = optionDescription(
        expectAgentCommand(commandName),
        "--permission-mode",
      );
      expect(description).toContain(A2A_PERMISSION_MODE_INSTRUCTION);
      expect(description).toContain("Omit this flag");
    }
  });
});
