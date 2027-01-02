import { describe, expect, it } from "vitest";
import { scopedBytes } from "@traycer/protocol/environment/__tests__/environment-operations-fixtures";
import {
  sendPreviewRequestSchema,
  taskCreateSchema,
} from "@traycer/protocol/environment/operation-codecs";
import {
  epicCreateV17,
  epicCreateV18,
  epicDiscoverTaskV10,
  epicGetTaskContextsV18,
} from "@traycer/protocol/host/epic/contracts";

const taskCreate = taskCreateSchema.parse(JSON.parse(scopedBytes.create));
const home = {
  taskId: taskCreate.taskId,
  homeEnvironmentId: taskCreate.operation.target.environmentId,
  homeRevision: "7",
};

describe("scoped task home contracts", () => {
  it("preserves the create target on a new reader and strips it on an old reader", () => {
    const request = {
      epic: {
        id: taskCreate.taskId,
        title: "Task",
        initialUserPrompt: "Do the work",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "todo",
        createdAt: 1000,
        updatedAt: 1000,
        createdBy: "person-1",
        version: "2.0.0",
      },
      repoIdentifiers: [],
      workspaces: [],
      chat: null,
      target: taskCreate,
    };

    expect(epicCreateV18.requestSchema.parse(request).target).toEqual(
      taskCreate,
    );
    expect(epicCreateV17.requestSchema.parse(request)).not.toHaveProperty(
      "target",
    );
  });

  it("round-trips TaskHome on create and task-context responses", () => {
    const createResponse = {
      roomInfo: null,
      initialTurnStarted: null,
      home,
    };
    expect(epicCreateV18.responseSchema.parse(createResponse)).toEqual(
      createResponse,
    );

    const contextsResponse = {
      tasks: {},
      homeByTaskId: { [taskCreate.taskId]: home },
    };
    expect(
      epicGetTaskContextsV18.responseSchema.parse(contextsResponse),
    ).toEqual(contextsResponse);
  });

  it("requires taskId alone for task discovery", () => {
    expect(
      epicDiscoverTaskV10.requestSchema.parse({ taskId: "task-1" }),
    ).toEqual({ taskId: "task-1" });
    expect(
      epicDiscoverTaskV10.requestSchema.safeParse({
        taskId: "task-1",
        title: "Task",
      }).success,
    ).toBe(false);
  });

  it("limits discovery to the visible directory entry", () => {
    const result = { teamId: "team", entry: JSON.parse(scopedBytes.discovery) };
    const schema = epicDiscoverTaskV10.responseSchema;
    expect(schema.parse({ result })).toEqual({ result });
    expect(schema.parse({ result: null })).toEqual({ result: null });
    expect(
      schema.safeParse({ result: { ...result, title: "hidden" } }).success,
    ).toBe(false);
  });

  it("requires exactly one execution choice for a send preview", () => {
    const quote = {
      operation: taskCreate.operation,
      hostId: null,
      sandboxShape: "small",
    };
    expect(sendPreviewRequestSchema.parse(quote)).toEqual(quote);
    expect(
      sendPreviewRequestSchema.safeParse({ ...quote, hostId: "host" }).success,
    ).toBe(false);
    expect(
      sendPreviewRequestSchema.safeParse({ ...quote, sandboxShape: null })
        .success,
    ).toBe(false);
  });
});
