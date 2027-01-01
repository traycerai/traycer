/**
 * The tour waits to hear from the account whether the person has seen it.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  surfaceClient,
  withPool,
} from "@/hooks/account-settings/__tests__/account-settings-surface";
import { AccountSettingsSyncMount } from "@/hooks/account-settings/use-account-settings-sync";
import {
  resetDevice,
  StandInCloud,
} from "@/lib/account-settings/__tests__/stand-in-cloud";
import { setWebApp } from "@/lib/mobile-app";
import { RootSurface } from "@/routes/root-route-components";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";

const surface = vi.hoisted(() => ({ client: null as object | null }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ hostClient: surface.client }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Outlet: () => <div data-testid="outlet" />,
}));
vi.mock("@/components/whats-new/whats-new-tour", () => ({
  WhatsNewTour: () => <div data-testid="onboarding" />,
}));
vi.mock("@/components/auth/auth-landing-page", () => ({
  AuthLandingPage: () => <div data-testid="auth-landing" />,
}));

let cloud: StandInCloud;
let person = 0;

/** What the root route passes: the tour is due until this device has seen it. */
function Root() {
  const due = useOnboardingStore((state) => state.completedAt === null);
  return (
    <>
      <AccountSettingsSyncMount />
      <RootSurface
        showOnboarding={due}
        whatsNew="none"
        isStandalone
        admissionRefusal={null}
      />
    </>
  );
}

async function open() {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <Root />
    </QueryClientProvider>,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetDevice();
  cloud = new StandInCloud();
  // Whose first answer is in outlives a render, so each case is a new person.
  person += 1;
  const userId = `viewer-${String(person)}`;
  surface.client = surfaceClient(cloud, userId);
  withPool(true);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
});

afterEach(() => {
  cleanup();
  setWebApp(false);
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the tour and the account", () => {
  it("does not show with no answer yet, and shows after 3 seconds", async () => {
    cloud.hold();

    const view = await open();
    await act(() => vi.advanceTimersByTimeAsync(2_999));
    expect(view.queryByTestId("onboarding")).toBeNull();
    expect(view.queryByTestId("tour-waits-launch-mark")).not.toBeNull();

    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(view.queryByTestId("onboarding")).not.toBeNull();
  });

  it("is skipped when the account says it is done", async () => {
    cloud.seed({ "tour.completedAt": 123 });

    const view = await open();

    expect(view.queryByTestId("onboarding")).toBeNull();
    expect(view.queryByTestId("outlet")).not.toBeNull();
  });

  it("shows at once when the read fails", async () => {
    cloud.offline = true;

    const view = await open();

    expect(view.queryByTestId("onboarding")).not.toBeNull();
  });

  it.each([
    ["their account has nothing saved", false],
    ["their first read fails", true],
  ])(
    "shows to a second person on the website when %s",
    async (_name, fails) => {
      setWebApp(true);
      cloud.seed({ "tour.completedAt": 123 });
      const view = await open();
      expect(view.queryByTestId("onboarding")).toBeNull();

      act(() => {
        useAuthStore.setState({ status: "signed-out", contextMetadata: null });
      });
      const next = new StandInCloud();
      next.offline = fails;
      surface.client = surfaceClient(next, "second");
      act(() => {
        useAuthStore.setState({
          status: "signed-in",
          contextMetadata: { userId: "second", username: "second" },
        });
      });
      await act(() => vi.advanceTimersByTimeAsync(0));

      expect(view.queryByTestId("onboarding")).not.toBeNull();
    },
  );

  it("shows at once in a build with no pool", async () => {
    withPool(false);

    const view = await open();

    expect(view.queryByTestId("onboarding")).not.toBeNull();
  });
});
