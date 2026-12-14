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
import { accountFor } from "./account";
import type { Account, Client } from "./client";
import {
  approvedLinkToken,
  pause,
  SignInError,
  stagingConfig,
  stagingPage,
} from "./link-login";

const { authnBaseUrl, relayBaseUrl } = stagingConfig;
const key = "staging.access";

async function identity(token: string, signal: AbortSignal | null) {
  const result = await validateAuthTokenIdentityAccessOnceAbortable({
    authnBaseUrl,
    token,
    signal,
  });
  if (result.kind === "network-error")
    throw new SignInError(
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

// A canceled native write must finish its cleanup before the next attempt
// stores a token, otherwise it can delete the newer sign-in.
let pendingWrite = Promise.resolve();
async function finishSignIn(
  token: string,
  signal: AbortSignal,
): Promise<Account> {
  if (signal.aborted) throw new SignInError("Sign-in canceled.");
  const account = await identity(token, signal);
  if (!account) throw new SignInError("Couldn’t confirm sign-in.");
  const write = pendingWrite.then(async () => {
    if (signal.aborted) throw new SignInError("Sign-in canceled.");
    await SecureStore.setItemAsync(key, token, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    if (signal.aborted) {
      await SecureStore.deleteItemAsync(key);
      throw new SignInError("Sign-in canceled.");
    }
  });
  pendingWrite = write.catch(() => undefined);
  await write;
  return account;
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
  async signInWithLinkCode(code, signal, showMatchCode) {
    const token = await approvedLinkToken(code, signal, showMatchCode);
    return finishSignIn(token, signal);
  },
  async signIn(showCode, signal) {
    if (signal.aborted) throw new SignInError("Sign-in canceled.");
    const options = { signal, timeoutMs: DEFAULT_DEVICE_REQUEST_TIMEOUT_MS };
    const startedAtMs = Date.now();
    const start = await startDeviceAuthorization(
      authnBaseUrl,
      { clientId: "mobile", hostLabel: "Traycer Lab" },
      options,
    );
    if (start.kind !== "started" || signal.aborted)
      throw new SignInError("Couldn’t start sign-in. Try again.");
    if (
      !stagingPage(start.verificationUriComplete) ||
      !stagingPage(start.verificationUri)
    )
      throw new SignInError("Invalid approval link.");
    let schedule = createPollSchedule({ ...start, startedAtMs });
    showCode(start.userCode, start.verificationUriComplete, {
      expiresAtMs: schedule.expiresAtMs,
      verificationUri: start.verificationUri,
    });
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
        case "authorized":
          return finishSignIn(poll.token, signal);
        case "slow-down":
          schedule = applySlowDown(schedule, poll.retryAfterSeconds);
          break;
        case "authorization-pending":
          schedule = resetPollInterval(schedule);
          break;
        case "network-error":
          break;
        case "access-denied":
          throw new SignInError("Sign-in was declined.");
        default:
          throw new SignInError("Request a new code to sign in.");
      }
    }
    throw new SignInError(
      signal.aborted ? "Sign-in canceled." : "The sign-in code expired.",
    );
  },
};
