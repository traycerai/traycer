import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys, providersListQueryKey } from "@/lib/query-keys";
import { observeProfileUsageRetirements } from "@/lib/rate-limits/observe-profile-usage-retirements";
import { retireProfileUsageForRecord } from "@/lib/rate-limits/retire-profile-usage";
import { useTeamProfileActions } from "@/hooks/environment/team/use-team-profile-actions";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({
    environmentCloud: () => ({
      authnBaseUrl: "https://authn.test/",
      bearer: { kind: "cloud", getBearerToken: () => "token" },
      onOriginSignIn: () => true,
      transport: () => Promise.reject(new Error("No request is expected")),
    }),
    signOutProfileRecord: () => Promise.resolve({ kind: "ok" }),
    removeProfileRecord: () => Promise.resolve({ kind: "ok" }),
  }),
  // No bound computer, so there is nothing to hand a write over to.
  useHostBinding: () => null,
}));
function usage(host: string, profileId: string) {
  return hostQueryKeys.method<HostRpcRegistry, "host.getRateLimitUsage">(
    host,
    "host.getRateLimitUsage",
    { accountContext: DEFAULT_ACCOUNT_CONTEXT, providerId: "codex", profileId },
  );
}
afterEach(cleanup);
it.each(["signOut", "remove"] as const)(
  "%s clears the matching team record on each host",
  async (action) => {
    const client = new QueryClient();
    const team = {
      profileRecordsEnvironmentId: "team-a",
      providers: [
        {
          providerId: "codex",
          profiles: [
            {
              profileId: "local-row",
              environmentProfileId: "team-row",
              aliases: ["alias-row"],
            },
            { profileId: "other", environmentProfileId: "other" },
          ],
        },
      ],
    };
    for (const host of ["one", "two", "unrelated"]) {
      client.setQueryData(providersListQueryKey(host), {
        ...team,
        profileRecordsEnvironmentId: host === "unrelated" ? "team-b" : "team-a",
      });
      client.setQueryData(usage(host, "local-row"), "old");
      client.setQueryData(usage(host, "other"), "other");
    }
    const stopObserving = observeProfileUsageRetirements(client);
    // A successful partial list omits the matching row without a tombstone.
    client.setQueryData(providersListQueryKey("one"), {
      ...team,
      providers: [
        { providerId: "codex", profiles: [team.providers[0].profiles[1]] },
      ],
    });
    client.removeQueries({
      queryKey: providersListQueryKey("two"),
      exact: true,
    });
    const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={client}>
        {props.children}
      </QueryClientProvider>
    );
    const hook = renderHook(
      () => useTeamProfileActions(() => Promise.resolve()),
      { wrapper },
    );
    await act(async () => {
      await hook.result.current[action].mutateAsync({
        environmentId: "team-a",
        providerId: "codex",
        profileId: "alias-row",
        pressed: hook.result.current.press(),
      });
    });
    expect(client.getQueryData(usage("one", "local-row"))).toBeUndefined();
    expect(client.getQueryData(usage("two", "local-row"))).toBeUndefined();
    expect(client.getQueryData(usage("unrelated", "local-row"))).toBe("old");
    expect(client.getQueryData(usage("one", "other"))).toBe("other");
    stopObserving();
  },
);

it("does not apply an old team witness to a newer mirrorless list", async () => {
  const client = new QueryClient();
  const key = providersListQueryKey("former");
  const rows = [
    {
      providerId: "codex",
      profiles: [{ profileId: "local-row", environmentProfileId: "team-row" }],
    },
  ];
  client.setQueryData(key, {
    profileRecordsEnvironmentId: "team-a",
    providers: rows,
  });
  client.setQueryData(usage("former", "local-row"), "local usage");
  const stopObserving = observeProfileUsageRetirements(client);
  client.setQueryData(key, { providers: rows });
  client.removeQueries({ queryKey: key, exact: true });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  );
  const hook = renderHook(
    () => useTeamProfileActions(() => Promise.resolve()),
    { wrapper },
  );
  await act(async () => {
    await hook.result.current.signOut.mutateAsync({
      environmentId: "team-a",
      providerId: "codex",
      profileId: "team-row",
      pressed: hook.result.current.press(),
    });
  });
  expect(client.getQueryData(usage("former", "local-row"))).toBe("local usage");
  stopObserving();
});

it("does not retain omitted aliases without an environment witness", () => {
  const client = new QueryClient();
  const key = providersListQueryKey("host");
  client.setQueryData(key, {
    providers: [
      {
        providerId: "codex",
        profiles: [{ profileId: "local-row", environmentProfileId: "record" }],
      },
    ],
  });
  client.setQueryData(usage("host", "local-row"), "old");
  const stopObserving = observeProfileUsageRetirements(client);
  client.setQueryData(key, {
    providers: [{ providerId: "codex", profiles: [] }],
  });
  retireProfileUsageForRecord(client, "host", "codex", "record");
  expect(client.getQueryData(usage("host", "local-row"))).toBe("old");
  stopObserving();
});
