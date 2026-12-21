/**
 * `traycer sandbox cancel-wake <sandbox-id> <operation-id>` and
 * `traycer sandbox waits`: the cancel is one request (an exact replay is a
 * success, a claimed wait rereads the row, an inaccessible sandbox is named
 * as such), the wait list shows only queued waits, and both refuse inside an
 * agent session before the sign-in is read. Cloud calls are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
} from "@traycer/protocol/host/sandbox-control";
import {
  cancelSandboxWakeViaHttp,
  listSandboxesViaHttpWithSignal,
  runSandboxVerbViaHttpWithSignal,
  type SandboxControlFailure,
} from "../../../../shared/host-client/sandbox-control";
import { AUTHENTICATED_USER_FIXTURE_ID } from "../../../../shared/test-fixtures/authenticated-user";
import { config } from "../../config";
import { resolveHostAuth } from "../../internal/host-auth";
import { readTaskCloud } from "../../internal/task-placement";
import {
  summary as row,
  TASK_CLOUD_EMAIL,
  taskCloud,
  taskCloudWithState,
} from "../../internal/__tests__/task-cloud-test-support";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import { makeCtx } from "./command-test-helpers";
import {
  cancelSandboxWakeCommand,
  listSandboxWaitsCommand,
} from "../sandbox-cancel-wake";

vi.mock("../../internal/host-auth", () => ({ resolveHostAuth: vi.fn() }));
vi.mock("../../internal/iap-proxy-token", () => ({
  cliIapProxyToken: vi.fn(async () => "iap-token-fixture"),
}));
vi.mock("../../internal/task-placement", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/task-placement")>();
  return { ...actual, readTaskCloud: vi.fn() };
});
vi.mock(
  "../../../../shared/host-client/sandbox-control",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-client/sandbox-control")
      >();
    return {
      ...actual,
      cancelSandboxWakeViaHttp: vi.fn(),
      listSandboxesViaHttpWithSignal: vi.fn(),
      runSandboxVerbViaHttpWithSignal: vi.fn(),
    };
  },
);

const authMock = vi.mocked(resolveHostAuth);
const cloudMock = vi.mocked(readTaskCloud);
const cancelMock = vi.mocked(cancelSandboxWakeViaHttp);
const listMock = vi.mocked(listSandboxesViaHttpWithSignal);
const verbMock = vi.mocked(runSandboxVerbViaHttpWithSignal);

const AUTH = {
  token: "tok",
  authnBaseUrl: "https://authn.test",
  userId: AUTHENTICATED_USER_FIXTURE_ID,
};
const SANDBOX_ID = "sbx_1";
const OPERATION_ID = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
const OTHER_OPERATION_ID = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";

function refused(
  status: number,
  code: string,
): Extract<SandboxControlFailure, { kind: "refused" }> {
  return {
    kind: "refused",
    status,
    code,
    reason: null,
    shortfallMc: null,
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  };
}

async function rejection(run: () => Promise<unknown>): Promise<CliError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CliError) return error;
    throw error;
  }
  throw new Error("expected a CliError");
}

beforeEach(() => {
  for (const variable of [
    "TRAYCER_AGENT_ID",
    "TRAYCER_EPIC_ID",
    "TRAYCER_AGENT_SESSION_CAPABILITY",
  ])
    vi.stubEnv(variable, undefined);
  authMock.mockResolvedValue(AUTH);
  cloudMock.mockResolvedValue(taskCloud(TASK_CLOUD_EMAIL));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("traycer sandbox cancel-wake", () => {
  it("sends one cancel for the named operation and reports it cancelled", async () => {
    cancelMock.mockResolvedValue({
      kind: "ok",
    });

    const result = await cancelSandboxWakeCommand(
      SANDBOX_ID,
      OPERATION_ID,
    )(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(result.data).toEqual({
      sandboxId: SANDBOX_ID,
      operationId: OPERATION_ID,
      outcome: "cancelled",
    });
    expect(result.human).toBe(
      `Cancelled the requested wait for ${SANDBOX_ID}.`,
    );
    expect(cancelMock).toHaveBeenCalledExactlyOnceWith(
      config.serverBaseUrl,
      "tok",
      "iap-token-fixture",
      SANDBOX_ID,
      OPERATION_ID,
      null,
    );
    expect(verbMock).not.toHaveBeenCalled();
  });

  it("reports a confirmed cancel as cancelled when the sign-in is lost after the answer", async () => {
    cloudMock.mockResolvedValue(
      taskCloudWithState(
        TASK_CLOUD_EMAIL,
        () => "tok",
        async () => (cancelMock.mock.calls.length === 0 ? "valid" : "lost"),
        () => undefined,
        undefined,
      ),
    );
    cancelMock.mockResolvedValue({ kind: "ok" });

    const result = await cancelSandboxWakeCommand(
      SANDBOX_ID,
      OPERATION_ID,
    )(makeCtx());

    expect(result).toEqual({
      data: {
        sandboxId: SANDBOX_ID,
        operationId: OPERATION_ID,
        outcome: "cancelled",
      },
      human: `Cancelled the requested wait for ${SANDBOX_ID}.`,
      exitCode: 0,
    });
    expect(cancelMock).toHaveBeenCalledTimes(1);
  });

  it("ends AUTH_REJECTED without a reread when the sign-in is lost after a 409", async () => {
    cloudMock.mockResolvedValue(
      taskCloudWithState(
        TASK_CLOUD_EMAIL,
        () => "tok",
        async () => (cancelMock.mock.calls.length === 0 ? "valid" : "lost"),
        () => undefined,
        undefined,
      ),
    );
    cancelMock.mockResolvedValue(
      refused(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
    );

    const error = await rejection(() =>
      cancelSandboxWakeCommand(SANDBOX_ID, OPERATION_ID)(makeCtx()),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(listMock).not.toHaveBeenCalled();
  });

  it("reports an exact replay as the same success without a reread or a wake verb", async () => {
    cancelMock.mockResolvedValue({
      kind: "ok",
    });
    const command = cancelSandboxWakeCommand(SANDBOX_ID, OPERATION_ID);

    const first = await command(makeCtx());
    const replay = await command(makeCtx());

    expect(replay).toEqual(first);
    expect(replay.human).toBe(
      `Cancelled the requested wait for ${SANDBOX_ID}.`,
    );
    expect(listMock).not.toHaveBeenCalled();
    expect(verbMock).not.toHaveBeenCalled();
  });

  it("rereads the row once on a 409 and points to the wait list when the row is not replaced by another wait, sending no second cancel or wake", async () => {
    cancelMock.mockResolvedValue(
      refused(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
    );
    listMock.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          row({ state: "starting", wakeOperationId: OTHER_OPERATION_ID }),
        ],
      },
    });

    const error = await rejection(() =>
      cancelSandboxWakeCommand(SANDBOX_ID, OPERATION_ID)(makeCtx()),
    );

    expect(error.message).toBe(
      "traycer: That wake is no longer waiting. Check `traycer sandbox waits`.",
    );
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(verbMock).not.toHaveBeenCalled();
  });

  it("says a different wake is waiting when the 409 reread shows a replacement in the queue, and does not retry", async () => {
    cancelMock.mockResolvedValue(
      refused(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
    );
    listMock.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          row({
            state: "starting",
            wakeOperationId: OTHER_OPERATION_ID,
            capacityWait: { operationId: OTHER_OPERATION_ID, since: 2 },
          }),
        ],
      },
    });

    const error = await rejection(() =>
      cancelSandboxWakeCommand(SANDBOX_ID, OPERATION_ID)(makeCtx()),
    );

    expect(error.message).toContain(
      "A different start or resume is waiting for room.",
    );
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(verbMock).not.toHaveBeenCalled();
  });

  it("says the wait is still waiting when the 409 reread still lists this wait, and does not retry", async () => {
    cancelMock.mockResolvedValue(
      refused(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
    );
    listMock.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          row({
            state: "starting",
            wakeOperationId: OPERATION_ID,
            capacityWait: { operationId: OPERATION_ID, since: 2 },
          }),
        ],
      },
    });

    const error = await rejection(() =>
      cancelSandboxWakeCommand(SANDBOX_ID, OPERATION_ID)(makeCtx()),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(error.message).toBe(
      "traycer: That wake is still waiting. Repeat the same cancel command.",
    );
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(verbMock).not.toHaveBeenCalled();
  });

  it("says it couldn't check whether the wake is still waiting, and offers the exact repeat, when the 409 reread fails", async () => {
    cancelMock.mockResolvedValue(
      refused(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
    );
    listMock.mockResolvedValue({
      kind: "network-error",
      detail: "the request timed out",
    });

    const error = await rejection(() =>
      cancelSandboxWakeCommand(SANDBOX_ID, OPERATION_ID)(makeCtx()),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe(
      "traycer: Couldn't check whether that wake is still waiting. Repeat the same cancel command.",
    );
    expect(cancelMock).toHaveBeenCalledTimes(1);
  });

  it("says the wake is no longer waiting, and offers waits or the exact repeat, when the 409 reread does not list the sandbox", async () => {
    cancelMock.mockResolvedValue(
      refused(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
    );
    listMock.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [row({ id: "sbx_2", hostId: "host-sbx-2" })] },
    });

    const error = await rejection(() =>
      cancelSandboxWakeCommand(SANDBOX_ID, OPERATION_ID)(makeCtx()),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.HOST_BUSY);
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe(
      "traycer: That wake is no longer waiting. Check `traycer sandbox waits` or repeat the same cancel command.",
    );
    expect(cancelMock).toHaveBeenCalledTimes(1);
  });

  it("names an inaccessible sandbox on a 404 without a reread", async () => {
    cancelMock.mockResolvedValue(refused(404, SANDBOX_REFUSAL_CODE_NOT_FOUND));

    const error = await rejection(() =>
      cancelSandboxWakeCommand(SANDBOX_ID, OPERATION_ID)(makeCtx()),
    );

    expect(error.message).toContain(SANDBOX_ID);
    expect(listMock).not.toHaveBeenCalled();
  });

  it("refuses an operation id that is not a UUID before reading the sign-in", async () => {
    const error = await rejection(() =>
      cancelSandboxWakeCommand(SANDBOX_ID, "op-1")(makeCtx()),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(authMock).not.toHaveBeenCalled();
    expect(cancelMock).not.toHaveBeenCalled();
  });
});

describe("traycer sandbox waits", () => {
  it("lists only a queued wait on a starting or resuming row whose operation matches, each with its sandbox id and operation id", async () => {
    listMock.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          row({
            state: "starting",
            capacityWait: {
              operationId: OPERATION_ID,
              since: 1_791_000_020_000,
            },
            wakeOperationId: OPERATION_ID,
          }),
          row({
            id: "sbx_4",
            hostId: "host-sbx-4",
            state: "resuming",
            capacityWait: { operationId: OPERATION_ID, since: 1 },
            wakeOperationId: OTHER_OPERATION_ID,
          }),
          row({
            id: "sbx_5",
            hostId: "host-sbx-5",
            state: "stopped",
            capacityWait: { operationId: OPERATION_ID, since: 1 },
            wakeOperationId: OPERATION_ID,
          }),
          row({ id: "sbx_2", hostId: "host-sbx-2", state: "awake" }),
          row({ id: "sbx_3", hostId: "host-sbx-3", state: "starting" }),
        ],
      },
    });

    const result = await listSandboxWaitsCommand(makeCtx());

    expect(result.exitCode).toBe(0);
    expect(result.data).toEqual({
      waits: [
        {
          sandboxId: SANDBOX_ID,
          operationId: OPERATION_ID,
          since: 1_791_000_020_000,
        },
      ],
    });
    expect(result.human).toContain(
      `${SANDBOX_ID} · Waiting for room in this region`,
    );
    expect(result.human).toContain(
      `traycer sandbox cancel-wake ${SANDBOX_ID} ${OPERATION_ID}`,
    );
    expect(result.human).not.toContain("sbx_2");
    expect(result.human).not.toContain("sbx_4");
    expect(result.human).not.toContain("sbx_5");
  });

  it("ends AUTH_REJECTED with no waits when the signed-in account is lost during the list read", async () => {
    cloudMock.mockResolvedValue(
      taskCloudWithState(
        TASK_CLOUD_EMAIL,
        () => "tok",
        async () => (listMock.mock.calls.length === 0 ? "valid" : "lost"),
        () => undefined,
        undefined,
      ),
    );
    listMock.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          row({
            state: "starting",
            wakeOperationId: OPERATION_ID,
            capacityWait: { operationId: OPERATION_ID, since: 1 },
          }),
        ],
      },
    });

    const error = await rejection(() => listSandboxWaitsCommand(makeCtx()));

    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it("says there are none when no row is queued", async () => {
    listMock.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [row({ state: "awake" })] },
    });

    const result = await listSandboxWaitsCommand(makeCtx());

    expect(result.data).toEqual({ waits: [] });
    expect(result.human).toContain("No sandbox is waiting for room.");
  });
});

describe("sandbox wait commands inside an agent session", () => {
  it.each([
    "TRAYCER_AGENT_ID",
    "TRAYCER_EPIC_ID",
    "TRAYCER_AGENT_SESSION_CAPABILITY",
  ])(
    "refuse both commands (%s set) before reading the sign-in",
    async (variable) => {
      vi.stubEnv(variable, "agent-or-task-1");

      const cancel = await rejection(() =>
        cancelSandboxWakeCommand(SANDBOX_ID, OPERATION_ID)(makeCtx()),
      );
      const waits = await rejection(() => listSandboxWaitsCommand(makeCtx()));

      expect(cancel.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
      expect(waits.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
      expect(authMock).not.toHaveBeenCalled();
      expect(cancelMock).not.toHaveBeenCalled();
      expect(listMock).not.toHaveBeenCalled();
    },
  );
});
