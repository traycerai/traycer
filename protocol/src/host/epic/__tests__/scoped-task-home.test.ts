import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { prepareRequestPayload } from "@traycer/protocol/host-transport/remote/rpc-codec";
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
  it("requires a nonempty TaskCreate confirmationRef", () => {
    const withoutConfirmationRef = {
      ...taskCreate,
      confirmationRef: undefined,
    };
    expect(taskCreateSchema.safeParse(withoutConfirmationRef).success).toBe(
      false,
    );
    expect(
      taskCreateSchema.safeParse({
        ...taskCreate,
        receiverNamespace: null,
        restoreEpoch: null,
        confirmationRef: "",
      }).success,
    ).toBe(false);
  });

  it("refuses a targeted create before projecting it to an owner-only request", () => {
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
      owner: taskCreate.operation.target.owner,
    };

    const targeted = epicCreateV18.requestSchema.parse({
      ...request,
      target: taskCreate,
    });
    const prepare = (minor: number, params: typeof targeted) =>
      prepareRequestPayload(
        hostRpcRegistry["epic.create"],
        epicCreateV18.schemaVersion,
        { major: 1, minor },
        params,
        "request",
        "epic.create",
      );
    expect(prepare(8, targeted).onWirePayload.target).toEqual(taskCreate);
    expect(() => prepare(7, targeted)).toThrow(
      expect.objectContaining({
        code: "DOWNGRADE_UNSUPPORTED",
        kind: "upgradeRequired",
        capability: "epic.create",
        minimumVersion: "1.8",
        operationId: taskCreate.operation.operationId,
      }),
    );
    expect(prepare(7, epicCreateV18.requestSchema.parse(request))).toEqual({
      onWireVersion: epicCreateV17.schemaVersion,
      onWirePayload: epicCreateV17.requestSchema.parse(request),
    });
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
