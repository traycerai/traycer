import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys, providersListQueryKey } from "@/lib/query-keys";
import { ProfileUsageRetirementsMount } from "@/providers/providers-changed-stream-mount";
import { useSignOutProviderProfileForClient } from "@/hooks/providers/use-sign-out-provider-profile-mutation";

const identity = {
  kind: "spend-scoped",
  spendScopeKey: { providerId: "codex", email: "person@example.test" },
  provenance: "test",
};
const unidentified = {
  kind: "unidentified",
  provenance: "test",
  reason: "unknown",
};
function profile(
  revision: number | "unknown",
  credentialIdentity: typeof identity | typeof unidentified,
  state: "absent" | null,
) {
  return {
    profileId: "work",
    kind: "managed",
    credentialIdentity,
    credentialHome: {
      homeAddress: "home",
      bindingVersion: 4,
      materialRevision: revision,
      environmentPresence:
        state === null
          ? null
          : { scope: "local", state, cause: "signed-out-by-person" },
    },
  };
}
function list(row: { readonly profileId: string }) {
  return {
    native: null,
    providers: [
      { providerId: "codex", profiles: [row, { ...row, profileId: "other" }] },
    ],
  };
}
function usage(hostId: string, profileId: string) {
  return hostQueryKeys.method<HostRpcRegistry, "host.getRateLimitUsage">(
    hostId,
    "host.getRateLimitUsage",
    { accountContext: DEFAULT_ACCOUNT_CONTEXT, providerId: "codex", profileId },
  );
}
function wrap(client: QueryClient) {
  return (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  );
}
afterEach(cleanup);

describe("profile usage retirement", () => {
  it.each([
    [
      "unidentified material changed",
      profile(7, unidentified, null),
      profile(8, unidentified, null),
      true,
    ],
    [
      "identified account renewed",
      profile(7, identity, null),
      profile(8, identity, null),
      false,
    ],
    [
      "unknown material",
      profile("unknown", unidentified, null),
      profile("unknown", unidentified, null),
      false,
    ],
    [
      "local sign-out",
      profile("unknown", unidentified, null),
      profile("unknown", unidentified, "absent"),
      true,
    ],
  ])("observes %s on a remote host", (_name, before, after, removed) => {
    const client = new QueryClient();
    client.setQueryData(providersListQueryKey("remote"), list(before));
    client.setQueryData(usage("remote", "work"), "old");
    client.setQueryData(usage("remote", "other"), "other");
    client.setQueryData(usage("local", "work"), "local");
    render(<ProfileUsageRetirementsMount />, { wrapper: wrap(client) });
    act(() => {
      client.setQueryData(providersListQueryKey("remote"), {
        ...list(after),
        providers: [
          {
            providerId: "codex",
            profiles: [after, { ...before, profileId: "other" }],
          },
        ],
      });
    });
    expect(client.getQueryData(usage("remote", "work"))).toBe(
      removed ? undefined : "old",
    );
    expect(client.getQueryData(usage("remote", "other"))).toBe("other");
    expect(client.getQueryData(usage("local", "work"))).toBe("local");
  });

  it("clears only the signed-out profile after the host confirms sign-out", async () => {
    const queryClient = new QueryClient();
    const host = { ...mockLocalHostEntry, hostId: "host-a" };
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "signout-test",
      handlers: { "providers.signOutProfile": () => ({ signedOut: true }) },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (id) => (id === host.hostId ? host : null),
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "test-token",
      }),
    );
    const requester = spine.createRequester(host);
    queryClient.setQueryData(usage("host-a", "work"), "old");
    queryClient.setQueryData(usage("host-a", "other"), "other");
    const hook = renderHook(
      () => useSignOutProviderProfileForClient(requester),
      { wrapper: wrap(queryClient) },
    );
    await act(async () => {
      await hook.result.current.mutateAsync({
        providerId: "codex",
        profileId: "work",
      });
    });
    expect(queryClient.getQueryData(usage("host-a", "work"))).toBeUndefined();
    expect(queryClient.getQueryData(usage("host-a", "other"))).toBe("other");
  });
});
