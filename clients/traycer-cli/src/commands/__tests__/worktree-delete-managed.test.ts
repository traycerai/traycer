import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MANAGED_CLI_NOT_AVAILABLE,
  MANAGED_CLI_RPC_PATH,
  MANAGED_CLI_UNCONFIRMED,
  MANAGED_CLI_WAITING,
  readManagedCliOpen,
} from "@traycer/protocol/host/managed-cli-auth";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { StreamCloseReason } from "@traycer/protocol/host-transport/stream-session";
import type { OpenFrameBearerSource } from "../../../../shared/auth/bearer-source";
import type { HostTransportEndpoint } from "../../../../shared/host-transport/host-messenger";
import type { StreamDoorObserver } from "../../../../shared/host-transport/host-door-state";
import type { HostInstance } from "../../../../shared/host-transport/released-sign-on";
import { toStreamDialUrl } from "../../../../shared/host-transport/ws-stream-client";
import type { AgentSessionCapability } from "../../internal/agent-session-capability";
import { readAgentCommandCredential } from "../../internal/agent-session-capability";
import { resolveHostAuth } from "../../internal/host-auth";
import { FRAME_TIMEOUT_MS, resolveEndpoint } from "../../internal/host-rpc";
import { readManagedHostCredential } from "../../internal/managed-host-auth";
import { CLI_ERROR_CODES } from "../../runner/errors";
import type { CommandContext, CommandResult } from "../../runner/runner";
import { buildWorktreeDeleteCommand } from "../worktree-delete";

type FakeSession = {
  readonly method: string;
  readonly params: unknown;
  statusHandler:
    | ((status: string, reason: StreamCloseReason | null) => void)
    | null;
  frameHandler: ((envelope: unknown) => void) | null;
};

type CapturedStreamOptions = {
  readonly bearer: (hostId: string) => OpenFrameBearerSource | null;
  readonly endpoint: () => HostTransportEndpoint;
  readonly door: StreamDoorObserver | undefined;
  readonly auth: unknown;
  readonly hostCredentialMint: unknown;
};

const hoisted = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  subscribed: Promise.withResolvers<FakeSession>(),
  options: null as CapturedStreamOptions | null,
}));

vi.mock("../../logger", () => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  return {
    createCliLogger: () => logger,
    errorFromUnknown: (value: unknown) =>
      value instanceof Error ? value : new Error(String(value)),
    noopLogger: logger,
  };
});

vi.mock("../../../../shared/host-transport/ws-stream-client", async () => {
  const actual = await vi.importActual<
    typeof import("../../../../shared/host-transport/ws-stream-client")
  >("../../../../shared/host-transport/ws-stream-client");
  return {
    ...actual,
    WsStreamClient: vi.fn(function WsStreamClientMock(
      options: CapturedStreamOptions,
    ) {
      hoisted.options = options;
      return {
        subscribe: (method: string, params: unknown) => {
          const session: FakeSession = {
            method,
            params,
            statusHandler: null,
            frameHandler: null,
          };
          hoisted.sessions.push(session);
          hoisted.subscribed.resolve(session);
          return {
            onServerFrame: (handler: (envelope: unknown) => void) => {
              session.frameHandler = handler;
            },
            onStatusChange: (
              handler: (
                status: string,
                reason: StreamCloseReason | null,
                retryCause: FatalErrorDetails | null,
              ) => void,
            ) => {
              // The transport names a retry cause only when a refusal gave one.
              session.statusHandler = (status, reason) =>
                handler(status, reason, null);
            },
            hasSentOpenRequest: () => true,
            sendClientFrame: () => undefined,
            close: () => undefined,
          };
        },
        close: () => undefined,
        isClosed: () => false,
        notifyBearerRotated: () => undefined,
        reconnectAll: () => undefined,
        isReady: () => true,
        getMethodSupport: () => "supported",
      };
    }),
  };
});

vi.mock("../../internal/host-auth", () => ({ resolveHostAuth: vi.fn() }));
vi.mock("../../internal/host-rpc", async () => {
  const actual = await vi.importActual<
    typeof import("../../internal/host-rpc")
  >("../../internal/host-rpc");
  return { ...actual, resolveEndpoint: vi.fn() };
});
vi.mock("../../internal/managed-host-auth", async () => {
  const actual = await vi.importActual<
    typeof import("../../internal/managed-host-auth")
  >("../../internal/managed-host-auth");
  return {
    ...actual,
    isManagedSignIn: () => true,
    readManagedHostCredential: vi.fn(),
  };
});
vi.mock("../../internal/agent-session-capability", async () => {
  const actual = await vi.importActual<
    typeof import("../../internal/agent-session-capability")
  >("../../internal/agent-session-capability");
  return { ...actual, readAgentCommandCredential: vi.fn() };
});

const ctx = {} as CommandContext;
const HOST_URL = "ws://127.0.0.1:9999/rpc";
const INSTANCE: HostInstance = { hostId: "host-1", observed: null };
const HOST_TOKEN = "managed-host-token";
const AGENT_CAPABILITY = "agent-session-capability";

const readCredentialMock = vi.mocked(readManagedHostCredential);
const readAgentMock = vi.mocked(readAgentCommandCredential);

function fatal(
  code: string,
  reason: string,
): Extract<StreamCloseReason, { readonly kind: "fatalError" }> {
  const details: FatalErrorDetails = {
    code,
    reason,
    incompatibleMethods: null,
    upgradeGuidance: null,
  };
  return { kind: "fatalError", details, signInVerdict: null };
}

function agentCapability(): AgentSessionCapability {
  const bearer: OpenFrameBearerSource = {
    identity: { userId: "agent-session" },
    getBearerToken: () => AGENT_CAPABILITY,
  };
  const never = (): Promise<"rejected"> => Promise.resolve("rejected");
  return {
    bearer,
    recovery: {
      revalidateExpectedBearer: never,
      revalidateRefusedBearer: never,
    },
    streamBearer: () => bearer,
    streamRecovery: never,
  };
}

function door(): StreamDoorObserver {
  const observer = hoisted.options?.door;
  if (observer === undefined) throw new Error("no door observer was wired");
  return observer;
}

function openedToken(): string {
  const token = hoisted.options?.bearer("host-1")?.getBearerToken();
  if (token === undefined || token === null)
    throw new Error("no open token was presented");
  return token;
}

async function startDelete(): Promise<{
  readonly pending: Promise<CommandResult>;
  readonly session: FakeSession;
}> {
  const pending = buildWorktreeDeleteCommand({ worktreePath: "/wt/x" })(ctx);
  pending.catch(hoisted.subscribed.reject);
  const session = await hoisted.subscribed.promise;
  return { pending, session };
}

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.sessions = [];
  hoisted.subscribed = Promise.withResolvers<FakeSession>();
  hoisted.options = null;
  vi.mocked(resolveEndpoint).mockResolvedValue({
    hostId: "host-1",
    websocketUrl: HOST_URL,
  });
  readCredentialMock.mockResolvedValue({
    token: HOST_TOKEN,
    expiresAtMs: Date.now() + 60_000,
    identity: { kind: "user", id: "machine-user", label: "Machine" },
    actorId: "machine-user",
  });
  readAgentMock.mockReturnValue({ kind: "outside-agent-session" });
});

describe("worktree delete on a machine with managed sign-in", () => {
  it("opens the managed stream door with the host's own credential and sends one start subscribe", async () => {
    const { pending, session } = await startDelete();

    expect(readManagedCliOpen(openedToken())).toEqual({
      token: HOST_TOKEN,
      taskCapability: null,
    });
    expect(openedToken()).toBe(
      `traycer-managed-cli-v1:${JSON.stringify({ token: HOST_TOKEN, taskCapability: null })}`,
    );
    const dialled = hoisted.options?.endpoint().websocketUrl;
    expect(new URL(dialled ?? "").pathname).toBe(MANAGED_CLI_RPC_PATH);
    expect(new URL(toStreamDialUrl(dialled ?? "")).pathname).toBe(
      "/cli-auth/v1/stream",
    );
    expect(hoisted.options?.auth).toBeNull();
    expect(hoisted.options?.hostCredentialMint).toBeNull();
    expect(session.method).toBe("worktree.deleteBatchByPath");
    expect(session.params).toMatchObject({
      mode: "start",
      source: "cli",
      targets: [{ worktreePath: "/wt/x", scripts: null }],
    });

    door().admitted(INSTANCE);
    session.frameHandler?.({
      kind: "target.complete",
      worktreePath: "/wt/x",
      deleted: true,
      hasBinaryPayload: false,
    });

    expect((await pending).data).toMatchObject({ deleted: true });
    expect(hoisted.sessions).toHaveLength(1);
    expect(resolveHostAuth).not.toHaveBeenCalled();
  });

  it("names the calling agent's chat on a team machine", async () => {
    readCredentialMock.mockResolvedValue({
      token: HOST_TOKEN,
      expiresAtMs: Date.now() + 60_000,
      identity: { kind: "team", id: "team-1", label: "Team" },
      actorId: "environment-1",
    });
    readAgentMock.mockReturnValue({
      kind: "capability",
      capability: agentCapability(),
    });
    const { pending, session } = await startDelete();

    expect(readManagedCliOpen(openedToken())).toEqual({
      token: HOST_TOKEN,
      taskCapability: AGENT_CAPABILITY,
    });

    door().admitted(INSTANCE);
    session.frameHandler?.({
      kind: "target.complete",
      worktreePath: "/wt/x",
      deleted: true,
      hasBinaryPayload: false,
    });
    await pending;
  });

  it("ends with the managed sign-in line when the door refuses before admission", async () => {
    const { pending, session } = await startDelete();
    const refusal = fatal("UNAUTHORIZED", MANAGED_CLI_UNCONFIRMED);

    door().refused(refusal.details, INSTANCE);
    session.statusHandler?.("closed", refusal);

    await expect(pending).rejects.toMatchObject({
      message: MANAGED_CLI_UNCONFIRMED,
      code: CLI_ERROR_CODES.AUTH_REJECTED,
    });
    expect(hoisted.sessions).toHaveLength(1);
  });

  it("ends with the waiting line when the door says the account is not ready", async () => {
    const { pending, session } = await startDelete();
    const refusal = fatal("RPC_ERROR", MANAGED_CLI_WAITING);

    door().refused(refusal.details, INSTANCE);
    session.statusHandler?.("closed", refusal);

    await expect(pending).rejects.toMatchObject({
      message: MANAGED_CLI_WAITING,
      code: CLI_ERROR_CODES.HOST_UNREACHABLE,
    });
  });

  it("says the worktree was not removed when the door never answers", async () => {
    const { pending, session } = await startDelete();
    vi.useFakeTimers();
    try {
      // An older host has no managed stream door: the dial never opens.
      session.statusHandler?.("reconnecting", null);
      await vi.advanceTimersByTimeAsync(FRAME_TIMEOUT_MS);

      await expect(pending).rejects.toMatchObject({
        message: expect.stringContaining("the worktree was not removed"),
        code: CLI_ERROR_CODES.HOST_UNREACHABLE,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("says the command is not available when the host's policy refuses the stream", async () => {
    const { pending, session } = await startDelete();

    door().admitted(INSTANCE);
    session.statusHandler?.("open", null);
    session.statusHandler?.(
      "closed",
      fatal("VERB_NOT_ALLOWED", "not allowed for this principal"),
    );

    await expect(pending).rejects.toMatchObject({
      message: MANAGED_CLI_NOT_AVAILABLE,
    });
  });

  it("reports a drop after admission as maybe removed and never starts the delete again", async () => {
    const { pending, session } = await startDelete();

    door().admitted(INSTANCE);
    session.statusHandler?.("open", null);
    session.statusHandler?.("reconnecting", null);

    await expect(pending).rejects.toMatchObject({
      message: expect.stringContaining("may or may not have been removed"),
    });
    // The transport may re-attach to watch (`observe`); it never starts again.
    expect(
      hoisted.sessions.filter(
        (opened) =>
          typeof opened.params === "object" &&
          opened.params !== null &&
          "mode" in opened.params &&
          opened.params.mode === "start",
      ),
    ).toHaveLength(1);
  });

  it("reports a credential refusal after admission as maybe removed", async () => {
    const { pending, session } = await startDelete();
    const refusal = fatal("UNAUTHORIZED", MANAGED_CLI_UNCONFIRMED);

    door().admitted(INSTANCE);
    session.statusHandler?.("open", null);
    session.statusHandler?.("closed", refusal);

    await expect(pending).rejects.toMatchObject({
      message: expect.stringContaining("may or may not have been removed"),
    });
  });
});
