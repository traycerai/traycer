import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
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

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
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
