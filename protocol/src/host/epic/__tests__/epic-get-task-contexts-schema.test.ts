import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  getTaskContextsRequestSchema,
  getTaskContextsResponseSchemaPre16,
  getTaskContextsResponseSchema,
  getTaskContextsResponseSchemaPre16,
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

<<<<<<< b58a1fea8a57f4c7b9a74d610af157793d29aba9
  it("registers @1.5 as an optional unsupported-degrade method", () => {
||||||| 42ef7bc4c3
  it("registers @1.5 only as an optional unsupported-degrade method", () => {
=======
  it("registers @1.5 and @1.6 as an optional unsupported-degrade method", () => {
>>>>>>> refs/private/keeper/main2
    expect(v15Contract.method).toBe("epic.getTaskContexts");
    expect(v15Contract.schemaVersion).toEqual({ major: 1, minor: 5 });
<<<<<<< b58a1fea8a57f4c7b9a74d610af157793d29aba9
    expect(line.latestMinor).toBe(6);
    expect(Object.keys(line.versions)).toEqual(["5", "6"]);
||||||| 42ef7bc4c3
    expect(line.latestMinor).toBe(5);
    expect(Object.keys(line.versions)).toEqual(["5"]);
=======
    expect(v16Contract.method).toBe("epic.getTaskContexts");
    expect(v16Contract.schemaVersion).toEqual({ major: 1, minor: 6 });
    expect(line.latestMinor).toBe(6);
    expect(Object.keys(line.versions)).toEqual(["5", "6"]);
>>>>>>> refs/private/keeper/main2
    expect(line.versions[5].upgradeFromPreviousVersion).toBeNull();
    expect(line.versions[6].upgradeFromPreviousVersion).not.toBeNull();
    expect(hostRpcRegistry["epic.getTaskContexts"].degrade).toEqual({
      kind: "unsupported",
    });
    expect(v15Contract.requestSchema).toBe(getTaskContextsRequestSchema);
<<<<<<< b58a1fea8a57f4c7b9a74d610af157793d29aba9
    expect(v15Contract.responseSchema).toBe(getTaskContextsResponseSchemaPre16);
    expect(line.versions[6]?.contract.responseSchema).toBe(
      getTaskContextsResponseSchema,
    );
  });

  it("adds pending ids at @1.6 and leaves the frozen @1.5 response unchanged", () => {
    const response = { tasks: {}, syncPendingTaskIds: ["task-a"] };
    expect(v15Contract.responseSchema.parse(response)).not.toHaveProperty(
      "syncPendingTaskIds",
    );
    expect(
      getTaskContextsResponseSchema.parse(response).syncPendingTaskIds,
    ).toEqual(["task-a"]);
||||||| 42ef7bc4c3
    expect(v15Contract.responseSchema).toBe(getTaskContextsResponseSchema);
=======
    expect(v15Contract.responseSchema).toBe(getTaskContextsResponseSchemaPre16);
    expect(v16Contract.requestSchema).toBe(getTaskContextsRequestSchema);
    expect(v16Contract.responseSchema).toBe(getTaskContextsResponseSchema);
>>>>>>> refs/private/keeper/main2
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
