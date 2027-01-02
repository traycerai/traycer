import { beforeEach, vi } from "vitest";
import type { HttpOptions } from "@capacitor/core";
import {
  describeHeldStepUpContract,
  type SentRequest,
} from "@traycer-clients/shared/test-fixtures/held-step-up-contract";
import {
  describeStepUpSpendContract,
  tokenStoreStepUpShell,
} from "@traycer-clients/shared/test-fixtures/step-up-spend-contract";
import { MobileRunnerHost } from "../src/mobile-runner-host";
import { MOBILE_RUNNER_HOST_OPTIONS } from "./mobile-runner-host-options";

const nativeMocks = vi.hoisted(() => ({
  sent: new Array<SentRequest>(),
  storage: new Map<string, string>(),
}));

// The native request goes round `fetch`, so it is logged here.
vi.mock("@capacitor/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@capacitor/core")>();
  return {
    ...actual,
    CapacitorHttp: {
      ...actual.CapacitorHttp,
      request: async (options: HttpOptions) => {
        nativeMocks.sent.push({
          url: options.url,
          authorization: new Headers(options.headers).get("Authorization"),
        });
        return { status: 200, data: "{}", headers: {}, url: options.url };
      },
    },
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
  AppLauncher: { openUrl: vi.fn() },
}));
vi.mock("capacitor-secure-storage-plugin", () => ({
  SecureStoragePlugin: {
    keys: async () => ({ value: [...nativeMocks.storage.keys()] }),
    get: async ({ key }: { readonly key: string }) => ({
      value: nativeMocks.storage.get(key) ?? "",
    }),
    set: async ({
      key,
      value,
    }: {
      readonly key: string;
      readonly value: string;
    }) => {
      nativeMocks.storage.set(key, value);
    },
    remove: async ({ key }: { readonly key: string }) => {
      nativeMocks.storage.delete(key);
    },
  },
}));

beforeEach(() => {
  nativeMocks.storage.clear();
});

describeHeldStepUpContract<MobileRunnerHost>({
  name: "MobileRunnerHost",
  createHost: () => new MobileRunnerHost(MOBILE_RUNNER_HOST_OPTIONS),
  sent: nativeMocks.sent,
  // The held credential is private to the base class, so these cannot send it.
  ownRows: {
    openExternalLink: { sends: "no-bearer" },
    onAuthCallback: { sends: "no-bearer" },
    onSystemResumed: { sends: "no-bearer" },
    onSystemSuspended: { sends: "no-bearer" },
    onNetworkPathChanged: { sends: "no-bearer" },
    onConnectorReturn: { sends: "no-bearer" },
    onConnectorLink: { sends: "no-bearer" },
    onConnectorAppLink: { sends: "no-bearer" },
    requestMicrophoneAccess: { sends: "no-bearer" },
    openMicrophoneSettings: { sends: "no-bearer" },
    setVoiceSessionLive: { sends: "no-bearer" },
    reportVisibleScreen: { sends: "no-bearer" },
  },
});

describeStepUpSpendContract({
  name: "MobileRunnerHost",
  createShell: async () =>
    tokenStoreStepUpShell(new MobileRunnerHost(MOBILE_RUNNER_HOST_OPTIONS)),
  logged: () => [],
});
