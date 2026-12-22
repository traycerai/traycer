import { describe, expect, it } from "vitest";
import type {
  EnvironmentTransport,
  EnvironmentTransportAnswer,
} from "../../environment/environment-cloud";
import {
  taskMoveCallSchema,
  taskMoveViaHttp,
  type TaskMoveCall,
} from "../task-move";

const BASE = "https://server.example.test";
const MOVE_ID = "6f1c2b4e-8a3d-4c55-9b7e-2d1f0a9c8e71";
const GET: TaskMoveCall = { op: "get", body: { taskId: "task-1" } };

function answering(answer: EnvironmentTransportAnswer): EnvironmentTransport {
  return () => Promise.resolve(answer);
}

describe("taskMoveViaHttp", () => {
  it("reads a newer server's states and codes as unknown and turns every failure into a result", async () => {
    const newer = await taskMoveViaHttp(
      BASE,
      "jwt",
      null,
      answering({
        status: 200,
        text: JSON.stringify({
          move: {
            moveId: MOVE_ID,
            from: { kind: "personal", userId: "user-1" },
            to: { kind: "team", environmentId: "env-1" },
            targetHostId: "host-9",
            state: "teleporting",
            endReason: null,
            chats: [{ chatId: "chat-1", state: "beamed", sourceHostId: null }],
            requestedByUserId: null,
            expiresAt: null,
            pausedThreads: [],
          },
          startsAllowed: false,
        }),
      }),
      GET,
    );
    expect(newer).toEqual({
      kind: "move",
      move: expect.objectContaining({
        state: "unknown",
        chats: [{ chatId: "chat-1", state: "unknown", sourceHostId: null }],
      }),
      startsAllowed: false,
    });

    const off = await taskMoveViaHttp(
      BASE,
      "jwt",
      null,
      answering({ status: 409, text: JSON.stringify({ code: "FEATURE_OFF" }) }),
      GET,
    );
    expect(off).toEqual({ kind: "refused", code: "FEATURE_OFF" });

    const strange = await taskMoveViaHttp(
      BASE,
      "jwt",
      null,
      answering({ status: 409, text: JSON.stringify({ code: "NEW_RULE" }) }),
      GET,
    );
    expect(strange).toEqual({ kind: "refused", code: "UNKNOWN" });

    const garbled = await taskMoveViaHttp(
      BASE,
      "jwt",
      null,
      answering({ status: 200, text: "<html>" }),
      GET,
    );
    expect(garbled).toEqual({ kind: "unavailable" });

    const offline = await taskMoveViaHttp(
      BASE,
      "jwt",
      null,
      () => Promise.reject(new Error("socket closed")),
      GET,
    );
    expect(offline).toEqual({ kind: "unavailable" });
  });

  it("reads preview blocking reasons and binding impacts, and rejects unknown ops before transport", async () => {
    expect(
      taskMoveCallSchema.safeParse({
        op: "problem",
        body: {
          taskId: "task-1",
          moveId: MOVE_ID,
          sourceHostId: "host-1",
          folderPath: "/code/web",
          answer: "without-code",
        },
      }).success,
    ).toBe(false);

    const preview = await taskMoveViaHttp(
      BASE,
      "jwt",
      null,
      answering({
        status: 200,
        text: JSON.stringify({
          refusals: [],
          losesAccess: [],
          blockingChats: [
            { chatId: "chat-1", reason: "transfer-open" },
            { chatId: "chat-2", reason: "no-synced-copy" },
            { chatId: "chat-3", reason: "being-audited" },
          ],
          stayingChats: 0,
          attachmentBytes: 0,
          bindingImpacts: [
            {
              chatId: "chat-1",
              provider: "slack",
              scopeLabel: "#alerts",
              outcome: "may_pause",
              canConnectToPrevent: true,
            },
          ],
        }),
      }),
      {
        op: "preview",
        body: {
          taskId: "task-1",
          plan: {
            to: { kind: "personal" },
            targetHostId: "host-9",
            privateChatIds: [],
            leaveChatIds: [],
            cloudCopyChatIds: [],
          },
        },
      },
    );
    expect(preview).toEqual({
      kind: "preview",
      preview: expect.objectContaining({
        blockingChats: [
          { chatId: "chat-1", reason: "transfer-open" },
          { chatId: "chat-2", reason: "no-synced-copy" },
          { chatId: "chat-3", reason: "unknown" },
        ],
        bindingImpacts: [
          {
            chatId: "chat-1",
            provider: "slack",
            scopeLabel: "#alerts",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
        ],
      }),
    });
  });
});
