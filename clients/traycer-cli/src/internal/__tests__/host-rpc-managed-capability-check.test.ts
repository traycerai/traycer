import {
  MANAGED_CLI_RPC_PATH,
  encodeManagedCliOpen,
} from "@traycer/protocol/host/managed-cli-auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalGrantRpcSocketFactory } from "../../../../shared/host-transport/__tests__/local-team-grant-test-support";
import { HostCapabilityMissingError } from "../../../../shared/host-transport/host-messenger";
import { CLI_ERROR_CODES } from "../../runner/errors";
import { GUARDED_HOST_STOP_CAPABILITY } from "../../service/guarded-host-stop";
import { createCliWebSocketFactory } from "../cli-websocket";
import { resolveHostAuth } from "../host-auth";
import { requireHostRpcCapabilityAtEndpoint } from "../host-rpc";
import {
  isManagedCliAuth,
  managedUnavailable,
  managedWaiting,
  readManagedHostCredential,
} from "../managed-host-auth";

const endpoint = {
  hostId: "fixture-host",
  websocketUrl: "ws://127.0.0.1:9/rpc",
};
const MANAGED_TOKEN = "fixture-managed-host-token";

vi.mock("../host-auth", () => ({ resolveHostAuth: vi.fn() }));
vi.mock("../cli-websocket", () => ({ createCliWebSocketFactory: vi.fn() }));
vi.mock("../managed-host-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../managed-host-auth")>()),
  isManagedCliAuth: vi.fn(),
  readManagedHostCredential: vi.fn(),
}));

const credential = vi.mocked(readManagedHostCredential);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(isManagedCliAuth).mockReturnValue(true);
  credential.mockResolvedValue({
    token: MANAGED_TOKEN,
    expiresAtMs: Date.now() + 3_600_000,
    identity: { kind: "user", id: "fixture-owner", label: "fixture-owner" },
    actorId: "fixture-owner",
  });
});

afterEach(() => {
  expect(resolveHostAuth).not.toHaveBeenCalled();
});

function check(websocketUrl: string | null): Promise<void> {
  return requireHostRpcCapabilityAtEndpoint(
    { ...endpoint, websocketUrl },
    GUARDED_HOST_STOP_CAPABILITY,
  );
}

describe("managed guarded stop capability proof", () => {
  it.each([true, false])(
    "requires the capability on the bound fresh open (advertised %s)",
    async (advertised) => {
      const peer = createLocalGrantRpcSocketFactory();
      const dial = vi.spyOn(peer.factory, "create");
      vi.mocked(createCliWebSocketFactory).mockReturnValue(peer.factory);
      const checked = check(endpoint.websocketUrl);
      const socket = await peer.nextSocket();
      socket.fireOpen();
      const open = await socket.waitForFrame(
        (frame) => frame.kind === "open",
        undefined,
      );
      if (open.kind !== "open") throw new Error("Expected an open frame");
      socket.fireMessage({
        kind: "openAck",
        manifest: open.manifest,
        optionalManifest: open.optionalManifest,
        capabilities: advertised ? [GUARDED_HOST_STOP_CAPABILITY] : [],
      });
      if (advertised) await expect(checked).resolves.toBeUndefined();
      else
        await expect(checked).rejects.toBeInstanceOf(
          HostCapabilityMissingError,
        );
      expect(credential).toHaveBeenCalledWith(
        endpoint,
        expect.any(AbortSignal),
      );
      expect(dial.mock.calls.map(([url]) => url)).toEqual([
        `ws://127.0.0.1:9${MANAGED_CLI_RPC_PATH}`,
      ]);
      expect(open.token).toBe(
        encodeManagedCliOpen({ token: MANAGED_TOKEN, taskCapability: null }),
      );
      expect(socket.sent.map((frame) => frame.kind)).toEqual(["open"]);
    },
  );

  it.each([null, "ws://example.com:9/rpc", "ws://127.0.0.1:9/other"])(
    "rejects an invalid captured endpoint before credential lookup (%s)",
    async (url) => {
      await expect(check(url)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
      });
      expect(credential).not.toHaveBeenCalled();
      expect(createCliWebSocketFactory).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["another host", managedUnavailable(false)],
    ["a stale credential", managedWaiting()],
  ])("does not dial after refusal for %s", async (_reason, refusal) => {
    const peer = createLocalGrantRpcSocketFactory();
    vi.mocked(createCliWebSocketFactory).mockReturnValue(peer.factory);
    credential.mockRejectedValue(refusal);
    await expect(check(endpoint.websocketUrl)).rejects.toBe(refusal);
    expect(peer.sockets).toHaveLength(0);
  });

  it("refuses a mode change during discovery", async () => {
    const peer = createLocalGrantRpcSocketFactory();
    vi.mocked(createCliWebSocketFactory).mockReturnValue(peer.factory);
    vi.mocked(isManagedCliAuth)
      .mockReturnValueOnce(true)
      .mockReturnValue(false);
    await expect(check(endpoint.websocketUrl)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
    });
    expect(peer.sockets).toHaveLength(0);
  });
});
