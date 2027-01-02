import type { ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { useEnvironmentStatusLifecycle } from "@/hooks/environment/use-environment-status-lifecycle";
import { createAppQueryClient } from "@/lib/query-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen } from "@testing-library/react";
import { HostKeyAlerts } from "@/components/settings/hosts/host-key-alerts";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import { authQueryKeys } from "@/lib/query-keys/auth-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

export function openSettingsRows() {
  function SettingsRows() {
    const { data } = useRegisteredHosts();
    return (
      <>
        {data?.hosts.map(({ hostId, displayName, status }) => (
          <div key={hostId}>
            {displayName} {status.appVersion} {status.updateState}
          </div>
        ))}
        <HostKeyAlerts team={false} />
      </>
    );
  }

  const client = createAppQueryClient();
  const prior = useAuthStore.getState();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "a" },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <SettingsRows />
    </QueryClientProvider>,
  );
  return {
    screen,
    client,
    tick: () =>
      client.invalidateQueries({
        queryKey: authQueryKeys.registeredHostsAll(),
      }),
    close() {
      view.unmount();
      client.clear();
      useAuthStore.setState(prior, true);
    },
  };
}

export function watchOwner(client: QueryClient, hostId: string) {
  const key = hostQueryKeys.method<HostRpcRegistry, "environment.status">(
    hostId,
    "environment.status",
    {},
  );
  client.setQueryData(key, {});
  const subject = renderHook(() => useEnvironmentStatusLifecycle([hostId]), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return {
    close: subject.unmount,
    stale: () => client.getQueryState(key)?.isInvalidated,
  };
}
