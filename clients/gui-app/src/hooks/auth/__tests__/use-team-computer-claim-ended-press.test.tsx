import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  claimFailureText,
  useTeamComputerClaim,
} from "@/hooks/auth/use-team-computers";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";

const bound = vi.hoisted(
  (): {
    binding: RealSignInBinding["binding"] | null;
    runnerHost: RealSignInBinding["runnerHost"] | null;
  } => ({ binding: null, runnerHost: null }),
);
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => bound.runnerHost,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

let signIn: RealSignInBinding | null = null;

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  bound.runnerHost = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function pressClaimThenEnd(
  end: (held: RealSignInBinding) => Promise<void>,
) {
  const held = await createRealSignInBinding();
  signIn = held;
  bound.binding = held.binding;
  bound.runnerHost = held.runnerHost;
  const release = vi.spyOn(held.auth, "releaseTeamComputer");
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const { result } = renderHook(
    () => useTeamComputerClaim("env-1", undefined),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
  onlineManager.setOnline(false);
  act(() => result.current.mutate("host-1"));
  await waitFor(() =>
    expect(queryClient.getMutationCache().getAll()[0]?.state.isPaused).toBe(
      true,
    ),
  );
  await end(held);
  onlineManager.setOnline(true);
  await waitFor(() =>
    expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe(
      "error",
    ),
  );
  return {
    release,
    error: queryClient.getMutationCache().getAll()[0]?.state.error ?? null,
  };
}

describe("a team computer claim whose sign-in ended between the click and its release", () => {
  it("is never released, and the next account is told nothing", async () => {
    const { release, error } = await pressClaimThenEnd((held) =>
      held.switchTo("user-b"),
    );

    expect(release).not.toHaveBeenCalled();
    expect(claimFailureText(error)).toBeNull();
  });

  it("is never released, and the same account is told it could not claim", async () => {
    const { release, error } = await pressClaimThenEnd((held) =>
      held.reenter(),
    );

    expect(release).not.toHaveBeenCalled();
    expect(claimFailureText(error)).toBe("Couldn't claim this computer.");
  });
});

describe("claimFailureText", () => {
  it("is the failure's own words for any other failure, and null for none", () => {
    expect(
      claimFailureText(
        new Error("This computer is no longer available to claim."),
      ),
    ).toBe("This computer is no longer available to claim.");
    expect(claimFailureText(null)).toBeNull();
  });
});
