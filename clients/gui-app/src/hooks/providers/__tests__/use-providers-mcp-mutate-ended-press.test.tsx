import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { PendingSettingsSave } from "@/lib/environment/settings-save-follow";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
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
    prepare: (() => Promise<unknown>) | null;
  } => ({ binding: null, client: null, prepare: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => held.binding,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => held.client,
}));
vi.mock("@/hooks/environment/use-settings-save", () => ({
  useSettingsSave: () => () => held.prepare?.(),
}));

import {
  useProvidersMcpMutate,
  type McpMutateVariables,
} from "@/hooks/providers/use-providers-mcp-mutate-mutation";

const HOST_ID = mockLocalHostEntry.hostId;
const FALLBACK_TOAST = "Couldn't update MCP server.";

interface Harness {
  readonly signIn: RealSignInBinding;
  readonly queryClient: QueryClient;
  readonly calls: (method: string) => number;
}

let harness: Harness | null = null;

function deferred<T>() {
  return Promise.withResolvers<T>();
}

const NOTHING_TO_FOLLOW: PendingSettingsSave = {
  kind: "send",
  answered: () => undefined,
  failed: () => undefined,
};

async function mountHarness(): Promise<Harness> {
  const signIn = await createRealSignInBinding();
  held.binding = signIn.binding;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "mcp-mutate",
    handlers: {
      "providers.nativeMutate": () => ({
        result: { ok: true, kind: "mcp", servers: [], notices: [] },
      }),
      "providers.list": () => Promise.resolve({ providers: [], native: null }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  held.client = spine.createRequester(mockLocalHostEntry);
  return {
    signIn,
    queryClient,
    calls: (method) =>
      messenger.calls.filter((call) => call.method === method).length,
  };
}

function renderMutate(current: Harness) {
  return renderHook(() => useProvidersMcpMutate(null, null), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={current.queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
}

function press(mutate: (variables: McpMutateVariables) => void): void {
  act(() =>
    mutate({
      providerId: "claude-code",
      scope: "global",
      workspaceRoot: null,
      mutation: { action: "remove", name: "docs" },
      suppressToast: undefined,
    }),
  );
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

function mutationStatus(current: Harness): string | undefined {
  return current.queryClient.getMutationCache().getAll()[0]?.state.status;
}

function endedFailure(error: unknown): HostRpcError {
  expect(error).toBeInstanceOf(SettingsSaveSignInEndedError);
  if (!(error instanceof HostRpcError)) throw new Error("not a host error");
  return error;
}

beforeEach(() => {
  toast.dismiss();
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  harness?.signIn.dispose();
  harness = null;
  held.binding = null;
  held.client = null;
  held.prepare = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
});

describe("an MCP mutate whose press's sign-in ended", () => {
  it("reports an unavailable input as the ended press", async () => {
    harness = await mountHarness();
    const current = harness;
    const { result } = renderHook(
      () =>
        useProvidersMcpMutate(() => {
          vi.spyOn(current.signIn.auth, "signInCurrent").mockReturnValue(false);
          throw new Error("MCP transport input is unavailable.");
        }, null),
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <QueryClientProvider client={current.queryClient}>
            {props.children}
          </QueryClientProvider>
        ),
      },
    );
    act(() =>
      result.current.mutate({
        providerId: "claude-code",
        scope: "global",
        workspaceRoot: null,
        mutation: { action: "add", name: "docs" },
        suppressToast: undefined,
      }),
    );
    await waitFor(() => expect(result.current.isError).toBe(true));
    endedFailure(result.current.error);
    expect(storedToastTitles()).toEqual([FALLBACK_TOAST]);
    expect(current.calls("providers.nativeMutate")).toBe(0);
  });
  it.each([
    {
      name: "says nothing to another account",
      end: (current: Harness) => current.signIn.switchTo("user-b"),
      toasts: [] as unknown[],
    },
    {
      name: "says its fallback to the same account",
      end: (current: Harness) => current.signIn.reenter(),
      toasts: [FALLBACK_TOAST],
    },
  ])(
    "sends nothing and fails as never sent while the prepare is held, and $name",
    async ({ end, toasts }) => {
      harness = await mountHarness();
      const current = harness;
      const prepared = deferred<PendingSettingsSave>();
      held.prepare = () => prepared.promise;
      const { result } = renderMutate(current);

      press(result.current.mutate);
      await waitFor(() => expect(mutationStatus(current)).toBe("pending"));
      await end(current);
      prepared.resolve(NOTHING_TO_FOLLOW);

      await waitFor(() => expect(mutationStatus(current)).toBe("error"));
      expect(current.calls("providers.nativeMutate")).toBe(0);
      const error = endedFailure(result.current.error);
      expect(wasRequestNotSent(error)).toBe(true);
      expect(hostWriteFailureOutcome(error, HOST_ID)).toBe("not-sent");
      expect(storedToastTitles()).toEqual(toasts);
    },
  );

  it("sends nothing when pressed signed out and an account signs in before the dispatch", async () => {
    harness = await mountHarness();
    const current = harness;
    await current.signIn.auth.signOut();
    await waitFor(() =>
      expect(useAuthStore.getState().contextMetadata).toBeNull(),
    );
    const prepared = deferred<PendingSettingsSave>();
    held.prepare = () => prepared.promise;
    const { result } = renderMutate(current);

    press(result.current.mutate);
    await waitFor(() => expect(mutationStatus(current)).toBe("pending"));
    await current.signIn.reenter();
    prepared.resolve(NOTHING_TO_FOLLOW);

    await waitFor(() => expect(mutationStatus(current)).toBe("error"));
    expect(current.calls("providers.nativeMutate")).toBe(0);
    endedFailure(result.current.error);
  });

  it("reads the list no more once the sign-in ended while the service's save was held, and fails as possibly reached", async () => {
    harness = await mountHarness();
    const current = harness;
    const written = deferred<{ environmentId: string; revision: number }>();
    held.prepare = () =>
      Promise.resolve({ kind: "service", write: () => written.promise });
    const { result } = renderMutate(current);

    press(result.current.mutate);
    await waitFor(() => expect(mutationStatus(current)).toBe("pending"));
    await current.signIn.switchTo("user-b");
    written.resolve({ environmentId: "env-a", revision: 1 });

    await waitFor(() => expect(mutationStatus(current)).toBe("error"));
    expect(current.calls("providers.list")).toBe(0);
    expect(current.calls("providers.nativeMutate")).toBe(0);
    const error = endedFailure(result.current.error);
    expect(wasRequestNotSent(error)).toBe(false);
    expect(hostWriteFailureOutcome(error, HOST_ID)).toBe("unknown");
  });

  it("still sends after a token rotation of the same sign-in", async () => {
    harness = await mountHarness();
    const current = harness;
    const prepared = deferred<PendingSettingsSave>();
    held.prepare = () => prepared.promise;
    const profileFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      (input: string | URL, init: RequestInit | undefined) =>
        String(input).endsWith("/api/v3/auth/refresh")
          ? Promise.resolve(
              Response.json({
                token: "rotated-a",
                refreshToken: "rotated-a-refresh",
              }),
            )
          : profileFetch(input, init),
    );
    const { result } = renderMutate(current);

    press(result.current.mutate);
    await waitFor(() => expect(mutationStatus(current)).toBe("pending"));
    const rotation = await current.signIn.runnerHost.tokenStore.rotate({
      token: "token-a",
      userId: "user-a",
    });
    expect(rotation.outcome).toBe("applied");
    prepared.resolve(NOTHING_TO_FOLLOW);
    await waitFor(() =>
      expect(current.calls("providers.nativeMutate")).toBe(1),
    );
  });
});
