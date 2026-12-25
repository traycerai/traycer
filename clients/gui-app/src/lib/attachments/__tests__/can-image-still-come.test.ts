import { describe, expect, it } from "vitest";

import { StaleHostBindingAuthorityError } from "@traycer-clients/shared/host-client/host-binding-authority-error";
import { CLIENT_PREFLIGHT_REQUEST_ID } from "@traycer-clients/shared/host-client/host-client";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import {
  HostAuthoritySupersededError,
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";

import {
  canImageStillCome,
  ImageSourceNotReadyError,
} from "@/lib/attachments/can-image-still-come";

const REFUSED_CONNECTION: FatalErrorDetails = {
  code: "UNAUTHORIZED",
  reason: "Host access was revoked",
  incompatibleMethods: null,
  upgradeGuidance: null,
};

function failure(requestId: string, fatalDetails: FatalErrorDetails | null) {
  return {
    code: "RPC_ERROR" as const,
    message: "The read failed.",
    requestId,
    method: "epic.readChatAttachment",
    fatalDetails,
  };
}

describe("canImageStillCome", () => {
  it.each([
    ["nobody can be asked yet", new ImageSourceNotReadyError()],
    [
      "the app doesn't list the computer",
      new HostRpcError(failure(CLIENT_PREFLIGHT_REQUEST_ID, null)),
    ],
    [
      "the computer's address changes",
      new StaleHostBindingAuthorityError("host-1"),
    ],
    ["the session is renewed", new HostAuthoritySupersededError()],
    [
      "another read takes its place",
      new HostRequestControlFlowError("request-superseded"),
    ],
    [
      "the connection drops",
      new HostTransportFailureError(failure("request-1", null)),
    ],
    [
      "the computer asks to try again",
      new RetryableTransportError({
        ...failure("request-1", { ...REFUSED_CONNECTION, retryable: true }),
        replaySafetyFromKey: false,
      }),
    ],
    [
      "the computer refuses a new connection",
      new HostTransportFailureError(failure("request-1", REFUSED_CONNECTION)),
    ],
    [
      "the computer can't tell because its own read failed",
      new HostRpcError(failure("request-1", null)),
    ],
    [
      "the computer turns the person away at the door",
      new HostRpcError({
        ...failure("request-1", { ...REFUSED_CONNECTION, code: "FORBIDDEN" }),
        code: "FORBIDDEN",
      }),
    ],
    [
      "the computer refuses the connection of a running read",
      new HostRpcError(failure("request-1", REFUSED_CONNECTION)),
    ],
  ])("is true while %s", (_name, error) => {
    expect(canImageStillCome(error)).toBe(true);
  });

  it.each([
    ["it isn't there", new Error("Image attachment abc unavailable")],
    [
      "the person may not read it",
      new HostRpcError({ ...failure("request-1", null), code: "FORBIDDEN" }),
    ],
  ])("is false once the computer has answered that %s", (_name, error) => {
    expect(canImageStillCome(error)).toBe(false);
  });
});
