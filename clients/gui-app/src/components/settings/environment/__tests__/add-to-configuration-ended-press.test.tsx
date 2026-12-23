import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { AddToConfigurationButton } from "@/components/settings/environment/add-to-configuration-button";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

const held = vi.hoisted(
  (): {
    binding: RealSignInBinding["binding"] | null;
    client: unknown;
  } => ({ binding: null, client: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => held.binding,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => held.client,
}));

const HOST_ID = mockLocalHostEntry.hostId;
const SOURCE: ConfigurationSource = {
  kind: "pool",
  configuration: "team",
  environmentId: "env-a",
  roomId: "room-a",
  providerHandle: null,
  effectiveRole: "editor",
  transportReadOnly: false,
};

let signIn: RealSignInBinding | null = null;

afterEach(() => {
  cleanup();
  signIn?.dispose();
  signIn = null;
  held.binding = null;
  held.client = null;
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.unstubAllGlobals();
});

describe("AddToConfigurationButton for a press whose sign-in ended", () => {
  it("shows no refusal line when the sign-in ended after the upload answered", async () => {
    signIn = await createRealSignInBinding();
    const ended = signIn;
    held.binding = ended.binding;
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const profileFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      (input: string | URL, init: RequestInit | undefined) =>
        String(input).includes("/environments/")
          ? Promise.resolve(
              Response.json({
                operationId: "00000000-0000-4000-8000-000000000001",
                endsAt: 2_000_000_000,
              }),
            )
          : profileFetch(input, init),
    );
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "promote",
      handlers: {
        "environment.host.read": () => ({
          hostId: HOST_ID,
          environment: {
            environmentId: "env-a",
            ownerKind: "organization" as const,
            ownerId: "team-a",
            roomId: "room-a",
            label: "Acme",
          },
          explicit: true,
          enrolledByUserId: "u-1",
          canUnbind: false,
          sharingGeneration: 7,
        }),
        "providers.nativeMutate": async () => {
          await ended.switchTo("user-b");
          return { result: { ok: true, kind: "mcp", servers: [] } };
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === HOST_ID ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    recordNegotiatedHostManifest(HOST_ID, {
      "environment.host.read": { major: 1, minor: 1 },
      "providers.nativeMutate": { major: 1, minor: 5 },
    });
    held.client = spine.createRequester(mockLocalHostEntry);
    render(
      <QueryClientProvider client={queryClient}>
        <ConfigurationSourceContext.Provider value={SOURCE}>
          <AddToConfigurationButton
            entryKind="mcp"
            providerId="claude-code"
            scope="global"
            workspaceRoot={null}
            name="scratch"
            configurationName="Acme"
          />
        </ConfigurationSourceContext.Provider>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Add to Acme" }));

    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe(
        "error",
      ),
    );
    expect(screen.queryByRole("status")).toBeNull();
  });
});
