import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  AUTH_FETCH_MAX_ATTEMPTS,
  authRetryDelayMs,
} from "@traycer-clients/shared/auth/auth-validation";
import { AuthService } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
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
/** Every validation request authn has seen. */
let authnRequests = 0;
/** While set, authn answers nothing until it resolves. */
let authnGate: Promise<void> | null = null;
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

async function answer(input: unknown): Promise<Response> {
  const url = typeof input === "string" ? input : String(input);
  if (url === NEGOTIATED_URL) authnRequests += 1;
  if (url === NEGOTIATED_URL && authnGate !== null) await authnGate;
  if (url !== NEGOTIATED_URL || !authnAnswers)
    return new Response(null, { status: 500 });
  return new Response(JSON.stringify(userPayload()), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "x-traycer-user-record-version": "2.0",
    },
  });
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

/** Saves `token` for USER in the credentials file both main and the renderer read. */
async function saveCredential(
  host: MockRunnerHost,
  token: string,
): Promise<void> {
  await host.tokenStore.signIn(
    { token, refreshToken: `${token}-refresh` },
    { id: USER, email: `${USER}@example.com`, name: "File Name" },
  );
}

/** Main cold, reading `host`'s credentials file: no window has published yet. */
async function coldMain(host: MockRunnerHost): Promise<AccountCacheMain> {
  vi.useRealTimers();
  const running = await startAccountCacheMain({
    published: null,
    credentials: async () => {
      const stored = await host.tokenStore.get();
      return stored === null
        ? null
        : { accountId: stored.user.id, token: stored.token };
    },
  });
  vi.useFakeTimers();
  main = running;
  return running;
}

/** Quit and relaunch main over the same folder; nothing published again. */
async function restartMain(
  running: AccountCacheMain,
): Promise<AccountCacheMain> {
  vi.useRealTimers();
  const next = await running.restart();
  vi.useFakeTimers();
  main = next;
  return next;
}

/** One launch of a window on `host`, until its startup validation settles. */
async function launch(
  running: AccountCacheMain,
  host: MockRunnerHost,
  windowId: string,
): Promise<AuthService> {
  host.accountCaches = running.window(windowId, "document-1");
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

/** A first launch that validated with `token`, and so saved its identity. */
async function launchOnceVerified(token: string): Promise<{
  readonly running: AccountCacheMain;
  readonly host: MockRunnerHost;
}> {
  const host = makeHost();
  await saveCredential(host, token);
  const running = await coldMain(host);
  authnAnswers = true;
  const first = await launch(running, host, "first");
  expect(useAuthStore.getState().status).toBe("signed-in");
  await vi.waitFor(() => {
    expect(running.identities.saved.size).toBe(1);
  });
  first.dispose();
  useAuthStore.getState().setSignedOut();
  authnAnswers = false;
  return { running: await restartMain(running), host };
}

beforeEach(() => {
  vi.useFakeTimers();
  authnAnswers = false;
  authnRequests = 0;
  authnGate = null;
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
  "a cold desktop launch through the $path paints only the identity main still keeps",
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
      vi.useFakeTimers();
      await saveCredential(host, token("2"));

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

describe("a validation that outlived its cache generation", () => {
  it("saves nothing when a Clear is proven while it is out", async () => {
    const host = makeHost();
    await saveCredential(host, "user-1-token");
    const running = await coldMain(host);
    authnAnswers = true;
    const gate = Promise.withResolvers<undefined>();
    authnGate = gate.promise.then(() => undefined);
    host.accountCaches = running.window("first", "document-1");
    const service = new AuthService({ runnerHost: host });
    services.push(service);
    const started = service.start();
    await vi.advanceTimersByTimeAsync(10);

    vi.useRealTimers();
    await running.service.clear({ requestId: "clear" });
    vi.useFakeTimers();
    gate.resolve(undefined);
    await started;
    await vi.advanceTimersByTimeAsync(10);

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(running.identities.saved.size).toBe(0);
  });
});

describe("a validation's fence", () => {
  it("is answered before the validation's request goes out", async () => {
    const host = makeHost();
    await saveCredential(host, "user-1-token");
    const running = await coldMain(host);
    authnAnswers = true;
    const window = running.window("first", "document-1");
    const fenceGate = Promise.withResolvers<undefined>();
    // The fence request is still on its way to main.
    host.accountCaches = {
      ...window,
      identityFence: async () => {
        await fenceGate.promise;
        return window.identityFence();
      },
    };
    const service = new AuthService({ runnerHost: host });
    services.push(service);
    const started = service.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(authnRequests).toBe(0);

    vi.useRealTimers();
    await running.service.clear({ requestId: "clear" });
    vi.useFakeTimers();
    fenceGate.resolve(undefined);
    await started;
    await vi.advanceTimersByTimeAsync(10);

    // The validation went out after the Clear, so what it returned is kept.
    expect(authnRequests).toBe(1);
    await vi.waitFor(() => {
      expect(running.identities.saved.size).toBe(1);
    });
  });
});

describe("a fresh sign-in in the app", () => {
  it("leaves the identity it validated for the first restart", async () => {
    const host = makeHost();
    const running = await coldMain(host);
    const service = await launch(running, host, "first");
    expect(useAuthStore.getState().status).toBe("signed-out");

    authnAnswers = true;
    await service.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "user-1-token",
      refreshToken: "user-1-refresh",
    });
    await vi.waitFor(() => {
      expect(useAuthStore.getState().status).toBe("signed-in");
    });
    await vi.waitFor(() => {
      expect(running.identities.saved.size).toBe(1);
    });
    service.dispose();
    useAuthStore.getState().setSignedOut();
    authnAnswers = false;

    await launch(await restartMain(running), host, "second");

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(useAuthStore.getState().profile?.avatarUrl).toBe(PICTURE);
  });
});
