import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useProviderUpdateForClient } from "@/hooks/providers/use-provider-update";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

const sent = vi.hoisted(() => ({
  refresh: vi.fn<(input: unknown) => Promise<unknown>>(),
  ensure: vi.fn<(input: unknown) => Promise<unknown>>(),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock(
  "@/hooks/providers/use-providers-refresh-pack-discovery-mutation",
  () => ({
    useProvidersRefreshPackDiscoveryForClient: () => ({
      mutateAsync: sent.refresh,
    }),
  }),
);
vi.mock("@/hooks/providers/use-providers-ensure-pack-mutation", () => ({
  useProvidersEnsurePackForClient: () => ({ mutateAsync: sent.ensure }),
}));
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({ data: undefined }),
}));

afterEach(() => {
  cleanup();
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/**
 * Presses Update under user-a with the press's list read held, ends the
 * sign-in with `end`, then answers the read.
 */
async function updateHeldPastSignInEnd(
  end: (signIn: RealSignInBinding) => Promise<void>,
): Promise<string | null> {
  const signIn = await createRealSignInBinding();
  try {
    bound.binding = signIn.binding;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const heldList =
      Promise.withResolvers<
        ResponseOfMethod<HostRpcRegistry, "providers.list">
      >();
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "provider-update-request",
        handlers: { "providers.list": () => heldList.promise },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "provider-update-token",
      }),
    );
    const client = spine.createRequester(mockLocalHostEntry);
    const { result } = renderHook(
      () => useProviderUpdateForClient(client, mockLocalHostEntry.hostId),
      {
        wrapper: (props: { readonly children: ReactNode }) =>
          createElement(QueryClientProvider, {
            client: queryClient,
            children: props.children,
          }),
      },
    );
    act(() => {
      result.current.update?.("claude");
    });
    await waitFor(() => expect(result.current.pending).toBe(true));

    await end(signIn);
    heldList.resolve({ providers: [], native: null });
    await waitFor(() => expect(result.current.pending).toBe(false));

    expect(sent.ensure).not.toHaveBeenCalled();
    return result.current.failure;
  } finally {
    signIn.dispose();
  }
}

describe("useProviderUpdateForClient", () => {
  it("hides a failed post-update read from the next account", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const read =
        Promise.withResolvers<
          ResponseOfMethod<HostRpcRegistry, "providers.list">
        >();
      let reads = 0;
      const spine = new HostClient<HostRpcRegistry>({
        registry: hostRpcRegistry,
        invalidator: createHostQueryInvalidator(queryClient),
        findHostById: (hostId) =>
          hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
        messenger: new MockHostMessenger<HostRpcRegistry>({
          registry: hostRpcRegistry,
          requestId: () => "provider-update-request",
          handlers: {
            "providers.list": () =>
              ++reads === 1
                ? Promise.resolve({ providers: [], native: null })
                : read.promise,
          },
        }),
      });
      spine.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "provider-update-token",
        }),
      );
      sent.ensure.mockResolvedValue(undefined);
      const client = spine.createRequester(mockLocalHostEntry);
      const { result } = renderHook(
        () => useProviderUpdateForClient(client, mockLocalHostEntry.hostId),
        {
          wrapper: (props: { readonly children: ReactNode }) =>
            createElement(QueryClientProvider, {
              client: queryClient,
              children: props.children,
            }),
        },
      );
      act(() => result.current.update?.("claude"));
      await waitFor(() => expect(reads).toBe(2));
      await signIn.switchTo("user-b");
      read.reject(new Error("read failed"));
      await waitFor(() => expect(result.current.pending).toBe(false));
      expect(result.current.failure).toBeNull();
    } finally {
      signIn.dispose();
    }
  });
  it("sends no update once the sign-in ended while the list read before it was held", async () => {
    const failure = await updateHeldPastSignInEnd((signIn) =>
      signIn.switchTo("user-b"),
    );

    expect(failure).toBeNull();
  });

  it("says the row's own words to the account that pressed, once its sign-in ended", async () => {
    const failure = await updateHeldPastSignInEnd((signIn) => signIn.reenter());

    expect(failure).toBe("Couldn't update provider.");
  });
});
