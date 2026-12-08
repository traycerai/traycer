import { describe, expect, it } from "vitest";
import {
  sandboxAmountDueSchema,
  type SandboxAmountDue,
} from "@traycer/protocol/framework/sandbox-amount-due";
import type { RpcErrorCode } from "@traycer/protocol/framework/versioned-rpc-types";
import {
  hostResponseErrorSchema,
  hostResponseFrameSchema,
} from "@traycer/protocol/framework/ws-protocol";
import { unaryResponsePayloadSchema } from "@traycer/protocol/host-transport/mux";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";

const personalDue: SandboxAmountDue = {
  payerScope: { kind: "personal" },
  payerDueMillicredits: 370,
};

const teamDue: SandboxAmountDue = {
  payerScope: { kind: "team", environmentId: "env_1" },
  payerDueMillicredits: 370,
};

const refusals = [
  { code: "SANDBOX_FROZEN", amountDue: personalDue },
  { code: "SANDBOX_CREDIT_SHORT", amountDue: teamDue },
] as const;

describe("sandboxAmountDueSchema", () => {
  it.each([personalDue, teamDue])(
    "accepts a $payerScope.kind payer",
    (amountDue) => {
      expect(sandboxAmountDueSchema.parse(amountDue)).toEqual(amountDue);
    },
  );

  it.each([
    {
      name: "an empty environmentId",
      value: {
        ...teamDue,
        payerScope: { kind: "team", environmentId: "" },
      },
    },
    {
      name: "a negative amount",
      value: { ...personalDue, payerDueMillicredits: -1 },
    },
  ])("refuses $name", ({ value }) => {
    expect(sandboxAmountDueSchema.safeParse(value).success).toBe(false);
  });
});

describe("amountDue on the response envelopes", () => {
  const error = {
    code: "SANDBOX_CREDIT_SHORT",
    message: "unpaid sandbox usage",
    amountDue: teamDue,
  };

  it("is kept through the WS `response` frame", () => {
    const parsed = hostResponseFrameSchema.parse({
      kind: "response",
      requestId: "req-1",
      method: "host.status",
      schemaVersion: { major: 1, minor: 0 },
      result: null,
      error,
    });
    expect(parsed.error?.amountDue).toEqual(teamDue);
  });

  it("is kept through the mux unary response", () => {
    const parsed = unaryResponsePayloadSchema.parse({
      requestId: "req-1",
      method: "host.status",
      result: null,
      error,
    });
    expect(parsed.error?.amountDue).toEqual(teamDue);
  });
});

describe.each(["fromWireEnvelope", "fromErrorDetails"] as const)(
  "HostRpcError.%s amountDue",
  (reader) => {
    function read(code: RpcErrorCode, amountDue: unknown): HostRpcError {
      const parsed = hostResponseErrorSchema.parse({
        code,
        message: "unpaid sandbox usage",
        amountDue,
      });
      return HostRpcError[reader](
        { code, message: parsed.message, amountDue: parsed.amountDue },
        "req-1",
        "host.status",
      );
    }

    it.each(refusals)("is kept on $code", ({ code, amountDue }) => {
      expect(read(code, amountDue).amountDue).toEqual(amountDue);
    });

    it("is null on another code that sends one", () => {
      expect(read("SANDBOX_WAKE_FAILED", teamDue).amountDue).toBeNull();
    });

    it("is null when a host before the field omits it", () => {
      expect(read("SANDBOX_FROZEN", undefined).amountDue).toBeNull();
    });

    it("is null on a malformed value, keeping the code and message", () => {
      const error = read("SANDBOX_FROZEN", {
        ...personalDue,
        payerDueMillicredits: "370",
      });
      expect(error).toMatchObject({
        code: "SANDBOX_FROZEN",
        message: "unpaid sandbox usage",
        amountDue: null,
      });
    });
  },
);

describe("a reader from before amountDue", () => {
  const olderSchema = hostResponseErrorSchema.omit({ amountDue: true });

  it.each(refusals)("keeps $code and its message", ({ code, amountDue }) => {
    expect(
      olderSchema.parse({
        code,
        message: "unpaid sandbox usage",
        amountDue,
      }),
    ).toEqual({ code, message: "unpaid sandbox usage" });
  });
});
