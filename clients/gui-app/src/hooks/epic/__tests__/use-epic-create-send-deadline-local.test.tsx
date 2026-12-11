import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clientFrameSchema,
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
  type ClientFrame,
} from "@traycer/protocol/framework/ws-protocol";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { HostRequestCoordinator } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  createRetryingMessenger,
  DEFAULT_TRANSPORT_RETRY_POLICY,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { createWhatwgWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-ws-factory";
import { WsRpcClient } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { FakeNativeWebSocket } from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import { z } from "zod";
import { toast } from "sonner";
import { buildOverviewManagement } from "@/components/settings/panels/__tests__/host-overview-test-support";
import { createLocalMaintenanceFallbackClient } from "@/lib/host/local-maintenance-fallback-client";
import { Analytics } from "@/lib/analytics";
import {
  mountCreate,
  openDeadlineWindow,
  type DeadlineWindow,
} from "./landing-send-deadline.fixture";

/**
 * A landing Send's `epic.create` past its deadline, on this computer's socket
 * transport: no further attempt is written, and one already written is left
 * alone. Only the platform `WebSocket` is faked.
 */

/** Longer than any deadline here, so no transport timer decides a case. */
const TRANSPORT_TIMEOUT_MS = 600_000;

const ONE_SHOT = [UNARY_CAPABILITY_IDEMPOTENCY_KEY];
const PERSISTENT = [
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
];

const createParams = z.object({
  epic: z.object({ id: z.string() }),
  owner: z
    .object({ kind: z.literal("team"), teamId: z.string() })
    .optional(),
});

function framesOn(socket: FakeNativeWebSocket): ClientFrame[] {
  return socket.sent.map(
    (raw) => clientFrameSchema.parse(JSON.parse(raw)) as ClientFrame,
  );
}

function requestsOn(socket: FakeNativeWebSocket) {
  return framesOn(socket).flatMap((frame) =>
    frame.kind === "request" ? [frame] : [],
  );
}

/** The epic of every `epic.create` written on any socket, in socket order. */
function writtenCreates(): string[] {
  return FakeNativeWebSocket.instances.flatMap((socket) =>
    requestsOn(socket)
      .filter((frame) => frame.method === "epic.create")
      .map((frame) => createParams.parse(frame.params).epic.id),
  );
}

async function socketAt(index: number): Promise<FakeNativeWebSocket> {
  await vi.waitFor(() => {
    expect(FakeNativeWebSocket.instances.length).toBeGreaterThan(index);
  });
  return FakeNativeWebSocket.instances[index];
}

/** The platform opens the socket; the client writes its `open` frame. */
async function connect(socket: FakeNativeWebSocket): Promise<void> {
  socket.fireOpen();
  await vi.waitFor(() => {
    expect(socket.sent.length).toBeGreaterThan(0);
  });
}

/** The host admits the socket, serving what the client offered. */
function acknowledge(
  socket: FakeNativeWebSocket,
  capabilities: readonly string[],
): void {
  const open = framesOn(socket)[0];
  if (open.kind !== "open") throw new Error("expected the open frame first");
  socket.fireMessage(
    JSON.stringify({
      kind: "openAck",
      manifest: open.manifest,
      optionalManifest: open.optionalManifest,
      capabilities,
    }),
  );
}

function answerCreate(socket: FakeNativeWebSocket, epicId: string): void {
  const request = requestsOn(socket).find(
    (frame) =>
      frame.method === "epic.create" &&
      createParams.parse(frame.params).epic.id === epicId,
  );
  if (request === undefined) throw new Error("no create to answer");
  socket.fireMessage(
    JSON.stringify({
      kind: "response",
      requestId: request.requestId,
      method: request.method,
      schemaVersion: request.schemaVersion,
      result: { roomInfo: null, task: null, initialTurnStarted: null },
      error: null,
    }),
  );
}

async function createWritten(count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(writtenCreates().length).toBeGreaterThanOrEqual(count);
  });
}

let desktop: DeadlineWindow;
let transport: WsRpcClient<HostRpcRegistry>;
let closeCreate: (() => void) | null = null;

function mountLocal(
  sleep: (ms: number) => Promise<void>,
  beforeMutationStart: (() => Promise<void>) | undefined = undefined,
  decorateClient: (
    client: HostClient<HostRpcRegistry>,
  ) => HostClient<HostRpcRegistry> = (client) => client,
) {
  const mounted = mountCreate(
    createRetryingMessenger<HostRpcRegistry>(transport, {
      ...DEFAULT_TRANSPORT_RETRY_POLICY,
      sleep,
    }),
    desktop.captureDeadline,
    beforeMutationStart,
    decorateClient,
  );
  closeCreate = mounted.close;
  return mounted;
}

describe("a landing Send's create at its deadline, on the local transport", () => {
  beforeEach(async () => {
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    desktop = await openDeadlineWindow();
    let requests = 0;
    transport = new WsRpcClient<HostRpcRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostRpcRegistry,
      requestId: () => `request-${(requests += 1)}`,
      webSocketFactory: createWhatwgWebSocketFactory(),
      dialTimeoutMs: TRANSPORT_TIMEOUT_MS,
      frameTimeoutMs: TRANSPORT_TIMEOUT_MS,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
  });

  afterEach(async () => {
    cleanup();
    closeCreate?.();
    closeCreate = null;
    transport.releaseIdleLocalSessions();
    // Gives back any slot of the process-wide dial gate still held.
    for (const socket of FakeNativeWebSocket.instances)
      socket.fireClose(1000, "test-over");
    FakeNativeWebSocket.instances.length = 0;
    resetNegotiatedManifests();
    await desktop.close();
    vi.unstubAllGlobals();
  });

  it("uses the press-time deadline if TanStack waits in onMutate before mutationFn", async () => {
    const enteredOnMutate = Promise.withResolvers<void>();
    const resumeOnMutate = Promise.withResolvers<void>();
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      async () => {
        enteredOnMutate.resolve();
        await resumeOnMutate.promise;
      },
    );
    await desktop.stamp("epic-held-before-mutationFn");
    const deadline = desktop.captureDeadline("epic-held-before-mutationFn");
    if (deadline === null || deadline.signal === undefined)
      throw new Error("expected the stamped deadline signal");

    const create = app.create("epic-held-before-mutationFn", deadline);
    await enteredOnMutate.promise;
    expect(deadline.signal.aborted).toBe(false);
    expect(FakeNativeWebSocket.instances).toHaveLength(0);

    await desktop.passDeadline("epic-held-before-mutationFn");
    resumeOnMutate.resolve();
    await create;

    expect(writtenCreates()).toEqual([]);
    expect(FakeNativeWebSocket.instances).toHaveLength(0);
  });

  it("revokes a create when a complete terminal view arrives during stamp IPC", async () => {
    const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
    await desktop.stampAndSettleDuringStamp(
      "epic-settled-during-stamp",
      (stamp) =>
        desktop.settleFromSibling(
          "draft-epic-settled-during-stamp",
          stamp,
          "deadline-given-up",
        ),
    );
    const deadline = desktop.captureDeadline("epic-settled-during-stamp");
    if (deadline === null) throw new Error("expected the press-time deadline");
    expect(deadline.pastDeadline()).toBe(true);

    await app.create("epic-settled-during-stamp", deadline);

    expect(writtenCreates()).toEqual([]);
    expect(FakeNativeWebSocket.instances).toHaveLength(0);
  });

  it("revokes a held create after sibling settlement at the monotonic cutoff despite wall-clock rollback", async () => {
    const enteredOnMutate = Promise.withResolvers<void>();
    const resumeOnMutate = Promise.withResolvers<void>();
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      async () => {
        enteredOnMutate.resolve();
        await resumeOnMutate.promise;
      },
    );
    const stamp = await desktop.stamp("epic-settled-after-rollback");
    const deadline = desktop.captureDeadline("epic-settled-after-rollback");
    if (deadline === null || deadline.signal === undefined)
      throw new Error("expected the press-time deadline signal");
    const create = app.create("epic-settled-after-rollback", deadline);
    await enteredOnMutate.promise;

    const startedAt = performance.now();
    const monotonic = vi
      .spyOn(performance, "now")
      .mockReturnValue(startedAt);
    const remaining =
      stamp.sentAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now();
    const deadlineAt = stamp.sentAt + HELD_LANDING_SEND_DEADLINE_MS;
    try {
      vi.setSystemTime(deadlineAt);
      monotonic.mockReturnValue(startedAt + remaining);
      expect(deadline.signal.aborted).toBe(false);
      vi.setSystemTime(deadlineAt - 1);
      expect(deadline.pastDeadline()).toBe(true);

      desktop.settleFromSibling(
        "draft-epic-settled-after-rollback",
        stamp,
        "deadline-given-up",
      );
      resumeOnMutate.resolve();
      await create;
    } finally {
      resumeOnMutate.resolve();
      monotonic.mockRestore();
    }

    expect(writtenCreates()).toEqual([]);
    expect(FakeNativeWebSocket.instances).toHaveLength(0);
  });

  it("preserves a create when a before-deadline Clear moves the stamp to clearedStamps", async () => {
    const enteredOnMutate = Promise.withResolvers<void>();
    const resumeOnMutate = Promise.withResolvers<void>();
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      async () => {
        enteredOnMutate.resolve();
        await resumeOnMutate.promise;
      },
    );
    await desktop.stamp("epic-cleared-before-deadline");
    const deadline = desktop.captureDeadline("epic-cleared-before-deadline");
    if (deadline === null) throw new Error("expected the press-time deadline");
    const create = app.create("epic-cleared-before-deadline", deadline);
    await enteredOnMutate.promise;

    await desktop.clear();
    expect(
      desktop.currentView()?.clearedStamps["draft-epic-cleared-before-deadline"]
        ?.epicId,
    ).toBe("epic-cleared-before-deadline");
    expect(deadline.pastDeadline()).toBe(false);
    resumeOnMutate.resolve();
    const socket = await socketAt(0);
    await connect(socket);
    acknowledge(socket, PERSISTENT);
    await createWritten(1);
    answerCreate(socket, "epic-cleared-before-deadline");
    await create;

    expect(writtenCreates()).toEqual(["epic-cleared-before-deadline"]);
  });

  it("does not treat a fresh-only view's missing stamp as terminal settlement", async () => {
    const enteredOnMutate = Promise.withResolvers<void>();
    const resumeOnMutate = Promise.withResolvers<void>();
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      async () => {
        enteredOnMutate.resolve();
        await resumeOnMutate.promise;
      },
    );
    const stamp = await desktop.stamp("epic-incomplete-view");
    const deadline = desktop.captureDeadline("epic-incomplete-view");
    if (deadline === null) throw new Error("expected the press-time deadline");
    const create = app.create("epic-incomplete-view", deadline);
    await enteredOnMutate.promise;

    desktop.holdCompleteEvidence();
    desktop.settleFromSibling(
      "draft-epic-incomplete-view",
      stamp,
      "deadline-given-up",
    );
    expect(desktop.authoritativeView()).toMatchObject({
      coverage: "fresh-only",
      stamps: {},
    });
    expect(deadline.pastDeadline()).toBe(false);
    expect(
      desktop.currentView()?.stamps["draft-epic-incomplete-view"]?.epicId,
    ).toBe("epic-incomplete-view");

    resumeOnMutate.resolve();
    const socket = await socketAt(0);
    await connect(socket);
    acknowledge(socket, PERSISTENT);
    await createWritten(1);
    answerCreate(socket, "epic-incomplete-view");
    await create;

    expect(writtenCreates()).toEqual(["epic-incomplete-view"]);
  });

  it("uses the team-owner request on the real transport and keeps its deadline guard", async () => {
    const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
    await desktop.stamp("epic-team-held");
    const teamOwner = { kind: "team", teamId: "team-17" } as const;
    const create = app.create("epic-team-held", undefined, teamOwner);
    const socket = await socketAt(0);
    await connect(socket);
    acknowledge(socket, ONE_SHOT);
    await createWritten(1);

    const createRequest = requestsOn(socket).find(
      (frame) => frame.method === "epic.create",
    );
    expect(createRequest).toBeDefined();
    expect(createParams.parse(createRequest?.params).owner).toEqual(teamOwner);

    await desktop.passDeadline("epic-team-held");
    await create;
    expect(writtenCreates()).toEqual(["epic-team-held"]);
    expect(socket.closed).toBeNull();
  });

  it("keeps a late create rejection out of onError through a maintenance-fallback client", async () => {
    let pastDeadline = false;
    const deadline = {
      signal: undefined,
      pastDeadline: () => pastDeadline,
    };
    const management = buildOverviewManagement({});
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      undefined,
      (client) =>
        createLocalMaintenanceFallbackClient({
          client,
          localHostId: mockLocalHostEntry.hostId,
          management,
        }),
    );
    const create = app.create("epic-late-rejection", deadline);
    const socket = await socketAt(0);
    await connect(socket);
    acknowledge(socket, PERSISTENT);
    await createWritten(1);

    const request = requestsOn(socket).find(
      (frame) =>
        frame.method === "epic.create" &&
        createParams.parse(frame.params).epic.id === "epic-late-rejection",
    );
    if (request === undefined) throw new Error("expected the create request");
    const toastError = vi.spyOn(toast, "error");
    const analyticsTrack = vi.spyOn(Analytics.getInstance(), "track");
    toastError.mockClear();
    analyticsTrack.mockClear();
    pastDeadline = true;
    socket.fireMessage(
      JSON.stringify({
        kind: "response",
        requestId: request.requestId,
        method: request.method,
        schemaVersion: request.schemaVersion,
        result: null,
        error: { code: "RPC_ERROR", message: "late create failure" },
      }),
    );
    await create;

    expect(writtenCreates()).toEqual(["epic-late-rejection"]);
    expect(toastError).not.toHaveBeenCalled();
    expect(analyticsTrack).not.toHaveBeenCalled();
    expect(management.maintenanceUpdateCheck).not.toHaveBeenCalled();
    expect(management.maintenanceDoctor).not.toHaveBeenCalled();
    expect(management.maintenanceInstallationInfo).not.toHaveBeenCalled();
    expect(management.maintenanceInstallVersion).not.toHaveBeenCalled();
  });

  it("drops a queued create after its captured deadline before the press can dispatch", async () => {
    const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
    await desktop.stamp("epic-queued");
    const firstCreate = app.create("epic-queued");
    const first = await socketAt(0);
    await connect(first);
    acknowledge(first, PERSISTENT);
    await createWritten(1);
    const queued = Promise.withResolvers<void>();
    const request = HostRequestCoordinator.prototype.request;
    vi.spyOn(HostRequestCoordinator.prototype, "request").mockImplementation(
      function (submission) {
        if (
          submission.method === "epic.create" &&
          createParams.parse(submission.params).epic.id === "epic-queued"
        )
          queued.resolve();
        return request.call(this, submission);
      },
    );
    const deadline = desktop.captureDeadline("epic-queued");
    if (deadline === null || deadline.signal === undefined)
      throw new Error("expected the queued create's deadline signal");
    expect(deadline.signal.aborted).toBe(false);
    const queuedCreate = app.create("epic-queued", deadline);
    await queued.promise;
    expect(writtenCreates()).toEqual(["epic-queued"]);

    await desktop.passDeadline("epic-queued");
    expect(deadline.pastDeadline()).toBe(true);
    const nextCreate = app.create("epic-next");
    answerCreate(first, "epic-queued");
    await createWritten(2);

    expect(writtenCreates()).toEqual(["epic-queued", "epic-next"]);
    answerCreate(first, "epic-next");
    await Promise.all([firstCreate, queuedCreate, nextCreate]);
  });

  it("writes no second attempt once the deadline passes during the retry's wait", async () => {
    const waiting = Promise.withResolvers<void>();
    const retry = Promise.withResolvers<void>();
    const app = mountLocal(() => {
      waiting.resolve();
      return retry.promise;
    });
    await desktop.stamp("epic-retried");
    const retriedCreate = app.create("epic-retried");
    // The dial fails before the host is reached, which the transport retries.
    (await socketAt(0)).fireClose(1006, "connection refused");
    await waiting.promise;

    await desktop.passDeadline("epic-retried");
    const nextCreate = app.create("epic-next");
    retry.resolve();
    await retriedCreate;
    const second = await socketAt(1);
    await connect(second);
    acknowledge(second, PERSISTENT);
    await createWritten(1);

    expect(writtenCreates()).toEqual(["epic-next"]);
    answerCreate(second, "epic-next");
    await nextCreate;
  });

  it("dials no one-shot socket for a create whose deadline passed before its dial", async () => {
    const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
    await desktop.stamp("epic-undialled");
    // Another call is finding out what the host serves; the create waits for it.
    void app.client.request("host.status", {}).catch(() => undefined);
    const discovering = await socketAt(0);
    await connect(discovering);
    const undialledCreate = app.create("epic-undialled");
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeNativeWebSocket.instances).toHaveLength(1);

    await desktop.passDeadline("epic-undialled");
    await undialledCreate;
    const nextCreate = app.create("epic-next");
    // A host with no persistent session: every call dials its own socket.
    acknowledge(discovering, ONE_SHOT);
    const dialled = await socketAt(1);
    await connect(dialled);
    acknowledge(dialled, ONE_SHOT);
    await createWritten(1);

    expect(writtenCreates()).toEqual(["epic-next"]);
    expect(FakeNativeWebSocket.instances).toHaveLength(2);
    answerCreate(dialled, "epic-next");
    await nextCreate;
  });

  it("writes nothing on a one-shot socket whose deadline passed before the host admitted it", async () => {
    const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
    await desktop.stamp("epic-unadmitted");
    const unadmittedCreate = app.create("epic-unadmitted");
    const socket = await socketAt(0);
    await connect(socket);

    await desktop.passDeadline("epic-unadmitted");
    acknowledge(socket, ONE_SHOT);
    await vi.waitFor(() => {
      expect(socket.closed !== null || writtenCreates().length > 0).toBe(true);
    });

    expect(writtenCreates()).toEqual([]);
    await unadmittedCreate;
  });

  it("writes nothing on a persistent session whose deadline passed before the write", async () => {
    const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
    await desktop.stamp("epic-unwritten");
    void app.client.request("host.status", {}).catch(() => undefined);
    const session = await socketAt(0);
    await connect(session);
    const unwrittenCreate = app.create("epic-unwritten");
    await vi.advanceTimersByTimeAsync(0);

    await desktop.passDeadline("epic-unwritten");
    await unwrittenCreate;
    const nextCreate = app.create("epic-next");
    acknowledge(session, PERSISTENT);
    await createWritten(1);

    expect(writtenCreates()).toEqual(["epic-next"]);
    expect(FakeNativeWebSocket.instances).toHaveLength(1);
    answerCreate(session, "epic-next");
    await nextCreate;
  });

  it.each([
    ["persistent session", PERSISTENT],
    ["one-shot socket", ONE_SHOT],
  ] as const)(
    "leaves a create already written on a %s alone when its deadline passes",
    async (_path, capabilities) => {
      const app = mountLocal(DEFAULT_TRANSPORT_RETRY_POLICY.sleep);
      await desktop.stamp("epic-written");
      const writtenCreate = app.create("epic-written");
      const socket = await socketAt(0);
      await connect(socket);
      acknowledge(socket, capabilities);
      await createWritten(1);

      await desktop.passDeadline("epic-written");
      await vi.advanceTimersByTimeAsync(0);
      await writtenCreate;

      expect(framesOn(socket).map((frame) => frame.kind)).toEqual([
        "open",
        "request",
      ]);
      expect(socket.closed).toBeNull();
    },
  );
});
