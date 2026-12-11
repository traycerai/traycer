import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clientFrameSchema,
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
  type ClientFrame,
} from "@traycer/protocol/framework/ws-protocol";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import {
  HostRequestCoordinator,
  type HostRequestSubmission,
} from "@traycer-clients/shared/host-client/host-request-coordinator";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  createRetryingMessenger,
  DEFAULT_TRANSPORT_RETRY_POLICY,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { createWhatwgWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-ws-factory";
import { WsRpcClient } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { FakeNativeWebSocket } from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import { z } from "zod";
import { toast } from "sonner";
import { buildOverviewManagement } from "@/components/settings/panels/__tests__/host-overview-test-support";
import { createLocalMaintenanceFallbackClient } from "@/lib/host/local-maintenance-fallback-client";
import { Analytics } from "@/lib/analytics";
import type { LandingSendsView } from "@traycer-clients/shared/landing-send-operations";
import {
  mountCreate,
  openDeadlineWindow,
  openDeadlineWindowWithStartupIndexHeld,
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
    .nullable()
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

function isCoordinatorRequest(
  value: unknown,
): value is HostRequestCoordinator<HostRpcRegistry>["request"] {
  return typeof value === "function";
}

function mountLocal(
  sleep: (ms: number) => Promise<void>,
  beforeMutationStart: (() => Promise<void>) | undefined,
  decorateRequester:
    | ((client: HostClient<HostRpcRegistry>) => HostClient<HostRpcRegistry>)
    | undefined,
) {
  const mounted = mountCreate(
    createRetryingMessenger<HostRpcRegistry>(transport, {
      ...DEFAULT_TRANSPORT_RETRY_POLICY,
      sleep,
    }),
    beforeMutationStart,
    decorateRequester,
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
      undefined,
    );
    await desktop.stamp("epic-held-before-mutationFn");
    const deadline = desktop.captureDeadline("epic-held-before-mutationFn");
    if (deadline === null)
      throw new Error("expected the stamped deadline signal");
    const signal = deadline.signal;
    if (signal === undefined)
      throw new Error("expected the stamped Send's waiter signal");

    const create = app.create("epic-held-before-mutationFn", deadline, null);
    await enteredOnMutate.promise;
    expect(signal.aborted).toBe(false);
    expect(FakeNativeWebSocket.instances).toHaveLength(0);

    await desktop.passDeadline("epic-held-before-mutationFn");
    resumeOnMutate.resolve();
    await create;

    expect(writtenCreates()).toEqual([]);
    expect(FakeNativeWebSocket.instances).toHaveLength(0);
  });

  it("keeps an expired Send past its deadline after its timer fires and the clock rolls back", async () => {
    const epicId = "epic-timer-expired-clock-rollback";
    await desktop.stamp(epicId);
    const deadline = desktop.captureDeadline(epicId);
    if (deadline === null) throw new Error("expected the stamped Send");
    const signal = deadline.signal;
    if (signal === undefined)
      throw new Error("expected the stamped Send's waiter signal");
    const deadlineAt = desktop.deadlineAt(epicId);
    if (deadlineAt === null) throw new Error("expected the Send deadline");

    await desktop.passDeadline(epicId);
    expect(signal.aborted).toBe(true);
    vi.setSystemTime(deadlineAt - 1);

    expect(deadline.pastDeadline()).toBe(true);
  });

  it("keeps an observed wall-clock expiry after the clock rolls back before its timer fires", async () => {
    const epicId = "epic-wall-expired-clock-rollback";
    await desktop.stamp(epicId);
    const deadline = desktop.captureDeadline(epicId);
    if (deadline === null) throw new Error("expected the stamped Send");
    const signal = deadline.signal;
    if (signal === undefined)
      throw new Error("expected the stamped Send's waiter signal");
    const deadlineAt = desktop.deadlineAt(epicId);
    if (deadlineAt === null) throw new Error("expected the Send deadline");
    expect(signal.aborted).toBe(false);

    vi.setSystemTime(deadlineAt);
    expect(deadline.pastDeadline()).toBe(true);
    expect(signal.aborted).toBe(false);

    vi.setSystemTime(deadlineAt - 1);
    expect(deadline.pastDeadline()).toBe(true);
    expect(signal.aborted).toBe(false);
  });

  it("closes dispatch when a complete terminal view arrives during stamp IPC before subscription", async () => {
    const epicId = "epic-terminal-during-stamp";
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      undefined,
      undefined,
    );
    let terminalView: LandingSendsView | null = null;
    await desktop.stampAndSettleDuringStamp(epicId, (stamp) => {
      desktop.settleFromSibling(
        `draft-${epicId}`,
        stamp,
        "deadline-given-up",
      );
      const view = desktop.currentView();
      if (view === null) throw new Error("expected the terminal landing view");
      terminalView = view;
    });
    const deadline = desktop.captureDeadline(epicId);
    if (deadline === null) throw new Error("expected the captured attempt");
    expect(desktop.authoritativeView().stamps[`draft-${epicId}`]).toBeUndefined();
    if (terminalView === null)
      throw new Error("expected the captured terminal landing view");
    expect(terminalView.stamps[`draft-${epicId}`]).toBeUndefined();
    expect(desktop.currentView()?.stamps[`draft-${epicId}`]).toBeUndefined();
    expect(deadline.signal).toBeUndefined();
    expect(deadline.pastDeadline()).toBe(false);
    expect(deadline.canDispatch()).toBe(false);

    await app.create(epicId, deadline, null);

    expect(writtenCreates()).toEqual([]);
    expect(FakeNativeWebSocket.instances).toHaveLength(0);
  });

  it("closes a held dispatch after sibling settlement across monotonic cutoff and wall-clock rollback", async () => {
    const epicId = "epic-terminal-after-clock-rollback";
    const enteredOnMutate = Promise.withResolvers<void>();
    const resumeOnMutate = Promise.withResolvers<void>();
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      async () => {
        enteredOnMutate.resolve();
        await resumeOnMutate.promise;
      },
      undefined,
    );
    await desktop.stamp(epicId);
    const deadline = desktop.captureDeadline(epicId);
    if (deadline === null) throw new Error("expected the captured attempt");
    const signal = deadline.signal;
    if (signal === undefined)
      throw new Error("expected the stamped Send's waiter signal");
    const deadlineAt = desktop.deadlineAt(epicId);
    if (deadlineAt === null) throw new Error("expected the Send deadline");
    const create = app.create(epicId, deadline, null);
    await enteredOnMutate.promise;

    const monotonicStart = performance.now();
    const monotonic = vi
      .spyOn(performance, "now")
      .mockReturnValue(monotonicStart);
    try {
      vi.setSystemTime(deadlineAt);
      monotonic.mockReturnValue(
        monotonicStart + (deadlineAt - Date.now() + 5_000),
      );
      expect(signal.aborted).toBe(false);
      vi.setSystemTime(deadlineAt - 1);
      expect(deadline.pastDeadline()).toBe(true);

      const stampView = desktop.authoritativeView();
      const stamp = Object.entries(stampView.stamps).find(
        ([draftId]) => draftId === `draft-${epicId}`,
      )?.[1];
      if (stamp === undefined) throw new Error("expected main's saved stamp");
      desktop.settleFromSibling(`draft-${epicId}`, stamp, "deadline-given-up");
      expect(deadline.canDispatch()).toBe(false);
      resumeOnMutate.resolve();
      await create;
    } finally {
      resumeOnMutate.resolve();
      monotonic.mockRestore();
    }

    expect(writtenCreates()).toEqual([]);
    expect(FakeNativeWebSocket.instances).toHaveLength(0);
  });

  it("preserves dispatch when a before-deadline Clear moves the attempt to clearedStamps", async () => {
    const epicId = "epic-cleared-before-deadline";
    const enteredOnMutate = Promise.withResolvers<void>();
    const resumeOnMutate = Promise.withResolvers<void>();
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      async () => {
        enteredOnMutate.resolve();
        await resumeOnMutate.promise;
      },
      undefined,
    );
    await desktop.stamp(epicId);
    const deadline = desktop.captureDeadline(epicId);
    if (deadline === null) throw new Error("expected the captured attempt");
    const create = app.create(epicId, deadline, null);
    await enteredOnMutate.promise;

    await desktop.clear();
    expect(desktop.currentView()?.clearedStamps[`draft-${epicId}`]?.epicId).toBe(
      epicId,
    );
    expect(deadline.canDispatch()).toBe(true);
    resumeOnMutate.resolve();
    const socket = await socketAt(0);
    await connect(socket);
    acknowledge(socket, PERSISTENT);
    await createWritten(1);
    answerCreate(socket, epicId);
    await create;

    expect(writtenCreates()).toEqual([epicId]);
  });

  it("preserves dispatch when a fresh-only view omits a terminal attempt", async () => {
    const epicId = "epic-fresh-only-terminal-absence";
    await desktop.close();
    desktop = await openDeadlineWindowWithStartupIndexHeld();
    const enteredOnMutate = Promise.withResolvers<void>();
    const resumeOnMutate = Promise.withResolvers<void>();
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      async () => {
        enteredOnMutate.resolve();
        await resumeOnMutate.promise;
      },
      undefined,
    );
    expect(desktop.startupImportIndexAllowsSends()).toBe(true);
    const draftId = await desktop.stampFreshDraft(epicId);
    const stamp = Object.entries(desktop.authoritativeView().stamps).find(
      ([currentDraftId]) => currentDraftId === draftId,
    )?.[1];
    if (stamp === undefined) throw new Error("expected main's saved stamp");
    const deadline = desktop.captureDeadline(epicId);
    if (deadline === null) throw new Error("expected the captured attempt");
    const create = app.create(epicId, deadline, null);
    await enteredOnMutate.promise;

    desktop.settleFromSibling(draftId, stamp, "landed");
    expect(desktop.startupImportIndexAllowsSends()).toBe(true);
    expect(desktop.authoritativeView()).toMatchObject({
      coverage: "fresh-only",
      stamps: {},
    });
    expect(deadline.canDispatch()).toBe(true);
    expect(desktop.currentView()).toMatchObject({
      coverage: "fresh-only",
      stamps: {},
    });

    resumeOnMutate.resolve();
    const socket = await socketAt(0);
    await connect(socket);
    acknowledge(socket, PERSISTENT);
    await createWritten(1);
    await desktop.restoreStartupImportIndex();
    answerCreate(socket, epicId);
    await create;

    expect(writtenCreates()).toEqual([epicId]);
  });

  it("uses the team-owner request on the real transport and keeps its deadline guard", async () => {
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      undefined,
      undefined,
    );
    await desktop.stamp("epic-team-held");
    const teamOwner = { kind: "team", teamId: "team-17" } as const;
    const create = app.create(
      "epic-team-held",
      desktop.captureDeadline("epic-team-held"),
      teamOwner,
    );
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
      canDispatch: () => !pastDeadline,
    };
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, ["host.status"]);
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
    await expect(
      app.client.request("host.update.check", { includePreReleases: false }),
    ).rejects.toThrow("maintenanceUpdateCheck not implemented in mock");
    expect(management.maintenanceUpdateCheck).toHaveBeenCalledWith({
      includePreReleases: false,
      expectedHostId: mockLocalHostEntry.hostId,
    });
    expect(FakeNativeWebSocket.instances).toHaveLength(0);

    const create = app.create("epic-late-rejection", deadline, null);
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
    expect(management.maintenanceUpdateCheck).toHaveBeenCalledTimes(1);
    expect(management.maintenanceDoctor).not.toHaveBeenCalled();
    expect(management.maintenanceInstallationInfo).not.toHaveBeenCalled();
    expect(management.maintenanceInstallVersion).not.toHaveBeenCalled();
  });

  it("drops a queued create after its captured deadline before the press can dispatch", async () => {
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      undefined,
      undefined,
    );
    await desktop.stamp("epic-queued");
    const firstCreate = app.create(
      "epic-queued",
      desktop.captureDeadline("epic-queued"),
      null,
    );
    const first = await socketAt(0);
    await connect(first);
    acknowledge(first, PERSISTENT);
    await createWritten(1);
    const queued = Promise.withResolvers<void>();
    const coordinatorPrototype: Pick<
      HostRequestCoordinator<HostRpcRegistry>,
      "request"
    > = HostRequestCoordinator.prototype;
    const requestDescriptor = Object.getOwnPropertyDescriptor(
      coordinatorPrototype,
      "request",
    );
    if (requestDescriptor === undefined)
      throw new Error("expected the coordinator request method");
    const originalRequest: unknown = requestDescriptor.value;
    if (!isCoordinatorRequest(originalRequest))
      throw new Error("expected the coordinator request method");
    const request = originalRequest;
    vi.spyOn(coordinatorPrototype, "request").mockImplementation(function <
      Method extends keyof HostRpcRegistry & string,
    >(
      this: HostRequestCoordinator<HostRpcRegistry>,
      submission: HostRequestSubmission<HostRpcRegistry, Method>,
    ) {
      if (
        submission.method === "epic.create" &&
        createParams.parse(submission.params).epic.id === "epic-queued"
      )
        queued.resolve();
      return request.call(this, submission);
    });
    const deadline = desktop.captureDeadline("epic-queued");
    if (deadline === null)
      throw new Error("expected the queued create's deadline signal");
    const signal = deadline.signal;
    if (signal === undefined)
      throw new Error("expected the queued Send's waiter signal");
    expect(signal.aborted).toBe(false);
    const queuedCreate = app.create("epic-queued", deadline, null);
    await queued.promise;
    expect(writtenCreates()).toEqual(["epic-queued"]);

    await desktop.passDeadline("epic-queued");
    expect(deadline.pastDeadline()).toBe(true);
    const deadlineAt = desktop.deadlineAt("epic-queued");
    if (deadlineAt === null)
      throw new Error("expected the queued Send deadline");
    vi.setSystemTime(deadlineAt - 1);
    expect(deadline.pastDeadline()).toBe(true);
    const nextCreate = app.create(
      "epic-next",
      desktop.captureDeadline("epic-next"),
      null,
    );
    answerCreate(first, "epic-queued");
    await createWritten(2);

    expect(writtenCreates()).toEqual(["epic-queued", "epic-next"]);
    answerCreate(first, "epic-next");
    await Promise.all([firstCreate, queuedCreate, nextCreate]);
  });

  it("writes no second attempt once the deadline passes during the retry's wait", async () => {
    const waiting = Promise.withResolvers<void>();
    const retry = Promise.withResolvers<void>();
    const app = mountLocal(
      () => {
        waiting.resolve();
        return retry.promise;
      },
      undefined,
      undefined,
    );
    await desktop.stamp("epic-retried");
    const retriedCreate = app.create(
      "epic-retried",
      desktop.captureDeadline("epic-retried"),
      null,
    );
    // The dial fails before the host is reached, which the transport retries.
    (await socketAt(0)).fireClose(1006, "connection refused");
    await waiting.promise;

    await desktop.passDeadline("epic-retried");
    const nextCreate = app.create(
      "epic-next",
      desktop.captureDeadline("epic-next"),
      null,
    );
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
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      undefined,
      undefined,
    );
    await desktop.stamp("epic-undialled");
    // Another call is finding out what the host serves; the create waits for it.
    void app.client.request("host.status", {}).catch(() => undefined);
    const discovering = await socketAt(0);
    await connect(discovering);
    const undialledCreate = app.create(
      "epic-undialled",
      desktop.captureDeadline("epic-undialled"),
      null,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeNativeWebSocket.instances).toHaveLength(1);

    await desktop.passDeadline("epic-undialled");
    await undialledCreate;
    const nextCreate = app.create(
      "epic-next",
      desktop.captureDeadline("epic-next"),
      null,
    );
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

  it.each([
    ["personal", null],
    ["team", { kind: "team", teamId: "team-17" }],
  ] as const)(
    "writes nothing for a %s create on a one-shot socket whose deadline passed before the host admitted it",
    async (_ownerKind, owner) => {
      const app = mountLocal(
        DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
        undefined,
        undefined,
      );
      await desktop.stamp("epic-unadmitted");
      const unadmittedCreate = app.create(
        "epic-unadmitted",
        desktop.captureDeadline("epic-unadmitted"),
        owner,
      );
      const socket = await socketAt(0);
      await connect(socket);

      await desktop.passDeadline("epic-unadmitted");
      acknowledge(socket, ONE_SHOT);
      await vi.waitFor(() => {
        expect(socket.closed !== null || writtenCreates().length > 0).toBe(
          true,
        );
      });

      expect(writtenCreates()).toEqual([]);
      await unadmittedCreate;
    },
  );

  it("writes nothing on a persistent session whose deadline passed before the write", async () => {
    const app = mountLocal(
      DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
      undefined,
      undefined,
    );
    await desktop.stamp("epic-unwritten");
    void app.client.request("host.status", {}).catch(() => undefined);
    const session = await socketAt(0);
    await connect(session);
    const unwrittenCreate = app.create(
      "epic-unwritten",
      desktop.captureDeadline("epic-unwritten"),
      null,
    );
    await vi.advanceTimersByTimeAsync(0);

    await desktop.passDeadline("epic-unwritten");
    await unwrittenCreate;
    const nextCreate = app.create(
      "epic-next",
      desktop.captureDeadline("epic-next"),
      null,
    );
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
      const app = mountLocal(
        DEFAULT_TRANSPORT_RETRY_POLICY.sleep,
        undefined,
        undefined,
      );
      await desktop.stamp("epic-written");
      const writtenCreate = app.create(
        "epic-written",
        desktop.captureDeadline("epic-written"),
        null,
      );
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
