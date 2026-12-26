import "../../../../__tests__/test-browser-apis";
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";

import { useRenameProviderProfileForClient } from "@/hooks/providers/use-rename-provider-profile-mutation";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { HostRuntimeContext } from "@/lib/host/runtime";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";

const itemRead = vi.hoisted(() => ({
  exists: vi.fn<(key: string) => Promise<boolean>>(),
}));

// The environment's item read, which the save awaits before it sends. The
// follow itself remembers nothing here, so only the wait is under test.
vi.mock("@/hooks/environment/use-settings-save", () => ({
  useSettingsItemExists: () => itemRead.exists,
  useKeptSettingsSave: () => () =>
    Promise.resolve({
      kind: "send",
      answered: () => undefined,
      failed: () => undefined,
    }),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

let signIn: RealSignInBinding | null = null;

afterEach(() => {
  cleanup();
  signIn?.dispose();
  signIn = null;
  useAuthStore.getState().setSignedOut();
});

describe("a settings save that awaits before it sends", () => {
  it("sends nothing and raises no error toast when the account changes during the wait", async () => {
    const host = createAccountHost({});
    signIn = await createRealSignInBinding();
    const realSignIn = signIn;
    host.signIn("user-a");
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<boolean>();
    itemRead.exists.mockImplementation(() => {
      asked.resolve();
      return answer.promise;
    });
    const view = renderHook(
      () => useRenameProviderProfileForClient(host.client),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) =>
          createElement(
            QueryClientProvider,
            { client: host.queryClient },
            createElement(
              HostRuntimeContext.Provider,
              {
                value: {
                  ...realSignIn.binding,
                  hostClient: host.spine,
                },
              },
              children,
            ),
          ),
      },
    );
    act(() => {
      view.result.current.mutate({
        providerId: "codex",
        profileId: "profile-1",
        label: "Work",
        enabled: true,
        environmentProfileId: "environment-profile-1",
      });
    });
    await act(async () => {
      await asked.promise;
    });

    await act(async () => {
      await realSignIn.switchTo("user-b");
      host.signIn("user-b");
    });
    act(() => {
      answer.resolve(true);
    });

    await waitFor(() => {
      expect(view.result.current.isError).toBe(true);
    });
    expect(view.result.current.error).toBeInstanceOf(
      SettingsSaveSignInEndedError,
    );
    expect(host.sent()).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
