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
} from "@/hooks/environment/__tests__/real-sign-in-binding";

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

import {
  useDeregisterHostFromAccount,
  useRemoveHostForGood,
} from "@/hooks/auth/use-deregister-host-mutation";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import {
  claimFailureText,
  useTeamComputerClaim,
} from "@/hooks/auth/use-team-computers";
import {
  useTeamComputerInstallTokenLatest,
  useTeamComputerInstallTokenMutation,
} from "@/hooks/host/use-team-computer-install-token-mutation";

const ENVIRONMENT_ID = "env-a";
const HOST_ID = "host-1";
const REMOVE_TOAST = "Couldn't remove this host.";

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

function held(): RealSignInBinding {
  if (signIn === null) throw new Error("the sign-in is not set up");
  return signIn;
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function clientWrapper(queryClient: QueryClient) {
  return (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function firstMutationState(queryClient: QueryClient) {
  return queryClient.getMutationCache().getAll()[0]?.state;
}

async function waitPaused(queryClient: QueryClient): Promise<void> {
  await waitFor(() =>
    expect(firstMutationState(queryClient).isPaused).toBe(true),
  );
}

describe("the team computer install token whose press's sign-in ended while held", () => {
  it("is not minted, and shows no failure to the next account", async () => {
    const mint = vi.spyOn(held().auth, "mintTeamComputerInstallToken");
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => ({
        mutation: useTeamComputerInstallTokenMutation(ENVIRONMENT_ID),
        latest: useTeamComputerInstallTokenLatest(ENVIRONMENT_ID),
      }),
      { wrapper: clientWrapper(queryClient) },
    );
    onlineManager.setOnline(false);
    act(() => result.current.mutation.mutate());
    await waitPaused(queryClient);

    await held().switchTo("user-b");
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(firstMutationState(queryClient).status).toBe("error"),
    );
    expect(mint).not.toHaveBeenCalled();
    expect(result.current.latest.failure).toBeNull();
  });
});

describe("the team computer claim whose press's sign-in ended while held", () => {
  it("hides a refusal answered after its sign-in ended", async () => {
    const reply = Promise.withResolvers<{ kind: "not-found" }>();
    const release = vi
      .spyOn(held().auth, "releaseTeamComputer")
      .mockReturnValue(reply.promise);
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useTeamComputerClaim(ENVIRONMENT_ID, undefined),
      { wrapper: clientWrapper(queryClient) },
    );
    act(() => result.current.mutate(HOST_ID));
    await waitFor(() => expect(release).toHaveBeenCalled());
    await held().switchTo("user-b");
    reply.resolve({ kind: "not-found" });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(claimFailureText(result.current.error)).toBeNull();
  });
  it("is not sent once another account signed in", async () => {
    const release = vi.spyOn(held().auth, "releaseTeamComputer");
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useTeamComputerClaim(ENVIRONMENT_ID, undefined),
      { wrapper: clientWrapper(queryClient) },
    );
    onlineManager.setOnline(false);
    act(() => result.current.mutate(HOST_ID));
    await waitPaused(queryClient);

    await held().switchTo("user-b");
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(firstMutationState(queryClient).status).toBe("error"),
    );
    expect(release).not.toHaveBeenCalled();
    expect(storedToastTitles()).toEqual([]);
  });

  it("is not sent once the same account re-entered, which the user guard alone lets through", async () => {
    const release = vi.spyOn(held().auth, "releaseTeamComputer");
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useTeamComputerClaim(ENVIRONMENT_ID, undefined),
      { wrapper: clientWrapper(queryClient) },
    );
    onlineManager.setOnline(false);
    act(() => result.current.mutate(HOST_ID));
    await waitPaused(queryClient);

    await held().reenter();
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(firstMutationState(queryClient).status).toBe("error"),
    );
    expect(release).not.toHaveBeenCalled();
  });
});

describe("removing a computer from the account whose press's sign-in ended while held", () => {
  it("is not sent, and says nothing, once another account signed in", async () => {
    const deregister = vi.spyOn(held().auth, "deregisterHostFromAccount");
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useDeregisterHostFromAccount(HOST_ID), {
      wrapper: clientWrapper(queryClient),
    });
    onlineManager.setOnline(false);
    act(() => result.current.mutate());
    await waitPaused(queryClient);

    await held().switchTo("user-b");
    onlineManager.setOnline(true);

    await waitFor(() =>
      expect(firstMutationState(queryClient).status).toBe("error"),
    );
    expect(deregister).not.toHaveBeenCalled();
    expect(storedToastTitles()).toEqual([]);
  });

  it("is not sent, and says its fallback, once the same account re-entered", async () => {
    const deregister = vi.spyOn(held().auth, "deregisterHostFromAccount");
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useDeregisterHostFromAccount(HOST_ID), {
      wrapper: clientWrapper(queryClient),
    });
    onlineManager.setOnline(false);
    act(() => result.current.mutate());
    await waitPaused(queryClient);

    await held().reenter();
    onlineManager.setOnline(true);

    await waitFor(() => expect(storedToastTitles()).toContain(REMOVE_TOAST));
    expect(deregister).not.toHaveBeenCalled();
  });
});

describe.each([
  {
    removal: "from the account",
    useRemoval: useDeregisterHostFromAccount,
    holdAnswer: (answer: Promise<{ kind: "network-error" }>) =>
      vi
        .spyOn(held().auth, "deregisterHostFromAccount")
        .mockReturnValue(answer),
  },
  {
    removal: "for good",
    useRemoval: useRemoveHostForGood,
    holdAnswer: (answer: Promise<{ kind: "network-error" }>) =>
      vi.spyOn(held().auth, "removeHostForGood").mockReturnValue(answer),
  },
])(
  "removing a computer $removal whose sign-in ended while the removal was out",
  ({ useRemoval, holdAnswer }) => {
    /** Loses the removal's answer after `signInAgain`, then lists no such host. */
    async function loseTheAnswerAfter(signInAgain: () => Promise<void>) {
      vi.mocked(requestFleetRefresh).mockClear();
      const reply = Promise.withResolvers<{ kind: "network-error" }>();
      const send = holdAnswer(reply.promise);
      const list = vi
        .spyOn(held().auth, "fetchRegisteredHosts")
        .mockResolvedValue({ hosts: [] });
      const queryClient = newQueryClient();
      const { result } = renderHook(() => useRemoval(HOST_ID), {
        wrapper: clientWrapper(queryClient),
      });
      act(() => result.current.mutate());
      await waitFor(() => expect(send).toHaveBeenCalled());

      await signInAgain();
      reply.resolve({ kind: "network-error" });

      await waitFor(() => expect(result.current.isPending).toBe(false));
      expect(list).toHaveBeenCalled();
      expect(result.current.isError).toBe(true);
      expect(requestFleetRefresh).not.toHaveBeenCalled();
    }

    it("is no success once another person signed in, and tells them nothing", async () => {
      await loseTheAnswerAfter(() => held().switchTo("user-b"));

      expect(storedToastTitles()).toEqual([]);
    });

    it("says it can't confirm the removal once the same person signed in again", async () => {
      await loseTheAnswerAfter(() => held().reenter());

      expect(storedToastTitles()).toEqual([
        "Couldn't confirm that this host was removed.",
      ]);
    });
  },
);
