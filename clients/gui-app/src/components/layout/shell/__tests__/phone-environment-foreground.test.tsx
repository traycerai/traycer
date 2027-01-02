import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthService } from "@/lib/auth/auth-service";
import { setMobileApp } from "@/lib/mobile-app";
import { usePhoneEnvironmentReturn } from "@/components/layout/shell/use-phone-environment-return";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { routeTree } from "@/routeTree.gen";
import type { AppRouter } from "@/router";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  phoneEnvironmentReady,
  invalidatePhoneEnvironment,
} from "@/stores/home/phone-environment-return";
import { useAuthStore } from "@/stores/auth/auth-store";

const bindingState = vi.hoisted((): { auth: AuthService | null } => ({
  auth: null,
}));

vi.mock("@/lib/host", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    bindingState.auth === null ? null : { auth: bindingState.auth },
}));

let signIn: RealSignInBinding | null = null;
let queryClient: QueryClient | null = null;

function makeRouter(): AppRouter {
  const currentQueryClient = queryClient;
  if (!currentQueryClient) throw new Error("Expected the phone query client");
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: {
      queryClient: currentQueryClient,
      getAuthSnapshot: () => useAuthStore.getState(),
      getHostClient: () => null,
    },
  });
}

function wrapper(
  router: AppRouter,
): (props: { readonly children: ReactNode }) => ReactNode {
  const currentQueryClient = queryClient;
  if (!currentQueryClient) throw new Error("Expected the phone query client");
  const runnerHost = createFakeRunnerHost({});
  return ({ children }) => (
    <QueryClientProvider client={currentQueryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <RouterContextProvider router={router}>
          {children}
        </RouterContextProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  setMobileApp(false);
  bindingState.auth = null;
  queryClient?.clear();
  queryClient = null;
  signIn?.dispose();
  signIn = null;
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("phone environment foreground return", () => {
  it("revalidates the signed-in account on focus before restoring draft actions", async () => {
    signIn = await createRealSignInBinding();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    setMobileApp(true);
    const currentSignIn = signIn;
    bindingState.auth = currentSignIn.auth;
    const router = makeRouter();
    renderHook(() => usePhoneEnvironmentReturn(), {
      wrapper: wrapper(router),
    });

    const originalRevalidate =
      currentSignIn.auth.revalidateCurrentContextAfterInvalidation.bind(
        currentSignIn.auth,
      );
    const revalidate = vi
      .spyOn(currentSignIn.auth, "revalidateCurrentContextAfterInvalidation")
      .mockImplementation(() => originalRevalidate());
    invalidatePhoneEnvironment();

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(phoneEnvironmentReady()).toBe(true));
    expect(revalidate).toHaveBeenCalledTimes(1);
  });
});
