import { describe, expect, it } from "vitest";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import {
  permittedActionsWarrantInboxAttention,
  projectionRowWarrantsInboxAttention,
  secretGrantRowWarrantsInboxAttention,
} from "@/lib/notifications/secret-grant-inbox-attention";

const NOW = 1_700_000_000_000;

function grantRow(): MergedNotificationRow {
  return {
    feedId: "host:grant",
    source: "host",
    sourceId: "n1",
    createdAt: NOW - 60_000,
    readAt: null,
    title: "Secret requested",
    body: "",
    payload: null,
    hostKind: "secret.grant.requested",
    appLocalKind: null,
    globalEntry: null,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    sourceRef: "req",
    originHostId: null,
    category: "task",
    secrets: {
      kind: "grant-request",
      requestId: "req-1",
      hostId: "host-1",
      secretName: "STRIPE_KEY",
      destination: "api.stripe.com",
      port: 443,
      protocol: "https",
      reason: "",
      sandboxName: "sandbox",
      environmentId: "env-1",
      teamName: null,
      decision: null,
      decidedBy: null,
      canDecide: true,
    },
  };
}

describe("secret-grant-inbox-attention", () => {
  it("treats empty or acknowledge-only projections as non-actionable", () => {
    expect(permittedActionsWarrantInboxAttention([])).toBe(false);
    expect(
      permittedActionsWarrantInboxAttention([
        "acknowledge-coverage",
        "decline",
      ]),
    ).toBe(false);
    expect(permittedActionsWarrantInboxAttention(["create-and-link"])).toBe(
      true,
    );
  });

  it("drops host rows once a decider projection omits the request", () => {
    const row = grantRow();
    const gating = {
      environmentAccessById: { "env-1": "decider" as const },
      projectedActionsByKey: new Map(),
    };
    expect(secretGrantRowWarrantsInboxAttention(row, gating)).toBe(false);
  });

  it("keeps legacy host rows until projection authority exists for the environment", () => {
    const row = grantRow();
    expect(
      secretGrantRowWarrantsInboxAttention(row, {
        environmentAccessById: {},
        projectedActionsByKey: new Map(),
      }),
    ).toBe(true);
  });

  it("filters expired pending projection rows", () => {
    expect(
      projectionRowWarrantsInboxAttention(
        {
          requestId: "r",
          environmentId: "env-1",
          environmentKind: "personal",
          teamName: null,
          hostId: "h",
          hostName: null,
          destinationHost: null,
          port: null,
          protocol: null,
          secretId: null,
          secretName: null,
          reason: null,
          redacted: false,
          origin: {
            agentId: null,
            epicId: null,
            chatId: null,
            taskRef: null,
            requesterDisplayName: null,
          },
          status: "pending",
          permittedActions: ["create-and-link"],
          revision: "1",
          createdAt: NOW - 10_000,
          expiresAt: NOW - 1,
        },
        NOW,
      ),
    ).toBe(false);
  });
});
