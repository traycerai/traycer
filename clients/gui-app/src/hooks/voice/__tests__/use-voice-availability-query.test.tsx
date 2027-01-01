import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { voiceQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  AuthEra,
  RequestContextListener,
  RequestContextProvider,
} from "@traycer-clients/shared/auth/request-context-provider";
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { VoiceAvailabilityLifecycleBridge } from "@/providers/voice-availability-lifecycle-bridge";
import { useVoiceAvailabilityQuery } from "../use-voice-availability-query";

const HOST_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

type Availability =
  | {
      readonly kind: "ok";
      readonly available: boolean;
      readonly voiceSelection: null;
    }
  | { readonly kind: "unauthorized" };

const fake = vi.hoisted(() => ({
  getVoiceAvailability: vi.fn<() => Promise<Availability>>(),
  era: { identity: "u1", credentialGeneration: 1 } as AuthEra,
  changes: new Set<RequestContextListener>(),
  bearerRotations: new Set<(bearerChanged: boolean) => void>(),
  sessionVerifications: new Set<(nextEra: AuthEra) => void>(),
  requestContextProvider: null as Pick<
    RequestContextProvider,
    "onChange" | "onBearerRotated" | "onSessionVerified"
  > | null,
  binding: null as {
    readonly hostId: string;
    readonly auth: {
      readonly generation: number;
      readonly getVoiceAvailability: () => Promise<Availability>;
      readonly currentAuthEra: () => AuthEra;
      readonly getRequestContextProvider: () => Pick<
        RequestContextProvider,
        "onChange" | "onBearerRotated" | "onSessionVerified"
      >;
    };
  } | null,
  generation: 0,
}));

fake.requestContextProvider = {
  onChange: (listener) => {
    fake.changes.add(listener);
    return () => fake.changes.delete(listener);
  },
  onBearerRotated: (listener) => {
    fake.bearerRotations.add(listener);
    return () => fake.bearerRotations.delete(listener);
  },
  onSessionVerified: (listener) => {
    fake.sessionVerifications.add(listener);
    return () => fake.sessionVerifications.delete(listener);
  },
};

vi.mock("@/lib/host", () => ({
  useHostBinding: () => fake.binding,
}));

/**
 * A binding whose auth service is a new object each time, with a field that
 * differs too, as the app's does: its value changes under a key built from it.
 */
function bindFreshAuth(hostId: string): void {
  fake.generation += 1;
  fake.binding = {
    hostId,
    auth: {
      generation: fake.generation,
      getVoiceAvailability: fake.getVoiceAvailability,
      currentAuthEra: () => fake.era,
      getRequestContextProvider: () => {
        if (fake.requestContextProvider === null)
          throw new Error("The request context provider is unavailable");
        return fake.requestContextProvider;
      },
    },
  };
}

let queryClient = new QueryClient();
let stopReasking: (() => void) | null = null;

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function rotateBearer(): void {
  fake.era = {
    ...fake.era,
    credentialGeneration: fake.era.credentialGeneration + 1,
  };
  for (const listener of [...fake.bearerRotations]) listener(true);
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retry: false },
    },
  });
  fake.changes.clear();
  fake.bearerRotations.clear();
  fake.sessionVerifications.clear();
  fake.era = { identity: "u1", credentialGeneration: 1 };
  fake.getVoiceAvailability.mockReset();
  fake.getVoiceAvailability.mockResolvedValue({
    kind: "ok",
    available: true,
    voiceSelection: null,
  });
  bindFreshAuth(HOST_ID);
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: "u1", userName: "u1", email: "u1@example.com" },
    contextMetadata: { userId: "u1", username: "u1" },
  });
});

afterEach(() => {
  cleanup();
  stopReasking?.();
  stopReasking = null;
  queryClient.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("useVoiceAvailabilityQuery", () => {
  it("reads once across a re-render that recreates the auth service for the same host and user", async () => {
    const { result, rerender } = renderHook(
      () => useVoiceAvailabilityQuery(true),
      { wrapper },
    );
    await waitFor(() => expect(result.current.data?.available).toBe(true));

    bindFreshAuth(HOST_ID);
    rerender();
    bindFreshAuth(HOST_ID);
    rerender();

    expect(result.current.data?.available).toBe(true);
    expect(fake.getVoiceAvailability).toHaveBeenCalledTimes(1);
  });

  it("reads again when the same person signs out and back in, and not across an unverified spell", async () => {
    render(<VoiceAvailabilityLifecycleBridge />, { wrapper });
    const first = renderHook(() => useVoiceAvailabilityQuery(true), {
      wrapper,
    });
    await waitFor(() =>
      expect(first.result.current.data?.available).toBe(true),
    );
    const signedIn = useAuthStore.getState();
    first.unmount();

    act(() => useAuthStore.setState({ status: "unverified" }));
    act(() => useAuthStore.setState({ status: "signed-in" }));
    const held = renderHook(() => useVoiceAvailabilityQuery(true), {
      wrapper,
    });
    expect(held.result.current.data?.available).toBe(true);
    expect(fake.getVoiceAvailability).toHaveBeenCalledTimes(1);
    held.unmount();

    // A sign-out retires only the account it names; `setSignedOut` names the
    // profile's account.
    act(() => useAuthStore.getState().setSignedOut());
    bindFreshAuth(HOST_ID);
    act(() =>
      useAuthStore.setState({
        status: "signed-in",
        signedOutCause: null,
        namedRetirementAccountId: null,
        profile: signedIn.profile,
        contextMetadata: signedIn.contextMetadata,
      }),
    );
    const again = renderHook(() => useVoiceAvailabilityQuery(true), {
      wrapper,
    });

    await waitFor(() =>
      expect(fake.getVoiceAvailability).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(again.result.current.data?.available).toBe(true),
    );
  });

  it("reads again when a dormant mint invalidates every availability entry", async () => {
    const { result } = renderHook(() => useVoiceAvailabilityQuery(true), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data?.available).toBe(true));
    fake.getVoiceAvailability.mockResolvedValue({
      kind: "ok",
      available: false,
      voiceSelection: null,
    });

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: voiceQueryKeys.availabilityAll(),
      });
    });

    await waitFor(() => expect(result.current.data?.available).toBe(false));
    expect(fake.getVoiceAvailability).toHaveBeenCalledTimes(2);
  });

  it("re-asks a refused availability read after same-user rotation", async () => {
    fake.getVoiceAvailability
      .mockRejectedValueOnce(new Error("refused under the old bearer"))
      .mockResolvedValueOnce({
        kind: "ok",
        available: true,
        voiceSelection: null,
      });
    const auth = fake.binding?.auth;
    if (auth === undefined)
      throw new Error("Voice auth binding is unavailable");
    stopReasking = subscribeSignInReadsReask({ auth, queryClient });
    const { result } = renderHook(() => useVoiceAvailabilityQuery(true), {
      wrapper,
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    act(rotateBearer);

    await waitFor(() => expect(result.current.data?.available).toBe(true));
    expect(fake.getVoiceAvailability).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])(
    "asks again after failed reads, with growing pauses, until the answer is %s",
    async (available) => {
      vi.useFakeTimers();
      // The app retries a failed read once by default.
      queryClient.setDefaultOptions({
        queries: { queryKeyHashFn: hashAppQueryKey, retry: 1 },
      });
      try {
        fake.getVoiceAvailability.mockRejectedValue(new Error("unreachable"));
        const { result } = renderHook(() => useVoiceAvailabilityQuery(true), {
          wrapper,
        });
        const passes = async (ms: number): Promise<number> => {
          await act(() => vi.advanceTimersByTimeAsync(ms));
          return fake.getVoiceAvailability.mock.calls.length;
        };
        expect(await passes(0)).toBe(1);
        expect(await passes(4_900)).toBe(1);
        expect(await passes(200)).toBe(2);
        expect(await passes(9_800)).toBe(2);
        expect(await passes(200)).toBe(3);
        // An hour without the server: a pause is never over five minutes, and
        // most are that long.
        const afterAnHour = await passes(3_600_000);
        expect(afterAnHour).toBeGreaterThanOrEqual(3 + 12);
        expect(afterAnHour).toBeLessThanOrEqual(3 + 17);

        fake.getVoiceAvailability.mockResolvedValue({
          kind: "ok",
          available,
          voiceSelection: null,
        });
        const answered = await passes(300_000);
        expect(result.current.data?.available).toBe(available);
        expect(await passes(3_600_000)).toBe(answered);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("does not ask again by itself after the server refused the sign-in", async () => {
    vi.useFakeTimers();
    try {
      fake.getVoiceAvailability.mockResolvedValue({ kind: "unauthorized" });
      const { result } = renderHook(() => useVoiceAvailabilityQuery(true), {
        wrapper,
      });
      await act(() => vi.advanceTimersByTimeAsync(3_600_000));
      expect(result.current.isError).toBe(true);
      expect(fake.getVoiceAvailability).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
