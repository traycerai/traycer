import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  WhatsNewClaim,
  WhatsNewClaimFetchResult,
} from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import { useWhatsNewClaim } from "@/hooks/whats-new/use-whats-new-claim";
import {
  useWhatsNewEndsWithApp,
  useWhatsNewLaunch,
  type WhatsNewLaunch,
} from "@/hooks/whats-new/use-whats-new-launch";
import {
  useWhatsNewByHand,
  useWhatsNewTold,
} from "@/hooks/whats-new/use-whats-new-by-hand";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import {
  startWhatsNewAgain,
  useWhatsNewProgressStore,
  whatsNewProgressFor,
} from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useFeatureAnnouncementsStore } from "@/stores/settings/feature-announcements-store";

const claimWhatsNew = vi.hoisted(() =>
  vi.fn<
    (release: string, userId: string) => Promise<WhatsNewClaimFetchResult>
  >(),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({ claimWhatsNew }),
}));

const FINISHED_AT = 1_700_000_000_000;

const answer = (claim: Partial<WhatsNewClaim>): WhatsNewClaimFetchResult => ({
  kind: "ok",
  response: { show: true, earlierUse: "computer", ...claim },
});

const seen = (): boolean =>
  Object.hasOwn(
    useFeatureAnnouncementsStore.getState().consumed,
    "whats-new-2.0",
  );

function withQueries() {
  const client = createAppQueryClient();
  return (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  );
}

/** The record version 1.5 leaves when its setup ends, whatever the day. */
async function rehydrateVersion1Setup(): Promise<void> {
  window.localStorage.setItem(
    persistKey(STORE_KEYS.onboarding),
    JSON.stringify({
      state: {
        completedAt: Date.now(),
        setupReminderDismissed: false,
        setupProgress: { agents: -1, appearance: -1, cookies: -1 },
      },
      version: 2,
    }),
  );
  await useOnboardingStore.persist.rehydrate();
}

/** What the window shows at each render, as the root decides it. */
function launchWindow(): readonly WhatsNewLaunch[] {
  const shown: WhatsNewLaunch[] = [];
  renderHook(
    () => {
      const launch = useWhatsNewLaunch({ admitted: true, busy: false });
      shown.push(launch);
      useWhatsNewEndsWithApp(launch === "none");
      useWhatsNewClaim();
    },
    { wrapper: withQueries() },
  );
  return shown;
}

beforeEach(() => {
  window.localStorage.clear();
  claimWhatsNew.mockReset();
  useWhatsNewStore.setState(useWhatsNewStore.getInitialState());
  useWhatsNewProgressStore.setState(useWhatsNewProgressStore.getInitialState());
  useFeatureAnnouncementsStore.setState({ consumed: {}, claimants: {} });
  useOnboardingStore.setState({
    completedAt: FINISHED_AT,
    completedInVersion2: true,
  });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "User One", email: "user@example.com" },
      { userId: "user-1", username: "User One" },
      [],
    );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useAuthStore.getState().setSignedOut();
  useOnboardingStore.getState().reset();
});

describe("useWhatsNewClaim", () => {
  it("goes from the blank wait to the tour, with no frame of the app between", async () => {
    claimWhatsNew.mockResolvedValue(answer({}));
    const shown = launchWindow();
    await waitFor(() => expect(shown.at(-1)).toBe("tour"));

    expect(new Set(shown)).toEqual(new Set(["wait", "tour"]));
    expect(claimWhatsNew.mock.calls).toEqual([["2.0", "user-1"]]);
    expect(seen()).toBe(true);
    // The way back is there even if the app quits before the tour is left.
    expect(useWhatsNewProgressStore.getState().progress.onStartPage).toBe(true);
  });

  it("opens the app and never asks again when another device has shown it", async () => {
    claimWhatsNew.mockResolvedValue(answer({ show: false }));
    const shown = launchWindow();
    await waitFor(() => expect(shown.at(-1)).toBe("none"));

    expect(shown).not.toContain("tour");
    expect(seen()).toBe(true);
    expect(useWhatsNewStore.getState().phase).toBe("closed");
    expect(useWhatsNewProgressStore.getState().progress).toMatchObject({
      opening: "from-v1",
      onStartPage: false,
    });
  });

  it.each([
    ["a failed request", { kind: "network-error" }],
    ["a refused sign-in", { kind: "unauthorized" }],
  ] satisfies ReadonlyArray<[string, WhatsNewClaimFetchResult]>)(
    "opens the app and leaves the question for the next launch after %s",
    async (_name, result) => {
      claimWhatsNew.mockResolvedValue(result);
      const shown = launchWindow();
      await waitFor(() => expect(shown.at(-1)).toBe("none"));
      expect(shown).not.toContain("tour");
      expect(seen()).toBe(false);
    },
  );

  it("gives the window to the app when no answer comes, and ignores a late one", async () => {
    vi.useFakeTimers();
    let respond: (result: WhatsNewClaimFetchResult) => void = () => undefined;
    claimWhatsNew.mockReturnValue(
      new Promise((resolve) => {
        respond = resolve;
      }),
    );
    const shown = launchWindow();
    await act(() => vi.advanceTimersByTimeAsync(2_900));
    expect(shown.at(-1)).toBe("wait");
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(shown.at(-1)).toBe("none");

    respond(answer({}));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(shown).not.toContain("tour");
    expect(seen()).toBe(false);
  });

  it.each([
    { earlierUse: "computer", setUpBy: 2, opening: "from-v1" },
    { earlierUse: "none", setUpBy: 1, opening: "from-v1" },
    { earlierUse: "none", setUpBy: 2, opening: "new" },
    // An account's age says nothing about the version it was used with.
    { earlierUse: "account", setUpBy: 2, opening: "new" },
  ] as const)(
    "opens on $opening for earlier use $earlierUse and a device set up by version $setUpBy",
    async ({ earlierUse, setUpBy, opening }) => {
      if (setUpBy === 2) useOnboardingStore.getState().complete();
      else await rehydrateVersion1Setup();
      claimWhatsNew.mockResolvedValue(answer({ earlierUse }));
      const shown = launchWindow();
      await waitFor(() => expect(shown.at(-1)).toBe("tour"));
      expect(useWhatsNewProgressStore.getState().progress.opening).toBe(
        opening,
      );
    },
  );

  it("puts the setup in the tour, which counts as seen only once that is done", async () => {
    useOnboardingStore.getState().reset();
    claimWhatsNew.mockResolvedValue(answer({ earlierUse: "none" }));
    const shown = launchWindow();
    await waitFor(() => expect(shown.at(-1)).toBe("tour"));
    expect(new Set(shown)).toEqual(new Set(["wait", "tour"]));
    expect(seen()).toBe(false);
  });

  it("asks nothing and shows the app at once when this install has seen it", () => {
    useFeatureAnnouncementsStore.setState({
      consumed: { "whats-new-2.0": FINISHED_AT },
    });
    expect(new Set(launchWindow())).toEqual(new Set(["none"]));
    expect(claimWhatsNew).not.toHaveBeenCalled();
  });
});

describe("another account in the same window", () => {
  const signIn = (userId: string): void =>
    act(() =>
      useAuthStore
        .getState()
        .setSignedIn(
          { userId, userName: userId, email: `${userId}@example.com` },
          { userId, username: userId },
          [],
        ),
    );

  it("never sees a frame of the tour that was open", async () => {
    claimWhatsNew.mockResolvedValue(answer({}));
    const shown = launchWindow();
    await waitFor(() => expect(shown.at(-1)).toBe("tour"));
    const before = shown.length;

    signIn("user-2");
    await waitFor(() => expect(shown.at(-1)).toBe("none"));
    expect(shown.slice(before)).not.toContain("tour");
    // The install had its one time.
    expect(claimWhatsNew.mock.calls).toEqual([["2.0", "user-1"]]);
    expect(
      whatsNewProgressFor(
        useWhatsNewProgressStore.getState().progress,
        "user-2",
      ).onStartPage,
    ).toBe(false);
  });

  it("closes a tour the first one opened by hand", () => {
    useWhatsNewStore.setState({ phase: "closed" });
    renderHook(() => useWhatsNewEndsWithApp(true));
    act(() => useWhatsNewStore.getState().openAgain("user-1"));
    signIn("user-2");
    expect(useWhatsNewStore.getState().phase).toBe("closed");
  });
});

describe("a tour opened by hand", () => {
  const progress = () => useWhatsNewProgressStore.getState().progress;

  /** The app's side of it, which stays when the tour is closed. */
  const startApp = (): { readonly current: boolean } => {
    useWhatsNewStore.setState({ phase: "closed" });
    return renderHook(() => useWhatsNewTold(), { wrapper: withQueries() })
      .result;
  };
  const openTour = (awaited: { readonly current: boolean }) => {
    act(() => useWhatsNewStore.getState().openAgain("user-1"));
    const tour = renderHook(
      (props: { readonly awaited: boolean }) =>
        useWhatsNewByHand(props.awaited),
      { initialProps: { awaited: awaited.current } },
    );
    return {
      drawn: () => {
        tour.rerender({ awaited: awaited.current });
        return tour.result.current;
      },
      close: () => {
        tour.unmount();
        act(() => useWhatsNewStore.getState().close());
      },
    };
  };

  it("counts as the one time, here and for the person's other devices", async () => {
    claimWhatsNew.mockResolvedValue(answer({}));
    const tour = openTour(startApp());
    expect(tour.drawn()).toBe(false);
    await waitFor(() => expect(tour.drawn()).toBe(true));
    expect(progress().opening).toBe("from-v1");
    expect(claimWhatsNew.mock.calls).toEqual([["2.0", "user-1"]]);
    expect(seen()).toBe(true);
  });

  it("opens without an answer in time, and takes a late one", async () => {
    vi.useFakeTimers();
    let respond: (result: WhatsNewClaimFetchResult) => void = () => undefined;
    claimWhatsNew.mockReturnValue(
      new Promise((resolve) => {
        respond = resolve;
      }),
    );
    const tour = openTour(startApp());
    await act(() => vi.advanceTimersByTimeAsync(3_100));
    expect(tour.drawn()).toBe(true);
    respond(answer({}));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(progress().opening).toBe("from-v1");
  });

  it("is told again after a failed request, also once the tour is closed", async () => {
    vi.useFakeTimers();
    claimWhatsNew.mockResolvedValueOnce({ kind: "network-error" });
    const tour = openTour(startApp());
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(tour.drawn()).toBe(true);
    tour.close();

    claimWhatsNew.mockResolvedValue(answer({}));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(progress().opening).toBe("from-v1");
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(claimWhatsNew).toHaveBeenCalledTimes(2);
  });

  it("is told at the next launch when the app quit before", async () => {
    startWhatsNewAgain("user-1");
    claimWhatsNew.mockResolvedValue(answer({}));
    startApp();
    await waitFor(() => expect(progress().opening).toBe("from-v1"));
    expect(claimWhatsNew.mock.calls).toEqual([["2.0", "user-1"]]);
  });

  it("asks nothing when nobody opened it", () => {
    startApp();
    expect(claimWhatsNew).not.toHaveBeenCalled();
  });
});

describe("useWhatsNewLaunch", () => {
  const launch = (admitted: boolean, busy: boolean): WhatsNewLaunch =>
    renderHook(() => useWhatsNewLaunch({ admitted, busy })).result.current;

  it("waits for Settings and for a sign-in, which the setup needs", () => {
    expect(launch(true, true)).toBe("none");
    expect(launch(false, false)).toBe("none");
    expect(launch(true, false)).toBe("wait");
    useOnboardingStore.setState({ completedAt: null });
    expect(launch(true, false)).toBe("wait");
    useAuthStore.getState().setSignedOut();
    expect(launch(true, false)).toBe("none");
  });

  it("does not come over an app that is already on screen", () => {
    renderHook(() => useWhatsNewEndsWithApp(true));
    expect(launch(true, false)).toBe("none");
  });
});
