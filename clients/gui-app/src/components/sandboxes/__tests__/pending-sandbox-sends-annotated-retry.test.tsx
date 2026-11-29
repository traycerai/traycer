import { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import type {
  IWebSocketFactory,
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketLike,
  WebSocketMessageEvent,
  WebSocketOpenEvent,
} from "@traycer-clients/shared/host-transport/ws-factory";
import { WsRpcClient } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import {
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
} from "@traycer/protocol/framework/index";
import {
  clientFrameSchema,
  type ClientFrame,
  type ClientOpenFrame,
  type ClientRequestFrame,
  type HostOpenAckFrame,
} from "@traycer/protocol/framework/ws-protocol";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { returnPendingSandboxMessage } from "@/lib/sandboxes/pending-sandbox-send";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  CODEX_READY,
  SANDBOX_HOST,
  SEEDED,
  SEND_ID,
  answerHost,
  mocks,
  mount,
  seed,
  settleAsyncWork,
} from "./pending-sandbox-send-fixture";

/**
 * An annotated create goes out on a host that serves `epic.createChat@1.5` and
 * its reply is lost. The person reconnects to a host that serves only `@1.4`
 * and presses Retry. The create mutation is the real one over a real
 * `WsRpcClient`; only the socket is fake.
 */

class RecordingSocket implements WebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly sent: ClientFrame[] = [];

  send(data: string): void {
    this.sent.push(clientFrameSchema.parse(JSON.parse(data)));
  }

  close(): void {}

  open(): void {
    this.onopen?.({ type: "open" });
  }

  receive(frame: HostOpenAckFrame): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  drop(): void {
    this.onclose?.({ code: 1006, reason: "peer-dropped", wasClean: false });
  }

  createRequests(): ClientRequestFrame[] {
    return this.sent.filter(
      (frame): frame is ClientRequestFrame =>
        frame.kind === "request" && frame.method === "epic.createChat",
    );
  }
}

/** A host that serves everything the client asked for, `epic.createChat` at `minor`. */
function ackServing(open: ClientOpenFrame, minor: number): HostOpenAckFrame {
  return {
    kind: "openAck",
    manifest: { ...open.manifest, "epic.createChat": { major: 1, minor } },
    ...(open.optionalManifest === undefined
      ? {}
      : { optionalManifest: open.optionalManifest }),
    capabilities: [
      UNARY_CAPABILITY_IDEMPOTENCY_KEY,
      UNARY_CAPABILITY_PERSISTENT_SESSION,
    ],
  };
}

function socketFactory(): {
  readonly factory: IWebSocketFactory;
  readonly sockets: RecordingSocket[];
} {
  const sockets: RecordingSocket[] = [];
  return {
    sockets,
    factory: {
      create(): WebSocketLike {
        const socket = new RecordingSocket();
        sockets.push(socket);
        return socket;
      },
    },
  };
}

const CARD = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "canvas-card",
  source: {
    kind: "canvas",
    artifactId: "artifact-1",
    boardPath: "boards/home.html",
    canvasPage: null,
    artifactTitle: "Study",
  },
  capturedAt: 1,
  comment: "note",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: null,
  imageHash: null,
});

/** Brings one dialed socket through its handshake, serving `minor`. */
async function handshake(
  sockets: RecordingSocket[],
  index: number,
  minor: number,
): Promise<RecordingSocket> {
  await waitFor(() => expect(sockets).toHaveLength(index + 1));
  const socket = sockets[index];
  socket.open();
  await waitFor(() =>
    expect(socket.sent.some((frame) => frame.kind === "open")).toBe(true),
  );
  const open = socket.sent.find(
    (frame): frame is ClientOpenFrame => frame.kind === "open",
  );
  if (open === undefined) throw new Error("expected the open frame");
  socket.receive(ackServing(open, minor));
  return socket;
}

/** The claim as storage holds it, which is what a reload would find. */
function durableClaim(): {
  readonly input: unknown;
  readonly status: unknown;
} | null {
  const raw = window.localStorage.getItem(
    recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), SEND_ID),
  );
  if (raw === null) throw new Error("expected the persisted pending send");
  const record: unknown = JSON.parse(raw);
  const dispatch =
    typeof record === "object" && record !== null && "dispatch" in record
      ? record.dispatch
      : null;
  if (typeof dispatch !== "object" || dispatch === null) return null;
  return {
    input: "input" in dispatch ? dispatch.input : null,
    status: "status" in dispatch ? dispatch.status : null,
  };
}

describe("a pending annotated Send whose create reply was lost", () => {
  it("is not created again after a reconnect to a host below epic.createChat@1.5, and keeps its claim and its return fence", async () => {
    const { factory, sockets } = socketFactory();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    let issued = 0;
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === SANDBOX_HOST
          ? { ...mockLocalHostEntry, hostId: SANDBOX_HOST }
          : null,
      messenger: new WsRpcClient<HostRpcRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: hostRpcRegistry,
        requestId: () => {
          issued += 1;
          return `req-${String(issued)}`;
        },
        webSocketFactory: factory,
        dialTimeoutMs: 5_000,
        frameTimeoutMs: 5_000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        identity: {
          userId: "user-1",
          username: "user-1",
          providerHandle: null,
        },
        origin: "renderer",
      }),
    );
    mocks.realMutations = true;
    mocks.realClients.set(
      SANDBOX_HOST,
      spine.createRequester({ ...mockLocalHostEntry, hostId: SANDBOX_HOST }),
    );
    seed({
      ...SEEDED,
      send: {
        request: {
          kind: "chat",
          parentId: null,
          placement: null,
          browserAnnotations: [CARD],
        },
      },
    });
    // The first connection served 1.5, which is what lets the claim be made.
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();

    // The create leaves at 1.5, carrying the card, and its reply never comes.
    const first = await handshake(sockets, 0, 5);
    await waitFor(() => expect(first.createRequests()).toHaveLength(1));
    first.drop();
    await waitFor(() =>
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch,
      ).toMatchObject({ status: "uncertain" }),
    );
    const claim = durableClaim();
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID].dispatch,
    ).toMatchObject({
      status: "uncertain",
    });

    // The next connection serves only 1.4: Retry must not put a create on it.
    fireEvent.click(
      await screen.findByTestId("pending-sandbox-dispatch-retry"),
    );
    const second = await handshake(sockets, 1, 4);
    await settleAsyncWork();

    expect(first.createRequests()).toHaveLength(1);
    expect(second.createRequests()).toHaveLength(0);
    expect(durableClaim()).toEqual(claim);
    expect(claim?.status).toBe("uncertain");
    // The original claim still fences a return of the message.
    expect(
      await returnPendingSandboxMessage(SEND_ID, false, true, undefined),
    ).toEqual({
      kind: "dispatching",
    });
  });
});
