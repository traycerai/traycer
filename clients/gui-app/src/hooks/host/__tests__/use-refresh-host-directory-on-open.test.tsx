import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RegisteredHostList } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { HostKeyAlerts } from "@/components/settings/hosts/host-key-alerts";
import { createFakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { useRefreshHostDirectoryOnOpen } from "@/hooks/host/use-refresh-host-directory-on-open";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { createAppQueryClient } from "@/lib/query-client";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const sources = vi.hoisted<{ binding: unknown }>(() => ({ binding: null }));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => sources.binding,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ verifyHostKey: vi.fn() }),
}));

const EMPTY_LIST: SandboxListFetchResult = {
  kind: "ok",
  response: { sandboxes: [] },
};

function setup() {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer", username: "Viewer" },
  });
  const fake = createFakeSandboxBinding();
  fake.auth.listSandboxes.mockResolvedValue(EMPTY_LIST);
  const refresh = vi.fn((): Promise<readonly HostDirectoryEntry[]> =>
    Promise.resolve([]),
  );
  const binding = { ...fake, directory: { refresh } };
  sources.binding = binding;
  const queryClient = createAppQueryClient();
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  const settled = () =>
    vi.waitFor(() =>
      expect(
        queryClient.getQueryState(sandboxQueryKeys.list(fake.auth, "viewer"))
          ?.fetchStatus,
      ).toBe("idle"),
    );
  return { binding, refresh, wrapper, settled, queryClient };
}

afterEach(() => {
  cleanup();
  sources.binding = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("useRefreshHostDirectoryOnOpen", () => {
  it("shows Verify key on the picker read even while Settings has a fresh list", async () => {
    const { binding, queryClient, wrapper } = setup();
    const refused: RegisteredHostList = {
      hosts: [],
      blockedHosts: [
        {
          hostId: "remote",
          displayName: "Linux",
          canVerify: true,
          staging: false,
        },
      ],
    };
    const auth = {
      currentAuthEra: () => ({ identity: "viewer", credentialGeneration: 1 }),
      fetchRegisteredHosts: vi.fn(() => Promise.resolve(refused)),
    };
    sources.binding = { ...binding, auth };
    queryClient.setQueryData(authQueryKeys.registeredHosts(auth, "viewer"), {
      hosts: [],
    });
    render(<HostKeyAlerts team={false} />, { wrapper });
    expect(auth.fetchRegisteredHosts).not.toHaveBeenCalled();

    renderHook(() => useRefreshHostDirectoryOnOpen(true), { wrapper });
    expect(
      await screen.findByRole("button", { name: "Verify key" }),
    ).toBeTruthy();
  });

  it("reads the directory and the sandbox list each time it opens", async () => {
    const { binding, refresh, wrapper, settled } = setup();
    const rendered = renderHook(
      (props: { readonly open: boolean }) => {
        useSandboxList();
        useRefreshHostDirectoryOnOpen(props.open);
      },
      { initialProps: { open: false }, wrapper },
    );
    await vi.waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );
    await settled();
    expect(refresh).not.toHaveBeenCalled();

    rendered.rerender({ open: true });
    await vi.waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    await settled();

    rendered.rerender({ open: true });
    expect(refresh).toHaveBeenCalledTimes(1);

    rendered.rerender({ open: false });
    rendered.rerender({ open: true });
    await vi.waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3),
    );
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("does not cancel a list read already in flight", async () => {
    const { binding, wrapper } = setup();
    const inFlight = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValueOnce(inFlight.promise);
    renderHook(
      () => {
        useSandboxList();
        useRefreshHostDirectoryOnOpen(true);
      },
      { wrapper },
    );
    await vi.waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );
    inFlight.resolve(EMPTY_LIST);
    await vi.waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );
  });

  it("reads nothing without a host runtime", () => {
    const { refresh, wrapper } = setup();
    sources.binding = null;
    renderHook(() => useRefreshHostDirectoryOnOpen(true), { wrapper });
    expect(refresh).not.toHaveBeenCalled();
  });
});
