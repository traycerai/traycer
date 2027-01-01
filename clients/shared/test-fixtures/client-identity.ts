import {
  CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  type FirstPartyClientIdentity,
} from "@traycer/protocol/framework/index";

/**
 * Use the shipped epoch because the host checks it for admission. The
 * version is diagnostic and must never affect the verdict.
 */
export const TEST_CLIENT_IDENTITY: FirstPartyClientIdentity = {
  kind: "desktop",
  compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  appVersion: "0.0.0-test",
};
