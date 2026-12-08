import { describe, expect, it } from "vitest";
import {
  sandboxAmountDueSchema,
  type SandboxAmountDue,
} from "@traycer/protocol/framework/sandbox-amount-due";
import {
  RPC_ERROR_CODES,
  isRpcErrorCode,
} from "@traycer/protocol/framework/versioned-rpc-types";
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

const refusal = {
  code: "SANDBOX_AMOUNT_DUE",
  message: "unpaid sandbox usage",
} as const;

describe("SANDBOX_AMOUNT_DUE error code", () => {
  it("is a member of RPC_ERROR_CODES", () => {
    expect(RPC_ERROR_CODES).toContain("SANDBOX_AMOUNT_DUE");
  });
});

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

describe("amountDue on the error envelope", () => {
  it("sanitizes a malformed value to absent and keeps the envelope", () => {
    const parsed = hostResponseErrorSchema.parse({
      ...refusal,
      amountDue: { ...personalDue, payerDueMillicredits: "370" },
    });
    expect(parsed).toMatchObject(refusal);
    expect(parsed.amountDue).toBeUndefined();
  });

  it("is kept through the WS `response` frame", () => {
    const parsed = hostResponseFrameSchema.parse({
      kind: "response",
      requestId: "req-1",
      method: "host.status",
      schemaVersion: { major: 1, minor: 0 },
      result: null,
      error: { ...refusal, amountDue: teamDue },
    });
    expect(parsed.error?.amountDue).toEqual(teamDue);
  });

  it("is kept through the mux unary response", () => {
    const parsed = unaryResponsePayloadSchema.parse({
      requestId: "req-1",
      method: "host.status",
      result: null,
      error: { ...refusal, amountDue: teamDue },
    });
    expect(parsed.error?.amountDue).toEqual(teamDue);
  });
});

describe.each(["fromWireEnvelope", "fromErrorDetails"] as const)(
  "HostRpcError.%s amountDue",
  (reader) => {
    it("carries it on SANDBOX_AMOUNT_DUE", () => {
      const error = HostRpcError[reader](
        { ...refusal, amountDue: teamDue },
        "req-1",
        "host.status",
      );
      expect(error.amountDue).toEqual(teamDue);
    });

    it("is null on another code carrying the field", () => {
      const error = HostRpcError[reader](
        {
          code: "SANDBOX_CREDIT_SHORT",
          message: "not enough credit",
          amountDue: teamDue,
        },
        "req-1",
        "host.status",
      );
      expect(error.amountDue).toBeNull();
    });

    it("is null when a host before the field omits it", () => {
      const error = HostRpcError[reader](refusal, "req-1", "host.status");
      expect(error.amountDue).toBeNull();
    });
  },
);

describe("a reader that does not know the code", () => {
  it("narrows it to RPC_ERROR and keeps the message", () => {
    expect(isRpcErrorCode("SOME_UNKNOWN_CODE")).toBe(false);
    const error = HostRpcError.fromWireEnvelope(
      { code: "SOME_UNKNOWN_CODE", message: "unpaid sandbox usage" },
      "req-1",
      "host.status",
    );
    expect(error.code).toBe("RPC_ERROR");
    expect(error.message).toBe("unpaid sandbox usage");
  });
});
