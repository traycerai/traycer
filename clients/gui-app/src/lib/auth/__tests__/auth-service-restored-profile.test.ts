import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  AUTH_FETCH_MAX_ATTEMPTS,
  authRetryDelayMs,
} from "@traycer-clients/shared/auth/auth-validation";
import { hostSignInKey } from "@traycer-clients/shared/auth/host-token-source";
import { AuthService } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readVerifiedProfile,
  useVerifiedProfileCacheStore,
} from "@/stores/auth/verified-profile-cache-store";

/**
 * A relaunch restores the session from the credentials file, which carries no
 * picture. The service paints the one it last verified for that account, and
 * keeps that cache current with each verdict.
 */

const CACHE_KEY = "traycer-gui-app:verified-profile-cache";
const NEGOTIATED_URL = "http://localhost:5005/api/v3/user/negotiated";
const OLD_PICTURE = "https://example.com/old.png";
const NEW_PICTURE = "https://example.com/new.png";
const MINT_URL = "http://localhost:5005/api/v3/hosts/host-1/session-grant";

interface Authn {
  /** What authn reports, or null while it is unreachable. */
  answer: {
    readonly userId?: string;
    readonly name: string;
    readonly avatarUrl: string | null;
  } | null;
}

let authn: Authn;
/** The Authorization header of each host-only token mint authn was sent. */
let mintAuthorizations: (string | null)[];
const trackedServices: AuthService[] = [];

function makeService(): { service: AuthService; host: MockRunnerHost } {
  const host = new MockRunnerHost({
    signInUrl:
      "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const service = new AuthService({ runnerHost: host });
  trackedServices.push(service);
  return { service, host };
}

function userPayload(
  userId: string,
  name: string,
  avatarUrl: string | null,
): unknown {
  return {
    user: {
      id: userId,
      name,
      providerId: `gh-${userId}`,
      providerHandle: userId,
      providerType: "GITHUB",
      email: `${userId}@example.com`,
      avatarUrl,
      activatedAt: null,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      lastSeenAt: null,
      privacyMode: false,
      isLearningEnabled: true,
    },
    userSubscription: {
      id: `sub-${userId}`,
      userID: userId,
      orgID: null,
      teamID: null,
      customerId: `cus-${userId}`,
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

/** Records a host-only token mint and answers it with a token; `null` for any other request. */
function answerMint(
  url: string,
  init: RequestInit | undefined,
): Promise<Response> | null {
  if (url !== MINT_URL) return null;
  mintAuthorizations.push(new Headers(init?.headers).get("Authorization"));
  return Promise.resolve(
    new Response(
      JSON.stringify({
        session_grant: "host-only-token",
        session_grant_expires_in: 3_600,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );
}

/**
 * Authn answers a host-only token mint with a token, and the negotiated user
 * read as `authn.answer` says, else 500.
 */
function answerFromAuthn(
  input: unknown,
  init: RequestInit | undefined,
): Promise<Response> {
  const url = typeof input === "string" ? input : String(input);
  const mint = answerMint(url, init);
  if (mint !== null) return mint;
  if (url !== NEGOTIATED_URL || authn.answer === null) {
    return Promise.resolve(new Response(null, { status: 500 }));
  }
  return Promise.resolve(
    new Response(
      JSON.stringify(
        userPayload(
          authn.answer.userId ?? "user-1",
          authn.answer.name,
          authn.answer.avatarUrl,
        ),
      ),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "x-traycer-user-record-version": "2.0",
        },
      },
    ),
  );
}

async function storeCredentials(
  host: MockRunnerHost,
  userId: string,
  fileName: string,
): Promise<void> {
  await host.tokenStore.signIn(
    { token: `${userId}-token`, refreshToken: `${userId}-refresh` },
    { id: userId, email: `${userId}@example.com`, name: fileName },
  );
}

/** Starts the service and lets its startup validation's retry budget elapse. */
async function start(service: AuthService): Promise<void> {
  const started = service.start();
  for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
    await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
  }
  await started;
}

function rememberPicture(userId: string, avatarUrl: string | null): void {
  useVerifiedProfileCacheStore
    .getState()
    .remember(userId, { avatarUrl, displayName: "Cached Name" });
}

beforeEach(() => {
  vi.useFakeTimers();
  authn = { answer: null };
  mintAuthorizations = [];
  vi.stubGlobal("fetch", answerFromAuthn);
  useAuthStore.getState().setSignedOut();
  useVerifiedProfileCacheStore.setState({ profilesByUserId: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
  while (trackedServices.length > 0) trackedServices.pop()?.dispose();
  useAuthStore.getState().setSignedOut();
  useVerifiedProfileCacheStore.setState({ profilesByUserId: {} });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("AuthService restored session profile", () => {
  describe("while authn cannot be reached", () => {
    it("paints the picture last verified for the restored account", async () => {
      const { service, host } = makeService();
      rememberPicture("user-1", OLD_PICTURE);
      await storeCredentials(host, "user-1", "File Name");

      await start(service);

      expect(useAuthStore.getState().status).toBe("unverified");
      expect(useAuthStore.getState().profile?.avatarUrl).toBe(OLD_PICTURE);
    });

    it("paints no picture for an account never verified here", async () => {
      const { service, host } = makeService();
      await storeCredentials(host, "user-1", "File Name");

      await start(service);

      expect(useAuthStore.getState().status).toBe("unverified");
      expect(useAuthStore.getState().profile?.avatarUrl).toBeNull();
    });

    it("does not fill from another account's cached picture", async () => {
      const { service, host } = makeService();
      rememberPicture("user-2", OLD_PICTURE);
      await storeCredentials(host, "user-1", "File Name");

      await start(service);

      expect(useAuthStore.getState().profile?.avatarUrl).toBeNull();
    });

    it("takes the cached display name when the credentials file has none", async () => {
      const { service, host } = makeService();
      rememberPicture("user-1", OLD_PICTURE);
      await storeCredentials(host, "user-1", "");

      await start(service);

      expect(useAuthStore.getState().profile?.userName).toBe("Cached Name");
    });

    it("keeps the credentials file's name over the cached one", async () => {
      const { service, host } = makeService();
      rememberPicture("user-1", OLD_PICTURE);
      await storeCredentials(host, "user-1", "File Name");

      await start(service);

      expect(useAuthStore.getState().profile?.userName).toBe("File Name");
    });

    it("replaces the cached picture, and the cache entry, when authn answers with another", async () => {
      const { service, host } = makeService();
      rememberPicture("user-1", OLD_PICTURE);
      await storeCredentials(host, "user-1", "File Name");
      await start(service);
      expect(useAuthStore.getState().profile?.avatarUrl).toBe(OLD_PICTURE);

      authn.answer = { name: "Verified Name", avatarUrl: NEW_PICTURE };
      await vi.advanceTimersByTimeAsync(1_000);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(useAuthStore.getState().profile?.avatarUrl).toBe(NEW_PICTURE);
      expect(readVerifiedProfile("user-1")).toEqual({
        avatarUrl: NEW_PICTURE,
        displayName: "Verified Name",
      });
    });

    it("keeps the picture when a verified session is demoted to unverified", async () => {
      const { service, host } = makeService();
      authn.answer = { name: "Verified Name", avatarUrl: NEW_PICTURE };
      await storeCredentials(host, "user-1", "File Name");
      await start(service);
      expect(useAuthStore.getState().status).toBe("signed-in");

      vi.stubGlobal("fetch", (input: unknown) => {
        const url = typeof input === "string" ? input : String(input);
        const refused =
          url.includes("/api/v3/user") || url.includes("/auth/refresh");
        return Promise.resolve(
          new Response(null, { status: refused ? 401 : 500 }),
        );
      });
      const outcome = await service.revalidateCurrentContext();

      expect(outcome?.kind).toBe("rejected");
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(useAuthStore.getState().profile?.avatarUrl).toBe(NEW_PICTURE);
    });
  });

  describe("when authn answers at launch", () => {
    it("remembers the verified picture and name", async () => {
      const { service, host } = makeService();
      authn.answer = { name: "Verified Name", avatarUrl: NEW_PICTURE };
      await storeCredentials(host, "user-1", "File Name");

      await start(service);

      expect(readVerifiedProfile("user-1")).toEqual({
        avatarUrl: NEW_PICTURE,
        displayName: "Verified Name",
      });
    });

    it("overwrites an older cached picture with none when the account has none now", async () => {
      const { service, host } = makeService();
      rememberPicture("user-1", OLD_PICTURE);
      authn.answer = { name: "Verified Name", avatarUrl: null };
      await storeCredentials(host, "user-1", "File Name");

      await start(service);

      expect(readVerifiedProfile("user-1")?.avatarUrl).toBeNull();
      expect(useAuthStore.getState().profile?.avatarUrl).toBeNull();
    });
  });

  describe("the host-only token's sign-in", () => {
    const ask = { signal: null, owner: null } as const;

    it("is the stored bearer once authn has verified the session, and only for that user", async () => {
      const { service, host } = makeService();
      authn.answer = { name: "Verified Name", avatarUrl: NEW_PICTURE };
      await storeCredentials(host, "user-1", "File Name");
      await start(service);
      expect(useAuthStore.getState().status).toBe("signed-in");

      expect(host.hostTokens.signInKey("user-1")).toBe(
        hostSignInKey("user-1-token"),
      );
      expect(host.hostTokens.signInKey("user-2")).toBeNull();
      const outcome = await host.hostTokens.obtain(
        "user-1",
        "host-1",
        false,
        ask,
      );

      expect(outcome.kind).toBe("ok");
      expect(mintAuthorizations).toEqual(["Bearer user-1-token"]);
    });

    it("is none while authn cannot be reached, and no mint is sent", async () => {
      const { service, host } = makeService();
      await storeCredentials(host, "user-1", "File Name");
      await start(service);
      expect(useAuthStore.getState().status).toBe("unverified");

      expect(host.hostTokens.signInKey("user-1")).toBeNull();
      const outcome = await host.hostTokens.obtain(
        "user-1",
        "host-1",
        false,
        ask,
      );

      expect(outcome).toEqual({ kind: "no-sign-in" });
      expect(mintAuthorizations).toEqual([]);
    });

    it("is none once a verified session is demoted to unverified, and no mint is sent", async () => {
      const { service, host } = makeService();
      authn.answer = { name: "Verified Name", avatarUrl: NEW_PICTURE };
      await storeCredentials(host, "user-1", "File Name");
      await start(service);
      expect(host.hostTokens.signInKey("user-1")).toBe(
        hostSignInKey("user-1-token"),
      );

      vi.stubGlobal(
        "fetch",
        (input: unknown, init: RequestInit | undefined) => {
          const url = typeof input === "string" ? input : String(input);
          const mint = answerMint(url, init);
          if (mint !== null) return mint;
          const refused =
            url.includes("/api/v3/user") || url.includes("/auth/refresh");
          return Promise.resolve(
            new Response(null, { status: refused ? 401 : 500 }),
          );
        },
      );
      await service.revalidateCurrentContext();
      expect(useAuthStore.getState().status).toBe("unverified");

      expect(host.hostTokens.signInKey("user-1")).toBeNull();
      const outcome = await host.hostTokens.obtain(
        "user-1",
        "host-1",
        false,
        ask,
      );

      expect(outcome).toEqual({ kind: "no-sign-in" });
      expect(mintAuthorizations).toEqual([]);
    });
  });

  describe("signing out", () => {
    it("forgets that account's profile and shared cache but keeps staging buckets", async () => {
      const { service, host } = makeService();
      authn.answer = { name: "Verified Name", avatarUrl: NEW_PICTURE };
      rememberPicture("user-2", OLD_PICTURE);
      await storeCredentials(host, "user-1", "File Name");
      await start(service);
      expect(readVerifiedProfile("user-1")).not.toBeNull();

      const buckets = new Set([
        "traycer-chat-parts-v1",
        "traycer-chat-parts-v2:0123456789abcdef:1",
        "traycer-chat-parts-v2:fedcba9876543210:3",
        "unrelated-cache",
      ]);
      const deletionAttempts: string[] = [];
      let finishCleanup: () => void = () => undefined;
      const cleanup = new Promise<void>((resolve) => {
        finishCleanup = resolve;
      });
      vi.stubGlobal("caches", {
        delete: (name: string) => {
          deletionAttempts.push(name);
          const deleted = buckets.delete(name);
          if (name === "traycer-chat-parts-v1") finishCleanup();
          return Promise.resolve(deleted);
        },
        keys: () => Promise.resolve([...buckets]),
        open: vi.fn(),
      });

      await service.signOut();
      await cleanup;

      expect(readVerifiedProfile("user-1")).toBeNull();
      expect(readVerifiedProfile("user-2")?.avatarUrl).toBe(OLD_PICTURE);
      expect(deletionAttempts).toEqual(["traycer-chat-parts-v1"]);
      expect(buckets).toEqual(
        new Set([
          "traycer-chat-parts-v2:0123456789abcdef:1",
          "traycer-chat-parts-v2:fedcba9876543210:3",
          "unrelated-cache",
        ]),
      );
    });
  });

  describe("startup cache cleanup", () => {
    it("tries every staging bucket on a signed-out launch", async () => {
      const buckets = new Set([
        "traycer-chat-parts-v1",
        "traycer-chat-parts-v2:0123456789abcdef:1",
        "traycer-chat-parts-v2:fedcba9876543210:3",
        "unrelated-cache",
      ]);
      const failedBucket = "traycer-chat-parts-v2:0123456789abcdef:1";
      const removedBucket = "traycer-chat-parts-v2:fedcba9876543210:3";
      const deletionAttempts: string[] = [];
      let finishCleanup: () => void = () => undefined;
      const cleanup = new Promise<void>((resolve) => {
        finishCleanup = resolve;
      });
      vi.stubGlobal("caches", {
        delete: (name: string) => {
          deletionAttempts.push(name);
          if (name === failedBucket) {
            if (deletionAttempts.length === 2) finishCleanup();
            return Promise.reject(new Error("cache delete failed"));
          }
          const deleted = buckets.delete(name);
          if (deletionAttempts.length === 2) finishCleanup();
          return Promise.resolve(deleted);
        },
        keys: () => Promise.resolve([...buckets]),
        open: vi.fn(),
      });
      const { service } = makeService();

      await service.start();
      await cleanup;

      expect(deletionAttempts).toEqual([failedBucket, removedBucket]);
      expect(buckets).toEqual(
        new Set([failedBucket, "traycer-chat-parts-v1", "unrelated-cache"]),
      );
    });
  });

  describe("direct account switch", () => {
    it("retires A's verified profile and published chat cache after switching to B, preserving C's profile", async () => {
      const deleteBrowserCache = vi.fn<(name: string) => Promise<boolean>>(() =>
        Promise.resolve(true),
      );
      vi.stubGlobal("caches", {
        delete: deleteBrowserCache,
        open: vi.fn(),
      });
      const { service, host } = makeService();
      authn.answer = {
        userId: "user-a",
        name: "A Verified",
        avatarUrl: OLD_PICTURE,
      };
      rememberPicture("user-c", NEW_PICTURE);
      await storeCredentials(host, "user-a", "A File Name");
      await start(service);
      expect(readVerifiedProfile("user-a")).not.toBeNull();

      authn.answer = {
        userId: "user-b",
        name: "B Verified",
        avatarUrl: NEW_PICTURE,
      };
      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "user-b-token",
        refreshToken: "user-b-refresh",
      });
      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe("user-b-token");
      });

      expect.soft(readVerifiedProfile("user-a")).toBeNull();
      expect.soft(readVerifiedProfile("user-c")).toEqual({
        avatarUrl: NEW_PICTURE,
        displayName: "Cached Name",
      });
      expect
        .soft(deleteBrowserCache)
        .toHaveBeenCalledWith("traycer-chat-parts-v1");
    });

    it("keeps A's local caches on a credentials read fault and retires them when B signs in", async () => {
      const deleteBrowserCache = vi.fn<(name: string) => Promise<boolean>>(() =>
        Promise.resolve(true),
      );
      vi.stubGlobal("caches", {
        delete: deleteBrowserCache,
        open: vi.fn(),
      });
      const { service, host } = makeService();
      authn.answer = {
        userId: "user-a",
        name: "A Verified",
        avatarUrl: OLD_PICTURE,
      };
      await storeCredentials(host, "user-a", "A File Name");
      await start(service);
      expect(readVerifiedProfile("user-a")).not.toBeNull();

      host.tokenStore.get = () =>
        Promise.reject(new Error("credentials read failed"));
      host.notifyTokenStoreChanged();
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-out");
      });

      expect.soft(useAuthStore.getState().signedOutCause).toBe("unclassified");
      expect.soft(readVerifiedProfile("user-a")).not.toBeNull();
      expect.soft(deleteBrowserCache).not.toHaveBeenCalled();

      authn.answer = {
        userId: "user-b",
        name: "B Verified",
        avatarUrl: NEW_PICTURE,
      };
      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "user-b-token",
        refreshToken: "user-b-refresh",
      });
      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe("user-b-token");
      });

      expect(readVerifiedProfile("user-a")).toBeNull();
      expect(deleteBrowserCache).toHaveBeenCalledWith("traycer-chat-parts-v1");
    });
  });

  describe("when the cache cannot be written", () => {
    function refuseCacheWrites(): void {
      const write = localStorage.setItem.bind(localStorage);
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(
        (key, value) => {
          if (key === CACHE_KEY) {
            throw new DOMException("quota exceeded", "QuotaExceededError");
          }
          write(key, value);
        },
      );
    }

    it("still applies a verified session", async () => {
      const { service, host } = makeService();
      refuseCacheWrites();
      authn.answer = { name: "Verified Name", avatarUrl: NEW_PICTURE };
      await storeCredentials(host, "user-1", "File Name");

      await start(service);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(useAuthStore.getState().profile?.avatarUrl).toBe(NEW_PICTURE);
    });

    it("still finishes a sign-out", async () => {
      const { service, host } = makeService();
      authn.answer = { name: "Verified Name", avatarUrl: NEW_PICTURE };
      await storeCredentials(host, "user-1", "File Name");
      await start(service);
      refuseCacheWrites();

      await service.signOut();

      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(await host.tokenStore.get()).toBeNull();
      expect(readVerifiedProfile("user-1")).toBeNull();
    });
  });
});
