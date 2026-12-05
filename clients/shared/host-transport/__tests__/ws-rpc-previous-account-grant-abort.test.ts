import { afterEach, describe, expect, it, vi } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { MutableBearerLease } from "../../auth/bearer-source";
import { mockLocalHostEntry } from "../../host-client/mock/mock-host-directory";
import { NO_TRANSPORT_EVIDENCE } from "../../host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "../../test-fixtures/client-identity";
import { SESSION_GRANT_REQUIRED } from "../local-open-auth";
import { resetNegotiatedManifests } from "../negotiated-manifest-registry";
import { WsRpcClient } from "../ws-rpc-client";
import { createLocalGrantRpcSocketFactory } from "./local-team-grant-test-support";

describe("WsRpcClient previous-account grant retry", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetNegotiatedManifests();
  });

  it("uses a host token for a read after a ready team computer refuses the probe", async () => {
    const { factory, nextSocket } = createLocalGrantRpcSocketFactory();
    const signIn = new MutableBearerLease("sign-in", "person");
    const hostBearer = new MutableBearerLease("host-token", "person");
    const hostBearerFor = vi.fn(async () => hostBearer);
    const client = new WsRpcClient({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostRpcRegistry,
      requestId: () => "team-read",
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
      previousAccountAuth: () => ({
        authnBaseUrl: "https://authn.test",
        bearer: signIn,
      }),
      hostBearerFor,
    });
    const pending = client.request(
      "host.previousAccount.read",
      {},
      {
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
        authority: {
          endpoint: {
            hostId: mockLocalHostEntry.hostId,
            websocketUrl: mockLocalHostEntry.websocketUrl,
          },
          bearer: new MutableBearerLease("", "person"),
          abortSignal: new AbortController().signal,
        },
      },
    );
    const probe = await nextSocket();
    probe.fireOpen();
    await probe.waitForFrame((frame) => frame.kind === "open", undefined);
    probe.fireMessage({
      kind: "fatalError",
      details: {
        code: "UNAUTHORIZED",
        reason: "invalid grant",
        doorReason: "not_admitted",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    const socket = await nextSocket();
    socket.fireOpen();
    const open = await socket.waitForFrame(
      (frame) => frame.kind === "open",
      undefined,
    );
    if (open.kind !== "open") throw new Error("expected open");
    expect(open.token).toBe("host-token");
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
    if (request.kind !== "request") throw new Error("expected request");
    socket.fireMessage({
      kind: "response",
      requestId: request.requestId,
      method: request.method,
      schemaVersion: request.schemaVersion,
      result: { held: false },
      error: null,
    });
    await expect(pending).resolves.toEqual({ held: false });
    expect(hostBearerFor).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "sends no grant mint after cancellation (empty host bearer: %s)",
    async (emptyHostBearer) => {
      const authnFetch = vi.fn(async () => new Response(null, { status: 500 }));
      vi.stubGlobal("fetch", authnFetch);
      const { factory, nextSocket } = createLocalGrantRpcSocketFactory();
      const abort = new AbortController();
      const reason = new Error("caller cancelled");
      let probeRefused = false;
      const bearer = new MutableBearerLease(
        "user-bearer",
        "previous-account-grant-user",
      );
      const client = new WsRpcClient({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: hostRpcRegistry,
        requestId: () => "req-previous-account-grant",
        webSocketFactory: factory,
        dialTimeoutMs: 1000,
        frameTimeoutMs: 1000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
        previousAccountAuth: () => {
          if (probeRefused) abort.abort(reason);
          return { authnBaseUrl: "https://authn.test", bearer };
        },
      });

      const socketPromise = nextSocket();
      const pending = client.request(
        "host.previousAccount.read",
        {},
        {
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
          idempotencyKey: null,
          authority: {
            endpoint: {
              hostId: mockLocalHostEntry.hostId,
              websocketUrl: mockLocalHostEntry.websocketUrl,
            },
            bearer: emptyHostBearer
              ? { identity: bearer.identity, getBearerToken: () => "" }
              : bearer,
            abortSignal: abort.signal,
          },
        },
      );
      const socket = await socketPromise;
      const openWait = socket.waitForFrame(
        (frame) => frame.kind === "open",
        undefined,
      );
      socket.fireOpen();
      await openWait;
      probeRefused = true;
      socket.fireMessage({
        kind: "fatalError",
        details: {
          code: SESSION_GRANT_REQUIRED,
          reason: "session grant required",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });

      await expect(pending).rejects.toBe(reason);
      expect(authnFetch).not.toHaveBeenCalled();
    },
  );
});
