/**
 * Skills calls stay with the person they were made for. A refreshed token for
 * that person still sends. Another account sends nothing, and an answer that
 * arrives after the switch is not returned for the person who asked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import { AuthService, SupersededAuthEraError } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";

const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";
const BEARER = "user-token";
const ROTATED_BEARER = "user-token-rotated";
const OTHER_BEARER = "other-user-token";
const BODY = { caller: { as: "person", environmentId: "env-a" } };
const ANSWER: SkillsRequestResult = {
  kind: "answered",
  status: 200,
  text: '{"skills":[]}',
};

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

interface AdoptedSession {
  readonly userId: string;
  readonly token: string;
  readonly refreshToken: string;
  readonly name: string;
  readonly email: string;
}

/**
 * Waits until the verified session is this person holding this token. The
 * subscription is attached before sign-in, so the emission is not missed,
 * and a signed-out snapshot (a null identity) does not count.
 */
async function adoptVerifiedSession(
  service: AuthService,
  host: MockRunnerHost,
  session: AdoptedSession,
): Promise<void> {
  let release = (): void => undefined;
  const verified = new Promise<void>((resolve) => {
    const subscription = service.onSessionSnapshotChange((snapshot) => {
      if (
        snapshot.status === "signed-in" &&
        snapshot.token === session.token &&
        snapshot.profile !== null &&
        snapshot.profile.userId === session.userId
      )
        resolve();
    });
    release = () => subscription.dispose();
  });
  try {
    await host.tokenStore.signIn(
      { token: session.token, refreshToken: session.refreshToken },
      { id: session.userId, email: session.email, name: session.name },
    );
    await verified;
  } finally {
    release();
  }
}

function rotateSameUser(
  service: AuthService,
  host: MockRunnerHost,
): Promise<void> {
  return adoptVerifiedSession(service, host, {
    userId: "user-1",
    token: ROTATED_BEARER,
    refreshToken: "rotated-refresh",
    name: "Test User",
    email: "test@example.com",
  });
}

function switchAccount(
  service: AuthService,
  host: MockRunnerHost,
): Promise<void> {
  return adoptVerifiedSession(service, host, {
    userId: "user-2",
    token: OTHER_BEARER,
    refreshToken: "other-refresh",
    name: "Other User",
    email: "other@example.com",
  });
}

describe("AuthService skills requests across an account change", () => {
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

  it("sends after a same-person refresh, and sends nothing once the account has changed", async () => {
    const { service, host } = await signedInService();
    const skillsRequest = vi
      .spyOn(host, "skillsRequest")
      .mockResolvedValue(ANSWER);

    await rotateSameUser(service, host);

    await expect(service.skillsRequest("list", BODY, "user-1")).resolves.toBe(
      ANSWER,
    );
    expect(skillsRequest).toHaveBeenCalledTimes(1);
    expect(skillsRequest).toHaveBeenCalledWith(ROTATED_BEARER, "list", BODY);

    await switchAccount(service, host);

    await expect(
      service.skillsRequest("list", BODY, "user-1"),
    ).rejects.toBeInstanceOf(SupersededAuthEraError);
    expect(skillsRequest).toHaveBeenCalledTimes(1);
  });

  it("returns an answer that arrives after a same-person refresh, and drops one that arrives after another account", async () => {
    const { service, host } = await signedInService();
    let release: (answer: SkillsRequestResult) => void = () => undefined;
    const skillsRequest = vi.spyOn(host, "skillsRequest").mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    const duringRefresh = service.skillsRequest("list", BODY, "user-1");
    expect(skillsRequest).toHaveBeenCalledTimes(1);
    await rotateSameUser(service, host);
    release(ANSWER);
    await expect(duringRefresh).resolves.toBe(ANSWER);

    const duringSwitch = service.skillsRequest("list", BODY, "user-1");
    expect(skillsRequest).toHaveBeenCalledTimes(2);
    await switchAccount(service, host);
    release(ANSWER);
    await expect(duringSwitch).rejects.toBeInstanceOf(SupersededAuthEraError);
  });
});
