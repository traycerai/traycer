const sonner = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("sonner", () => sonner);

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { HostFileEditSnapshotsSection } from "@/components/settings/panels/host-file-edit-snapshots-section";
import {
  ConfigurationSourceContext,
  type ConfigurationRole,
} from "@/components/settings/environment/configuration-source";
import { teamConfigSource } from "@/components/settings/panels/__tests__/team-config-source-fixture";
import type { HostRpcRegistry } from "@/lib/host";

const CLEAR_TESTID = "settings-clear-file-edit-snapshots";

function openerButton(): HTMLButtonElement {
  const element = screen.getByTestId(CLEAR_TESTID);
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error("clear snapshots opener is not a button");
  }
  return element;
}

afterEach(cleanup);

beforeEach(() => {
  sonner.toast.success.mockClear();
  sonner.toast.error.mockClear();
});

describe("HostFileEditSnapshotsSection pending clear", () => {
  it("lets the confirm be closed while the clear runs and keeps the opener disabled until it settles", async () => {
    const deferred = Promise.withResolvers<{ clearedBytes: number }>();
    const clearRequests: unknown[] = [];
    const hostClient = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-file-edit-snapshots-pending",
        handlers: {
          "snapshots.getLocalStorageSize": () => ({ bytes: 2048 }),
          "snapshots.clearLocalSnapshots": (params) => {
            clearRequests.push(params);
            return deferred.promise;
          },
        },
      }),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    });
    hostClient.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    const client = hostClient.createRequesterForHostId(
      mockLocalHostEntry.hostId,
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });

    const tree = (role: ConfigurationRole) => (
      <QueryClientProvider client={queryClient}>
        <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
          <HostFileEditSnapshotsSection
            client={client}
            hostId="host-b"
            hostName="Office Linux"
            enabled
          />
        </ConfigurationSourceContext.Provider>
      </QueryClientProvider>
    );
    const view = render(tree("editor"));

    await waitFor(() => {
      expect(
        screen.getByTestId("settings-local-snapshots-size").textContent,
      ).toBe("2 KB");
    });
    expect(openerButton().disabled).toBe(false);
    fireEvent.click(openerButton());
    expect(screen.getByRole("dialog")).not.toBeNull();
    view.rerender(tree("viewer"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(clearRequests).toHaveLength(0);
    expect(openerButton().disabled).toBe(true);
    view.rerender(tree("editor"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(openerButton().disabled).toBe(false);
    fireEvent.click(openerButton());
    expect(screen.getByRole("dialog")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear snapshots" }));

    await screen.findByRole("button", { name: "Close" });
    await waitFor(() => {
      expect(openerButton().disabled).toBe(true);
    });
    expect(clearRequests).toHaveLength(1);

    view.rerender(tree("viewer"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(clearRequests).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(openerButton().disabled).toBe(true);
    expect(sonner.toast.success).not.toHaveBeenCalled();

    deferred.resolve({ clearedBytes: 4096 });

    await waitFor(() => {
      expect(sonner.toast.success).toHaveBeenCalledOnce();
    });
    view.rerender(tree("editor"));
    await waitFor(() => {
      expect(openerButton().disabled).toBe(false);
    });
    expect(clearRequests).toHaveLength(1);
    expect(sonner.toast.error).not.toHaveBeenCalled();
  });
});
