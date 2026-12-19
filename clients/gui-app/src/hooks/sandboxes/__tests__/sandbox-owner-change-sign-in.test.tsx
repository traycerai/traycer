import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SandboxOwnershipFetchResult,
  SandboxOwnershipStep,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  OWNER_CHANGE_FOLLOW_INTERVAL_MS,
  useSandboxOwnerChange,
} from "@/hooks/sandboxes/use-sandbox-owner-change-mutation";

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
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: vi.fn() }),
}));
vi.mock("@/lib/host/fleet-refresh", () => ({
  requestFleetRefresh: vi.fn(),
}));

const SANDBOX_ID = "sbx_give_1";
const TAKE_BACK = {
  direction: "take-back",
  observedSharingGeneration: 3,
  unavailableLine: "Could not claim this computer.",
  unreadableLine: "Could not claim this computer.",
} as const;

let signIn: RealSignInBinding | null = null;

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function held(): RealSignInBinding {
  if (signIn === null) throw new Error("the sign-in is not set up");
  return signIn;
}

describe("a sandbox owner change whose press's sign-in ended while it followed", () => {
  it("sends no confirm on the next account's token, and fails as the press", async () => {
    const sent: Array<{
      readonly kind: SandboxOwnershipStep["kind"];
      readonly token: string;
    }> = [];
    vi.spyOn(held().runnerHost, "runSandboxOwnership").mockImplementation(
      (token, step): Promise<SandboxOwnershipFetchResult> => {
        sent.push({ kind: step.kind, token });
        return Promise.resolve({
          kind: "ok",
          outcome: step.kind === "preview" ? "available" : "pending",
        });
      },
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const { result } = renderHook(() => useSandboxOwnerChange(SANDBOX_ID), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });

    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
    act(() => result.current.mutate(TAKE_BACK));
    await waitFor(() => expect(sent).toHaveLength(2));

    await held().switchTo("user-b");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * OWNER_CHANGE_FOLLOW_INTERVAL_MS);
    });
    vi.useRealTimers();

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(sent).toEqual([
      { kind: "preview", token: "token-a" },
      { kind: "confirm", token: "token-a" },
    ]);
    expect(result.current.error).toBeInstanceOf(SettingsSaveSignInEndedError);
  });
});
