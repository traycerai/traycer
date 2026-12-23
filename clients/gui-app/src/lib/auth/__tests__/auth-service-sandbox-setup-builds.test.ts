/**
 * The sandbox-setup build calls under a credential change during the call: a
 * read answered across any change is dropped, a write the server accepted is
 * returned unless the account itself changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxSetupApproval } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { AuthService, SupersededAuthEraError } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";

const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";
const BEARER = "user-token";
const ROTATED_BEARER = "user-token-rotated";
const OTHER_BEARER = "other-user-token";
const APPROVAL: SandboxSetupApproval = {
  approvalNumber: 3,
  turnOnCount: 4,
  os: "linux",
} as const;

function installFetch(
  handler: (input: unknown, init: RequestInit | undefined) => Promise<Response>,
): () => void {
  const originalFetch: unknown = (globalThis as { fetch?: unknown }).fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: handler,
  });
  return () => {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: originalFetch,
    });
  };
}

function okWithProfile(userId: string): Promise<Response> {
  return Promise.resolve(
    new Response(
      JSON.stringify({
        user: {
          id: userId,
          name: "Test User",
          providerId: "gh-1",
          providerHandle: "test-user",
          providerType: "GITHUB",
          email: "test@example.com",
          avatarUrl: null,
          activatedAt: null,
          createdAt: "2024-01-01T00:00:00.000Z",
          updatedAt: "2024-01-01T00:00:00.000Z",
          lastSeenAt: null,
          privacyMode: false,
          isLearningEnabled: true,
        },
        userSubscription: {
          id: "sub-1",
          userID: userId,
          orgID: null,
          teamID: null,
          customerId: "cus-1",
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
      }),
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

async function signedInService(): Promise<{
  service: AuthService;
  host: MockRunnerHost;
}> {
  const made = makeService();
  await made.host.tokenStore.signIn(
    { token: BEARER, refreshToken: "user-token-refresh" },
    { id: "user-1", email: "test@example.com", name: "Test User" },
  );
  await made.service.start();
  return made;
}

/** The identity route answers with the account that owns the presented bearer. */
function installIdentityFetch(): () => void {
  return installFetch((input, init) => {
    if (String(input) !== VALIDATION_URL)
      return Promise.resolve(new Response(null, { status: 500 }));
    const authorization = new Headers(init?.headers).get("Authorization") ?? "";
    return okWithProfile(
      authorization.includes(OTHER_BEARER) ? "user-2" : "user-1",
    );
  });
}

describe("AuthService sandbox-setup build calls across a credential change", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    useAuthStore.getState().setSignedOut();
    restoreFetch = installIdentityFetch();
  });

  afterEach(() => {
    while (trackedServices.length > 0) {
      trackedServices.pop()?.dispose();
    }
    useAuthStore.getState().setSignedOut();
    restoreFetch();
    vi.restoreAllMocks();
  });

  async function rotateSameUser(service: AuthService, host: MockRunnerHost) {
    const before = service.getCredentialGeneration();
    await host.tokenStore.signIn(
      { token: ROTATED_BEARER, refreshToken: "rotated-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await vi.waitFor(() =>
      expect(service.getCredentialGeneration()).toBeGreaterThan(before),
    );
    expect(service.currentAuthEra().identity).toBe("user-1");
  }

  async function switchAccount(service: AuthService, host: MockRunnerHost) {
    await host.tokenStore.signIn(
      { token: OTHER_BEARER, refreshToken: "other-refresh" },
      { id: "user-2", email: "other@example.com", name: "Other User" },
    );
    await vi.waitFor(() =>
      expect(service.currentAuthEra().identity).not.toBe("user-1"),
    );
  }

  it("returns an accepted rebuild after a same-account credential refresh during the call", async () => {
    const { service, host } = await signedInService();
    vi.spyOn(host, "rebuildSandboxSetup").mockImplementation(async () => {
      await rotateSameUser(service, host);
      return { kind: "ok", value: { buildId: "build-1" } };
    });

    await expect(
      service.rebuildSandboxSetup("env-1", APPROVAL),
    ).resolves.toEqual({ kind: "ok", value: { buildId: "build-1" } });
  });

  it("discards a rebuild answer when the account changed during the call", async () => {
    const { service, host } = await signedInService();
    vi.spyOn(host, "rebuildSandboxSetup").mockImplementation(async () => {
      await switchAccount(service, host);
      return { kind: "ok", value: { buildId: "build-1" } };
    });

    await expect(
      service.rebuildSandboxSetup("env-1", APPROVAL),
    ).rejects.toThrow(SupersededAuthEraError);
  });

  it("returns a selected build after a same-account credential refresh during the call", async () => {
    const { service, host } = await signedInService();
    const selected = { ...APPROVAL, versionId: "version-1" };
    vi.spyOn(host, "useSandboxSetupBuild").mockImplementation(async () => {
      await rotateSameUser(service, host);
      return { kind: "ok", value: selected };
    });

    await expect(
      service.selectSandboxSetupBuild("env-1", "build-1", 4),
    ).resolves.toEqual({ kind: "ok", value: selected });
  });

  it("drops a builds read answered across a same-account credential refresh", async () => {
    const { service, host } = await signedInService();
    vi.spyOn(host, "listSandboxSetupBuilds").mockImplementation(async () => {
      await rotateSameUser(service, host);
      return { kind: "ok", value: { builds: [] } };
    });

    await expect(service.listSandboxSetupBuilds("env-1")).rejects.toThrow(
      SupersededAuthEraError,
    );
  });

  it("drops a build log read answered across a same-account credential refresh", async () => {
    const { service, host } = await signedInService();
    vi.spyOn(host, "readSandboxSetupBuildLog").mockImplementation(async () => {
      await rotateSameUser(service, host);
      return { kind: "ok", value: { text: "", before: null, detail: null } };
    });

    await expect(
      service.readSandboxSetupBuildLog("env-1", "build-1", null),
    ).rejects.toThrow(SupersededAuthEraError);
  });
});
