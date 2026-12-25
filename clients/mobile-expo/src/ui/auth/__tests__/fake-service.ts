import type {
  StoredAuthTokens,
  StoredCredentialsIdentity,
} from "@traycer-clients/shared/platform/runner-host";

const NOW = "2026-01-01T00:00:00.000Z";

export const ACCOUNT: StoredCredentialsIdentity = {
  id: "user-example",
  email: "sam@example.com",
  name: "Sam Example",
};

const segment = (value: object): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** An access token and its refresh token; `expiresAt` is in seconds. */
export function tokensFor(userId: string, expiresAt: number): StoredAuthTokens {
  return {
    token: `${segment({ alg: "none" })}.${segment({
      sub: userId,
      sid: `family-${userId}`,
      familyId: `family-${userId}`,
      exp: expiresAt,
    })}.made-up`,
    refreshToken: `made-up-refresh-token-${userId}`,
  };
}

export const TOKENS = tokensFor(ACCOUNT.id, 4_000_000_000);

const userRecord = (account: StoredCredentialsIdentity) => ({
  user: {
    ...account,
    providerId: "provider-example",
    providerHandle: "sam",
    providerType: "EMAIL",
    avatarUrl: null,
    activatedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    lastSeenAt: null,
    privacyMode: false,
    isLearningEnabled: false,
  },
  userSubscription: {
    id: "subscription-example",
    userID: account.id,
    orgID: null,
    teamID: null,
    customerId: "customer-example",
    createdAt: NOW,
    updatedAt: NOW,
    subscriptionExpiry: null,
    trialEndsAt: null,
    subscriptionStatus: "FREE",
    hasPaymentMethod: null,
    isInTrial: false,
    rechargeRateSeconds: 0,
  },
  payAsYouGoUsage: { allowPayAsYouGo: false },
  teamSubscriptions: [],
});

function reply(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-traycer-user-record-version": "1.0",
    },
  });
}

/** The sign-in service; `refusing` ends every session it is asked about. */
export function fakeService(refusing: boolean) {
  return fakeServiceFor(ACCOUNT, refusing);
}

/** The same service, for another person than `ACCOUNT`. */
export function fakeServiceFor(
  account: StoredCredentialsIdentity,
  refusing: boolean,
) {
  return async (input: string | URL | Request): Promise<Response> => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input),
    );
    if (pathname.endsWith("/auth/sign-out")) return reply(200, { ok: true });
    if (refusing) return reply(401, { error: "needs_reauth" });
    if (pathname.includes("/api/v3/user"))
      return reply(200, userRecord(account));
    return reply(404, {});
  };
}
