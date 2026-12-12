import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
  splitConnectionManifest,
  type ClientFrame,
  type HostFrame,
} from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@/lib/host";
import type { HostRpcRegistry } from "@/lib/host";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  HostClient,
  type HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { createReleasedHostMemory } from "@traycer-clients/shared/host-transport/released-sign-on";
import { WsRpcClient } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import type {
  IWebSocketFactory,
  WebSocketLike,
  WebSocketOpenEvent,
  WebSocketMessageEvent,
  WebSocketErrorEvent,
  WebSocketCloseEvent,
} from "@traycer-clients/shared/host-transport/ws-factory";
import type { DialPriority } from "@traycer-clients/shared/host-transport/dial-priority";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { useHostTaskListRead } from "@/hooks/epic/use-host-task-list-read";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { openTaskContextReadKey } from "@/lib/query-keys/host-query-keys";
import { queryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { getGuiClientIdentity } from "@/lib/host/client-identity";

const HOST_ID = mockLocalHostEntry.hostId;
const USER_ID = "local-reader";
const TASK_ID = "presentation-task";
const BARRIER_DIR = "/unrelated-recovery-barrier";
const requesterBox: { current: HostRequester<HostRpcRegistry> | null } =
  vi.hoisted(() => ({ current: null }));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => requesterBox.current,
}));

class SignaledSocket implements WebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly frames: ClientFrame[] = [];
  private readonly frameWaiters: Array<{
    readonly kind: ClientFrame["kind"];
    readonly occurrence: number;
    readonly resolve: (frame: ClientFrame) => void;
  }> = [];
  private readonly consumed = new Map<ClientFrame["kind"], number>();

  send(data: string): void {
    const frame = JSON.parse(data) as ClientFrame;
    this.frames.push(frame);
    const occurrence =
      this.frames.filter((sent) => sent.kind === frame.kind).length - 1;
    const waiterIndex = this.frameWaiters.findIndex(
      (waiter) =>
        waiter.kind === frame.kind && waiter.occurrence === occurrence,
    );
    if (waiterIndex >= 0) {
      this.frameWaiters.splice(waiterIndex, 1)[0].resolve(frame);
    }
  }

  close(_code: number, _reason: string): void {}

  fireOpen(): void {
    this.onopen?.({ type: "open" });
  }

  fireMessage(frame: HostFrame): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  next(kind: ClientFrame["kind"]): Promise<ClientFrame> {
    const occurrence = this.consumed.get(kind) ?? 0;
    this.consumed.set(kind, occurrence + 1);
    const existing = this.frames
      .filter((frame) => frame.kind === kind)
      .at(occurrence);
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise((resolve) =>
      this.frameWaiters.push({ kind, occurrence, resolve }),
    );
  }
}

function socketRig(): {
  readonly factory: IWebSocketFactory;
  readonly sockets: SignaledSocket[];
  readonly nextSocket: (index: number) => Promise<SignaledSocket>;
} {
  const sockets: SignaledSocket[] = [];
  const waiters = new Map<number, Array<(socket: SignaledSocket) => void>>();
  const factory: IWebSocketFactory = {
    create(_url: string, _priority: DialPriority): WebSocketLike {
      const socket = new SignaledSocket();
      const index = sockets.push(socket) - 1;
      for (const resolve of waiters.get(index) ?? []) resolve(socket);
      waiters.delete(index);
      return socket;
    },
  };
  return {
    factory,
    sockets,
    nextSocket(index) {
      const existing = sockets.at(index);
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise((resolve) => {
        const queue = waiters.get(index) ?? [];
        queue.push(resolve);
        waiters.set(index, queue);
      });
    },
  };
}

function foundAnswer(taskId: string): GetTaskContextsResponse {
  return {
    tasks: {
      [taskId]: {
        status: "found" as const,
        task: {
          epic: {
            light: {
              id: taskId,
              title: "Same task answer",
              initialUserPrompt: "",
              ticketCount: 0,
              specCount: 0,
              storyCount: 0,
              reviewCount: 0,
              status: "draft" as const,
              createdAt: 0,
              updatedAt: 0,
              createdBy: USER_ID,
              version: "1.0.0",
            },
            permission: null,
            repos: [],
            workspaces: [],
            roomInfo: null,
          },
          pinned: false,
        },
      },
    },
  };
}

function waitForQuerySuccess(client: QueryClient, key: readonly unknown[]) {
  const oldCount = client.getQueryState(key)?.dataUpdateCount ?? 0;
  const oldErrorCount = client.getQueryState(key)?.errorUpdateCount ?? 0;
  return new Promise<void>((resolve, reject) => {
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (
        event.type !== "updated" ||
        JSON.stringify(event.query.queryKey) !== JSON.stringify(key)
      )
        return;
      if (
        event.query.state.status === "success" &&
        event.query.state.dataUpdateCount > oldCount
      ) {
        unsubscribe();
        resolve();
      } else if (
        event.query.state.errorUpdateCount > oldErrorCount &&
        event.query.state.error !== null
      ) {
        unsubscribe();
        reject(
          new Error("Query failed before the expected publication", {
            cause: event.query.state.error,
          }),
        );
      }
    });
  });
}

function requestOrFailure(
  socket: SignaledSocket,
  pending: Promise<unknown>,
): Promise<ClientFrame> {
  return Promise.race([
    socket.next("request"),
    pending.then(() => {
      throw new Error("The query settled without sending the expected request");
    }),
  ]);
}

function requestFrame(
  frame: ClientFrame,
): Extract<ClientFrame, { kind: "request" }> {
  if (frame.kind !== "request")
    throw new Error(`Expected request, received ${frame.kind}`);
  return frame;
}

function reply(
  socket: SignaledSocket,
  frame: ClientFrame,
  result: unknown,
): void {
  const request = requestFrame(frame);
  socket.fireMessage({
    kind: "response",
    requestId: request.requestId,
    method: request.method,
    schemaVersion: request.schemaVersion,
    result,
    error: null,
  });
}

async function openPersistentSession(socket: SignaledSocket): Promise<void> {
  socket.fireOpen();
  const openFrame = await socket.next("open");
  if (openFrame.kind !== "open")
    throw new Error(`Expected open frame, received ${openFrame.kind}`);
  expect(openFrame.capabilities).toContain(UNARY_CAPABILITY_PERSISTENT_SESSION);
  const manifests = splitConnectionManifest(
    hostRpcRegistry,
    RELEASED_FLOOR_METHOD_NAMES,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  socket.fireMessage({
    kind: "openAck",
    manifest: manifests.manifest,
    optionalManifest: manifests.optionalManifest,
    capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
  });
}

function requestsForTask(sockets: readonly SignaledSocket[], taskId: string) {
  return sockets.flatMap((socket) =>
    socket.frames.filter(
      (frame) =>
        frame.kind === "request" &&
        frame.method === "epic.getTaskContexts" &&
        typeof frame.params === "object" &&
        frame.params !== null &&
        "taskIds" in frame.params &&
        Array.isArray(frame.params.taskIds) &&
        frame.params.taskIds.includes(taskId),
    ),
  );
}

describe("useHostTaskListRead transport answer recovery source", () => {
  let queryClient: QueryClient | undefined;
  let rpc: WsRpcClient<HostRpcRegistry> | undefined;
  let sockets: SignaledSocket[] = [];
  let nextSocket: ((index: number) => Promise<SignaledSocket>) | undefined;
  let requester: HostRequester<HostRpcRegistry> | undefined;

  beforeEach(() => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER_ID, userName: USER_ID, email: "reader@example.com" },
        { userId: USER_ID, username: USER_ID },
        [],
      );
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const rig = socketRig();
    sockets = rig.sockets;
    nextSocket = rig.nextSocket;
    const releasedHosts = createReleasedHostMemory();
    releasedHosts.observeInstance(HOST_ID, "process-1");
    rpc = new WsRpcClient({
      registry: hostRpcRegistry,
      requestId: (() => {
        let next = 0;
        return () => `request-${++next}`;
      })(),
      webSocketFactory: rig.factory,
      dialTimeoutMs: 5_000,
      frameTimeoutMs: 30_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
      clientIdentity: getGuiClientIdentity(),
      releasedHosts,
    });
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === HOST_ID ? mockLocalHostEntry : null,
      messenger: rpc,
    });
    client.setRequestContext(
      createRequestContextFixture({
        identity: { userId: USER_ID, username: USER_ID, providerHandle: null },
        origin: "renderer",
      }),
    );
    requester = client.createRequester(mockLocalHostEntry);
    requesterBox.current = requester;
  });

  afterEach(() => {
    cleanup();
    requesterBox.current = null;
    requester = undefined;
    rpc?.releaseIdleLocalSessions();
    rpc = undefined;
    queryClient?.clear();
    queryClient = undefined;
    useAuthStore.getState().setSignedOut();
  });

  it("keeps an equal new-session answer vouched through sharing, then refetches after that session retires", async () => {
    const client = queryClient;
    const messenger = requester;
    const transport = rpc;
    const awaitSocket = nextSocket;
    if (
      client === undefined ||
      messenger === undefined ||
      transport === undefined ||
      awaitSocket === undefined
    )
      throw new Error("test fixture was not initialized");

    // Prime session 1 with a real unary call. The hook's answer then travels
    // through WsRpcClient.callOnSession, which records its actual source.
    const primeOne = messenger.request("epic.getTaskContexts", {
      taskIds: ["prime-one"],
    });
    const firstSocket = await awaitSocket(0);
    await openPersistentSession(firstSocket);
    const primeOneFrame = requestFrame(
      await requestOrFailure(firstSocket, primeOne),
    );
    reply(firstSocket, primeOneFrame, {
      tasks: { "prime-one": { status: "confirmed-absent" } },
    });
    await primeOne;

    const taskKey = openTaskContextReadKey(HOST_ID, USER_ID, TASK_ID);
    const barrierKey = queryKeys.hostMethod<
      HostRpcRegistry,
      "git.getCapabilities"
    >(HOST_ID, "git.getCapabilities", {
      hostId: HOST_ID,
      runningDir: BARRIER_DIR,
      ignoreWhitespace: false,
    });
    const initialAnswerPublished = waitForQuerySuccess(client, taskKey);
    const hook = renderHook(
      () => useHostTaskListRead(HOST_ID, [TASK_ID], USER_ID),
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(QueryClientProvider, { client, children }),
      },
    );
    const firstTaskFrame = requestFrame(await firstSocket.next("request"));
    expect(firstTaskFrame.method).toBe("epic.getTaskContexts");
    expect(firstTaskFrame.params).toEqual({ taskIds: [TASK_ID] });
    reply(firstSocket, firstTaskFrame, foundAnswer(TASK_ID));
    await initialAnswerPublished;
    const firstSharedAnswer = client.getQueryData(taskKey);
    expect(firstSharedAnswer).toMatchObject(foundAnswer(TASK_ID));

    // An active non-exempt query is the completion signal for each recovery
    // sweep; its result is local and it does not affect the RPC count below.
    const barrier = new QueryObserver(client, {
      queryKey: barrierKey,
      staleTime: 0,
      queryFn: () => Promise.resolve({ capabilities: [] }),
    });
    const unsubscribeBarrier = barrier.subscribe(() => undefined);
    await barrier.refetch();
    const taskCallsBeforeFirstRecovery = requestsForTask(
      sockets,
      TASK_ID,
    ).length;

    const afterFirstRecovery = waitForQuerySuccess(client, barrierKey);
    createHostQueryInvalidator(client).invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "unrelated-stream-reconnect",
    });
    await afterFirstRecovery;
    expect(requestsForTask(sockets, TASK_ID)).toHaveLength(
      taskCallsBeforeFirstRecovery,
    );

    // A new session answers byte-for-byte equal data. replaceEqualDeep must
    // retain the old object while transferring the new session's source mark.
    transport.releaseIdleLocalSessions();
    const primeTwo = messenger.request("epic.getTaskContexts", {
      taskIds: ["prime-two"],
    });
    const secondSocket = await awaitSocket(1);
    await openPersistentSession(secondSocket);
    const primeTwoFrame = requestFrame(
      await requestOrFailure(secondSocket, primeTwo),
    );
    reply(secondSocket, primeTwoFrame, {
      tasks: { "prime-two": { status: "confirmed-absent" } },
    });
    await primeTwo;
    const equalAnswerPublished = waitForQuerySuccess(client, taskKey);
    act(() => {
      void client.invalidateQueries({ queryKey: taskKey, exact: true });
    });
    const equalTaskFrame = requestFrame(
      await requestOrFailure(secondSocket, equalAnswerPublished),
    );
    expect(equalTaskFrame.params).toEqual({ taskIds: [TASK_ID] });
    reply(secondSocket, equalTaskFrame, foundAnswer(TASK_ID));
    await equalAnswerPublished;
    expect(client.getQueryData(taskKey)).toBe(firstSharedAnswer);

    const taskCallsBeforeSecondRecovery = requestsForTask(
      sockets,
      TASK_ID,
    ).length;
    const afterSecondRecovery = waitForQuerySuccess(client, barrierKey);
    createHostQueryInvalidator(client).invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "unrelated-stream-reconnect",
    });
    await afterSecondRecovery;
    expect(requestsForTask(sockets, TASK_ID)).toHaveLength(
      taskCallsBeforeSecondRecovery,
    );

    // Retiring session 2 invalidates the source even though the answer object
    // is still shared in TanStack's cache; the next unrelated recovery asks A.
    transport.releaseIdleLocalSessions();
    const afterRetirement = waitForQuerySuccess(client, taskKey);
    const barrierAfterRetirement = waitForQuerySuccess(client, barrierKey);
    createHostQueryInvalidator(client).invalidateHostScope(HOST_ID, {
      refetchActive: true,
      recovery: "unrelated-stream-reconnect",
    });
    const thirdSocket = await awaitSocket(2);
    await openPersistentSession(thirdSocket);
    const taskRequestAfterRetirement = requestFrame(
      await requestOrFailure(thirdSocket, afterRetirement),
    );
    expect(taskRequestAfterRetirement.params).toEqual({ taskIds: [TASK_ID] });
    reply(thirdSocket, taskRequestAfterRetirement, foundAnswer(TASK_ID));
    await afterRetirement;
    await barrierAfterRetirement;
    expect(requestsForTask(sockets, TASK_ID)).toHaveLength(
      taskCallsBeforeSecondRecovery + 1,
    );

    unsubscribeBarrier();
    hook.unmount();
  });
});
