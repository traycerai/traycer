import "../../../../__tests__/test-browser-apis";
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";

import { useRenameProviderProfileForClient } from "@/hooks/providers/use-rename-provider-profile-mutation";
import {
  ACCOUNT_B,
  createAccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";

const itemRead = vi.hoisted(() => ({
  exists: vi.fn<(key: string) => Promise<boolean>>(),
}));

// The environment's item read, which the save awaits before it sends. The
// follow itself remembers nothing here, so only the wait is under test.
vi.mock("@/hooks/environment/use-settings-save", () => ({
  useSettingsItemExists: () => itemRead.exists,
  useSettingsSave: () => () =>
    Promise.resolve({
      kind: "send",
      answered: () => undefined,
      failed: () => undefined,
    }),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
});

describe("a settings save that awaits before it sends", () => {
  it("sends nothing and raises no error toast when the account changes during the wait", async () => {
    const host = createAccountHost({});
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
            children,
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

    act(() => {
      host.signIn(ACCOUNT_B);
    });
    act(() => {
      answer.resolve(true);
    });

    await waitFor(() => {
      expect(view.result.current.isError).toBe(true);
    });
    expect(view.result.current.error).toBeInstanceOf(HostRequestAbortedError);
    expect(host.sent()).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
