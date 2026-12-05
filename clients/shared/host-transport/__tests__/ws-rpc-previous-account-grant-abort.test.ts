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
