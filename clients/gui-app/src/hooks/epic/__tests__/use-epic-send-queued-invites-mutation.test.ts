import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildQueuedInviteBatches,
  useEpicSendQueuedInvites,
} from "@/hooks/epic/use-epic-send-queued-invites-mutation";
import type { QueuedInvite } from "@/lib/epic-invites";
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

const sent = vi.hoisted(() => ({
  batchUpdateRoles: vi.fn<(input: unknown) => Promise<unknown>>(),
  grantAccess: vi.fn<(input: unknown) => Promise<unknown>>(),
}));
vi.mock("@/hooks/epic/use-epic-collaborator-mutations", () => ({
  useEpicBatchUpdateRoles: () => ({ mutateAsync: sent.batchUpdateRoles }),
  useEpicGrantAccess: () => ({ mutateAsync: sent.grantAccess }),
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));

afterEach(() => {
  cleanup();
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("buildQueuedInviteBatches", () => {
  it("deduplicates existing collaborator re-invites by user id", () => {
    const emailInvite: QueuedInvite = {
      identifier: "anurag@example.com",
      identifierType: "email",
      role: "editor",
    };
    const handleInvite: QueuedInvite = {
      identifier: "anurag",
      identifierType: "github_handle",
      role: "editor",
    };
    const newInvite: QueuedInvite = {
      identifier: "new-user",
      identifierType: "github_handle",
      role: "editor",
    };

    const batches = buildQueuedInviteBatches({
      queuedInvites: [emailInvite, handleInvite, newInvite],
      existingByInviteKey: new Map([
        ["email:anurag@example.com", "user-1"],
        ["github_handle:anurag", "user-1"],
      ]),
    });

    expect(batches.reInvites).toEqual([
      {
        userId: "user-1",
        invite: emailInvite,
        matchingInvites: [emailInvite, handleInvite],
      },
    ]);
    expect(batches.newInvites).toEqual([newInvite]);
  });
});

describe("useEpicSendQueuedInvites", () => {
  it("sends no new-invite batch, and fails none, once the sign-in ended during the re-invite batch", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      useAuthStore.setState({ status: "signed-in" });
      const held = Promise.withResolvers<{ collaborators: [] }>();
      sent.batchUpdateRoles.mockReturnValueOnce(held.promise);
      const reInvite: QueuedInvite = {
        identifier: "existing@example.com",
        identifierType: "email",
        role: "editor",
      };
      const newInvite: QueuedInvite = {
        identifier: "new@example.com",
        identifierType: "email",
        role: "editor",
      };
      const queryClient = new QueryClient({
        defaultOptions: { mutations: { retry: false } },
      });
      const { result } = renderHook(() => useEpicSendQueuedInvites(), {
        wrapper: (props: { readonly children: ReactNode }) =>
          createElement(QueryClientProvider, {
            client: queryClient,
            children: props.children,
          }),
      });
      act(() => {
        result.current.mutate({
          epicId: "epic-1",
          queuedInvites: [reInvite, newInvite],
          existingByInviteKey: new Map([["email:existing@example.com", "u-1"]]),
        });
      });
      await waitFor(() => expect(sent.batchUpdateRoles).toHaveBeenCalledOnce());

      await signIn.switchTo("user-b");
      held.resolve({ collaborators: [] });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(sent.grantAccess).not.toHaveBeenCalled();
      expect(result.current.data?.failedInvites).toEqual([reInvite]);
    } finally {
      signIn.dispose();
    }
  });
});
