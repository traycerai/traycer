import { describe, expect, it } from "vitest";
import { isRpcErrorCode } from "@traycer/protocol/framework/versioned-rpc-types";
import { hostResponseFrameSchema } from "@traycer/protocol/framework/ws-protocol";
import { unaryResponsePayloadSchema } from "@traycer/protocol/host-transport/mux";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";

/**
 * The codes a person's own sign-in message gets when the chat it was sent
 * to is closed to people, or its task is moving: they travel the wire as their own codes, and a client
 * that predates them reads each as RPC_ERROR with the sentence kept.
 */

const REFUSALS = [
  [
    "AGENT_CHAT_READ_ONLY",
    "Agents take their work from their bot. Message the bot instead.",
  ],
  ["CHAT_BEING_UPDATED", "This chat is read-only until its update finishes."],
  [
    "CHAT_NOT_CHECKED",
    "We couldn't finish checking this chat. It's read-only for now.",
  ],
  [
    "CHAT_KIND_CONFLICT",
    "This chat is read-only because this computer and your account disagree on what kind of chat it is. Report it so we can fix it.",
  ],
  [
    "CHAT_ACCESS_UNAVAILABLE",
    "We couldn't load access details for this chat. It's read-only for now.",
  ],
  [
    "TASK_MOVING",
    "This task is moving. You can change it again when the move is done.",
  ],
] as const;

describe("a person's refused chat write on the wire", () => {
  it.each(REFUSALS)("%s is an RPC error code", (code) => {
    expect(isRpcErrorCode(code)).toBe(true);
  });

  it.each(REFUSALS)(
    "decodes %s with its sentence in both unary envelopes",
    (code, message) => {
      const request = {
        requestId: "req-1",
        method: "agent.sendMessage",
        result: null,
        error: { code, message },
      };
      const frame = hostResponseFrameSchema.parse({
        ...request,
        kind: "response",
        schemaVersion: { major: 1, minor: 0 },
      });
      const payload = unaryResponsePayloadSchema.parse(request);
      for (const decoded of [frame, payload]) {
        if (decoded.error === null) throw new Error("Missing unary error");
        const error = HostRpcError.fromWireEnvelope(
          decoded.error,
          decoded.requestId,
          decoded.method,
        );
        expect(error.code).toBe(code);
        expect(error.message).toBe(message);
      }
    },
  );

  it("narrows a code this build does not know to RPC_ERROR and keeps its sentence", () => {
    const error = HostRpcError.fromWireEnvelope(
      { code: "A_CODE_FROM_A_NEWER_HOST", message: "A sentence." },
      "req-1",
      "agent.sendMessage",
    );

    expect(error.code).toBe("RPC_ERROR");
    expect(error.message).toBe("A sentence.");
  });
});
