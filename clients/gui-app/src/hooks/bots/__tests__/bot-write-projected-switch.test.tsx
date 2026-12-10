import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BotDeleteRequest } from "@traycer/protocol/host/bot/schemas";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useBotDeleteMutation } from "@/hooks/bots/use-bot-mutations";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

const REQUEST: BotDeleteRequest = { botId: "bot_01ARZ3NDEKTSV4RRFFQ69G5FAV" };

let signIn: RealSignInBinding | null = null;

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

describe("a bot write pressed before a switch projected from another window", () => {
  it("is not sent once the user changed under the same identity generation", async () => {
    const held = await createRealSignInBinding();
    signIn = held;
    bound.binding = held.binding;
    const deleteBot = vi.spyOn(held.auth, "deleteBot");
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const { result } = renderHook(() => useBotDeleteMutation(), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });
    onlineManager.setOnline(false);
    act(() => result.current.mutate(REQUEST));
    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.isPaused).toBe(
        true,
      ),
    );
    const generation = held.auth.getIdentityGeneration();

    await held.projectSwitchTo("user-b");
    expect(held.auth.getIdentityGeneration()).toBe(generation);
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe(
        "success",
      ),
    );
    expect(deleteBot).not.toHaveBeenCalled();
  });
});
