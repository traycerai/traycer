import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1 } from "@traycer/protocol/framework/ws-protocol";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { settleSharedSessionAttempt } from "@/hooks/host/use-host-stream-client-for";
import { buildRawHostMessengerForTarget } from "@/lib/host/host-messenger";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import {
  assertTestFixture,
  FakePoolEndpoint,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { stubGlobalWebSocketToPoolEndpoint } from "@/lib/registries/test-support/fake-native-pool-websocket";
import { inertHostTokenSource } from "../../../../__tests__/create-fake-runner-host";

afterEach(() => {
  retireAllRemoteSessions();
  vi.unstubAllGlobals();
});

describe("GUI pool shared session OPEN capabilities", () => {
  it("lists epic.taskUnavailable/1 on the OPEN sent through settleSharedSessionAttempt", async () => {
    const endpoint = new FakePoolEndpoint(
      "wss://pool.test/task-unavailable-capability",
      {
        omittedStreamMethods: [],
        acknowledgeOpen: true,
      },
    );
    stubGlobalWebSocketToPoolEndpoint(endpoint);
    const target = poolHostDirectoryEntry(endpoint.url);
    assertTestFixture(target, "expected a pool directory entry");
    const bearerSource = {
      identity: { userId: "pool-capability-user" },
      getBearerToken: () => "pool-capability-bearer",
    };

    const outcome = await settleSharedSessionAttempt(
      {
        target,
        endpoint: () => dialableHostEndpoint(target),
        bearer: () => bearerSource,
        cloudAuthorized: () => true,
        authnBaseUrl: "https://example.com",
        auth: null,
        hostTokens: inertHostTokenSource(),
        userId: "pool-capability-user",
        proactiveWakeEligible: true,
        autoStart: false,
        watchHostTokens: true,
      },
      new AbortController().signal,
    );

    expect(outcome).toBe("settled");
    expect(endpoint.sockets).toHaveLength(1);
    const socket = endpoint.sockets[0];
    assertTestFixture(socket, "expected the pool socket to open");
    expect(socket.opens).toHaveLength(1);
    expect(socket.opens[0]?.capabilities).toContain(
      CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1,
    );
  });

  it("lists epic.taskUnavailable/1 on the OPEN sent through buildRawHostMessengerForTarget", async () => {
    const endpoint = new FakePoolEndpoint(
      "wss://pool.test/task-unavailable-capability-messenger",
      {
        omittedStreamMethods: [],
        acknowledgeOpen: true,
      },
    );
    stubGlobalWebSocketToPoolEndpoint(endpoint);
    const target = poolHostDirectoryEntry(endpoint.url);
    assertTestFixture(target, "expected a pool directory entry");

    const built = buildRawHostMessengerForTarget({
      confirmRowBeforeSignIn: () => Promise.resolve(true),
      target,
      registrationOf: () => undefined,
      resolveTarget: () => target,
      hostTokens: inertHostTokenSource(),
      registry: hostRpcRegistry,
      bearer: () => ({
        identity: { userId: "pool-capability-user" },
        getBearerToken: () => "pool-capability-bearer",
      }),
      cloudAuthorized: () => true,
      auth: null,
      authnBaseUrl: "https://example.com",
      requestId: () => "request-1",
      userId: "pool-capability-user",
    });
    assertTestFixture(
      built?.remoteTransport,
      "expected the pool messenger to carry its transport",
    );
    built.remoteTransport.session.start();
    await vi.waitFor(() =>
      expect(built.remoteTransport?.session.isReady()).toBe(true),
    );

    expect(endpoint.sockets).toHaveLength(1);
    const socket = endpoint.sockets[0];
    assertTestFixture(socket, "expected the pool socket to open");
    expect(socket.opens).toHaveLength(1);
    expect(socket.opens[0]?.capabilities).toContain(
      CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1,
    );
  });
});
