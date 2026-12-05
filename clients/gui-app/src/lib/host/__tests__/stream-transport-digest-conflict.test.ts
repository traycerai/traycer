import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  clearHostKeyPinStore,
  holdHostPqKeyDigest,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { hostPqKeyDigest } from "@traycer/protocol/host-transport/remote/noise-channel";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { openDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { openOneShotStreamTransport } from "@/lib/host/one-shot-stream-transport";
import { inertHostTokenSource } from "../../../../__tests__/create-fake-runner-host";

const HOST_ID = "host-stream-digest";
const HOST_S = staticKeyHex("stream-digest");
const HOST_K = pqKeyWire("stream-digest");

const TARGET: RemoteHostDirectoryEntry = {
  ...remoteEntry(HOST_ID, null),
  publicKey: HOST_S,
  pqPublicKey: HOST_K,
  owner: { kind: "user", id: "user-a" },
};

const RUNNER_HOST = new MockRunnerHost({
  signInUrl: "https://auth.traycer.invalid/sign-in",
  authnBaseUrl: "http://localhost:5005",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const AUTH: StreamAuthRevalidator = {
  revalidateForReconnect: () => Promise.resolve("rotated"),
};

const BEARER = {
  getBearerToken: () => "bearer-token",
  identity: { userId: "user-a" },
};

async function holdDigestOf(wire: string): Promise<void> {
  const bytes = Uint8Array.from(Buffer.from(wire, "base64"));
  holdHostPqKeyDigest(HOST_ID, HOST_S, await hostPqKeyDigest(bytes));
}

function oneShot(bearer: typeof BEARER | null) {
  return openOneShotStreamTransport({
    target: TARGET,
    userId: "user-a",
    endpoint: () => null,
    bearer: () => bearer,
    authnBaseUrl: "http://localhost:5005",
    hostTokens: inertHostTokenSource(),
  });
}

function durable(bearer: typeof BEARER | null) {
  return openDurableStreamTransport({
    target: TARGET,
    userId: "user-a",
    endpoint: () => null,
    bearer: () => bearer,
    auth: AUTH,
    runnerHost: RUNNER_HOST,
    subscribeBearerRotation: () => () => undefined,
    subscribeCloudVerdictChange: () => () => undefined,
    hostVersion: () => null,
    subscribeEndpointChange: () => () => undefined,
    notifyRecoveredForNamedHost: () => undefined,
  });
}

describe("a stream transport opened for a K that conflicts with the digest held for its host and S", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const sockets = vi.fn();

  afterEach(() => {
    retireAllRemoteSessions();
    clearHostKeyPinStore();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    sockets.mockReset();
  });

  function stubNetwork(): void {
    fetchMock.mockRejectedValue(new Error("no network in this test"));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal(
      "WebSocket",
      class {
        constructor() {
          sockets();
        }
      },
    );
  }

  it.each([
    { label: "one-shot", open: () => oneShot(BEARER) },
    { label: "durable", open: () => durable(BEARER) },
  ])(
    "$label: fails as the ordinary closed session, and mints no grant and opens no socket",
    async ({ open }) => {
      stubNetwork();
      await holdDigestOf(pqKeyWire("a-different-valid-key"));

      expect(open).toThrow("Remote session is closed");

      expect(fetchMock).not.toHaveBeenCalled();
      expect(sockets).not.toHaveBeenCalled();
    },
  );

  it.each([
    { label: "one-shot", open: () => oneShot(null) },
    { label: "durable", open: () => durable(null) },
  ])(
    "$label: with no digest held, a refusal for a missing credential keeps its own message",
    ({ open }) => {
      stubNetwork();

      expect(open).toThrow(
        /no valid public key or presentable credential|invalid public key|presentable credential/,
      );
      expect(open).not.toThrow("Remote session is closed");
    },
  );
});
