import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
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

import { useEpicUpdateTitle } from "@/hooks/epic/use-epic-title-mutation";

const FALLBACK_TOAST = "Couldn't rename epic.";

interface HeldTitleWrite {
  readonly refuse: () => void;
}

interface Harness {
  readonly signIn: RealSignInBinding;
  readonly queryClient: QueryClient;
  readonly requester: HostClient<HostRpcRegistry>;
  readonly sent: HeldTitleWrite[];
}

let harness: Harness | null = null;

async function mountHarness(): Promise<Harness> {
  const signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const sent: HeldTitleWrite[] = [];
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `title-${String(sent.length)}`,
    handlers: {
      "epic.updateTitle": () =>
        new Promise<never>((_resolve, reject) => {
          sent.push({ refuse: () => reject(new Error("refused")) });
        }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  recordNegotiatedHostManifest(mockRemoteHostEntry.hostId, {
    "epic.updateTitle": { major: 1, minor: 0 },
  });
  return {
    signIn,
    queryClient,
    requester: spine.createRequester(mockRemoteHostEntry),
    sent,
  };
}

function renderTitleWrite(held: Harness) {
  return renderHook(() => useEpicUpdateTitle(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={held.queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
}

function rename(held: Harness) {
  return {
    requester: held.requester,
    epicDelta: { id: "epic-1", title: "Renamed", updatedAt: 1 },
  };
}

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

function mutationStatus(held: Harness): string | undefined {
  return held.queryClient.getMutationCache().getAll()[0]?.state.status;
}

beforeEach(() => {
  toast.dismiss();
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  toast.dismiss();
  harness?.signIn.dispose();
  harness = null;
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.unstubAllGlobals();
});

describe("a host write whose press's sign-in ended", () => {
  it("is not sent, and says nothing, when held offline and released after another account signed in", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderTitleWrite(held);
    onlineManager.setOnline(false);

    act(() => result.current.mutate(rename(held)));
    await waitFor(() =>
      expect(
        held.queryClient.getMutationCache().getAll()[0]?.state.isPaused,
      ).toBe(true),
    );
    await held.signIn.switchTo("user-b");
    onlineManager.setOnline(true);

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    expect(held.sent).toEqual([]);
    expect(storedToastTitles()).toEqual([]);
  });

  it("is not sent, and says its fallback, when held offline and released after the same account re-entered", async () => {
    harness = await mountHarness();
    const held = harness;
    const { result } = renderTitleWrite(held);
    onlineManager.setOnline(false);

    act(() => result.current.mutate(rename(held)));
    await waitFor(() =>
      expect(
        held.queryClient.getMutationCache().getAll()[0]?.state.isPaused,
      ).toBe(true),
    );
    await held.signIn.reenter();
    onlineManager.setOnline(true);

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    expect(held.sent).toEqual([]);
    expect(storedToastTitles()).toContain(FALLBACK_TOAST);
  });

  it("is not sent, and says its fallback, when pressed signed out, held offline and released after an account signed in", async () => {
    harness = await mountHarness();
    const held = harness;
    await held.signIn.auth.signOut();
    await waitFor(() =>
      expect(useAuthStore.getState().contextMetadata).toBeNull(),
    );
    const { result } = renderTitleWrite(held);
    onlineManager.setOnline(false);

    act(() => result.current.mutate(rename(held)));
    await waitFor(() =>
      expect(
        held.queryClient.getMutationCache().getAll()[0]?.state.isPaused,
      ).toBe(true),
    );
    await held.signIn.reenter();
    onlineManager.setOnline(true);

    await waitFor(() => expect(mutationStatus(held)).toBe("error"));
    expect(held.sent).toEqual([]);
    expect(storedToastTitles()).toContain(FALLBACK_TOAST);
  });

  it.each([
    {
      name: "says nothing to another account",
      end: (held: Harness) => held.signIn.switchTo("user-b"),
      toasts: [] as unknown[],
    },
    {
      name: "says its fallback to the same account",
      end: (held: Harness) => held.signIn.reenter(),
      toasts: [FALLBACK_TOAST],
    },
  ])(
    "$name when the host answers an error after the sign-in ended",
    async ({ end, toasts }) => {
      harness = await mountHarness();
      const held = harness;
      const { result } = renderTitleWrite(held);

      act(() => result.current.mutate(rename(held)));
      await waitFor(() => expect(held.sent).toHaveLength(1));
      await end(held);
      held.sent[0]?.refuse();

      await waitFor(() => expect(mutationStatus(held)).toBe("error"));
      expect(storedToastTitles()).toEqual(toasts);
    },
  );
});
