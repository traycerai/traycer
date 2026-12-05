import { describe, expect, it } from "vitest";
import {
  markRequestNotSent,
  mayHaveReachedHost,
  wasRequestNotSent,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  HostTransportFailureError,
  type HostRequestOptions,
} from "../../host-messenger";
import type { StreamCloseReason } from "../../i-stream-session";
import { createInertStreamSession } from "../../ws-stream-client";
import { RemoteHostMessenger } from "../remote-host-messenger";
import { RemoteStreamClient } from "../remote-stream-client";

const KEY_FATAL = {
  code: "HOST_HAS_PQ_KEY",
  reason: "The host has a post-quantum key this connection was not given",
  incompatibleMethods: null,
  upgradeGuidance: null,
} as const;

function sendFailure(fatalCode: string): HostTransportFailureError {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message: "Remote session is closed",
    requestId: "request-1",
    method: "host.status",
    fatalDetails: { ...KEY_FATAL, code: fatalCode },
  });
}

const OPTIONS: HostRequestOptions = {
  idempotencyKey: null,
  authority: {
    endpoint: { hostId: "host-1", websocketUrl: "wss://relay.test/attach" },
    bearer: { getBearerToken: () => "bearer", identity: { userId: "user-1" } },
    abortSignal: new AbortController().signal,
  },
  replayMustBeKeyed: false,
  requiredHostMethodVersion: null,
};

async function rejectionOf(failure: HostTransportFailureError): Promise<unknown> {
  const messenger = new RemoteHostMessenger(
    { sendUnary: () => Promise.reject(failure) } as never,
  );
  return messenger.request("host.status" as never, {} as never, OPTIONS).then(
    () => null,
    (error: unknown) => error,
  );
}

describe("a request that ends on the host-has-a-key terminal", () => {
  it("surfaces as the ordinary closed-session failure that may have reached the host when it was sent", async () => {
    const error = await rejectionOf(sendFailure("HOST_HAS_PQ_KEY"));

    expect(error).toBeInstanceOf(HostTransportFailureError);
    expect(error).toMatchObject({
      code: "RPC_ERROR",
      message: "Remote session is closed",
      fatalDetails: null,
      requestId: "request-1",
      method: "host.status",
    });
    expect(mayHaveReachedHost(error)).toBe(true);
    expect(error instanceof HostTransportFailureError && wasRequestNotSent(error)).toBe(false);
  });

  it("keeps the not-sent mark when the request never went out", async () => {
    const error = await rejectionOf(markRequestNotSent(sendFailure("HOST_HAS_PQ_KEY")));

    expect(error).toMatchObject({ message: "Remote session is closed", fatalDetails: null });
    expect(mayHaveReachedHost(error)).toBe(false);
    expect(error instanceof HostTransportFailureError && wasRequestNotSent(error)).toBe(true);
  });

  it("leaves every other fatal as the session raised it", async () => {
    const failure = sendFailure("UNAUTHORIZED");

    expect(await rejectionOf(failure)).toBe(failure);
  });
});

describe("a stream that ends on the host-has-a-key terminal", () => {
  it("reports the ordinary closed-session failure, with no key code or wording", () => {
    let handler: ((status: "closed", reason: StreamCloseReason | null) => void) | null = null;
    const inner = {
      ...createInertStreamSession("test"),
      onStatusChange: (
        listener: (status: "closed", reason: StreamCloseReason | null) => void,
      ) => {
        handler = listener;
      },
    };
    const client = new RemoteStreamClient(
      { subscribeWithParamsProvider: () => inner } as never,
    );
    const reasons: Array<StreamCloseReason | null> = [];
    client
      .subscribeWithParamsProvider("s" as never, (() => ({})) as never)
      .onStatusChange((_status, reason) => reasons.push(reason));

    handler?.("closed", { kind: "fatalError", details: KEY_FATAL, signInVerdict: null });

    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatchObject({
      kind: "fatalError",
      details: { code: "RPC_ERROR", reason: "Remote session is closed" },
    });
    expect(JSON.stringify(reasons[0])).not.toContain("HOST_HAS_PQ_KEY");
  });

  it("passes another fatal on unchanged", () => {
    let handler: ((status: "closed", reason: StreamCloseReason | null) => void) | null = null;
    const inner = {
      ...createInertStreamSession("test"),
      onStatusChange: (
        listener: (status: "closed", reason: StreamCloseReason | null) => void,
      ) => {
        handler = listener;
      },
    };
    const client = new RemoteStreamClient(
      { subscribeWithParamsProvider: () => inner } as never,
    );
    const reasons: Array<StreamCloseReason | null> = [];
    client
      .subscribeWithParamsProvider("s" as never, (() => ({})) as never)
      .onStatusChange((_status, reason) => reasons.push(reason));
    const other: StreamCloseReason = {
      kind: "fatalError",
      details: { ...KEY_FATAL, code: "UNAUTHORIZED" },
      signInVerdict: null,
    };

    handler?.("closed", other);

    expect(reasons).toEqual([other]);
  });
});
