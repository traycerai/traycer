import type { MobileRunnerHostOptions } from "../src/mobile-runner-host";

/** A phone host against local addresses, with no native capability wired. */
export const MOBILE_RUNNER_HOST_OPTIONS: MobileRunnerHostOptions = {
  signInUrl: "http://localhost:32352/sign-in",
  authnBaseUrl: "http://localhost:32350",
  hostLabel: "test-slot",
  relayBaseUrl: "ws://localhost:8787/attach",
  poolBaseUrl: "",
  webAppBaseUrl: null,
  serverBaseUrl: "http://localhost:5010",
  iapKey: null,
  iapAudience: "",
  fleetHostIds: null,
  // Push has its own suite (`push-registration.test.ts`).
  pushRegistration: null,
  openPushSettings: null,
  returnScheme: null,
  authSheet: null,
  linkCodeScanner: null,
  deviceDescriber: null,
  linkLoginDeepLinks: null,
  webhookLinks: null,
  connectorReturns: null,
  connectorAppLinks: null,
  connectorLinks: null,
  // The native save leg has its own suite (`file-save.test.ts`).
  fileSave: null,
  // A browser tab honours an image clipboard write.
  canCopyImages: true,
  // The Android back adapter has its own suite (`system-back.test.ts`).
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
