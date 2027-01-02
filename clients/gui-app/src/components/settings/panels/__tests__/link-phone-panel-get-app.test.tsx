/**
 * The Link mobile app page's "Get the app" group, for a person with no mobile
 * app to scan the code with yet: a row per phone, each opening its own store.
 * The link goes through the real `useOpenLink` down to the runner host. The
 * watch and the decision are faked; link-phone-panel.test.tsx covers them.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsAvailabilityContext } from "@/lib/settings/settings-availability";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import { searchSettings } from "@/lib/settings-search/settings-search";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { queryResultWithCode } from "./link-phone-panel-test-support";

const mocks = vi.hoisted(() => ({
  useLinkLoginWatch: vi.fn(),
}));

vi.mock("@/hooks/auth/use-link-login-watch", () => ({
  useLinkLoginWatch: mocks.useLinkLoginWatch,
}));
vi.mock("@/hooks/auth/use-respond-link-login-mutation", () => ({
  useRespondLinkLoginMutation: () => ({ isPending: false, mutate: vi.fn() }),
}));

import { LinkPhonePanel } from "../link-phone-panel";

const APP_STORE_URL = "https://apps.apple.com/app/traycer/id6800259174";
const GOOGLE_PLAY_URL =
  "https://play.google.com/store/apps/details?id=ai.traycer.app.android";

const openExternalLink = vi.fn((_url: string) => Promise.resolve());
const runnerHost = createFakeRunnerHost({ openExternalLink });

const WEBSITE: SettingsAvailabilityContext = {
  runnerHost,
  featureSettings: null,
  mobileApp: false,
  webApp: true,
  phoneLayout: false,
  soundtrackOffered: false,
  soundtrackRecordingOffered: false,
  soundtrackOn: false,
  tracyOn: false,
};

let queryClient = new QueryClient();

function renderPanel(): void {
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext value={runnerHost}>
        <LinkPhonePanel />
      </RunnerHostContext>
    </QueryClientProvider>,
  );
}

function pagesFor(
  query: string,
  context: SettingsAvailabilityContext,
): ReadonlyArray<string> {
  return searchSettings(query, context).map((result) => result.entry.section);
}

beforeEach(() => {
  queryClient = new QueryClient();
  setWebApp(true);
  useAuthStore.setState({ status: "signed-in" });
  mocks.useLinkLoginWatch.mockReturnValue({
    claim: null,
    deadKind: null,
    code: queryResultWithCode(Date.now()),
    restart: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useAuthStore.getState().setSignedOut();
  setWebApp(false);
  setMobileApp(false);
  vi.clearAllMocks();
});

describe("LinkPhonePanel Get the app", () => {
  it.each([
    { phone: "iPhone", store: "App Store", url: APP_STORE_URL },
    { phone: "Android", store: "Google Play", url: GOOGLE_PLAY_URL },
  ])(
    "names $phone and $store, and opens that store's address",
    async ({ phone, store, url }) => {
      renderPanel();
      const button = within(screen.getByTestId("link-phone-get-app")).getByRole(
        "button",
        { name: `Get the app for ${phone}` },
      );
      const row = button.closest("[data-settings-row]");
      expect(row?.textContent).toContain(phone);
      expect(row?.textContent).toContain(store);

      button.click();

      await waitFor(() => expect(openExternalLink).toHaveBeenCalled());
      expect(openExternalLink.mock.calls).toEqual([[url]]);
    },
  );

  it("is there beside a code on screen", () => {
    renderPanel();
    expect(screen.getByText("ABCDE-FGHJK")).toBeTruthy();
    expect(screen.getByTestId("link-phone-get-app")).toBeTruthy();
  });

  it("is there when signed out", () => {
    useAuthStore.getState().setSignedOut();
    renderPanel();
    expect(screen.queryByTestId("link-phone-countdown")).toBeNull();
    expect(screen.getByTestId("link-phone-get-app")).toBeTruthy();
  });

  it.each(["app store", "play store"])(
    "settings search finds the page for %s, except in the installed phone app",
    (query) => {
      expect(pagesFor(query, WEBSITE)).toContain("link-phone");

      setMobileApp(true);
      expect(
        pagesFor(query, { ...WEBSITE, mobileApp: true, webApp: false }),
      ).not.toContain("link-phone");
    },
  );
});
