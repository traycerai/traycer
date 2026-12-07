import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "./real-sign-in-binding";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: vi.fn() }),
}));
vi.mock("@/lib/host/fleet-refresh", () => ({
  requestFleetRefresh: vi.fn(),
}));

import { useEnvironmentInvitationAcceptMutation } from "@/hooks/environment/use-environment-invitations";

let signIn: RealSignInBinding | null = null;

beforeEach(async () => {
  toast.dismiss();
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  toast.dismiss();
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("accepting an invitation whose press's sign-in ended while held", () => {
  it("is not sent, and says nothing, once another account signed in", async () => {
    const held = signIn;
    if (held === null) throw new Error("the sign-in is not set up");
    const accept = vi.spyOn(held.auth, "acceptEnvironmentInvitation");
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const { result } = renderHook(
      () => useEnvironmentInvitationAcceptMutation(),
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {props.children}
          </QueryClientProvider>
        ),
      },
    );
    onlineManager.setOnline(false);
    act(() => result.current.mutate({ environmentId: "env-invited" }));
    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.isPaused).toBe(
        true,
      ),
    );

    await held.switchTo("user-b");
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe(
        "error",
      ),
    );
    expect(accept).not.toHaveBeenCalled();
    expect(toast.getToasts()).toEqual([]);
  });
});
