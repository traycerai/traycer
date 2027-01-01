import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildQueuedInviteBatches,
  useEpicSendQueuedInvites,
  type SendQueuedInvitesArgs,
  type SendQueuedInvitesResult,
} from "@/hooks/epic/use-epic-send-queued-invites-mutation";
import { inviteKey, type QueuedInvite } from "@/lib/epic-invites";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { CollaboratorEntry } from "@traycer/protocol/host/epic/unary-schemas";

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

  async function runQueuedInvites(
    args: SendQueuedInvitesArgs,
  ): Promise<SendQueuedInvitesResult> {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      useAuthStore.setState({ status: "signed-in" });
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
        result.current.mutate(args);
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      if (result.current.data === undefined) {
        throw new Error("Expected queued invites result");
      }
      return result.current.data;
    } finally {
      signIn.dispose();
    }
  }

  function userCollaboratorEntry(args: {
    readonly userId: string;
    readonly email: string;
    readonly handle: string;
    readonly role: CollaboratorEntry["role"];
  }): CollaboratorEntry {
    return {
      role: args.role,
      accessType: "direct",
      environmentId: null,
      grantedAt: 1,
      grantedBy: "user-a",
      user: {
        userId: args.userId,
        profile: {
          displayName: args.userId,
          avatarUrl: "",
          email: args.email,
          handle: args.handle,
        },
      },
    };
  }

  it("splits missedInviteIndices from succeeded invites even when the list is unavailable", async () => {
    const first: QueuedInvite = {
      identifier: "first@example.com",
      identifierType: "email",
      role: "editor",
    };
    const missed: QueuedInvite = {
      identifier: "missing@example.com",
      identifierType: "email",
      role: "editor",
    };
    const third: QueuedInvite = {
      identifier: "third@example.com",
      identifierType: "email",
      role: "editor",
    };
    sent.grantAccess.mockResolvedValueOnce({
      collaborators: [],
      collaboratorsAvailable: false,
      missedInviteIndices: [1],
    });

    const outcome = await runQueuedInvites({
      epicId: "epic-1",
      queuedInvites: [first, missed, third],
      existingByInviteKey: new Map(),
    });

    expect(outcome.succeededInviteKeys).toEqual(
      new Set([inviteKey(first), inviteKey(third)]),
    );
    expect(outcome.succeededNewInvites).toEqual([first, third]);
    expect(outcome.missedInvites).toEqual([missed]);
    expect(outcome.unlistedInvites).toEqual([]);
    expect(outcome.failedInvites).toEqual([]);
  });

  it("applies missedInviteIndices to the new-invite batch only and judges role changes by their own answer", async () => {
    const reInvite: QueuedInvite = {
      identifier: "existing@example.com",
      identifierType: "email",
      role: "editor",
    };
    const newA: QueuedInvite = {
      identifier: "a@example.com",
      identifierType: "email",
      role: "editor",
    };
    const newB: QueuedInvite = {
      identifier: "b@example.com",
      identifierType: "email",
      role: "editor",
    };
    sent.batchUpdateRoles.mockResolvedValueOnce({
      collaborators: [
        userCollaboratorEntry({
          userId: "u-existing",
          email: "existing@example.com",
          handle: "existing",
          role: "editor",
        }),
      ],
      collaboratorsAvailable: true,
    });
    sent.grantAccess.mockResolvedValueOnce({
      collaborators: [],
      collaboratorsAvailable: true,
      missedInviteIndices: [1],
    });

    const outcome = await runQueuedInvites({
      epicId: "epic-1",
      queuedInvites: [reInvite, newA, newB],
      existingByInviteKey: new Map([[inviteKey(reInvite), "u-existing"]]),
    });

    expect(sent.grantAccess).toHaveBeenCalledWith({
      epicId: "epic-1",
      input: {
        kind: "users",
        invites: [newA, newB],
      },
    });
    expect(outcome.succeededReInvites).toEqual([reInvite]);
    expect(outcome.succeededNewInvites).toEqual([newA]);
    expect(outcome.missedInvites).toEqual([newB]);
    expect(outcome.succeededInviteKeys).toEqual(
      new Set([inviteKey(reInvite), inviteKey(newA)]),
    );
    expect(outcome.unlistedInvites).toEqual([]);
    expect(outcome.failedInvites).toEqual([]);
  });

  it("marks both an email and handle for one account as succeeded when missedInviteIndices is empty", async () => {
    const emailInvite: QueuedInvite = {
      identifier: "sam@example.com",
      identifierType: "email",
      role: "editor",
    };
    const handleInvite: QueuedInvite = {
      identifier: "sam",
      identifierType: "github_handle",
      role: "editor",
    };
    sent.grantAccess.mockResolvedValueOnce({
      collaborators: [
        userCollaboratorEntry({
          userId: "u-sam",
          email: "sam@example.com",
          handle: "sam",
          role: "editor",
        }),
      ],
      collaboratorsAvailable: true,
      missedInviteIndices: [],
    });

    const outcome = await runQueuedInvites({
      epicId: "epic-1",
      queuedInvites: [emailInvite, handleInvite],
      existingByInviteKey: new Map(),
    });

    expect(outcome.succeededNewInvites).toEqual([emailInvite, handleInvite]);
    expect(outcome.succeededInviteKeys).toEqual(
      new Set([inviteKey(emailInvite), inviteKey(handleInvite)]),
    );
    expect(outcome.missedInvites).toEqual([]);
    expect(outcome.unlistedInvites).toEqual([]);
    expect(outcome.failedInvites).toEqual([]);
  });

  it("places unlisted entries in unlistedInvites when missedInviteIndices is absent and the list is available", async () => {
    const listed: QueuedInvite = {
      identifier: "listed@example.com",
      identifierType: "email",
      role: "editor",
    };
    const unlisted: QueuedInvite = {
      identifier: "unlisted@example.com",
      identifierType: "email",
      role: "editor",
    };
    sent.grantAccess.mockResolvedValueOnce({
      collaborators: [
        userCollaboratorEntry({
          userId: "u-listed",
          email: "listed@example.com",
          handle: "listed",
          role: "editor",
        }),
      ],
      collaboratorsAvailable: true,
    });

    const outcome = await runQueuedInvites({
      epicId: "epic-1",
      queuedInvites: [listed, unlisted],
      existingByInviteKey: new Map(),
    });

    expect(outcome.succeededNewInvites).toEqual([listed]);
    expect(outcome.succeededInviteKeys).toEqual(new Set([inviteKey(listed)]));
    expect(outcome.unlistedInvites).toEqual([unlisted]);
    expect(outcome.missedInvites).toEqual([]);
    expect(outcome.failedInvites).toEqual([]);
  });

  it("keeps entries in failedInvites when missedInviteIndices is absent and the list is unavailable", async () => {
    const invite: QueuedInvite = {
      identifier: "unknown@example.com",
      identifierType: "email",
      role: "editor",
    };
    sent.grantAccess.mockResolvedValueOnce({
      collaborators: [],
      collaboratorsAvailable: false,
    });

    const outcome = await runQueuedInvites({
      epicId: "epic-1",
      queuedInvites: [invite],
      existingByInviteKey: new Map(),
    });

    expect(outcome.failedInvites).toEqual([invite]);
    expect(outcome.unlistedInvites).toEqual([]);
    expect(outcome.missedInvites).toEqual([]);
    expect(outcome.succeededNewInvites).toEqual([]);
  });

  it("places entries in failedInvites with empty missedInvites when the grant rejects", async () => {
    const invite: QueuedInvite = {
      identifier: "denied@example.com",
      identifierType: "email",
      role: "editor",
    };
    sent.grantAccess.mockRejectedValueOnce(new Error("Forbidden"));

    const outcome = await runQueuedInvites({
      epicId: "epic-1",
      queuedInvites: [invite],
      existingByInviteKey: new Map(),
    });

    expect(outcome.failedInvites).toEqual([invite]);
    expect(outcome.missedInvites).toEqual([]);
    expect(outcome.unlistedInvites).toEqual([]);
    expect(outcome.succeededNewInvites).toEqual([]);
  });
});
