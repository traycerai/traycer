import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => bound.binding,
  useAuthService: () => {
    if (bound.binding === null) throw new Error("no binding");
    return bound.binding.auth;
  },
}));

import { useAuthClaimCreditOffer } from "@/hooks/auth/use-claim-credit-offer-mutation";
import { useAuthRevokeAllSessions } from "@/hooks/auth/use-revoke-all-sessions-mutation";
import { useSecretRequestDecide } from "@/hooks/sandboxes/use-secret-request-decide-mutation";

let signIn: RealSignInBinding | null = null;
let queryClient: QueryClient | null = null;

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  if (queryClient === null) throw new Error("no query client");
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

function heldMutationStatus(): string | undefined {
  return queryClient?.getMutationCache().getAll()[0]?.state.status;
}

/** Holds the first mutation of `press` paused offline until it is released. */
async function pressHeld(press: () => void): Promise<void> {
  onlineManager.setOnline(false);
  act(press);
  await waitFor(() =>
    expect(queryClient?.getMutationCache().getAll()[0]?.state.isPaused).toBe(
      true,
    ),
  );
}

async function release(): Promise<void> {
  onlineManager.setOnline(true);
  await waitFor(() => expect(heldMutationStatus()).toBe("error"));
}

beforeEach(async () => {
  toast.dismiss();
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  toast.dismiss();
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  queryClient?.clear();
  queryClient = null;
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function realSignIn(): RealSignInBinding {
  if (signIn === null) throw new Error("no sign-in");
  return signIn;
}

describe("a secret request decision held before it is sent", () => {
  function pressDecide() {
    const decide = vi.spyOn(realSignIn().auth, "decideSecretRequest");
    const { result } = renderHook(
      () => useSecretRequestDecide("env-1", "req-1"),
      {
        wrapper,
      },
    );
    return {
      decide,
      press: () => pressHeld(() => result.current.mutate("decline")),
    };
  }

  it("sends nothing and says nothing once another account signed in", async () => {
    const { decide, press } = pressDecide();
    await press();

    await realSignIn().switchTo("user-b");
    await release();

    expect(decide).not.toHaveBeenCalled();
    expect(storedToastTitles()).toEqual([]);
  });

  it("sends nothing and says it was not recorded once the same account signed in again", async () => {
    const { decide, press } = pressDecide();
    await press();

    await realSignIn().reenter();
    await release();

    expect(decide).not.toHaveBeenCalled();
    expect(storedToastTitles()).toContain("Couldn't record your decision.");
  });
});

describe("a service write pressed signed out", () => {
  it("sends nothing, and says so to the account that signed in before the release", async () => {
    await realSignIn().auth.signOut();
    const decide = vi.spyOn(realSignIn().auth, "decideSecretRequest");
    const { result } = renderHook(
      () => useSecretRequestDecide("env-1", "req-1"),
      {
        wrapper,
      },
    );
    await pressHeld(() => result.current.mutate("decline"));

    await realSignIn().reenter();
    await release();

    expect(decide).not.toHaveBeenCalled();
    expect(storedToastTitles()).toEqual(["Couldn't record your decision."]);
  });
});

describe("a credit offer claim held before it is sent", () => {
  it("sends nothing and says nothing once another account signed in", async () => {
    const claim = vi.spyOn(realSignIn().auth, "claimCreditOffer");
    const { result } = renderHook(() => useAuthClaimCreditOffer(), { wrapper });
    await pressHeld(() => result.current.mutate("campaign-1"));

    await realSignIn().switchTo("user-b");
    await release();

    expect(claim).not.toHaveBeenCalled();
    expect(storedToastTitles()).toEqual([]);
  });
});

describe("a revoke of every session held before it is sent", () => {
  it("sends nothing once another account signed in", async () => {
    const revoke = vi.spyOn(realSignIn().auth, "revokeAllSessions");
    const { result } = renderHook(() => useAuthRevokeAllSessions(), {
      wrapper,
    });
    const revocation = realSignIn().auth.prepareSessionRevocation(null);
    await pressHeld(() => result.current.mutate(revocation.isCurrent));

    await realSignIn().switchTo("user-b");
    await release();

    expect(revoke).not.toHaveBeenCalled();
  });
});
