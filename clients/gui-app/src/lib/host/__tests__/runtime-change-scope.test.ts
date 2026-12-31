import { describe, expect, it, vi, type Mock } from "vitest";
import { z } from "zod";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  HostClient,
  type HostQueryInvalidationOptions,
  type IHostQueryInvalidator,
} from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { RpcSchedulingPolicy } from "@traycer-clients/shared/host-client/rpc-scheduling-policy";
import { buildRuntimeChangeScopeHandler } from "../runtime-change-scope";

/**
 * WHICH CHANGE EVENTS RESET THE RUNTIME MESSENGER.
 *
 * Only auth-changed should reset the messenger and sweep retired sessions.
 * Availability recovery would tear down the binding reporting it.
 *
 * Real client events exercise the production handler. This test cannot
 * detect a missing subscription in HostRuntimeProvider. Provider tests
 * inject a messenger factory and skip building the messenger to reset.
 */

const pingV10 = defineRpcContract({
  method: "host.ping",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({}),
  responseSchema: z.object({ pong: z.literal(true) }),
});

const registry = defineVersionedRpcRegistry({
  "host.ping": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: pingV10, upgradeFromPreviousVersion: null } },
      downgradePathsFromLatest: {},
    },
  },
});

const schedulingPolicy: RpcSchedulingPolicy<typeof registry> = {
  modeFor: () => "latest",
  joinResponseTimeoutMs: () => null,
};

class NoopInvalidator implements IHostQueryInvalidator {
  invalidateHostScope(
    _hostId: string | null,
    _options: HostQueryInvalidationOptions,
  ): void {
    return;
  }
}

function buildSubject(): {
  readonly client: HostClient<typeof registry>;
  readonly resetMessenger: Mock<() => void>;
  readonly sweepRetiredSessions: Mock<() => void>;
} {
  const client = new HostClient({
    registry,
    messenger: new MockHostMessenger<typeof registry>({
      registry,
      handlers: { "host.ping": () => ({ pong: true }) },
      requestId: () => "req-1",
    }),
    invalidator: new NoopInvalidator(),
    schedulingPolicy,
    requestCoordinator: null,
  });
  const resetMessenger = vi.fn();
  const sweepRetiredSessions = vi.fn();
  client.onChange(
    buildRuntimeChangeScopeHandler({ resetMessenger, sweepRetiredSessions }),
  );
  return { client, resetMessenger, sweepRetiredSessions };
}

describe("runtime messenger reset is scoped to auth-changed", () => {
  it("resets the messenger and sweeps retired sessions on an identity transition", () => {
    const { client, resetMessenger, sweepRetiredSessions } = buildSubject();

    // null -> context IS an identity transition (it is what signing in does),
    // which is the emission this reset exists for.
    client.setRequestContext(
      createRequestContextFixture({ origin: "renderer" }),
    );

    // Prove both spies are wired before relying on their silence.
    expect(resetMessenger).toHaveBeenCalledTimes(1);
    expect(sweepRetiredSessions).toHaveBeenCalledTimes(1);
  });

  it("does NOT reset on an availability recovery, whichever host recovered", async () => {
    const { client, resetMessenger, sweepRetiredSessions } = buildSubject();

    // Recovery can arrive for any host.
    client.notifyHostAvailabilityRecovered(
      mockLocalHostEntry.hostId,
      "reconnect",
    );
    // Delivery is coalesced onto a microtask; flush before asserting absence,
    // or "did not fire" is just "has not fired yet".
    await Promise.resolve();

    expect(resetMessenger).not.toHaveBeenCalled();
    expect(sweepRetiredSessions).not.toHaveBeenCalled();
  });
});
