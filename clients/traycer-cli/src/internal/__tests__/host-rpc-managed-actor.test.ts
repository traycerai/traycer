import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createLocalGrantRpcSocketFactory,
  type LocalGrantRpcSocketFactory,
} from "../../../../shared/host-transport/__tests__/local-team-grant-test-support";
import { CLI_ERROR_CODES } from "../../runner/errors";
import { createCliWebSocketFactory } from "../cli-websocket";
import { resolveHostAuth } from "../host-auth";
import {
  callManagedHostRpcAsActor,
  hostRpcWroteNoRequest,
  isManagedDoorRefusal,
  PLAIN_DISPATCH,
} from "../host-rpc";
import { readManagedHostCredential } from "../managed-host-auth";

// A send pinned to an actor: it opens only while the stored credential still
// acts for the account the door confirmed, and says whether a request frame
// was written. A fake socket and a fake credential; no host or authn.

const ENDPOINT = { hostId: "host-1", websocketUrl: "ws://127.0.0.1:9/rpc" };
const ACTOR = "user-owner-1";

vi.mock("../cli-websocket", () => ({ createCliWebSocketFactory: vi.fn() }));
vi.mock("../host-auth", () => ({ resolveHostAuth: vi.fn() }));
vi.mock("../managed-host-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../managed-host-auth")>()),
  isManagedCliAuth: () => true,
  readManagedHostCredential: vi.fn(),
}));
vi.mock("../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../logger")>();
  return { ...actual, createCliLogger: () => actual.noopLogger };
});

function holdCredential(actorId: string | null): void {
  vi.mocked(readManagedHostCredential).mockResolvedValue({
    token: "header.payload.signature",
    expiresAtMs: Date.now() + 3_600_000,
    identity: { kind: "user", id: ACTOR, label: ACTOR },
    actorId,
  });
}

let peer: LocalGrantRpcSocketFactory;

beforeEach(() => {
  vi.resetAllMocks();
  peer = createLocalGrantRpcSocketFactory();
  vi.mocked(createCliWebSocketFactory).mockReturnValue(peer.factory);
  holdCredential(ACTOR);
});

afterEach(() => {
  expect(resolveHostAuth).not.toHaveBeenCalled();
});

function send() {
  return callManagedHostRpcAsActor(
    "providers.list",
    { native: null },
    ENDPOINT,
    ACTOR,
    PLAIN_DISPATCH,
  );
}

async function openAndAnswer(
  answer: (request: {
    readonly requestId: string;
    readonly method: string;
    readonly schemaVersion: { readonly major: number; readonly minor: number };
  }) => { readonly result: unknown } | { readonly code: string },
): Promise<void> {
  const socket = await peer.nextSocket();
  socket.fireOpen();
  const open = await socket.waitForFrame(
    (frame) => frame.kind === "open",
    undefined,
  );
  if (open.kind !== "open") throw new Error("Expected an open frame");
  socket.fireMessage({
    kind: "openAck",
    manifest: open.manifest,
    optionalManifest: open.optionalManifest,
    capabilities: [],
  });
  const request = await socket.waitForFrame(
    (frame) => frame.kind === "request",
    undefined,
  );
  if (request.kind !== "request") throw new Error("Expected a request");
  const given = answer(request);
  socket.fireMessage({
    kind: "response",
    requestId: request.requestId,
    method: request.method,
    schemaVersion: request.schemaVersion,
    result: "result" in given ? given.result : null,
    error: "code" in given ? { code: given.code, message: "refused" } : null,
  });
}

describe("callManagedHostRpcAsActor", () => {
  it("sends while the credential acts for the confirmed account", async () => {
    const sent = send();
    await openAndAnswer(() => ({ result: { providers: [] } }));

    await expect(sent).resolves.toMatchObject({ providers: [] });
  });

  it.each([
    ["another account", "user-rotated-1"],
    ["no account", null],
  ])(
    "dials nothing and says no request was written when the credential acts for %s",
    async (_name, actorId) => {
      holdCredential(actorId);

      const refusal = await send().then(
        () => null,
        (error: unknown) => error,
      );

      expect(refusal).toMatchObject({ code: CLI_ERROR_CODES.AUTH_REJECTED });
      expect(hostRpcWroteNoRequest(refusal)).toBe(true);
      expect(peer.sockets).toHaveLength(0);
    },
  );

  it("says no request was written when the credential cannot be read", async () => {
    const failure = new Error("credential unreadable");
    vi.mocked(readManagedHostCredential).mockRejectedValue(failure);

    const refusal = await send().then(
      () => null,
      (error: unknown) => error,
    );

    expect(refusal).toBe(failure);
    expect(hostRpcWroteNoRequest(refusal)).toBe(true);
    expect(peer.sockets).toHaveLength(0);
  });

  it.each(["MANAGED_NOT_AVAILABLE", "VERB_NOT_ALLOWED"])(
    "marks the door's %s refusal of the method",
    async (code) => {
      const sent = send();
      const refusal = sent.then(
        () => null,
        (error: unknown) => error,
      );
      await openAndAnswer(() => ({ code }));

      expect(isManagedDoorRefusal(await refusal)).toBe(true);
    },
  );

  it("does not mark any other refusal as the door's", async () => {
    const refusal = send().then(
      () => null,
      (error: unknown) => error,
    );
    await openAndAnswer(() => ({ code: "INTERNAL_ERROR" }));

    expect(isManagedDoorRefusal(await refusal)).toBe(false);
  });
});
