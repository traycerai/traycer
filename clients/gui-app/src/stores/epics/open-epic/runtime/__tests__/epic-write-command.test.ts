import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  COMMAND_AUTO_RETRY_WINDOW_MS,
  createCommandQueue,
  type CommandRecord,
  type CommandResolution,
  type RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import {
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
  type IHostMessenger,
  type RequiredHostMethodVersion,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostRequestDispatchOptions,
  HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import { StaleHostBindingAuthorityError } from "@traycer-clients/shared/host-client/host-binding-authority-error";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  isTargetAnswer,
  markMayHaveReachedHost,
  markNeverSent,
  markTargetAnswer,
  transportFailureBeforeSend,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  createRetryingMessenger,
  finalRefusalOf,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  attemptDidNotRun,
  classifyEpicWriteCommandFailure,
  EpicWriteCommandTransportUnavailableError,
  readWriteCommandIntent,
  type EpicWriteCommandIntent,
} from "../epic-write-command";
import { dispatchEpicWriteCommand } from "../epic-write-command-dispatch";

const POOL_ENTRY = poolHostDirectoryEntry("wss://pool.test/rpc");
if (POOL_ENTRY === null) throw new Error("pool fixture must build");

function makeEnvironment(now: () => number): RuntimeEnvironment {
  return {
    clock: { now },
    scheduler: {
      schedule: () => ({ cancel: () => undefined }),
      scheduleMicrotask: (callback) => callback(),
    },
    logger: {
      debug: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
  };
}

function rpcError(
  code: "E_IDEMPOTENCY_CACHE_SATURATED" | "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
): HostRpcError {
  return HostRpcError.fromWireEnvelope(
    { code, message: code },
    "request-1",
    "epic.updateTitle",
  );
}

async function settleQueueMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

function requesterThatNeverSends(): HostRequester<typeof hostRpcRegistry> {
  const error = transportFailureBeforeSend({
    message: "The pool session closed before the request frame was sent.",
    requestId: "unsent-epic-title-write",
    method: "epic.updateTitle",
  });
  const rejectRequest = <Method extends keyof typeof hostRpcRegistry & string>(
    _method: Method,
    _params: RequestOfMethod<typeof hostRpcRegistry, Method>,
  ): Promise<ResponseOfMethod<typeof hostRpcRegistry, Method>> =>
    Promise.reject(error);
  const rejectRequestWithFloor = <
    Method extends keyof typeof hostRpcRegistry & string,
  >(
    method: Method,
    params: RequestOfMethod<typeof hostRpcRegistry, Method>,
    _signal: AbortSignal | undefined,
    _requiredHostMethodVersion: RequiredHostMethodVersion,
  ): Promise<ResponseOfMethod<typeof hostRpcRegistry, Method>> =>
    rejectRequest(method, params);
  const rejectRequestWithOptions = <
    Method extends keyof typeof hostRpcRegistry & string,
  >(
    method: Method,
    params: RequestOfMethod<typeof hostRpcRegistry, Method>,
    _options: HostRequestDispatchOptions,
  ): Promise<ResponseOfMethod<typeof hostRpcRegistry, Method>> =>
    rejectRequest(method, params);

  return {
    getRegistry: () => hostRpcRegistry,
    getActiveHost: () => null,
    getActiveHostId: () => POOL_HOST_ID,
    getRequestContext: () => null,
    getRequestContextUserId: () => AUTHENTICATED_USER_FIXTURE_ID,
    onChange: () => () => undefined,
    request: rejectRequest,
    requestWithIdempotencyKey: rejectRequest,
    requestWithOptions: rejectRequestWithOptions,
    requestWithSignal: rejectRequest,
    requestWithSignalRequiringHostMethodVersion: rejectRequestWithFloor,
    requestWithResponseTimeout: rejectRequest,
  };
}

function openPoolRequester(messenger: IHostMessenger<typeof hostRpcRegistry>) {
  const queryClient = new QueryClient();
  const spine = new HostClient<typeof hostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === POOL_HOST_ID ? POOL_ENTRY : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "pool-write-test-token",
    }),
  );
  return {
    queryClient,
    spine,
    requester: spine.createRequesterForHostId(POOL_HOST_ID),
  };
}

describe("readWriteCommandIntent", () => {
  it("preserves a bulk selection Delete across the worker boundary", () => {
    const selected = {
      kind: "delete-artifact",
      artifactId: "spec",
      fromSelection: true,
    };
    expect(readWriteCommandIntent(selected)).toEqual(selected);
    expect(
      readWriteCommandIntent({ ...selected, fromSelection: false }),
    ).toBeNull();
  });

  it("refuses a status update to cancelled, which the host's request does not take", () => {
    const update = (status: number) => ({
      kind: "update-artifact-status",
      artifactId: "artifact-1",
      artifactType: "ticket",
      status,
    });

    expect(readWriteCommandIntent(update(2))).toEqual(update(2));
    expect(readWriteCommandIntent(update(3))).toBeNull();
  });

  describe("a lane admission", () => {
    const TICKET = { kind: "ticket", createdAt: 100 };
    const LANE = {
      pair: "state2Index1",
      authorityEpoch: "epoch-1",
      baseline: { identity: TICKET, value: "old" },
      identity: TICKET,
      destinationChain: null,
    };
    const IDENTITY = { kind: "spec", createdAt: 5 };
    const link = (artifactId: string, parentId: string | null) => ({
      artifactId,
      identity: IDENTITY,
      parentId,
    });
    const move = (parentId: string | null, destinationChain: unknown) => ({
      kind: "reparent-artifact",
      artifactId: "artifact-1",
      parentId,
      lane: { ...LANE, destinationChain },
    });
    const rename = (lane: unknown) => ({
      kind: "rename-artifact",
      artifactId: "artifact-1",
      title: "New",
      lane,
    });

    it("reads back with a well-formed lane, with or without a baseline, and with an inherited or no identity when there is none", () => {
      expect(readWriteCommandIntent(rename(LANE))).toEqual(rename(LANE));
      for (const unbased of [
        { ...LANE, baseline: null },
        { ...LANE, baseline: null, identity: null },
      ]) {
        expect(readWriteCommandIntent(rename(unbased))).toEqual(
          rename(unbased),
        );
      }
    });

    it.each([
      ["a wrong pair", { ...LANE, pair: "state1Index1" }],
      ["no epoch", { pair: LANE.pair, baseline: LANE.baseline }],
      ["a lane that is not an object", "state2Index1"],
      [
        "no destination chain on a rename",
        { ...LANE, destinationChain: undefined },
      ],
      ["a destination chain on a rename", { ...LANE, destinationChain: [] }],
      ["a baseline without an identity", { ...LANE, baseline: { value: "x" } }],
      ["no identity", { ...LANE, identity: undefined }],
      [
        "no identity beside no baseline",
        { ...LANE, baseline: null, identity: undefined },
      ],
      [
        "an identity that is not the baseline's",
        { ...LANE, identity: IDENTITY },
      ],
      ["no identity beside a baseline", { ...LANE, identity: null }],
      ["an identity that is not an identity", { ...LANE, identity: "ticket" }],
      [
        "a baseline value that is not a title, status or parent",
        { ...LANE, baseline: { ...LANE.baseline, value: { a: 1 } } },
      ],
    ])("refuses the intent on %s", (_label, lane) => {
      expect(readWriteCommandIntent(rename(lane))).toBeNull();
    });

    it("reads a move with the destination path it shows, and a move to the root with an empty one", () => {
      const nested = move("p2", [link("p2", "p1"), link("p1", null)]);
      expect(readWriteCommandIntent(nested)).toEqual(nested);
      expect(readWriteCommandIntent(move(null, []))).toEqual(move(null, []));
    });

    it.each([
      ["no chain on a move", move("p1", undefined)],
      ["a null chain on a move", move("p1", null)],
      ["an empty chain to a parent", move("p1", [])],
      ["a chain that is not a list", move("p1", "p1")],
      ["a link that is not an object", move("p1", ["p1"])],
      [
        "a link with no identity",
        move("p1", [{ artifactId: "p1", parentId: null }]),
      ],
      ["a chain starting at another artifact", move("p1", [link("p9", null)])],
      ["a chain that stops before the root", move("p2", [link("p2", "p1")])],
      [
        "a chain that skips an ancestor",
        move("p2", [link("p2", "p1"), link("p0", null)]),
      ],
      [
        "a chain through the moved artifact",
        move("p2", [link("p2", "artifact-1"), link("artifact-1", null)]),
      ],
      [
        "a chain that repeats an id",
        move("p2", [link("p2", "p2"), link("p2", null)]),
      ],
      ["a move to the root with a path", move(null, [link("p1", null)])],
    ])("refuses a move with %s", (_label, intent) => {
      expect(readWriteCommandIntent(intent)).toBeNull();
    });

    it("reads an intent with no lane as before, without a lane field", () => {
      const plain = {
        kind: "reparent-artifact",
        artifactId: "artifact-1",
        parentId: null,
      };
      const read = readWriteCommandIntent(plain);
      expect(read).toEqual(plain);
      expect(read).not.toHaveProperty("lane");
    });

    it.each([POOL_HOST_ID, mockLocalHostEntry.hostId])(
      "sends only the artifact request to %s and carries durable cloud receipts",
      async (hostId) => {
        const messenger = new MockHostMessenger<typeof hostRpcRegistry>({
          registry: hostRpcRegistry,
          requestId: () => "lane-request",
          handlers: {
            "epic.renameArtifact": () => ({
              updated: true,
              committedSeq: hostId === POOL_HOST_ID ? 12 : null,
            }),
            "epic.reparentArtifact": () => ({
              updated: true,
              committedSeq: null,
            }),
            "epic.updateArtifactStatus": () => ({
              updated: true,
              committedSeq: null,
            }),
          },
        });
        const queryClient = new QueryClient();
        const spine = new HostClient<typeof hostRpcRegistry>({
          registry: hostRpcRegistry,
          invalidator: createHostQueryInvalidator(queryClient),
          findHostById: (id) => {
            if (id === POOL_HOST_ID) return POOL_ENTRY;
            return id === mockLocalHostEntry.hostId ? mockLocalHostEntry : null;
          },
          messenger,
        });
        try {
          spine.setRequestContext(
            createRequestContextFixture({
              origin: "renderer",
              bearerToken: "token-owner",
              identity: {
                userId: AUTHENTICATED_USER_FIXTURE_ID,
                username: "owner",
                providerHandle: null,
              },
            }),
          );
          const requester = spine.createRequesterForHostId(hostId);
          const intents = [
            readWriteCommandIntent(rename(LANE)),
            readWriteCommandIntent(move("parent-1", [link("parent-1", null)])),
            readWriteCommandIntent({
              kind: "update-artifact-status",
              artifactId: "artifact-1",
              artifactType: "ticket",
              status: 2,
              lane: LANE,
            }),
          ];
          for (const [index, intent] of intents.entries()) {
            if (intent === null) throw new Error("expected a readable intent");
            const receipt = await dispatchEpicWriteCommand(
              {
                epicId: "epic-1",
                requester: () => requester,
                owner: AUTHENTICATED_USER_FIXTURE_ID,
              },
              `command-${index}`,
              intent,
            );
            expect(receipt).toEqual(
              index === 0 && hostId === POOL_HOST_ID
                ? { hostId, committedSeq: 12 }
                : { hostId },
            );
          }

          expect(messenger.calls.map((call) => call.params)).toEqual([
            { epicId: "epic-1", artifactId: "artifact-1", title: "New" },
            {
              epicId: "epic-1",
              artifactId: "artifact-1",
              newParentId: "parent-1",
            },
            {
              epicId: "epic-1",
              artifactId: "artifact-1",
              artifactType: "ticket",
              status: 2,
            },
          ]);
        } finally {
          spine.dispose();
          queryClient.clear();
        }
      },
    );
  });
});

describe("classifyEpicWriteCommandFailure", () => {
  it("keeps a queued title unknown after the exact received pool wire answer", async () => {
    const messenger = new MockHostMessenger<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "wire-unknown-title-request",
      handlers: {
        "epic.updateTitle": () => {
          const error = HostRpcError.fromWireEnvelope(
            {
              code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
              message:
                "The authoritative write outcome could not be confirmed.",
            },
            "wire-unknown-title-request",
            "epic.updateTitle",
          );
          markTargetAnswer(error);
          throw error;
        },
      },
    });
    const { queryClient, spine, requester } = openPoolRequester(messenger);
    const unknownCommandIds: string[] = [];
    let nextCommandId = 0;
    const queue = createCommandQueue<EpicWriteCommandIntent>({
      environment: makeEnvironment(() => 100),
      idFactory: {
        next: () => {
          nextCommandId += 1;
          return `wire-command-${String(nextCommandId)}`;
        },
      },
      send: async (command) => {
        const result = await dispatchEpicWriteCommand(
          {
            epicId: "epic-pool-wire-unknown",
            requester: () => requester,
            owner: AUTHENTICATED_USER_FIXTURE_ID,
          },
          command.commandId,
          command.intent,
        );
        return {
          kind: "committed",
          hostId: result.hostId,
          entityVersion: null,
        };
      },
      classifyFailure: classifyEpicWriteCommandFailure,
      accept: () => true,
      onEnqueued: () => true,
      onUnknownOutcome: (command) => {
        unknownCommandIds.push(command.commandId);
      },
      onResolved: () => undefined,
    });

    try {
      const command = queue.enqueue({
        intent: {
          kind: "update-epic-title",
          title: "Pool title target",
          updatedAt: 100,
        },
        expectedEntityVersion: null,
      });
      if (command === null)
        throw new Error("expected title command to enqueue");
      await settleQueueMicrotasks();

      expect(messenger.calls).toHaveLength(1);
      expect(messenger.calls[0]?.method).toBe("epic.updateTitle");
      expect(messenger.calls[0]?.authority.endpoint.hostId).toBe(POOL_HOST_ID);
      expect(messenger.calls[0]?.idempotencyKey).toBe(command.commandId);
      expect(queue.list()).toMatchObject([
        {
          commandId: command.commandId,
          state: "pending",
          delivery: "unknown-outcome",
          attempts: 1,
        },
      ]);
      expect(unknownCommandIds).toEqual([command.commandId]);
    } finally {
      queue.dispose();
      spine.dispose();
      queryClient.clear();
    }
  });

  it("keeps an unfamiliar ordinary pool error as a marked generic answer on a real title request", async () => {
    const decodedErrors: HostRpcError[] = [];
    const messenger = new MockHostMessenger<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "legacy-pool-title-request",
      handlers: {
        "epic.updateTitle": () => {
          const error = HostRpcError.fromWireEnvelope(
            {
              code: "E_LEGACY_WORKER_BUSY",
              message: "The pool could not run this write.",
            },
            "legacy-pool-title-request",
            "epic.updateTitle",
          );
          markTargetAnswer(error);
          decodedErrors.push(error);
          throw error;
        },
      },
    });
    const { queryClient, spine, requester } = openPoolRequester(messenger);

    try {
      const failure = await dispatchEpicWriteCommand(
        {
          epicId: "epic-pool-legacy-error",
          requester: () => requester,
          owner: AUTHENTICATED_USER_FIXTURE_ID,
        },
        "legacy-pool-command",
        { kind: "update-epic-title", title: "target-a", updatedAt: 100 },
      ).then(
        () => null,
        (error: unknown) => classifyEpicWriteCommandFailure(error),
      );

      expect(failure).toMatchObject({ kind: "unknown-outcome" });
      const decodedError = decodedErrors[0];
      expect(decodedError.code).toBe("RPC_ERROR");
      expect(isTargetAnswer(decodedError)).toBe(true);
      expect(hostWriteFailureOutcome(decodedError, POOL_HOST_ID)).toBe(
        "unknown",
      );
      expect(messenger.calls).toHaveLength(1);
      expect(messenger.calls[0]).toMatchObject({
        method: "epic.updateTitle",
        idempotencyKey: "legacy-pool-command",
        authority: { endpoint: { hostId: POOL_HOST_ID } },
      });
    } finally {
      spine.dispose();
      queryClient.clear();
    }
  });

  it("keeps a prior keyed send unknown when the retry receives E_WRITE_NOT_STARTED", async () => {
    let requestCount = 0;
    const finalAnswers: HostRpcError[] = [];
    const retryEpisodeErrors: unknown[] = [];
    const baseMessenger = new MockHostMessenger<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `retry-title-request-${String(requestCount + 1)}`,
      handlers: {
        "epic.updateTitle": () => {
          requestCount += 1;
          if (requestCount === 1) {
            throw new RetryableTransportError({
              replaySafetyFromKey: true,
              code: "RPC_ERROR",
              message: "The first response was lost.",
              requestId: "first-title-attempt",
              method: "epic.updateTitle",
              fatalDetails: null,
            });
          }
          const error = HostRpcError.fromWireEnvelope(
            {
              code: "E_WRITE_NOT_STARTED",
              message: "The retry's authoritative write did not start.",
            },
            "retry-title-request-2",
            "epic.updateTitle",
          );
          markTargetAnswer(error);
          finalAnswers.push(error);
          throw error;
        },
      },
    });
    const requesterRig = openPoolRequester(
      createRetryingMessenger(baseMessenger, {
        maxRetries: 1,
        initialDelayMs: 0,
        maxDelayMs: 0,
        sleep: () => Promise.resolve(),
        random: () => 0,
      }),
    );

    try {
      const replyOutcome = await requesterRig.requester
        .requestWithIdempotencyKey(
          "epic.updateTitle",
          {
            epicDelta: {
              id: "epic-pool-retry-episode",
              title: "target-b",
              updatedAt: 200,
            },
          },
          "retry-episode-command",
        )
        .then(
          () => "success" as const,
          (error: unknown) => {
            retryEpisodeErrors.push(error);
            if (!(error instanceof HostRpcError)) {
              throw new Error("the retry reply was not a host RPC error");
            }
            return hostWriteFailureOutcome(error, POOL_HOST_ID);
          },
        );
      const finalAnswer = finalAnswers[0];
      const retryEpisodeError = retryEpisodeErrors[0];
      if (retryEpisodeError === undefined) {
        throw new Error("the retry episode did not return an error");
      }
      const failure = classifyEpicWriteCommandFailure(retryEpisodeError);
      const preservedRefusal = finalRefusalOf(retryEpisodeError);

      expect(replyOutcome).toBe("unknown");
      expect(failure).toMatchObject({ kind: "unknown-outcome" });
      expect(requestCount).toBe(2);
      expect(baseMessenger.calls.map((call) => call.idempotencyKey)).toEqual([
        "retry-episode-command",
        "retry-episode-command",
      ]);
      expect(finalAnswer.code).toBe("E_WRITE_NOT_STARTED");
      expect(isTargetAnswer(finalAnswer)).toBe(true);
      expect(hostWriteFailureOutcome(finalAnswer, POOL_HOST_ID)).toBe(
        "refused",
      );
      expect(retryEpisodeError).toBeInstanceOf(HostRpcError);
      expect(preservedRefusal).toBeInstanceOf(HostRpcError);
      expect(
        hostWriteFailureOutcome(
          retryEpisodeError instanceof HostRpcError
            ? retryEpisodeError
            : finalAnswer,
          POOL_HOST_ID,
        ),
      ).toBe("unknown");
      expect(
        preservedRefusal instanceof HostRpcError ? preservedRefusal.code : null,
      ).toBe("E_WRITE_NOT_STARTED");
    } finally {
      requesterRig.spine.dispose();
      requesterRig.queryClient.clear();
    }
  });

  it("leaves a pool write queued when dispatch proves it was not sent", async () => {
    const unknownCommandIds: string[] = [];
    let nextCommandId = 0;
    let attempts = 0;
    const queue = createCommandQueue<EpicWriteCommandIntent>({
      environment: makeEnvironment(() => 100),
      idFactory: {
        next: () => {
          nextCommandId += 1;
          return `command-${nextCommandId}`;
        },
      },
      send: async (command) => {
        attempts += 1;
        const result = await dispatchEpicWriteCommand(
          {
            epicId: "epic-pool-queue-not-sent",
            requester: requesterThatNeverSends,
            owner: AUTHENTICATED_USER_FIXTURE_ID,
          },
          command.commandId,
          command.intent,
        );
        return {
          kind: "committed",
          hostId: result.hostId,
          entityVersion: null,
        };
      },
      classifyFailure: classifyEpicWriteCommandFailure,
      accept: () => true,
      onEnqueued: () => true,
      onUnknownOutcome: (command) => {
        unknownCommandIds.push(command.commandId);
      },
      onResolved: () => undefined,
    });

    const command = queue.enqueue({
      intent: {
        kind: "update-epic-title",
        title: "Pending title",
        updatedAt: 100,
      },
      expectedEntityVersion: null,
    });
    if (command === null) throw new Error("expected command to enqueue");
    await settleQueueMicrotasks();

    expect(attempts).toBe(1);
    expect(queue.list()).toMatchObject([
      {
        commandId: command.commandId,
        state: "pending",
        delivery: "queued",
        attempts: 1,
      },
    ]);
    expect(unknownCommandIds).toEqual([]);
  });

  it("keeps persistent pre-dispatch saturation queued beyond the ambiguity deadline and preserves FIFO", async () => {
    let now = 100;
    let saturated = true;
    let nextCommandId = 0;
    const sentCommandIds: string[] = [];
    const unknownCommandIds: string[] = [];
    const queue = createCommandQueue<EpicWriteCommandIntent>({
      environment: makeEnvironment(() => now),
      idFactory: {
        next: () => {
          nextCommandId += 1;
          return `command-${nextCommandId}`;
        },
      },
      send: (
        command: CommandRecord<EpicWriteCommandIntent>,
      ): Promise<CommandResolution> => {
        sentCommandIds.push(command.commandId);
        if (saturated) {
          return Promise.reject(rpcError("E_IDEMPOTENCY_CACHE_SATURATED"));
        }
        return Promise.resolve({
          kind: "committed",
          hostId: "host-1",
          entityVersion: null,
        });
      },
      classifyFailure: classifyEpicWriteCommandFailure,
      accept: () => true,
      onEnqueued: () => true,
      onUnknownOutcome: (command) => {
        unknownCommandIds.push(command.commandId);
      },
      onResolved: () => undefined,
    });

    const first = queue.enqueue({
      intent: {
        kind: "update-epic-title",
        title: "First rename",
        updatedAt: 100,
      },
      expectedEntityVersion: null,
    });
    if (first === null) throw new Error("expected first command to enqueue");
    await settleQueueMicrotasks();

    const second = queue.enqueue({
      intent: {
        kind: "update-epic-title",
        title: "Second rename",
        updatedAt: 101,
      },
      expectedEntityVersion: null,
    });
    if (second === null) throw new Error("expected second command to enqueue");
    await settleQueueMicrotasks();

    expect(queue.list()).toMatchObject([
      {
        commandId: "command-1",
        state: "pending",
        delivery: "queued",
        attempts: 1,
      },
      {
        commandId: "command-2",
        state: "pending",
        delivery: "queued",
        attempts: 0,
      },
    ]);

    now = 100 + COMMAND_AUTO_RETRY_WINDOW_MS + 1;
    queue.retryPending();
    await settleQueueMicrotasks();

    expect(queue.list()).toMatchObject([
      {
        commandId: "command-1",
        state: "pending",
        delivery: "queued",
        attempts: 2,
      },
      {
        commandId: "command-2",
        state: "pending",
        delivery: "queued",
        attempts: 0,
      },
    ]);
    expect(unknownCommandIds).toEqual([]);

    saturated = false;
    queue.retryPending();
    await settleQueueMicrotasks();

    expect(queue.list()).toMatchObject([
      {
        commandId: "command-1",
        state: "committed",
        delivery: "settled",
        attempts: 3,
      },
      {
        commandId: "command-2",
        state: "committed",
        delivery: "settled",
        attempts: 1,
      },
    ]);
    expect(sentCommandIds).toEqual([
      "command-1",
      "command-1",
      "command-1",
      "command-2",
    ]);
  });

  it("classifies an over-ceiling replay as unknown-outcome", () => {
    expect(
      classifyEpicWriteCommandFailure(
        rpcError("E_IDEMPOTENCY_OUTCOME_UNKNOWN"),
      ),
    ).toEqual({
      kind: "unknown-outcome",
      reason: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
    });
  });

  it("asks for a self-timer when the DIAL ran out, and for none when a reconnect is owed", () => {
    // The three members of the `queued` transport branch, split by the only
    // question `retryAfterMs` asks: will anything ever wake this command.
    //
    // `send`'s first gate raises `EpicWriteCommandTransportUnavailableError` on
    // exactly the predicate `drainWritePathsAfterReconnect` gates on, and a
    // stale binding is a transport change that reaches the same drain - both
    // are owed an event, so a timer would only race it. A
    // `RetryableTransportError` can
    // only be raised on the far side of that gate, which is the proof that the
    // lane is up and NOTHING is owed: unaries dial their own socket per
    // attempt, so the dial ran out underneath streams that never moved. With
    // `pump` refusing to look past the FIFO head, a null here parks this
    // command and every later metadata write for the life of the session.
    //
    // Asserted as a triple rather than one case, because the defect is the
    // branch answering UNIFORMLY - which it did, and which a single-member pin
    // would have called correct.
    expect(
      classifyEpicWriteCommandFailure(
        new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "dial failed",
          requestId: "request-1",
          method: "epic.updateTitle",
          fatalDetails: null,
        }),
      ),
    ).toEqual({
      kind: "queued",
      reason: "dial failed",
      boundedRetry: true,
      retryAfterMs: 2_000,
    });

    expect(
      classifyEpicWriteCommandFailure(
        new StaleHostBindingAuthorityError("host-1"),
      ),
    ).toMatchObject({
      kind: "queued",
      boundedRetry: false,
      retryAfterMs: null,
    });

    expect(
      classifyEpicWriteCommandFailure(
        new EpicWriteCommandTransportUnavailableError(),
      ),
    ).toMatchObject({
      kind: "queued",
      boundedRetry: false,
      retryAfterMs: null,
    });
  });

  function closedBeforeSend(
    fatalDetails: HostTransportFailureError["fatalDetails"],
  ): HostTransportFailureError {
    const error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Remote session is closed",
      requestId: "request-1",
      method: "epic.updateTitle",
      fatalDetails,
    });
    markNeverSent(error);
    return error;
  }

  it("queues a session closed before the write left, null details, on the dial timer", () => {
    expect(classifyEpicWriteCommandFailure(closedBeforeSend(null))).toEqual({
      kind: "queued",
      reason: "Remote session is closed",
      boundedRetry: true,
      retryAfterMs: 2_000,
    });
  });

  it("queues a session closed before the write left even when it carries a verdict", () => {
    expect(
      classifyEpicWriteCommandFailure(
        closedBeforeSend({
          code: "UNAUTHORIZED",
          reason: "Host access was revoked",
          incompatibleMethods: null,
          upgradeGuidance: null,
        }),
      ),
    ).toEqual({
      kind: "queued",
      reason: "Remote session is closed",
      boundedRetry: true,
      retryAfterMs: 2_000,
    });
  });

  it("classifies an unmarked post-send drop as unknown-outcome", () => {
    expect(
      classifyEpicWriteCommandFailure(
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "socket closed",
          requestId: "request-1",
          method: "epic.updateTitle",
          fatalDetails: null,
        }),
      ),
    ).toEqual({ kind: "unknown-outcome", reason: "socket closed" });
  });

  it("classifies a plain error marked as sent as unknown-outcome", () => {
    const error = new HostRpcError({
      code: "RPC_ERROR",
      message: "the session ended with the request pending",
      requestId: "request-1",
      method: "epic.updateTitle",
      fatalDetails: null,
    });
    markMayHaveReachedHost(error);
    expect(classifyEpicWriteCommandFailure(error)).toEqual({
      kind: "unknown-outcome",
      reason: "the session ended with the request pending",
    });
  });

  it("rejects an ordinary plain refusal", () => {
    expect(
      classifyEpicWriteCommandFailure(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "host refused",
          requestId: "request-1",
          method: "epic.updateTitle",
          fatalDetails: null,
        }),
      ),
    ).toEqual({
      kind: "rejected",
      resolution: {
        kind: "rejected",
        code: "RPC_ERROR",
        reason: "host refused",
        retryable: false,
      },
    });
  });
});

describe("attemptDidNotRun", () => {
  function retryable(replaySafetyFromKey: boolean): HostRpcError {
    return new RetryableTransportError({
      replaySafetyFromKey,
      code: "RPC_ERROR",
      message: "no answer",
      requestId: "request-1",
      method: "epic.updateTitle",
      fatalDetails: null,
    });
  }

  function refusal(): HostRpcError {
    return new HostRpcError({
      code: "RPC_ERROR",
      message: "host refused",
      requestId: "request-1",
      method: "epic.updateTitle",
      fatalDetails: null,
    });
  }

  function lostReply(): HostRpcError {
    return new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "socket closed",
      requestId: "request-1",
      method: "epic.updateTitle",
      fatalDetails: null,
    });
  }

  function saturatedAfterASend(): HostRpcError {
    const error = rpcError("E_IDEMPOTENCY_CACHE_SATURATED");
    markMayHaveReachedHost(error);
    return error;
  }

  it.each([
    ["a saturated host", () => rpcError("E_IDEMPOTENCY_CACHE_SATURATED"), true],
    ["a retryable host answer", () => retryable(false), true],
    ["a keyed drop that may have arrived", () => retryable(true), false],
    ["a lost reply", lostReply, false],
    ["a host refusal", refusal, false],
    ["a saturated answer after an earlier send", saturatedAfterASend, false],
  ])("reads %s", (_label, error, expected) => {
    expect(attemptDidNotRun(error())).toBe(expected);
  });
});

describe("dispatchEpicWriteCommand sends only as the account that queued the write", () => {
  const OWNER = AUTHENTICATED_USER_FIXTURE_ID;
  const OTHER = "user-other";
  const TITLE_INTENT: EpicWriteCommandIntent = {
    kind: "update-epic-title",
    title: "Queued title",
    updatedAt: 100,
  };
  const LOCAL_HOST_ID = "local-host";

  function contextFor(userId: string) {
    return createRequestContextFixture({
      origin: "renderer",
      bearerToken: `token-${userId}`,
      identity: { userId, username: userId, providerHandle: null },
    });
  }

  function openRig(hostId: string) {
    const messenger = new MockHostMessenger<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "owner-title-request",
      handlers: { "epic.updateTitle": () => ({ updated: true }) },
    });
    const queryClient = new QueryClient();
    const localEntry = {
      hostId: LOCAL_HOST_ID,
      label: LOCAL_HOST_ID,
      kind: "local",
      websocketUrl: "ws://127.0.0.1:0",
      version: "1.5.0",
      transportDialability: "dialable",
    } as const;
    const spine = new HostClient<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (id) => {
        if (id === POOL_HOST_ID) return POOL_ENTRY;
        return id === LOCAL_HOST_ID ? localEntry : null;
      },
      messenger,
    });
    const requester =
      hostId === POOL_HOST_ID
        ? spine.createRequesterForHostId(POOL_HOST_ID)
        : spine.createRequester(localEntry);
    const send = (commandId: string) =>
      dispatchEpicWriteCommand(
        { epicId: "epic-owner", requester: () => requester, owner: OWNER },
        commandId,
        TITLE_INTENT,
      );
    return {
      messenger,
      send,
      signInAs: (userId: string) => spine.setRequestContext(contextFor(userId)),
      dispose: () => {
        spine.dispose();
        queryClient.clear();
      },
    };
  }

  describe.each([
    ["a non-pool host", LOCAL_HOST_ID],
    ["the pool host", POOL_HOST_ID],
  ])("on %s", (_label, hostId) => {
    it("holds the write as queued under another account, on the first send and on the retry, and sends it once the owner signs back in", async () => {
      const rig = openRig(hostId);
      try {
        rig.signInAs(OTHER);

        for (const commandId of ["owner-first", "owner-retry"]) {
          const failure = await rig.send(commandId).then(
            () => null,
            (error: unknown) => error,
          );
          expect(failure).toBeInstanceOf(
            EpicWriteCommandTransportUnavailableError,
          );
          expect(classifyEpicWriteCommandFailure(failure)).toMatchObject({
            kind: "queued",
          });
        }
        expect(rig.messenger.calls).toHaveLength(0);

        rig.signInAs(OWNER);
        await expect(rig.send("owner-retry")).resolves.toMatchObject({
          hostId,
        });
        expect(rig.messenger.calls).toHaveLength(1);
        expect(rig.messenger.calls[0]).toMatchObject({
          method: "epic.updateTitle",
          idempotencyKey: "owner-retry",
        });
      } finally {
        rig.dispose();
      }
    });
  });
});
