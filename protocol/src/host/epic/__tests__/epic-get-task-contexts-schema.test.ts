import { describe, expect, it } from "vitest";
import { upgradeResponseToVersion } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  getTaskContextsRequestSchema,
  getTaskContextsResponseSchemaPre16,
  getTaskContextsResponseSchemaPre17,
  getTaskContextsResponseSchema,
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
  const line = hostRpcRegistry["epic.getTaskContexts"][1];
  const v15Contract = line.versions[5].contract;
  const v16Contract = line.versions[6].contract;
  const v17Contract = line.versions[7].contract;
  const v18Contract = line.versions[8].contract;

  it("registers @1.5 to @1.8 as an optional unsupported-degrade method", () => {
    expect(v15Contract.method).toBe("epic.getTaskContexts");
    expect(v15Contract.schemaVersion).toEqual({ major: 1, minor: 5 });
    expect(v16Contract.method).toBe("epic.getTaskContexts");
    expect(v16Contract.schemaVersion).toEqual({ major: 1, minor: 6 });
    expect(line.latestMinor).toBe(8);
    expect(Object.keys(line.versions)).toEqual(["5", "6", "7", "8"]);
    expect(line.versions[5].upgradeFromPreviousVersion).toBeNull();
    expect(line.versions[6].upgradeFromPreviousVersion).not.toBeNull();
    expect(line.versions[7].upgradeFromPreviousVersion).not.toBeNull();
    expect(line.versions[8].upgradeFromPreviousVersion).not.toBeNull();
    expect(hostRpcRegistry["epic.getTaskContexts"].degrade).toEqual({
      kind: "unsupported",
    });
    expect(v15Contract.requestSchema).toBe(getTaskContextsRequestSchema);
    expect(v15Contract.responseSchema).toBe(getTaskContextsResponseSchemaPre16);
    expect(v16Contract.requestSchema).toBe(getTaskContextsRequestSchema);
    expect(v16Contract.responseSchema).toBe(getTaskContextsResponseSchemaPre17);
    expect(v17Contract.schemaVersion).toEqual({ major: 1, minor: 7 });
    expect(v17Contract.requestSchema).toBe(getTaskContextsRequestSchema);
    expect(v18Contract.schemaVersion).toEqual({ major: 1, minor: 8 });
    expect(v18Contract.requestSchema).toBe(getTaskContextsRequestSchema);
    expect(v18Contract.responseSchema).toBe(getTaskContextsResponseSchema);
  });

  it("accepts optional `localHomedTaskIds`, `recentAtByTaskId`, `taskKindByTaskId`, and `ownerEnvironmentIdByTaskId`", () => {
    const empty = getTaskContextsResponseSchema.parse({ tasks: {} });
    expect(empty.localHomedTaskIds).toBeUndefined();
    expect(empty.recentAtByTaskId).toBeUndefined();
    expect(empty.taskKindByTaskId).toBeUndefined();
    expect(empty.ownerEnvironmentIdByTaskId).toBeUndefined();

    const response = {
      tasks: {
        "epic-1": { status: "found", task: createListTaskLight() },
        "epic-2": { status: "found", task: createListTaskLight() },
      },
      localHomedTaskIds: ["epic-1"],
      recentAtByTaskId: { "epic-1": 1234 },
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
      ownerEnvironmentIdByTaskId: {
        "epic-1": "env_FOREIGN",
      },
    };
    expect(getTaskContextsResponseSchema.parse(response)).toEqual(response);
    // Frozen @1.5 strips `ownerEnvironmentIdByTaskId`.
    const v15Parsed = getTaskContextsResponseSchemaPre16.parse(response);
    expect("ownerEnvironmentIdByTaskId" in v15Parsed).toBe(false);
  });

  it("adds `syncPendingTaskIds` at @1.7, and leaves the older answers as they were", () => {
    const at16 = {
      tasks: { "epic-1": { status: "found", task: createListTaskLight() } },
      localHomedTaskIds: ["epic-1"],
      ownerEnvironmentIdByTaskId: { "epic-1": "env_FOREIGN" },
    };
    const at17 = { ...at16, syncPendingTaskIds: ["epic-1"] };
    expect(v17Contract.responseSchema.parse(at17)).toEqual(at17);
    expect(v16Contract.responseSchema.parse(at17)).toEqual(at16);
    expect(v15Contract.responseSchema.parse(at17)).toEqual({
      tasks: at16.tasks,
      localHomedTaskIds: at16.localHomedTaskIds,
    });
  });

  it.each([
    ["1.6", 6, { ownerEnvironmentIdByTaskId: { "epic-1": "env_FOREIGN" } }],
    ["1.5", 5, {}],
  ] as const)(
    "reads an answer from a @%s host at @1.7 without adding a pending list",
    (_version, minor, owner) => {
      const answer = line.versions[minor].contract.responseSchema.parse({
        tasks: { "epic-1": { status: "found", task: createListTaskLight() } },
        localHomedTaskIds: [],
        ...owner,
      });
      const upgraded = upgradeResponseToVersion(
        hostRpcRegistry["epic.getTaskContexts"],
        { major: 1, minor },
        { major: 1, minor: 7 },
        answer,
      );
      expect(v17Contract.responseSchema.parse(upgraded)).toEqual(answer);
      expect(upgraded).not.toHaveProperty("syncPendingTaskIds");
    },
  );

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

  it("rejects untagged row outcomes from the response schema", () => {
    expect(
      getTaskContextsResponseSchema.safeParse({
        tasks: { "epic-null": null },
      }).success,
    ).toBe(false);
    expect(
      getTaskContextsResponseSchema.safeParse({
        tasks: { "epic-row": createListTaskLight() },
      }).success,
    ).toBe(false);
  });
});
