import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => "host-local",
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/auth/use-host-policy-write-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/auth/use-host-policy-write-route")
  >()),
  useHostPolicyWriteRoute: () => ({ kind: "registry" }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ hostManagement: null }),
}));

import { useOlderHostUpdate } from "@/hooks/host/use-older-host-update";

const REMOTE_HOST_ID = "host-remote";
const FAILED_TEXT = "Couldn't update this host.";

let signIn: RealSignInBinding | null = null;

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function updateHeld(held: RealSignInBinding) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rendered = renderHook(() => useOlderHostUpdate(REMOTE_HOST_ID), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
  onlineManager.setOnline(false);
  act(() => rendered.result.current.update());
  await waitFor(() =>
    expect(queryClient.getMutationCache().getAll()[0]?.state.isPaused).toBe(
      true,
    ),
  );
  return { ...rendered, queryClient, held };
}

describe("an older host's Update whose press's sign-in ended while held", () => {
  it("is not sent, and shows no failure to another account", async () => {
    const held = signIn;
    if (held === null) throw new Error("the sign-in is not set up");
    const patch = vi.spyOn(held.auth, "updateHostVersionPolicy");
    const update = await updateHeld(held);

    await held.switchTo("user-b");
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(
        update.queryClient.getMutationCache().getAll()[0]?.state.status,
      ).toBe("error"),
    );
    expect(patch).not.toHaveBeenCalled();
    expect(update.result.current.failure).toBeNull();
  });

  it("is not sent, and says its failure text, once the same account re-entered", async () => {
    const held = signIn;
    if (held === null) throw new Error("the sign-in is not set up");
    const patch = vi.spyOn(held.auth, "updateHostVersionPolicy");
    const update = await updateHeld(held);

    await held.reenter();
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(update.result.current.failure?.message).toBe(FAILED_TEXT),
    );
    expect(patch).not.toHaveBeenCalled();
  });
});
