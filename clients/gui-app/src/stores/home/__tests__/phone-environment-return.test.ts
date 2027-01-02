import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveRevalidationOutcome } from "@/lib/auth/auth-service";
import { setMobileApp } from "@/lib/mobile-app";
import {
  phoneEnvironmentReady,
  refreshPhoneEnvironment,
} from "@/stores/home/phone-environment-return";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";

let signIn: RealSignInBinding | null = null;
let queryClient: QueryClient | null = null;

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  setMobileApp(true);
});

afterEach(() => {
  setMobileApp(false);
  queryClient?.clear();
  queryClient = null;
  signIn?.dispose();
  signIn = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAuthStore.getState().setSignedOut();
});

describe("phone environment return refresh", () => {
  it("makes the phone environment ready after a fresh valid sign-in read", async () => {
    const currentSignIn = signIn;
    const currentQueryClient = queryClient;
    if (!currentSignIn || !currentQueryClient)
      throw new Error("Expected the signed-in phone fixture");

    const ready = await refreshPhoneEnvironment(
      currentSignIn.auth,
      currentQueryClient,
    );

    expect(ready).toBe(true);
    expect(phoneEnvironmentReady()).toBe(true);
  });

  it("keeps restored draft actions blocked when the viewer changes during refresh", async () => {
    const currentSignIn = signIn;
    const currentQueryClient = queryClient;
    if (!currentSignIn || !currentQueryClient)
      throw new Error("Expected the signed-in phone fixture");

    let resolveRead: (outcome: LiveRevalidationOutcome) => void = () => {
      throw new Error("Expected the revalidation promise to be pending");
    };
    const pendingRead = new Promise<LiveRevalidationOutcome>((resolve) => {
      resolveRead = resolve;
    });
    vi.spyOn(
      currentSignIn.auth,
      "revalidateCurrentContextAfterInvalidation",
    ).mockReturnValue(pendingRead);

    const refresh = refreshPhoneEnvironment(
      currentSignIn.auth,
      currentQueryClient,
    );
    expect(phoneEnvironmentReady()).toBe(false);
    useAuthStore.getState().setSignedOut();
    resolveRead({ kind: "superseded" });

    expect(await refresh).toBe(false);
    expect(phoneEnvironmentReady()).toBe(false);
  });
});
