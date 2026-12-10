import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  isHostNotBound,
  writeForExpectedHost,
} from "@traycer-clients/shared/environment/expected-host";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { expectedHostOf } from "@/lib/host/expected-host";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";

describe("expectedHostOf", () => {
  it("invalidates placement and provider reads when placement re-read rejects, without retrying the write", async () => {
    const hostId = "expected-host-test";
    const host = { ...mockLocalHostEntry, hostId };
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "expected-host-read",
      handlers: {
        "environment.host.read": () => {
          throw new Error("placement read failed");
        },
      },
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      messenger,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (requestedHostId) =>
        requestedHostId === hostId ? host : null,
    });
    client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "expected-host-test-bearer",
      }),
    );

    const queryClient = new QueryClient();
    const placementKey = hostQueryKeys.method<
      HostRpcRegistry,
      "environment.host.read"
    >(hostId, "environment.host.read", {});
    const providerListKey = providersListQueryKey(hostId);
    queryClient.setQueryData(placementKey, { environmentId: "old" });
    queryClient.setQueryData(providerListKey, { providers: [] });
    const writes: string[] = [];
    const refusal = {
      status: 409,
      body: { code: "host_not_bound" },
    };

    const result = await writeForExpectedHost(
      {
        environmentId: "old",
        expectedHost: expectedHostOf(
          client.createRequester(host),
          hostId,
          queryClient,
        ),
      },
      (writtenHostId) => {
        writes.push(writtenHostId ?? "");
        return Promise.resolve(refusal);
      },
      (answer) => isHostNotBound(answer.status, answer.body),
      () => true,
    );

    expect(result).toBe(refusal);
    expect(writes).toEqual([hostId]);
    expect(messenger.calls.map((call) => call.method)).toEqual([
      "environment.host.read",
    ]);
    expect(
      queryClient.getQueryCache().find({ queryKey: placementKey })?.state
        .isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryCache().find({ queryKey: providerListKey })?.state
        .isInvalidated,
    ).toBe(true);
    queryClient.clear();
  });
});
