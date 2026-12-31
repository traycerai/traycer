import { describe, expect, it } from "vitest";
import { hostRpcRegistry, hostStreamRpcRegistry } from "@traycer/protocol/host";
import {
  organizationReadUpgradeV10ToV11,
  organizationReadV10,
  organizationReadV11,
  organizationReadV12,
  organizationRefreshUpgradeV10ToV11,
  organizationRefreshV10,
  organizationRefreshV11,
  organizationCommandV10,
  organizationCommandV11,
  organizationCommandUpgradeV10ToV11,
  organizationCommandV12,
  organizationCommandUpgradeV11ToV12,
  organizationReadV13,
  organizationRefreshV12,
  organizationRefreshV13,
  organizationSubscribeV13,
  organizationCommandSchemaV10,
  organizationReadSchemaV10,
  organizationReadSchema,
  organizationViewSchemaV11,
  organizationReadUpgradeV11ToV12,
  organizationHistoryV10,
  organizationHistoryV11,
  organizationHistoryV12,
  organizationHistoryV13,
  organizationHistoryV14,
  organizationHistoryUpgradeV10ToV11,
  organizationHistoryUpgradeV12ToV13,
  organizationHistoryUpgradeV13ToV14,
  organizationSubscribeV10,
  organizationSubscribeV11,
  organizationSubscribeV12,
  organizationViewSchemaV10,
  organizationViewSchema,
} from "../contracts";
import { botOrderEntriesSchema } from "../schemas";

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

describe("personal bot order contract versions", () => {
  const botOrder = {
    kind: "botOrder",
    taskId: "task-1",
    expectedVersion: "3",
    entries: ["me:x"],
  };
  const orders = [{ taskId: "task-1", version: "3", entries: ["me:x"] }];

  it("freezes command v1.0 and upgrades its commands unchanged", () => {
    const command = { commandId: "command-1", action: botOrder };
    expect(organizationCommandSchemaV10.safeParse(command).success).toBe(false);

    const legacy = {
      commandId: "command-2",
      action: { kind: "appearance", taskId: "task-1", color: null },
    };
    const parsed = organizationCommandV10.requestSchema.parse(legacy);
    expect(organizationCommandUpgradeV10ToV11.upgradeRequest(parsed)).toEqual(
      parsed,
    );
    expect(organizationCommandV11.requestSchema.parse(command).action).toEqual(
      botOrder,
    );
  });

  it("keeps bot order requests and responses out of the frozen 1.1 read contract", () => {
    const request = { taskIds: ["task-1"], botOrderTaskIds: ["task-1"] };
    expect(organizationReadSchemaV10.parse(request)).not.toHaveProperty(
      "botOrderTaskIds",
    );
    expect(organizationReadSchema.parse(request).botOrderTaskIds).toEqual([
      "task-1",
    ]);
    expect(
      organizationReadSchema.safeParse({
        taskIds: [],
        botOrderTaskIds: Array(11).fill("task-1"),
      }).success,
    ).toBe(false);

    const response = { ...VIEW, botOrders: orders };
    expect(organizationViewSchemaV11.parse(response)).not.toHaveProperty(
      "botOrders",
    );
    expect(
      organizationReadV12.responseSchema.parse(response).botOrders,
    ).toEqual(orders);
    const upgraded = organizationReadUpgradeV11ToV12.upgradeResponse(
      organizationReadV11.responseSchema.parse(VIEW),
    );
    expect(upgraded).not.toHaveProperty("botOrders");
  });

  it("carries bot orders only in subscribe v1.2 frames", () => {
    const frame = {
      kind: "snapshot" as const,
      hasBinaryPayload: false as const,
      view: { ...VIEW, botOrders: orders },
    };
    expect(
      organizationSubscribeV11.serverFrameSchema.parse(frame).view,
    ).not.toHaveProperty("botOrders");
    expect(
      organizationSubscribeV12.serverFrameSchema.parse(frame).view.botOrders,
    ).toEqual(orders);
  });

  it("refuses a malformed version or id in a bot order command without throwing", () => {
    for (const action of [
      { ...botOrder, expectedVersion: "xyz" },
      { ...botOrder, expectedVersion: "1.5" },
      { ...botOrder, taskId: "task\u0001" },
      { ...botOrder, taskId: "\ud800" },
    ]) {
      expect(
        organizationCommandV11.requestSchema.safeParse({
          commandId: "command-3",
          action,
        }).success,
      ).toBe(false);
    }
  });

  it("validates bot order entry limits and uniqueness", () => {
    expect(
      botOrderEntriesSchema.parse(["me:x", `t:${"界".repeat(36)}`]),
    ).toHaveLength(2);
    for (const entries of [
      [`me:${"x".repeat(37)}`],
      ["me:x\u0000"],
      ["other:x"],
      ["me:x", "me:x"],
      Array.from({ length: 2001 }, (_, index) => `me:${index}`),
      Array.from(
        { length: 2000 },
        (_, index) => `me:${"😀".repeat(32)}${index}`,
      ),
    ]) {
      expect(botOrderEntriesSchema.safeParse(entries).success).toBe(false);
    }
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

    expect(line.latestMinor).toBe(4);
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

  it("carries environmentIds, taskKindsMatchSeparate, ownerEnvironmentId and appliedFilterContract on history v1.4 while keeping v1.3 frozen", () => {
    const request = {
      limit: 20,
      filters: {
        taskKinds: ["task" as const, "factory" as const],
        taskKindsMatchSeparate: true as const,
        labelNames: ["Ops"],
        labelMatchMode: "all" as const,
        environmentIds: ["env-personal", "env-team-1"],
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
          ownerEnvironmentId: "env-team-1",
        },
      ],
      hasMore: false,
      appliedFilterContract: "v1.4" as const,
    };
    const line = hostRpcRegistry["organization.history"][1];

    expect(line.latestMinor).toBe(4);
    expect(line.versions[4].contract).toBe(organizationHistoryV14);
    expect(line.versions[4].upgradeFromPreviousVersion).toBe(
      organizationHistoryUpgradeV13ToV14,
    );

    const v13Request = organizationHistoryV13.requestSchema.parse(request);
    const v14Request = organizationHistoryV14.requestSchema.parse(request);
    const latestWithOmitFacets = organizationHistoryV14.requestSchema.parse({
      ...request,
      omitFacets: "all",
    });
    expect(latestWithOmitFacets).not.toHaveProperty("omitFacets");
    expect(v13Request.filters).not.toHaveProperty("environmentIds");
    expect(v13Request.filters).not.toHaveProperty("taskKindsMatchSeparate");
    expect(v14Request.filters?.environmentIds).toEqual([
      "env-personal",
      "env-team-1",
    ]);
    expect(v14Request.filters?.taskKindsMatchSeparate).toBe(true);

    // Whitespace-only or over-limit environment IDs are rejected at the schema boundary.
    expect(
      organizationHistoryV14.requestSchema.safeParse({
        ...request,
        filters: { environmentIds: ["   "] },
      }).success,
    ).toBe(false);
    expect(
      organizationHistoryV14.requestSchema.safeParse({
        ...request,
        filters: {
          environmentIds: Array.from({ length: 51 }, (_, i) => `env-${i}`),
        },
      }).success,
    ).toBe(false);

    const v13Response = organizationHistoryV13.responseSchema.parse(response);
    const v14Response = organizationHistoryV14.responseSchema.parse(response);
    expect(v13Response.tasks[0]).not.toHaveProperty("ownerEnvironmentId");
    expect(v13Response).not.toHaveProperty("appliedFilterContract");
    expect(v14Response.tasks[0]).toMatchObject({
      ownerEnvironmentId: "env-team-1",
    });
    expect(v14Response.appliedFilterContract).toBe("v1.4");

    const upgradedRequest =
      organizationHistoryUpgradeV13ToV14.upgradeRequest(v13Request);
    const upgradedResponse =
      organizationHistoryUpgradeV13ToV14.upgradeResponse(v13Response);
    expect(organizationHistoryV14.requestSchema.parse(upgradedRequest)).toEqual(
      v13Request,
    );
    expect(
      organizationHistoryV14.responseSchema.parse(upgradedResponse),
    ).toEqual(v13Response);
  });

  it("installs v1.0 to v1.3 for unary organization reads", () => {
    for (const method of [
      "organization.read",
      "organization.refresh",
    ] as const) {
      const line = hostRpcRegistry[method][1];
      expect(line.latestMinor).toBe(3);
      expect(line.versions[0].contract.schemaVersion).toEqual({
        major: 1,
        minor: 0,
      });
      expect(line.versions[1].contract.schemaVersion).toEqual({
        major: 1,
        minor: 1,
      });
      expect(line.versions[1].upgradeFromPreviousVersion).toBeDefined();
      expect(line.versions[2].contract.schemaVersion).toEqual({
        major: 1,
        minor: 2,
      });
      expect(line.versions[3].contract.schemaVersion).toEqual({
        major: 1,
        minor: 3,
      });
    }
  });

  it("installs all subscribe minors while retaining the frozen v1.0 contract", () => {
    const line = hostStreamRpcRegistry["organization.subscribe"][1];
    expect(line.latestMinor).toBe(3);
    expect(line.versions[0].contract).toBe(organizationSubscribeV10);
    expect(line.versions[1].contract).toBe(organizationSubscribeV11);
    expect(line.versions[2].contract).toBe(organizationSubscribeV12);
    expect(line.versions[3].contract).toBe(organizationSubscribeV13);
  });

  it("installs organization.command v1.0 to v1.2", () => {
    const line = hostRpcRegistry["organization.command"][1];
    expect(line.latestMinor).toBe(2);
    expect(line.versions[0].contract).toBe(organizationCommandV10);
    expect(line.versions[1].contract).toBe(organizationCommandV11);
    expect(line.versions[2].contract).toBe(organizationCommandV12);
  });
});

describe("label catalog ownership contract versions", () => {
  const create = {
    commandId: "command-1",
    action: {
      kind: "catalog",
      command: {
        operation: "create",
        labelId: "label-1",
        name: "Ops",
        color: "#112233",
        ownerId: "team-1",
      },
    },
  };

  it("carries a create's catalog owner from command v1.2 only", () => {
    expect(organizationCommandV12.requestSchema.parse(create)).toEqual(create);
    expect(
      organizationCommandV11.requestSchema.parse(create).action,
    ).not.toHaveProperty("command.ownerId");
  });

  it("upgrades a v1.1 command, a copy included, to v1.2 unchanged", () => {
    const copy = organizationCommandV11.requestSchema.parse({
      commandId: "command-2",
      action: {
        kind: "catalog",
        command: {
          operation: "copy",
          taskId: "task-1",
          sourceOwnerId: "other-user",
          sourceLabelId: "label-1",
          choice: { kind: "reuse", labelId: "label-2" },
        },
      },
    });

    const upgraded = organizationCommandUpgradeV11ToV12.upgradeRequest(copy);

    expect(upgraded).toEqual(copy);
    expect(organizationCommandV12.requestSchema.parse(upgraded)).toEqual(copy);
  });

  it("names each task's catalog owner from read, refresh and subscribe v1.3 only", () => {
    const view = {
      ...VIEW,
      taskLabels: {
        "task-1": { labels: [], removed: [], catalogOwnerId: "team-1" },
      },
    };
    const frame = {
      kind: "snapshot" as const,
      hasBinaryPayload: false as const,
      view,
    };

    for (const taskLabels of [
      organizationReadV13.responseSchema.parse(view).taskLabels,
      organizationRefreshV13.responseSchema.parse(view).taskLabels,
      organizationSubscribeV13.serverFrameSchema.parse(frame).view.taskLabels,
    ])
      expect(taskLabels["task-1"]?.catalogOwnerId).toBe("team-1");

    for (const taskLabels of [
      organizationReadV12.responseSchema.parse(view).taskLabels,
      organizationRefreshV12.responseSchema.parse(view).taskLabels,
      organizationSubscribeV12.serverFrameSchema.parse(frame).view.taskLabels,
    ])
      expect(taskLabels["task-1"]).not.toHaveProperty("catalogOwnerId");
  });
});
