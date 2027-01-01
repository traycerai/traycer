import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountSettingsSyncMount,
  useTourWaitsForAccount,
} from "@/hooks/account-settings/use-account-settings-sync";
import {
  resetDevice,
  StandInCloud,
} from "@/lib/account-settings/__tests__/stand-in-cloud";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAccountSettingsSyncStore } from "@/stores/settings/account-settings-sync-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { setWebApp } from "@/lib/mobile-app";
import { surfaceClient, withPool } from "./account-settings-surface";

const surface = vi.hoisted(() => ({ client: null as object | null }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ hostClient: surface.client }),
}));

let cloud: StandInCloud;

function signIn(): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer", username: "viewer" },
  });
}

let queries: QueryClient;

async function mount(): Promise<void> {
  queries = new QueryClient();
  render(
    <QueryClientProvider client={queries}>
      <AccountSettingsSyncMount />
    </QueryClientProvider>,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
}

async function switchToDarkAndWait(): Promise<void> {
  act(() => {
    useSettingsStore.getState().setTheme("dark");
  });
  await act(() => vi.advanceTimersByTimeAsync(2_000));
}

beforeEach(() => {
  vi.useFakeTimers();
  resetDevice();
  cloud = new StandInCloud();
  surface.client = surfaceClient(cloud, "viewer");
  withPool(true);
  signIn();
});

afterEach(() => {
  cleanup();
  setWebApp(false);
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("AccountSettingsSyncMount", () => {
  it("reads and sends for the signed-in person, and reads again at the front", async () => {
    await mount();
    await switchToDarkAndWait();
    expect(cloud.settings["theme.mode"]).toBe("dark");

    cloud.seed({ "theme.mode": "light" });
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(useSettingsStore.getState().theme).toBe("light");
  });

  it.each([
    ["the build has no pool", false, "viewer"],
    ["the client still carries another person", true, "somebody-else"],
  ])("asks and sends nothing when %s", async (_title, pool, carried) => {
    withPool(pool);
    surface.client = surfaceClient(cloud, carried);

    await mount();
    await switchToDarkAndWait();

    expect(cloud.reads).toEqual([]);
    expect(cloud.merges).toEqual([]);
  });

  it("puts the settings in the person's name while the cloud cannot answer for them", async () => {
    surface.client = surfaceClient(cloud, "somebody-else");

    await mount();

    expect(useAccountSettingsSyncStore.getState().accountId).toBe("viewer");
  });

  it("stops at sign-out, and starts over when the same person signs in again", async () => {
    await mount();
    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
    await switchToDarkAndWait();
    expect(cloud.merges).toEqual([]);

    act(signIn);
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(cloud.reads).toHaveLength(2);
    expect(cloud.settings["theme.mode"]).toBe("dark");
  });
});

describe("the tour at a sign-in", () => {
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  async function signInAgain(): Promise<void> {
    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
    // As the app does for reads made under the identity that ended.
    await act(() => queries.cancelQueries());
    act(signIn);
    await wait(0);
  }

  async function tour() {
    await mount();
    return renderHook(() => useTourWaitsForAccount(true)).result;
  }

  it("waits for that sign-in's own answer, also from the same person", async () => {
    const waits = await tour();
    for (const _signIn of ["first", "second"]) {
      const release = cloud.hold();
      await signInAgain();
      expect(waits.current).toBe(true);

      release();
      await wait(0);
      expect(waits.current).toBe(false);
    }
  });

  it.each<[string, boolean, (next: StandInCloud) => void, number | null]>([
    [
      "cannot be read on desktop",
      false,
      (next) => {
        next.offline = true;
      },
      111,
    ],
    ["has nothing saved", true, () => undefined, null],
    [
      "cannot be read on the website",
      true,
      (next) => {
        next.offline = true;
      },
      null,
    ],
    [
      "says the tour is done",
      true,
      (next) => {
        next.seed({ "tour.completedAt": 222 });
      },
      222,
    ],
  ])(
    "asks a second person's own account, which %s",
    async (_name, web, arrange, finishedAt) => {
      setWebApp(web);
      cloud.seed({ "tour.completedAt": 111 });
      const waits = await tour();
      await signInAgain();
      expect(useOnboardingStore.getState().completedAt).toBe(111);
      act(() => {
        useAuthStore.setState({ status: "signed-out", contextMetadata: null });
      });
      await act(() => queries.cancelQueries());
      const next = new StandInCloud();
      arrange(next);
      const release = next.hold();
      surface.client = surfaceClient(next, "next");

      act(() => {
        useAuthStore.setState({
          status: "signed-in",
          contextMetadata: { userId: "next", username: "next" },
        });
      });
      await wait(0);
      expect(useOnboardingStore.getState().completedAt).toBe(web ? null : 111);
      // A cloud that cannot be read has answered by now.
      expect(waits.current).toBe(!next.offline);

      release();
      await wait(0);
      expect(waits.current).toBe(false);
      expect(useOnboardingStore.getState().completedAt).toBe(finishedAt);
    },
  );

  it("waits again after it gave up once", async () => {
    const waits = await tour();
    cloud.hold();
    await signInAgain();
    await wait(3_000);
    expect(waits.current).toBe(false);

    await signInAgain();

    expect(waits.current).toBe(true);
  });

  it("is not released by a late answer of the sign-in that ended", async () => {
    const waits = await tour();
    const releaseEnded = cloud.hold();
    await signInAgain();
    const release = cloud.hold();
    await signInAgain();

    releaseEnded();
    await wait(0);
    expect(waits.current).toBe(true);

    release();
    await wait(0);
    expect(waits.current).toBe(false);
  });
});
