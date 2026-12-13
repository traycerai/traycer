import * as SecureStore from "expo-secure-store";
import {
  applySlowDown,
  createPollSchedule,
  DEFAULT_DEVICE_REQUEST_TIMEOUT_MS,
  isDeviceExpired,
  pollDeviceToken,
  resetPollInterval,
  startDeviceAuthorization,
} from "@traycer-clients/shared/auth/device-auth";
import { validateAuthTokenIdentityAccessOnceAbortable } from "@traycer-clients/shared/auth/auth-validation";
import { shippedConfig } from "../../mobile/scripts/shipped-config";
import { accountFor } from "./account";
import type { Client } from "./client";

const config = shippedConfig(
  "staging",
  { sentryDsn: "", sentryRelease: "", buildCommit: "" },
  "",
);
const { authnBaseUrl, relayBaseUrl } = config;
const key = "staging.access";

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
    if (signal.aborted) done();
  });
}

async function identity(token: string, signal: AbortSignal | null) {
  const result = await validateAuthTokenIdentityAccessOnceAbortable({
    authnBaseUrl,
    token,
    signal,
  });
  if (result.kind === "network-error")
    throw new Error(
      "Couldn’t reach staging. Check your connection and try again.",
    );
  if (result.kind !== "valid") return null;
  return accountFor({
    authnBaseUrl,
    relayBaseUrl,
    userId: result.user.user.id,
    token,
    forget: () => SecureStore.deleteItemAsync(key),
  });
}

// The lab keeps only the short-lived access token. Expiry requires signing in again.
export const staging: Client = {
  async restore() {
    const token = await SecureStore.getItemAsync(key);
    if (token === null) return null;
    const account = await identity(token, null);
    if (account === null) await SecureStore.deleteItemAsync(key);
    return account;
  },
  async signIn(showCode, signal) {
    const options = { signal, timeoutMs: DEFAULT_DEVICE_REQUEST_TIMEOUT_MS };
    const startedAtMs = Date.now();
    const start = await startDeviceAuthorization(
      authnBaseUrl,
      { clientId: "mobile", hostLabel: "Traycer Lab" },
      options,
    );
    if (start.kind !== "started" || signal.aborted)
      throw new Error("Couldn’t start sign-in. Try again.");
    if (new URL(start.verificationUriComplete).protocol !== "https:")
      throw new Error("Invalid approval link.");
    showCode(start.userCode, start.verificationUriComplete);
    let schedule = createPollSchedule({ ...start, startedAtMs });
    while (!signal.aborted) {
      await pause(schedule.intervalMs, signal);
      if (signal.aborted || isDeviceExpired(schedule, Date.now())) break;
      const poll = await pollDeviceToken(
        authnBaseUrl,
        start.deviceCode,
        "mobile",
        options,
      );
      if (signal.aborted) break;
      switch (poll.kind) {
        case "authorized": {
          const account = await identity(poll.token, signal);
          if (signal.aborted || !account)
            throw new Error("Couldn’t confirm sign-in.");
          await SecureStore.setItemAsync(key, poll.token, {
            keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
          });
          if (signal.aborted) {
            await account.signOut();
            throw new Error("Sign-in canceled.");
          }
          return account;
        }
        case "slow-down":
          schedule = applySlowDown(schedule, poll.retryAfterSeconds);
          break;
        case "authorization-pending":
          schedule = resetPollInterval(schedule);
          break;
        case "network-error":
          break;
        case "access-denied":
          throw new Error("Sign-in was declined.");
        default:
          throw new Error("Request a new code to sign in.");
      }
    }
    throw new Error(
      signal.aborted ? "Sign-in canceled." : "The sign-in code expired.",
    );
  },
};
