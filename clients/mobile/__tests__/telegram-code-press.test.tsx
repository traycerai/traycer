import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTelegramServer,
  opsOf,
  signIn,
  signOut,
  telegramCodeUrl,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  cleanup,
  fireEvent,
  renderTelegramOn,
  screen,
  waitFor,
} from "@/components/task-bots/bot-channels/__tests__/telegram-test-mount";
import { setMobileApp } from "@/lib/mobile-app";
import {
  MobileRunnerHost,
  type MobileRunnerHostOptions,
} from "../src/mobile-runner-host";

const nativeMocks = vi.hoisted(() => ({
  openUrl: vi.fn(),
  canOpenUrl: vi.fn(),
}));

vi.mock("@capacitor/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@capacitor/core")>();
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      getPlatform: () => "ios",
      isNativePlatform: () => true,
    },
  };
});

vi.mock("@capacitor/app", () => ({
  App: {
    addListener: () => Promise.resolve({ remove: () => Promise.resolve() }),
  },
}));

vi.mock("@capacitor/network", () => ({
  Network: {
    getStatus: () =>
      Promise.resolve({ connected: true, connectionType: "wifi" }),
    addListener: () => Promise.resolve({ remove: () => Promise.resolve() }),
  },
}));

vi.mock("@capacitor/app-launcher", () => ({
  AppLauncher: {
    openUrl: nativeMocks.openUrl,
    canOpenUrl: nativeMocks.canOpenUrl,
  },
}));

const runnerOptions: MobileRunnerHostOptions = {
  signInUrl: "http://localhost:32352/sign-in",
  webAppBaseUrl: null,
  authnBaseUrl: "http://localhost:32350",
  hostLabel: "test-slot",
  relayBaseUrl: "ws://localhost:8787/attach",
  poolBaseUrl: "",
  serverBaseUrl: "http://localhost:5010",
  iapKey: null,
  iapAudience: "",
  fleetHostIds: null,
  pushRegistration: null,
  openPushSettings: null,
  returnScheme: null,
  authSheet: null,
  linkCodeScanner: null,
  deviceDescriber: null,
  linkLoginDeepLinks: null,
  connectorReturns: null,
  webhookLinks: null,
  connectorAppLinks: null,
  connectorLinks: null,
  fileSave: null,
  canCopyImages: true,
  systemBack: null,
  statusBarTap: null,
  haptics: null,
  deviceDictation: null,
  appBadge: null,
  appStorefront: null,
  hostPageView: null,
  deliveredNotifications: null,
  voiceAudio: null,
};

beforeEach(() => {
  nativeMocks.openUrl.mockReset();
  nativeMocks.openUrl.mockResolvedValue(undefined);
  nativeMocks.canOpenUrl.mockReset();
  // A phone's width, which the row asks about; jsdom has no media queries.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  // The menu reads the safe-area insets, which are watched; jsdom has no layout.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  setMobileApp(true);
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  signOut();
  setMobileApp(false);
  vi.unstubAllGlobals();
});

/** Presses Telegram's tile once the phone has said whether Telegram is on it. */
async function pressTile(hasTelegram: boolean) {
  nativeMocks.canOpenUrl.mockResolvedValue({ value: hasTelegram });
  const server = createTelegramServer({});
  const { queryClient } = renderTelegramOn(
    server,
    new MobileRunnerHost(runnerOptions),
  );
  await screen.findByRole("button", { name: "Telegram" });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  fireEvent.click(screen.getByRole("button", { name: "Telegram" }));
  return server;
}

describe("Telegram's tile on a phone", () => {
  it("opens the code's link where the phone has Telegram", async () => {
    await pressTile(true);

    await waitFor(() =>
      expect(nativeMocks.openUrl).toHaveBeenCalledWith({
        url: telegramCodeUrl(1),
      }),
    );
    expect(screen.queryByText("Telegram isn’t on this phone")).toBeNull();
  });

  it("says Telegram isn't on this phone, and opens nothing", async () => {
    const server = await pressTile(false);

    expect(screen.getByRole("status").textContent).toBe(
      "Telegram isn’t on this phone",
    );
    expect(opsOf(server, "telegram.claim")).toEqual([]);
    expect(nativeMocks.openUrl).not.toHaveBeenCalled();
  });
});
