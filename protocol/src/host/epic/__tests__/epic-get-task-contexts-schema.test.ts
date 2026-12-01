import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  epicGetTaskContextsUpgradeV10ToV11,
  epicGetTaskContextsUpgradeV14ToV15,
} from "@traycer/protocol/host/epic/contracts";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  getTaskContextsRequestSchema,
  getTaskContextsResponseSchema,
  getTaskContextsResponseSchemaPre12,
  getTaskContextsResponseSchemaV10,
  getTaskContextsResponseSchemaPre13,
  getTaskContextsResponseSchemaPre14,
  getTaskContextsResponseSchemaPre15,
  type ListTaskLight,
  listTaskLightSchema,
} from "@traycer/protocol/host/epic/unary-schemas";

function createListTaskLight(): ListTaskLight {
  return listTaskLightSchema.parse({
    epic: {
      light: {
        id: "epic-1",
        title: "Owner title",
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "active",
        createdAt: 1,
        updatedAt: 2,
        createdBy: "user-1",
        version: "1",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
  });
}

/**
 * Contract + schema coverage for the optional `epic.getTaskContexts` unary
 * method (batch task-context resolution for title/owner naming).
 */
describe("epic.getTaskContexts", () => {
  const v10Contract =
    hostRpcRegistry["epic.getTaskContexts"][1].versions[0].contract;
  const v11Contract =
    hostRpcRegistry["epic.getTaskContexts"][1].versions[1].contract;
  const v12Contract =
    hostRpcRegistry["epic.getTaskContexts"][1].versions[2].contract;
  const v13Contract =
    hostRpcRegistry["epic.getTaskContexts"][1].versions[3].contract;
  const v14Contract =
    hostRpcRegistry["epic.getTaskContexts"][1].versions[4].contract;
  const v15Contract =
    hostRpcRegistry["epic.getTaskContexts"][1].versions[5].contract;

  it("keeps v1.0-v1.4 frozen and registers the v1.5 minor", () => {
    expect(v10Contract.schemaVersion).toEqual({ major: 1, minor: 0 });
    expect(v11Contract.method).toBe("epic.getTaskContexts");
    expect(v11Contract.schemaVersion).toEqual({ major: 1, minor: 1 });
    expect(v12Contract.method).toBe("epic.getTaskContexts");
    expect(v12Contract.schemaVersion).toEqual({ major: 1, minor: 2 });
    expect(v13Contract.method).toBe("epic.getTaskContexts");
    expect(v13Contract.schemaVersion).toEqual({ major: 1, minor: 3 });
    expect(v14Contract.method).toBe("epic.getTaskContexts");
    expect(v14Contract.schemaVersion).toEqual({ major: 1, minor: 4 });
    expect(v15Contract.method).toBe("epic.getTaskContexts");
    expect(v15Contract.schemaVersion).toEqual({ major: 1, minor: 5 });
    expect(hostRpcRegistry["epic.getTaskContexts"][1].latestMinor).toBe(5);
    expect(hostRpcRegistry["epic.getTaskContexts"].degrade).toEqual({
      kind: "unsupported",
    });
  });

  it("wires version-specific response schema instances", () => {
    expect(v10Contract.requestSchema).toBe(getTaskContextsRequestSchema);
    expect(v10Contract.responseSchema).toBe(getTaskContextsResponseSchemaV10);
    expect(v11Contract.requestSchema).toBe(getTaskContextsRequestSchema);
    // v1.1 stays on the pre-@1.2 row: only v1.2 carries `chatHostIds`.
    expect(v11Contract.responseSchema).toBe(getTaskContextsResponseSchemaPre12);
    // FROZEN at the pre-`localHomedTaskIds` shape: a peer that negotiated
    // `@1.2` keeps the exact payload it was built against, so this must name
    // the Pre13 instance rather than following the latest export.
    expect(v12Contract.requestSchema).toBe(getTaskContextsRequestSchema);
    expect(v12Contract.responseSchema).toBe(getTaskContextsResponseSchemaPre13);
    expect(v13Contract.requestSchema).toBe(getTaskContextsRequestSchema);
    expect(v13Contract.responseSchema).toBe(getTaskContextsResponseSchemaPre14);
    expect(v14Contract.requestSchema).toBe(getTaskContextsRequestSchema);
    expect(v14Contract.responseSchema).toBe(getTaskContextsResponseSchemaPre15);
    expect(v15Contract.requestSchema).toBe(getTaskContextsRequestSchema);
    expect(v15Contract.responseSchema).toBe(getTaskContextsResponseSchema);
  });

  it("adds `localHomedTaskIds` at `@1.3` and nothing else", () => {
    // Optional, so a host that cannot answer omits it - and the client must
    // read that absence as "unknown", never as "not local".
    const parsed = getTaskContextsResponseSchema.parse({ tasks: {} });
    expect(parsed.localHomedTaskIds).toBeUndefined();
    expect(
      getTaskContextsResponseSchema.parse({
        tasks: {},
        localHomedTaskIds: ["epic-1"],
      }).localHomedTaskIds,
    ).toEqual(["epic-1"]);
    // The frozen `@1.0`-`@1.2` schemas strip it, which is what keeps the
    // minor additive.
    expect(
      getTaskContextsResponseSchemaV10.parse({
        tasks: {},
        localHomedTaskIds: ["epic-1"],
      }),
    ).toEqual({ tasks: {} });
    expect(
      getTaskContextsResponseSchemaPre12.parse({
        tasks: {},
        localHomedTaskIds: ["epic-1"],
      }),
    ).toEqual({ tasks: {} });
    expect(
      getTaskContextsResponseSchemaPre13.parse({
        tasks: {},
        localHomedTaskIds: ["epic-1"],
      }),
    ).toEqual({ tasks: {} });
  });

  it("adds `recentAtByTaskId` at `@1.4` while every earlier response stays frozen", () => {
    const response = {
      tasks: {},
      localHomedTaskIds: ["epic-1"],
      recentAtByTaskId: { "epic-1": 1234 },
    };
    expect(getTaskContextsResponseSchemaPre15.parse(response)).toEqual(
      response,
    );
    expect(getTaskContextsResponseSchemaPre14.parse(response)).toEqual({
      tasks: {},
      localHomedTaskIds: ["epic-1"],
    });
    expect(getTaskContextsResponseSchemaPre13.parse(response)).toEqual({
      tasks: {},
    });
    expect(getTaskContextsResponseSchemaPre12.parse(response)).toEqual({
      tasks: {},
    });
    expect(getTaskContextsResponseSchemaV10.parse(response)).toEqual({
      tasks: {},
    });
  });

  it("adds `taskKindByTaskId` at `@1.5` while `@1.4` strips it", () => {
    const beforeKind = {
      tasks: {
        "epic-1": { status: "found", task: createListTaskLight() },
        "epic-2": { status: "found", task: createListTaskLight() },
      },
      recentAtByTaskId: { "epic-1": 1234 },
    };
    const response = {
      ...beforeKind,
      taskKindByTaskId: {
        "epic-1": {
          kind: "factory",
          appearance: {
            color: "a-colour-this-client-never-drew",
            mascot: null,
            pattern: { stripes: 3 },
          },
        },
        "epic-2": { kind: "task" },
      },
    };
    expect(getTaskContextsResponseSchema.parse(response)).toEqual(response);
    expect(
      getTaskContextsResponseSchema.parse({ tasks: {} }).taskKindByTaskId,
    ).toBeUndefined();
    expect(getTaskContextsResponseSchemaPre15.parse(response)).toEqual(
      beforeKind,
    );
  });

  it("upgrades a `@1.4` answer to `@1.5` unchanged, with no kind map", () => {
    const answer = getTaskContextsResponseSchemaPre15.parse({
      tasks: { "epic-1": { status: "found", task: createListTaskLight() } },
      recentAtByTaskId: { "epic-1": 1234 },
    });
    expect(epicGetTaskContextsUpgradeV14ToV15.upgradeResponse(answer)).toEqual(
      answer,
    );
  });

  it("round-trips a request within the id cap", () => {
    const taskIds = Array.from(
      { length: GET_TASK_CONTEXTS_MAX_IDS },
      (_, index) => `task-${index}`,
    );
    expect(getTaskContextsRequestSchema.parse({ taskIds })).toEqual({
      taskIds,
    });
  });

  it("rejects more than 50 task ids", () => {
    const taskIds = Array.from(
      { length: GET_TASK_CONTEXTS_MAX_IDS + 1 },
      (_, index) => `task-${index}`,
    );
    const result = getTaskContextsRequestSchema.safeParse({ taskIds });
    expect(result.success).toBe(false);
  });

  it("round-trips all explicit v1.1 resolution arms", () => {
    const listRow = createListTaskLight();

    const parsed = getTaskContextsResponseSchema.parse({
      tasks: {
        "epic-1": { status: "found", task: listRow },
        "epic-deleted": { status: "confirmed-absent" },
        "epic-unknown": { status: "unknown", reason: "transport" },
      },
    });

    expect(parsed.tasks["epic-1"]).toEqual({
      status: "found",
      task: listRow,
    });
    expect(parsed.tasks["epic-deleted"]).toEqual({
      status: "confirmed-absent",
    });
    expect(parsed.tasks["epic-unknown"]).toEqual({
      status: "unknown",
      reason: "transport",
    });
  });

  it("rejects raw v1.0 rows from the canonical v1.1 schema", () => {
    expect(
      getTaskContextsResponseSchema.safeParse({
        tasks: { "epic-legacy-null": null },
      }).success,
    ).toBe(false);
    expect(
      getTaskContextsResponseSchema.safeParse({
        tasks: { "epic-legacy-found": createListTaskLight() },
      }).success,
    ).toBe(false);
  });

  it("upgrades an old host's nullable rows to safe unknown outcomes", () => {
    const legacyFound = createListTaskLight();
    const upgraded = epicGetTaskContextsUpgradeV10ToV11.upgradeResponse({
      tasks: {
        "epic-found": legacyFound,
        "epic-legacy-null": null,
      },
    });

    expect(upgraded.tasks).toEqual({
      "epic-found": { status: "found", task: legacyFound },
      "epic-legacy-null": { status: "unknown", reason: "legacy" },
    });
  });
});
