import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAgentListHarnessesCommand } from "../agent-list-harnesses";
import { buildAgentListHarnessModelsCommand } from "../agent-list-harness-models";
import {
  AGENT_LIST_HARNESS_MODELS_PROFILE_REQUIRED_HOST_VERSION,
  AGENT_LIST_HARNESS_MODELS_TARGET_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host/registry";
import { buildProgram } from "../../index";
import {
  callHostRpcAtResolvedEndpoint,
  callAgentHostRpc,
  callAgentHostRpcWithDispatch,
  FRAME_TIMEOUT_MS,
} from "../../internal/host-rpc";
import { resolveHostAuth } from "../../internal/host-auth";
import {
  localTaskPlacement,
  openTaskPlacement,
  readTaskCloud,
  readTaskHosts,
} from "../../internal/task-placement";
import { noopLogger } from "../../logger";
import type { CommandContext } from "../../runner/runner";
import type { RuntimeContext } from "../../runner/runtime";
import { AUTHENTICATED_USER_FIXTURE_ID } from "../../../../shared/test-fixtures/authenticated-user";
import {
  taskHost,
  taskDirectory,
  TASK_CLOUD_EMAIL,
  taskCloud,
} from "../../internal/__tests__/task-cloud-test-support";

const fixtureAgentEnvironment = vi.hoisted(() => ({ active: false }));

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
    callHostRpcAtResolvedEndpoint: vi.fn(),
  };
});

vi.mock("../../internal/host-auth", () => ({ resolveHostAuth: vi.fn() }));

vi.mock("../../internal/task-placement", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/task-placement")>();
  return {
    ...actual,
    openTaskPlacement: vi.fn(),
    readTaskCloud: vi.fn(),
    readTaskHosts: vi.fn(),
  };
});

vi.mock("../../internal/agent-session-capability", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../internal/agent-session-capability")
    >();
  return {
    ...actual,
    PROCESS_AGENT_ENVIRONMENT: (name: string) =>
      name === "TRAYCER_AGENT_SESSION_CAPABILITY" &&
      fixtureAgentEnvironment.active
        ? "test-session-capability"
        : undefined,
  };
});

const rpcMock = vi.mocked(callAgentHostRpc);
const dispatchMock = vi.mocked(callAgentHostRpcWithDispatch);
const placedRpcMock = vi.mocked(callHostRpcAtResolvedEndpoint);
const authMock = vi.mocked(resolveHostAuth);
const cloudMock = vi.mocked(readTaskCloud);
const hostsMock = vi.mocked(readTaskHosts);
const openMock = vi.mocked(openTaskPlacement);
const AUTH = {
  token: "tok",
  authnBaseUrl: "https://authn.test",
  userId: AUTHENTICATED_USER_FIXTURE_ID,
};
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

beforeEach(() => {
  vi.clearAllMocks();
  fixtureAgentEnvironment.active = false;
  delete process.env.TRAYCER_EPIC_ID;
  delete process.env.TRAYCER_AGENT_ID;
  authMock.mockResolvedValue(AUTH);
  cloudMock.mockResolvedValue(taskCloud(TASK_CLOUD_EMAIL));
  hostsMock.mockResolvedValue(
    taskDirectory([taskHost("host-target", "workstation", {})]),
  );
  openMock.mockResolvedValue(
    localTaskPlacement(
      { hostId: "host-target", websocketUrl: "ws://127.0.0.1:9/rpc" },
      AUTH,
      null,
      TASK_CLOUD_EMAIL,
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  if (PREV_ENV.epic === undefined) delete process.env.TRAYCER_EPIC_ID;
  else process.env.TRAYCER_EPIC_ID = PREV_ENV.epic;
  if (PREV_ENV.agent === undefined) delete process.env.TRAYCER_AGENT_ID;
  else process.env.TRAYCER_AGENT_ID = PREV_ENV.agent;
});

describe("agent harness catalog commands", () => {
  it("registers a profile selector for model catalogs", () => {
    const agent = buildProgram().commands.find(
      (command) => command.name() === "agent",
    );
    expect(
      agent?.commands
        .find((command) => command.name() === "list-harness-models")
        ?.options.map((option) => option.long),
    ).toContain("--profile");
  });
  it("lists harness models without requiring epic or sender context", async () => {
    rpcMock.mockResolvedValue({
      harnessId: "codex",
      profileId: null,
      models: [],
    });

    const result = await buildAgentListHarnessModelsCommand({
      epicId: null,
      senderAgentId: null,
      harnessId: "codex",
      profileId: null,
      host: null,
    })(makeCtx());

    expect(rpcMock).toHaveBeenCalledWith("agent.listHarnessModels", {
      epicId: null,
      senderAgentId: null,
      harnessId: "codex",
      profileId: undefined,
    });
    expect(result.exitCode).toBe(0);
  });

  it("lists a person's selected computer through its local placement with null task scope", async () => {
    placedRpcMock.mockResolvedValue({
      harnessId: "codex",
      profileId: null,
      models: [
        {
          id: "codex-on-target",
          resolvedModel: null,
          reasoningEfforts: [],
          fastModeAvailable: false,
          serviceTiers: [],
        },
      ],
    });

    const result = await buildAgentListHarnessModelsCommand({
      epicId: null,
      senderAgentId: null,
      harnessId: "codex",
      profileId: null,
      host: "workstation",
    })(makeCtx());

    expect(authMock).toHaveBeenCalledOnce();
    expect(cloudMock).toHaveBeenCalledWith(AUTH);
    expect(hostsMock).toHaveBeenCalledOnce();
    expect(openMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        row: expect.objectContaining({ hostId: "host-target" }),
      }),
    );
    expect(placedRpcMock).toHaveBeenCalledWith(
      "agent.listHarnessModels",
      expect.objectContaining({
        epicId: null,
        senderAgentId: null,
        harnessId: "codex",
      }),
      expect.objectContaining({ hostId: "host-target" }),
      AUTH,
      expect.objectContaining({ requiredHostMethodVersion: null }),
    );
    expect(result.data).toMatchObject({
      harnessId: "codex",
      models: [{ id: "codex-on-target" }],
    });
    expect(result.human).toContain("codex-on-target");
    expect(rpcMock).not.toHaveBeenCalled();
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("routes a capability session's host-targeted catalog with task and agent scope", async () => {
    fixtureAgentEnvironment.active = true;
    process.env.TRAYCER_EPIC_ID = "epic-session";
    process.env.TRAYCER_AGENT_ID = "agent-session";
    dispatchMock.mockResolvedValue({
      harnessId: "codex",
      profileId: "profile-work",
      models: [],
    });

    const result = await buildAgentListHarnessModelsCommand({
      epicId: null,
      senderAgentId: null,
      harnessId: "codex",
      profileId: "profile-work",
      host: "workstation",
    })(makeCtx());

    expect(dispatchMock).toHaveBeenCalledWith(
      "agent.listHarnessModels",
      {
        epicId: "epic-session",
        senderAgentId: "agent-session",
        harnessId: "codex",
        profileId: "profile-work",
        targetHost: "workstation",
      },
      expect.objectContaining({
        requiredHostMethodVersion:
          AGENT_LIST_HARNESS_MODELS_TARGET_REQUIRED_HOST_VERSION,
      }),
    );
    expect(result.exitCode).toBe(0);
    expect(openMock).not.toHaveBeenCalled();
    expect(authMock).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("keeps a targeted capability catalog request alive past the frame timeout", async () => {
    fixtureAgentEnvironment.active = true;
    process.env.TRAYCER_EPIC_ID = "epic-session";
    process.env.TRAYCER_AGENT_ID = "agent-session";
    vi.useFakeTimers();
    dispatchMock.mockReturnValueOnce(
      new Promise((resolve) => {
        setTimeout(
          () =>
            resolve({
              harnessId: "codex",
              profileId: null,
              models: [],
            }),
          FRAME_TIMEOUT_MS + 1,
        );
      }),
    );

    const pending = buildAgentListHarnessModelsCommand({
      epicId: null,
      senderAgentId: null,
      harnessId: "codex",
      profileId: null,
      host: "workstation",
    })(makeCtx());

    expect(dispatchMock).toHaveBeenCalledOnce();
    expect(dispatchMock.mock.calls[0]?.[2]).toMatchObject({
      responseTimeoutMs: 10 * 60_000,
      requiredHostMethodVersion:
        AGENT_LIST_HARNESS_MODELS_TARGET_REQUIRED_HOST_VERSION,
    });
    await vi.advanceTimersByTimeAsync(FRAME_TIMEOUT_MS + 1);
    await expect(pending).resolves.toMatchObject({ exitCode: 0 });
    expect(rpcMock).not.toHaveBeenCalled();
    expect(placedRpcMock).not.toHaveBeenCalled();
  });

  it("lists models for a named profile and requires the 2.1 catalog line", async () => {
    dispatchMock.mockResolvedValue({
      harnessId: "codex",
      profileId: "profile-work",
      models: [
        {
          id: "gpt-5.6-codex",
          resolvedModel: "gpt-5.6-codex-2026",
          reasoningEfforts: ["high"],
          fastModeAvailable: true,
          serviceTiers: ["priority"],
        },
      ],
    });
    const result = await buildAgentListHarnessModelsCommand({
      epicId: null,
      senderAgentId: null,
      harnessId: "codex",
      profileId: "profile-work",
      host: null,
    })(makeCtx());
    expect(result.human).toContain("[serviceTier: priority]");
    expect(result.human).toContain(
      "gpt-5.6-codex [resolvesTo: gpt-5.6-codex-2026]",
    );
    expect(dispatchMock).toHaveBeenCalledWith(
      "agent.listHarnessModels",
      expect.objectContaining({ profileId: "profile-work" }),
      expect.objectContaining({
        requiredHostMethodVersion:
          AGENT_LIST_HARNESS_MODELS_PROFILE_REQUIRED_HOST_VERSION,
      }),
    );
    expect(dispatchMock.mock.calls[0]?.[2]).toMatchObject({
      responseTimeoutMs: null,
    });
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("uses the ambient catalog without requiring a newer host", async () => {
    rpcMock.mockResolvedValue({
      harnessId: "codex",
      profileId: null,
      models: [],
    });
    await buildAgentListHarnessModelsCommand({
      epicId: null,
      senderAgentId: null,
      harnessId: "codex",
      profileId: "ambient",
      host: null,
    })(makeCtx());
    expect(rpcMock).toHaveBeenCalled();
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("lists enabled harnesses without fetching every model catalog", async () => {
    rpcMock.mockImplementation(async (method) => {
      if (method === "agent.gui.listHarnesses") {
        return {
          harnesses: [
            {
              id: "codex",
              label: "Codex",
              enabled: true,
              available: true,
              error: null,
              modes: ["gui", "tui"],
              requiresApiKey: false,
              supportedPermissionModes: [],
              availabilityPending: false,
            },
            {
              id: "openrouter",
              label: "OpenRouter",
              enabled: true,
              available: false,
              error: "Missing API key",
              modes: ["gui"],
              requiresApiKey: true,
              supportedPermissionModes: [],
              availabilityPending: false,
            },
            {
              id: "grok",
              label: "Grok",
              enabled: false,
              available: false,
              error: "Disabled in Settings -> Providers",
              modes: ["gui"],
              requiresApiKey: false,
              supportedPermissionModes: [],
              availabilityPending: false,
            },
          ],
        };
      }
      if (method === "agent.listHarnessModels") {
        throw new Error("list-harnesses must not fetch models");
      }
      return {
        harnessId: "unexpected",
        models: [],
      };
    });

    const result = await buildAgentListHarnessesCommand()(makeCtx());

    expect(rpcMock).toHaveBeenCalledWith("agent.gui.listHarnesses", {});
    expect(rpcMock).not.toHaveBeenCalledWith(
      "agent.listHarnessModels",
      expect.anything(),
    );
    expect(result.data).toMatchObject({
      harnesses: [
        {
          id: "codex",
          label: "Codex",
          available: true,
        },
        {
          id: "openrouter",
          label: "OpenRouter",
          available: false,
          error: "Missing API key",
        },
      ],
    });
    expect(result.human).not.toContain("grok");
    expect(result.human).toContain("codex - Codex");
    expect(result.human).toContain("openrouter - OpenRouter [unavailable");
  });
});
