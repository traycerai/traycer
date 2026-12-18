import { describe, expect, it } from "vitest";
import { hostRpcRegistry, hostStreamRpcRegistry } from "@traycer/protocol/host";
import {
  organizationReadUpgradeV10ToV11,
  organizationReadV10,
  organizationReadV11,
  organizationRefreshUpgradeV10ToV11,
  organizationRefreshV10,
  organizationRefreshV11,
  organizationHistoryV10,
  organizationHistoryV11,
  organizationHistoryV12,
  organizationHistoryV13,
  organizationHistoryUpgradeV10ToV11,
  organizationHistoryUpgradeV12ToV13,
  organizationSubscribeV10,
  organizationSubscribeV11,
  organizationViewSchemaV10,
  organizationViewSchema,
} from "../contracts";

const VIEW = {
  catalog: [],
  groups: { version: "0", groups: [], memberships: [] },
  appearances: [],
  taskLabels: {},
  ready: true,
  authenticationRequired: false,
  pending: [],
  failures: [],
};

describe("organization metadata invalidation contract versions", () => {
  it("keeps historyInvalidation out of v1.0 while v1.1 preserves it", () => {
    const withToken = { ...VIEW, historyInvalidation: "history-1" };
    const v10 = organizationViewSchemaV10.parse(withToken);
    const v11 = organizationViewSchema.parse(withToken);

    expect(v10).not.toHaveProperty("historyInvalidation");
    expect(v11).toHaveProperty("historyInvalidation", "history-1");
  });

  it("lets v1.1 consume a v1.0-shaped view without a token", () => {
    const parsed = organizationViewSchema.parse(VIEW);
    expect(parsed).not.toHaveProperty("historyInvalidation");
  });

  it("upgrades v1.0 unary responses without fabricating a token", () => {
    const read = organizationReadUpgradeV10ToV11.upgradeResponse(
      organizationReadV10.responseSchema.parse(VIEW),
    );
    const refresh = organizationRefreshUpgradeV10ToV11.upgradeResponse(
      organizationRefreshV10.responseSchema.parse(VIEW),
    );

    expect(read).not.toHaveProperty("historyInvalidation");
    expect(refresh).not.toHaveProperty("historyInvalidation");
    expect(() => organizationReadV11.responseSchema.parse(read)).not.toThrow();
    expect(() =>
      organizationRefreshV11.responseSchema.parse(refresh),
    ).not.toThrow();
  });

  it("applies the same frozen-v1.0 versus additive-v1.1 shape to subscribe frames", () => {
    const withToken = {
      kind: "snapshot" as const,
      hasBinaryPayload: false as const,
      view: { ...VIEW, historyInvalidation: "history-2" },
    };
    const v10 = organizationSubscribeV10.serverFrameSchema.parse(withToken);
    const v11 = organizationSubscribeV11.serverFrameSchema.parse(withToken);
    const older = organizationSubscribeV11.serverFrameSchema.parse({
      ...withToken,
      view: VIEW,
    });

    expect(v10.view).not.toHaveProperty("historyInvalidation");
    expect(v11.view).toHaveProperty("historyInvalidation", "history-2");
    expect(older.view).not.toHaveProperty("historyInvalidation");
  });
});

describe("organization contract registry minors", () => {
  it("strips recentAt from history v1.0 and retains it in v1.1", () => {
    const response = {
      tasks: [{ epic: null, phase: null, recentAt: 1_234 }],
      hasMore: false,
    };
    const v10 = organizationHistoryV10.responseSchema.parse(response);
    const v11 = organizationHistoryV11.responseSchema.parse(response);
    const upgraded = organizationHistoryUpgradeV10ToV11.upgradeResponse(v10);
    const line = hostRpcRegistry["organization.history"][1];

    expect(v10.tasks[0]).not.toHaveProperty("recentAt");
    expect(v11.tasks[0]).toHaveProperty("recentAt", 1_234);
    expect(upgraded.tasks[0]).not.toHaveProperty("recentAt");
    expect(line.versions[1].contract).toBe(organizationHistoryV11);
  });

  it("accepts created-desc from history v1.2 and keeps v1.0/v1.1 requests frozen", () => {
    const request = {
      limit: 20,
      filters: { labelNames: ["urgent"] },
      sort: "created-desc",
      extensionPhaseVersion: "1.0.0",
      extensionEpicVersion: "2.0.0",
    };
    const line = hostRpcRegistry["organization.history"][1];

    expect(line.latestMinor).toBe(3);
    expect(line.versions[2].contract).toBe(organizationHistoryV12);
    expect(
      organizationHistoryV10.requestSchema.safeParse(request).success,
    ).toBe(false);
    expect(
      organizationHistoryV11.requestSchema.safeParse(request).success,
    ).toBe(false);
    expect(organizationHistoryV12.requestSchema.parse(request).sort).toBe(
      "created-desc",
    );
  });

  it("carries taskKinds and kind/appearance on history v1.3 while keeping v1.2 frozen", () => {
    const request = {
      limit: 20,
      filters: {
        taskKinds: ["factory" as const],
        labelNames: ["Ops"],
        labelMatchMode: "all" as const,
      },
      sort: "created-desc" as const,
      extensionPhaseVersion: "1.0.0",
      extensionEpicVersion: "2.0.0",
    };
    const response = {
      tasks: [
        {
          epic: null,
          phase: null,
          recentAt: 1_234,
          kind: "factory" as const,
          appearance: { color: "green" },
        },
      ],
      hasMore: false,
    };
    const line = hostRpcRegistry["organization.history"][1];

    expect(line.versions[3].contract).toBe(organizationHistoryV13);
    expect(line.versions[3].upgradeFromPreviousVersion).toBe(
      organizationHistoryUpgradeV12ToV13,
    );

    const v12Request = organizationHistoryV12.requestSchema.parse(request);
    const v13Request = organizationHistoryV13.requestSchema.parse(request);
    expect(v12Request.filters).not.toHaveProperty("taskKinds");
    expect(v13Request.filters?.taskKinds).toEqual(["factory"]);
    expect(
      organizationHistoryV13.requestSchema.safeParse({
        ...request,
        filters: { taskKinds: ["unknown"] },
      }).success,
    ).toBe(false);

    const v12Response = organizationHistoryV12.responseSchema.parse(response);
    const v13Response = organizationHistoryV13.responseSchema.parse(response);
    expect(v12Response.tasks[0]).not.toHaveProperty("kind");
    expect(v12Response.tasks[0]).not.toHaveProperty("appearance");
    expect(v13Response.tasks[0]).toMatchObject({
      recentAt: 1_234,
      kind: "factory",
      appearance: { color: "green" },
    });

    const upgradedRequest =
      organizationHistoryUpgradeV12ToV13.upgradeRequest(v12Request);
    const upgradedResponse =
      organizationHistoryUpgradeV12ToV13.upgradeResponse(v12Response);
    expect(organizationHistoryV13.requestSchema.parse(upgradedRequest)).toEqual(
      v12Request,
    );
    expect(
      organizationHistoryV13.responseSchema.parse(upgradedResponse),
    ).toEqual(v12Response);
  });

  it("installs v1.0 and v1.1 for unary organization reads", () => {
    for (const method of [
      "organization.read",
      "organization.refresh",
    ] as const) {
      const line = hostRpcRegistry[method][1];
      expect(line.latestMinor).toBe(1);
      expect(line.versions[0].contract.schemaVersion).toEqual({
        major: 1,
        minor: 0,
      });
      expect(line.versions[1].contract.schemaVersion).toEqual({
        major: 1,
        minor: 1,
      });
      expect(line.versions[1].upgradeFromPreviousVersion).toBeDefined();
    }
  });

  it("installs both subscribe minors while retaining the frozen v1.0 contract", () => {
    const line = hostStreamRpcRegistry["organization.subscribe"][1];
    expect(line.latestMinor).toBe(1);
    expect(line.versions[0].contract).toBe(organizationSubscribeV10);
    expect(line.versions[1].contract).toBe(organizationSubscribeV11);
  });
});
