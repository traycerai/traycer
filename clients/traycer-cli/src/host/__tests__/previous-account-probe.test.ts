import { afterEach, expect, it, vi } from "vitest";
import { HOST_RESTARTING_FATAL_CODE } from "@traycer/protocol/framework/ws-protocol";
import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import { createLocalGrantRpcSocketFactory } from "../../../../shared/host-transport/__tests__/local-team-grant-test-support";
import { previousAccountHoldMayBePresent } from "../previous-account-probe";

const mocks = vi.hoisted(() => ({ factory: vi.fn() }));
vi.mock("../../internal/cli-websocket", () => ({
  createCliWebSocketFactory: mocks.factory,
}));
vi.mock("../pid-metadata", () => ({
  readHostPidMetadata: async () => ({
    pid: 123,
    hostId: "host",
    websocketUrl: "ws://127.0.0.1:3210/rpc",
  }),
  isValidLocalHostWebsocketUrl: () => true,
  publishedHostProcessGone: () => false,
}));
afterEach(() => {
  vi.useRealTimers();
});

it.each([
  [HOST_RESTARTING_FATAL_CODE, undefined, undefined, true],
  [HOST_RESTARTING_FATAL_CODE, "local_record_stalled", undefined, false],
  [
    HOST_RESTARTING_FATAL_CODE,
    undefined,
    { tombstoneId: "restart", expiresAt: null },
    false,
  ],
  ["UNAUTHORIZED", "owner_sign_in", undefined, false],
  ["UNAUTHORIZED", "registering", undefined, false],
  ["UNAUTHORIZED", "not_provisioned", undefined, false],
] as const)(
  "reads a tokenless status-only answer %s %s",
  async (code, doorReason, restartIntent, expected) => {
    const { factory, nextSocket } = createLocalGrantRpcSocketFactory();
    mocks.factory.mockReturnValue(factory);
    const pending = previousAccountHoldMayBePresent("test");
    const socket = await nextSocket();
    socket.fireOpen();
    const open = await socket.waitForFrame(
      (frame) => frame.kind === "open",
      undefined,
    );
    if (open.kind !== "open") throw new Error("expected open");
    expect(open.token).toBe(NO_HOST_TOKEN_PROBE);
    expect(open.manifest).not.toHaveProperty("host.previousAccount.read");
    expect(open.optionalManifest).toBeUndefined();
    socket.fireMessage({
      kind: "fatalError",
      details: {
        code,
        reason: "test",
        incompatibleMethods: null,
        upgradeGuidance: null,
        ...(doorReason === undefined ? {} : { doorReason }),
        ...(restartIntent === undefined ? {} : { restartIntent }),
      },
    });
    await expect(pending).resolves.toBe(expected);
    expect(socket.sent).toHaveLength(1);
  },
);

it("does not treat an unanswered handshake as held", async () => {
  vi.useFakeTimers();
  const { factory, nextSocket } = createLocalGrantRpcSocketFactory();
  mocks.factory.mockReturnValue(factory);
  const pending = previousAccountHoldMayBePresent("test");
  const socket = await nextSocket();
  socket.fireOpen();
  await vi.advanceTimersByTimeAsync(1_500);
  await expect(pending).resolves.toBe(false);
  expect(socket.sent).toHaveLength(1);
});
