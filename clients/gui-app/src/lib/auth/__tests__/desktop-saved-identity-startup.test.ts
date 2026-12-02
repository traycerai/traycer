import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  AUTH_FETCH_MAX_ATTEMPTS,
  authRetryDelayMs,
} from "@traycer-clients/shared/auth/auth-validation";
import { AuthService } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  signedIn,
  startAccountCacheMain,
  type AccountCacheMain,
} from "./account-cache-main.fixture";

/**
 * A desktop launch paints the identity main saved for its credential before
 * it validates, and never one a sign-out receipt or a Clear has since ended.
 */

const USER = "user-1";
const NEGOTIATED_URL = "http://localhost:5005/api/v3/user/negotiated";
const PICTURE = "https://example.com/picture.png";

/**
 * An opaque bearer takes the provisional apply. One already expired by its
 * own claim does not, so the launch falls back to an unverified projection.
 */
const PATHS = [
  {
    path: "provisional apply",
    status: "signed-in",
    token: (suffix: string) => `user-1-token${suffix}`,
  },
  {
    path: "unverified fallback",
    status: "unverified",
    token: (suffix: string) =>
      [
        btoa(JSON.stringify({ alg: "none" })),
        btoa(JSON.stringify({ sub: USER, exp: 1, n: suffix })),
        "signature",
      ].join("."),
  },
] as const;

let authnAnswers = false;
let main: AccountCacheMain | null = null;
const services: AuthService[] = [];

function userPayload(): unknown {
  return {
    user: {
      id: USER,
      name: "Verified Name",
      providerId: `gh-${USER}`,
      providerHandle: USER,
      providerType: "GITHUB",
      email: `${USER}@example.com`,
      avatarUrl: PICTURE,
      activatedAt: null,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      lastSeenAt: null,
      privacyMode: false,
      isLearningEnabled: true,
    },
    userSubscription: {
      id: `sub-${USER}`,
      userID: USER,
      orgID: null,
      teamID: null,
      customerId: `cus-${USER}`,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      subscriptionExpiry: null,
      trialEndsAt: null,
      subscriptionStatus: "FREE",
      hasPaymentMethod: false,
      isInTrial: false,
      rechargeRateSeconds: 0,
    },
    teamSubscriptions: [],
    payAsYouGoUsage: { allowPayAsYouGo: false },
  };
}

function answer(input: unknown): Promise<Response> {
  const url = typeof input === "string" ? input : String(input);
  if (url !== NEGOTIATED_URL || !authnAnswers)
    return Promise.resolve(new Response(null, { status: 500 }));
  return Promise.resolve(
    new Response(JSON.stringify(userPayload()), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "x-traycer-user-record-version": "2.0",
      },
    }),
  );
}

function makeHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl:
      "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

/** One launch of a window on `host`, until its startup validation settles. */
async function launch(
  running: AccountCacheMain,
  host: MockRunnerHost,
  windowId: string,
): Promise<AuthService> {
  host.accountCaches = running.window(windowId);
  const service = new AuthService({ runnerHost: host });
  services.push(service);
  const started = service.start();
  for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
    await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
  }
  await started;
  await vi.advanceTimersByTimeAsync(10);
  return service;
}

/** A first launch that validated, and so saved its identity with main. */
async function launchOnceVerified(token: string): Promise<{
  readonly running: AccountCacheMain;
  readonly host: MockRunnerHost;
}> {
  vi.useRealTimers();
  const running = await startAccountCacheMain(USER, token);
  main = running;
  vi.useFakeTimers();
  const host = makeHost();
  await host.tokenStore.signIn(
    { token, refreshToken: `${token}-refresh` },
    { id: USER, email: `${USER}@example.com`, name: "File Name" },
  );
  authnAnswers = true;
  const first = await launch(running, host, "first");
  expect(useAuthStore.getState().status).toBe("signed-in");
  await vi.waitFor(() => {
    expect(running.identities.saved.size).toBe(1);
  });
  first.dispose();
  useAuthStore.getState().setSignedOut();
  authnAnswers = false;
  return { running, host };
}

beforeEach(() => {
  vi.useFakeTimers();
  authnAnswers = false;
  vi.stubGlobal("fetch", answer);
  useAuthStore.getState().setSignedOut();
});

afterEach(async () => {
  while (services.length > 0) services.pop()?.dispose();
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await main?.dispose();
  main = null;
});

describe.each(PATHS)(
  "desktop startup through the $path paints only the identity main still keeps",
  ({ status, token }) => {
    it("paints the saved picture for the same credential", async () => {
      const { running, host } = await launchOnceVerified(token(""));

      await launch(running, host, "second");

      expect(useAuthStore.getState().status).toBe(status);
      expect(useAuthStore.getState().profile?.avatarUrl).toBe(PICTURE);
    });

    it("paints nothing saved before the CLI signed the account out and in again", async () => {
      const { running, host } = await launchOnceVerified(token(""));
      vi.useRealTimers();
      await running.retireByReceipt(USER, "receipt-1");
      running.session.set(signedIn(USER, token("2")));
      vi.useFakeTimers();
      await host.tokenStore.signIn(
        { token: token("2"), refreshToken: "refresh-2" },
        { id: USER, email: `${USER}@example.com`, name: "File Name" },
      );

      await launch(running, host, "second");

      expect(useAuthStore.getState().status).toBe("unverified");
      expect(useAuthStore.getState().profile?.userName).toBe("File Name");
      expect(useAuthStore.getState().profile?.avatarUrl).toBeNull();
    });

    it("paints nothing saved before a Clear", async () => {
      const { running, host } = await launchOnceVerified(token(""));
      vi.useRealTimers();
      await running.service.clear({ requestId: "clear" });
      vi.useFakeTimers();

      await launch(running, host, "second");

      expect(useAuthStore.getState().status).toBe("unverified");
      expect(useAuthStore.getState().profile?.avatarUrl).toBeNull();
    });
  },
);
