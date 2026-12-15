import { beforeEach, describe, expect, it } from "vitest";
import { gateSecretGrantRequestDetail } from "@/lib/notifications/secrets-notification-detail";
import {
  publishProjectedSecretGrantRequests,
  resetSecretGrantRequestsStore,
  resolveSecretDetailAccess,
  useSecretGrantRequestsStore,
  type ProjectedSecretGrantRequest,
} from "@/stores/notifications/secret-grant-requests-store";

const ENV = "11111111-1111-4111-8111-111111111111";
const USER = "user-1";

const GRANT_DETAIL = {
  kind: "grant-request" as const,
  requestId: "33333333-3333-4333-8333-333333333333",
  hostId: "22222222-2222-4222-8222-222222222222",
  secretName: "DB_PASSWORD",
  destination: "db.example.com",
  port: 3306,
  protocol: "mysql",
  reason: "cached reason from host",
  sandboxName: "build-box",
  environmentId: ENV,
  teamName: "Acme",
  decision: null,
  decidedBy: null,
};

const PROJECTED: ProjectedSecretGrantRequest = {
  feedId: `secret-request:${ENV}:${GRANT_DETAIL.requestId}`,
  environmentId: ENV,
  ownerKind: "organization",
  teamName: "Acme",
  createdAt: 1_000,
  expiresAt: 9_999,
  permittedActions: ["choose", "decline"],
  detail: GRANT_DETAIL,
};

beforeEach(() => {
  resetSecretGrantRequestsStore();
});

describe("resolveSecretDetailAccess", () => {
  it("withholds team reason when membership is gone (404 verdict)", () => {
    const access = resolveSecretDetailAccess({
      detail: GRANT_DETAIL,
      authStatus: "signed-in",
      signedOutCause: null,
      userId: USER,
      environmentAccessById: { [ENV]: "not-member" },
      enforceSignIn: true,
    });
    expect(access.canReadReason).toBe(false);
    const gated = gateSecretGrantRequestDetail(GRANT_DETAIL, access);
    expect(gated.reason).toBe("");
    expect(gated.reasonRedacted).toBe(true);
    expect(gated.teamName).toBeNull();
  });

  it("withholds team metadata until the projection records a verdict", () => {
    const access = resolveSecretDetailAccess({
      detail: GRANT_DETAIL,
      authStatus: "signed-in",
      signedOutCause: null,
      userId: USER,
      environmentAccessById: {},
      enforceSignIn: true,
    });
    expect(access.canReadReason).toBe(false);
    expect(access.canReadOrigin).toBe(false);
  });
});

describe("publishProjectedSecretGrantRequests", () => {
  it("purges pending and settled projection when environment becomes not-member", () => {
    useSecretGrantRequestsStore.setState({
      userId: USER,
      requests: [PROJECTED],
      environmentAccessById: { [ENV]: "decider" },
      settledByUserId: {
        [USER]: [
          {
            requestId: GRANT_DETAIL.requestId,
            environmentId: ENV,
            status: "approved",
            decidedBy: null,
            resolutionKind: null,
            secretName: "DB_PASSWORD",
            settledAt: 2_000,
            projected: PROJECTED,
          },
        ],
      },
      openActionSurfaces: 0,
    });
    publishProjectedSecretGrantRequests({
      userId: USER,
      requests: [PROJECTED],
      environmentAccessById: { [ENV]: "not-member" },
    });
    const state = useSecretGrantRequestsStore.getState();
    expect(state.requests).toEqual([]);
    expect(state.settledByUserId[USER] ?? []).toEqual([]);
  });
});
