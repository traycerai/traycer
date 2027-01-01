import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
/**
 * A whole-list task whose status stream drops alone, and answers under a new
 * authority epoch that serves the task's artifacts from the index instead.
 */
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRequestAbortedError,
  RetryableTransportError,
  type IHostMessenger,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  createRetryingMessenger,
  DEFAULT_TRANSPORT_RETRY_POLICY,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { createRecordingStreamClient } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { fakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { __setEpicRuntimeWorkerFactoryForTests } from "@/lib/registries/epic-runtime-worker-factory-slot";
import { createEpicSessionHandle } from "@/lib/registries/epic-session-handle-factory";
import { ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS } from "@/lib/artifacts/artifact-delete-replay";
import { createProxiedInProcessEpicRuntimeWorker } from "../../../test-support/in-process-epic-runtime-worker";
import { UNCONFIRMED_WRITE_EXPIRY } from "../../epic-write-command";
import { captureAdoptionBaseline } from "../../epic-write-adoption-baseline";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EPOCH,
  LEGACY_ROWS,
  OTHER,
  RECORDS,
  STATUS,
  grantOwner,
  laterStateSnapshot,
  openOn,
  openRecordsWorkerWith,
  resumeState,
  stateSnapshot,
  statusSnapshot,
  type RecordsWorker,
} from "./records-worker-rig";

const workers: RecordsWorker[] = [];
afterEach(() => {
  for (const worker of workers.splice(0)) worker.handle.dispose();
});

describe("a whole-list task that turns paged while its status is down", () => {
  it("drops the old records stream and retires the queued rename unsent", async () => {
    const worker = await openRecordsWorkerWith(
      { major: 1, statusMinor: 4, waitForRecordsLead: true },
      {
        hostId: null,
        writeCommand: () =>
          Promise.resolve({
            ok: true,
            hostId: "worker-records-host",
            lane: null,
          }),
        projection: null,
      },
    );
    workers.push(worker);
    worker.status.emitFrame(statusSnapshot(EPOCH, "state1"), null);
    await worker.settle();
    const records = worker.latest(RECORDS);
    expect(records.requiredVersion?.major).toBe(1);
    expect(records.declare()).toEqual({
      epicId: "worker-records-task",
      resume: null,
    });
    openOn(records, 1, 7);
    records.emitFrame(
      { ...stateSnapshot(EPOCH, "Whole-list task"), ...LEGACY_ROWS },
      null,
    );
    await worker.settle();
    grantOwner(worker.status, 2);
    await worker.settle();

    worker.status.emitStatus("reconnecting", null);
    await worker.settle();
    await worker.handle.port.call(
      "command/enqueue",
      {
        intent: {
          kind: "rename-artifact",
          artifactId: "artifact",
          title: "Renamed",
        },
      },
      [],
    );
    await worker.settle();
    openOn(worker.status, 1, 4);
    worker.status.emitFrame(
      { ...statusSnapshot(OTHER, "state2Index1"), securityEpoch: 2 },
      null,
    );
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
    await worker.settle();

    const queued = () =>
      worker.view().writeCommands?.map((command) => command.state);
    expect(records.closeCount()).toBe(1);
    expect(worker.view().artifactRecordMode).toBeNull();
    expect(queued()).toEqual(["pending"]);

    records.emitFrame(
      {
        kind: "delta",
        authorityEpoch: EPOCH,
        seq: 5,
        artifactUpserts: [],
        artifactTombstones: [],
        commentThreadUpserts: [],
        commentThreadRemovals: [],
        epicMeta: { revision: 5, meta: { title: "Late old", updatedAt: 5 } },
        hasBinaryPayload: false,
      },
      null,
    );
    await worker.settle();
    expect(worker.view().epic?.title).toBe("Whole-list task");

    const paged = worker.latest(RECORDS);
    expect(paged.requiredVersion?.major).toBe(2);
    openOn(paged, 2, 0);
    expect(paged.declare()).toEqual({
      epicId: "worker-records-task",
      resume: null,
    });
    await worker.settle();
    expect(worker.writes).toHaveLength(0);
    paged.emitFrame(stateSnapshot(OTHER, "Paged task"), null);
    await worker.settle();

    expect(worker.view().artifactRecordMode).toMatchObject({
      pair: "state2Index1",
      authorityEpoch: OTHER,
    });
    expect(worker.view().epic?.title).toBe("Paged task");
    // The rename was queued against the whole list: it is retired unsent.
    expect(queued()).toEqual(["superseded"]);
    expect(worker.writes).toHaveLength(0);
  });

  it.each([
    {
      name: "refuses replay of a sent Delete before the paged snapshot arrives",
      scenario: "replacement",
    },
    {
      name: "replays a sent Delete after resuming the same records view",
      scenario: "same-view",
    },
    {
      name: "expires a lost keyed Delete while the computer stays offline",
      scenario: "offline",
    },
    {
      name: "unblocks the next write at the first Delete deadline with its reply still held",
      scenario: "held-reply",
    },
    {
      name: "expires immediately when a late replay is refused",
      scenario: "late-replay",
    },
    {
      name: "refuses a second Delete before its first send when the row is restored",
      scenario: "second-press",
    },
    {
      name: "refuses a second Delete before the paged snapshot arrives",
      scenario: "second-press-before-replacement",
    },
    {
      name: "refuses an unsent Delete after its originating session is discarded",
      scenario: "discarded",
    },
    {
      name: "refuses an unsent Delete after its records worker detaches",
      scenario: "worker-detached",
    },
    {
      name: "rejects a delayed row Delete pressed on a retained list",
      scenario: "delayed-row",
    },
    {
      name: "sends after a long delay before the first handoff in an unchanged view",
      scenario: "before-first-handoff",
    },
    {
      name: "allows the first witnessed Delete beside a whole-list view and refuses replay",
      scenario: "witnessed",
    },
  ] as const)("$name", async ({ scenario }) => {
    const receivedFirstDelete = Promise.withResolvers<void>();
    const loseReply = Promise.withResolvers<void>();
    const retryStarted = Promise.withResolvers<void>();
    const retry = Promise.withResolvers<void>();
    const retryTaken = Promise.withResolvers<void>();
    const heldRetryReply = Promise.withResolvers<void>();
    const replayChecked = Promise.withResolvers<boolean>();
    const queuesSecondDelete =
      scenario === "second-press" ||
      scenario === "second-press-before-replacement" ||
      scenario === "discarded" ||
      scenario === "worker-detached";
    const checksReplay = scenario === "replacement" || scenario === "same-view";
    const droppedSend = (replaySafetyFromKey: boolean) =>
      new RetryableTransportError({
        code: "RPC_ERROR",
        message: "The Delete connection dropped",
        requestId: "delete-request",
        method: "epic.deleteArtifact",
        fatalDetails: null,
        replaySafetyFromKey,
      });
    let deleteAttempts = 0;
    const keys = (): (string | null)[] =>
      host.calls
        .filter((call) => call.method === "epic.deleteArtifact")
        .map((call) => call.idempotencyKey);
    const writes = () =>
      host.calls
        .map(({ method }) => method)
        .filter(
          (method) =>
            method === "epic.deleteArtifact" || method === "epic.updateTitle",
        );
    const host = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "delete-request",
      handlers: {
        "epic.deleteArtifact": async () => {
          if (keys().length === 1) {
            receivedFirstDelete.resolve();
            if (
              scenario !== "before-first-handoff" &&
              scenario !== "delayed-row"
            ) {
              await loseReply.promise;
              throw droppedSend(true);
            }
          }
          if (queuesSecondDelete && keys().length === 2) {
            retryTaken.resolve();
            await heldRetryReply.promise;
          }
          return { deleted: true, committedSeq: null };
        },
        "epic.updateTitle": () => ({ updated: true }),
      },
    });
    // The socket checks authority at handoff, including a dial for a replay.
    const transport: IHostMessenger<typeof hostRpcRegistry> = {
      request: (method, params, options) => {
        const signal = options.authority.abortSignal;
        const allowed = !signal.aborted && hostDispatchIsCurrent(signal);
        if (method === "epic.deleteArtifact") {
          deleteAttempts += 1;
          if (scenario === "before-first-handoff" && deleteAttempts === 1) {
            return Promise.reject(droppedSend(false));
          }
          if (deleteAttempts === 2) replayChecked.resolve(allowed);
        }
        if (!allowed) {
          return Promise.reject(
            new HostRequestAbortedError({
              message: "Dispatch no longer current",
              requestId: "delete-request",
              method,
              mayHaveDispatched: false,
            }),
          );
        }
        return host.request(method, params, options);
      },
      requestWithResponseTimeout: (method, params, timeoutMs, options) =>
        host.requestWithResponseTimeout(method, params, timeoutMs, options),
    };
    const epicId = "worker-records-task";
    const userId = AUTHENTICATED_USER_FIXTURE_ID;
    const computer = {
      hostId: "worker-records-host",
      kind: "local",
      label: "Computer",
      version: "1.5.0",
      websocketUrl: "ws://127.0.0.1:0",
      transportDialability: "dialable",
    } as const;
    const queries = new QueryClient();
    const client = new HostClient({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queries),
      findHostById: (id) => (id === computer.hostId ? computer : null),
      messenger: createRetryingMessenger(transport, {
        ...DEFAULT_TRANSPORT_RETRY_POLICY,
        maxRetries:
          scenario === "offline"
            ? 0
            : DEFAULT_TRANSPORT_RETRY_POLICY.maxRetries,
        sleep: () => {
          retryStarted.resolve();
          return retry.promise;
        },
      }),
    });
    client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "test-token",
        identity: { userId, username: "owner", providerHandle: null },
      }),
    );
    const requester = client.createRequester(computer);
    const recording = createRecordingStreamClient();
    recording.setMethodVersion(STATUS, { major: 1, minor: 4 });
    recording.setMethodVersion(RECORDS, { major: 1, minor: 7 });
    const worker = createProxiedInProcessEpicRuntimeWorker();
    const heldEnqueue = Promise.withResolvers<() => void>();
    __setEpicRuntimeWorkerFactoryForTests(() => {
      const target = worker.createWorker();
      if (scenario !== "delayed-row") return target;
      let holdNext = true;
      return {
        ...target,
        postMessage: (message, transfers) => {
          if (
            holdNext &&
            isMainToWorkerFrame(message) &&
            message.frame === "call" &&
            message.call.kind === "command/enqueue"
          ) {
            holdNext = false;
            heldEnqueue.resolve(() => target.postMessage(message, transfers));
            return;
          }
          target.postMessage(message, transfers);
        },
      };
    });
    const handle = createEpicSessionHandle({
      epicId,
      hostId: computer.hostId,
      userId,
      readRequesterTarget: () => ({
        targetHostId: computer.hostId,
        targetHostClient: requester,
        sessionHostId: null,
        sessionHostClient: null,
      }),
      openTransport: (hostId) => {
        const base = fakeDurableStreamTransports().opener(hostId);
        return {
          ...base,
          wsStreamClient: {
            ...base.wsStreamClient,
            ...recording.client,
            getMethodSupport: () => "supported",
          },
        };
      },
      onAuthError: () => undefined,
      adoptLegacyPersistKey: () => undefined,
      markHealthy: () => undefined,
      onRuntimeFatal: () => undefined,
    });
    const openWholeList = async () => {
      await worker.flush();
      const status = recording.opened().find((lane) => lane.method === STATUS);
      if (status === undefined) throw new Error("expected a status lane");
      openOn(status, 1, 4);
      status.emitFrame(statusSnapshot(EPOCH, "state1"), null);
      await worker.flush();
      const records = recording
        .opened()
        .find((lane) => lane.method === RECORDS);
      if (records === undefined) throw new Error("expected a records lane");
      openOn(records, 1, 7);
      records.emitFrame(
        { ...stateSnapshot(EPOCH, "Whole-list task"), ...LEGACY_ROWS },
        null,
      );
      grantOwner(status, 2);
      await worker.flush();
      const pressView = handle.store.getState().artifactDeleteView?.id;
      expect(pressView).toBeTruthy();
      return { status, records, pressView };
    };
    const openWholeListAndQueueDelete = async () => {
      const list = await openWholeList();
      if (!checksReplay) {
        worker.setDelivery("sync");
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      }
      const firstSend = Date.now();
      const commandId = await handle.store.getState().enqueueWriteCommand({
        kind: "delete-artifact",
        artifactId: "artifact",
      });
      if (commandId === null) throw new Error("expected a queued Delete");
      return { ...list, firstSend, commandId };
    };
    const checkDelayedRow = async (): Promise<void> => {
      const { status, records } = await openWholeList();
      const view = () => handle.store.getState().artifactDeleteView;
      status.emitStatus("reconnecting", null);
      await worker.flush();
      records.emitFrame(
        {
          kind: "delta",
          authorityEpoch: EPOCH,
          seq: 5,
          artifactUpserts: [],
          artifactTombstones: [],
          commentThreadUpserts: [],
          commentThreadRemovals: [],
          epicMeta: {
            revision: 5,
            meta: { title: "Missed title", updatedAt: 5 },
          },
          hasBinaryPayload: false,
        },
        null,
      );
      await worker.flush();
      openOn(status, 1, 4);
      status.emitFrame(
        {
          ...statusSnapshot(EPOCH, "state1"),
          permissionRole: "owner",
          securityEpoch: 2,
        },
        null,
      );
      await worker.flush();
      expect(view()).toBeNull();
      expect(handle.store.getState().artifacts.byId.artifact).toBeDefined();

      const pressDelete = () =>
        handle.store.getState().enqueueWriteCommand({
          kind: "delete-artifact",
          artifactId: "artifact",
        });
      const oldPress = pressDelete();
      const release = await heldEnqueue.promise;
      try {
        const replacement = recording
          .opened()
          .findLast((lane) => lane.method === RECORDS);
        if (replacement === undefined || replacement === records)
          throw new Error("expected a replacement records lane");
        openOn(replacement, 1, 7);
        replacement.emitFrame(
          { ...laterStateSnapshot(EPOCH, "Restored task"), ...LEGACY_ROWS },
          null,
        );
        await worker.flush();
        expect(view()?.id).toBeTruthy();
        expect(handle.store.getState().artifacts.byId.artifact).toBeDefined();
      } finally {
        release();
      }
      const refused = await oldPress;
      await worker.flush();
      expect(keys()).toEqual([]);
      expect(refused).toBeNull();

      const accepted = await pressDelete();
      await worker.flush();
      expect(accepted).not.toBeNull();
      expect(keys()).toEqual([accepted]);
    };
    const checkWitnessedDelete = async (): Promise<void> => {
      const { pressView } = await openWholeList();
      const state = handle.store.getState();
      const intent = {
        kind: "delete-artifact",
        artifactId: "artifact",
      } as const;
      const confirmedWitness = captureAdoptionBaseline(
        {
          taskId: epicId,
          title: "Whole-list task",
          artifacts: state.artifacts,
        },
        intent,
      );
      if (confirmedWitness?.kind !== "delete-artifact")
        throw new Error("expected a valid Delete witness");
      const id = await state.enqueueWriteCommand({
        ...intent,
        confirmedWitness,
      });
      if (id === null) throw new Error("expected a queued witnessed Delete");
      await worker.flush();
      expect(keys()).toEqual([id]);
      const send = handle.store.getState().writeCommandSend(id);
      if (send === null) throw new Error("expected a retained send");

      loseReply.resolve();
      await retryStarted.promise;
      expect(handle.store.getState().artifactDeleteView?.id).toBe(pressView);
      retry.resolve();
      expect(await replayChecked.promise).toBe(false);
      expect(await send).toMatchObject({
        ok: false,
        mayHaveRun: true,
        failure: { kind: "unknown-outcome" },
      });
      expect(keys()).toEqual([id]);
    };
    try {
      if (scenario === "witnessed") {
        await checkWitnessedDelete();
        return;
      }
      if (scenario === "delayed-row") {
        await checkDelayedRow();
        return;
      }
      const { status, records, pressView, firstSend, commandId } =
        await openWholeListAndQueueDelete();
      if (scenario === "before-first-handoff") {
        const send = handle.store.getState().writeCommandSend(commandId);
        if (send === null) throw new Error("expected a retained send");
        await retryStarted.promise;
        await vi.advanceTimersByTimeAsync(
          ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS + 1_000,
        );
        expect(keys()).toEqual([]);
        expect(handle.store.getState().artifactDeleteView?.id).toBe(pressView);
        retry.resolve();

        expect(await send).toMatchObject({ ok: true, deleted: true });
        expect(keys()).toEqual([commandId]);
        return;
      }
      await receivedFirstDelete.promise;
      expect(keys()).toEqual([commandId]);

      const flushProjection = async (): Promise<void> => {
        if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
        else await worker.flush();
      };
      const openPagedBeforeSnapshot = async () => {
        status.emitStatus("reconnecting", null);
        await flushProjection();
        openOn(status, 1, 4);
        status.emitFrame(
          { ...statusSnapshot(OTHER, "state2Index1"), securityEpoch: 2 },
          null,
        );
        await flushProjection();
        const paged = recording
          .opened()
          .findLast((lane) => lane.method === RECORDS);
        if (paged === undefined || paged === records)
          throw new Error("expected a replacement records lane");
        expect(records.closeCount()).toBe(1);
        openOn(paged, 2, 0);
        await flushProjection();
        return paged;
      };

      const expectUnsent = async (id: string, endView: () => Promise<void>) => {
        const send = handle.store.getState().writeCommandSend(id);
        if (send === null) throw new Error("expected a retained send");
        await endView();
        heldRetryReply.resolve();
        const outcome = await send;
        expect(keys()).toEqual([commandId, commandId]);
        expect(outcome).toMatchObject({
          ok: false,
          mayHaveRun: false,
          failure: {
            kind: "rejected",
            resolution: { kind: "abandoned" },
          },
        });
      };

      const checkSecondPress = async (): Promise<void> => {
        const state = (id: string) =>
          handle.store
            .getState()
            .writeCommands.find((command) => command.commandId === id);
        await vi.advanceTimersByTimeAsync(25_000);
        loseReply.resolve();
        await retryStarted.promise;
        retry.resolve();
        await retryTaken.promise;
        await vi.advanceTimersByTimeAsync(
          ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS - 25_000 + 2,
        );
        expect(state(commandId)?.resolution).toMatchObject({
          via: UNCONFIRMED_WRITE_EXPIRY,
        });

        const secondId = await handle.store.getState().enqueueWriteCommand({
          kind: "delete-artifact",
          artifactId: "artifact",
        });
        if (secondId === null)
          throw new Error("expected another queued Delete");
        expect(state(secondId)).toMatchObject({ delivery: "sending" });
        expect(keys()).toEqual([commandId, commandId]);

        if (scenario === "discarded") {
          await expectUnsent(secondId, () => {
            // Disposing this task does not dispose the window's shared host client.
            handle.dispose();
            expect(handle.store.getState().writeSessionEnded).toBe(true);
            expect(handle.store.getState().artifactDeleteView?.id).toBe(
              pressView,
            );
            return Promise.resolve();
          });
          return;
        }
        if (scenario === "second-press-before-replacement") {
          await expectUnsent(secondId, async () => {
            await openPagedBeforeSnapshot();
          });
          expect(handle.store.getState().artifactDeleteView).toBeNull();
          return;
        }
        if (scenario === "worker-detached") {
          await expectUnsent(secondId, () => {
            const runtime = worker.composedRuntime();
            if (runtime === null) throw new Error("expected an active worker");
            runtime.detachTransport();
            expect(handle.store.getState().writeSessionEnded).toBe(false);
            return flushProjection();
          });
          expect(handle.store.getState().artifactDeleteView).toBeNull();
          return;
        }

        records.emitStatus("reconnecting", null);
        openOn(records, 1, 7);
        records.emitFrame(
          { ...laterStateSnapshot(EPOCH, "Restored task"), ...LEGACY_ROWS },
          null,
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(handle.store.getState().artifactDeleteView?.id).toBeTruthy();
        expect(handle.store.getState().artifactDeleteView?.id).not.toBe(
          pressView,
        );
        expect(handle.store.getState().artifacts.byId.artifact).toBeDefined();

        const behind = await handle.store.getState().enqueueWriteCommand({
          kind: "update-epic-title",
          title: "Independent write",
          updatedAt: Date.now(),
        });
        if (behind === null) throw new Error("expected a queued title change");
        heldRetryReply.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(keys()).toEqual([commandId, commandId]);
        expect(state(secondId)).toMatchObject({ state: "abandoned" });
        expect(state(secondId)?.mayHaveRun).not.toBe(true);
        expect(handle.store.getState().artifacts.byId.artifact).toBeDefined();
        expect(state(behind)).toMatchObject({ state: "committed" });
        expect(writes()).toEqual([
          "epic.deleteArtifact",
          "epic.deleteArtifact",
          "epic.updateTitle",
        ]);
      };

      if (queuesSecondDelete) {
        await checkSecondPress();
        return;
      }

      const checkExpiry = async (): Promise<void> => {
        const command = () =>
          handle.store
            .getState()
            .writeCommands.find((entry) => entry.commandId === commandId);
        const timeout = ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS;
        let behind: string | null = null;
        if (scenario === "held-reply") {
          behind = await handle.store.getState().enqueueWriteCommand({
            kind: "update-epic-title",
            title: "Independent write",
            updatedAt: Date.now(),
          });
          expect(behind).toBeTruthy();
          expect(writes()).toEqual(["epic.deleteArtifact"]);
        }

        await vi.advanceTimersByTimeAsync(timeout - 1_000);
        if (scenario === "offline") {
          status.emitStatus("reconnecting", null);
          loseReply.resolve();
          await vi.advanceTimersByTimeAsync(0);
          expect(command()).toMatchObject({
            attempts: 1,
            mayHaveRun: true,
            state: "pending",
          });
        } else if (scenario === "late-replay") {
          loseReply.resolve();
          await retryStarted.promise;
          vi.setSystemTime(firstSend + timeout + 1_000);
          retry.resolve();
          expect(await replayChecked.promise).toBe(false);
        }
        expect(command()).toMatchObject({ state: "pending" });
        await vi.advanceTimersByTimeAsync(
          scenario === "late-replay" ? 2 : 1_002,
        );
        expect(command()).toMatchObject({
          attempts: 1,
          mayHaveRun: true,
          state: "superseded",
          resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
        });
        expect(keys()).toEqual([commandId]);
        if (behind !== null) {
          expect(
            handle.store
              .getState()
              .writeCommands.find((entry) => entry.commandId === behind),
          ).toMatchObject({ state: "committed" });
          expect(writes()).toEqual(["epic.deleteArtifact", "epic.updateTitle"]);
        }
      };

      if (!checksReplay) {
        await checkExpiry();
        return;
      }

      const checkReplay = async (): Promise<void> => {
        const send = handle.store.getState().writeCommandSend(commandId);
        if (send === null) throw new Error("expected a retained send");
        loseReply.resolve();
        await retryStarted.promise;
        if (scenario === "same-view") {
          records.emitStatus("reconnecting", null);
          await flushProjection();
          openOn(records, 1, 7);
          resumeState(records, EPOCH, 4);
          await flushProjection();
          expect(handle.store.getState().artifactDeleteView?.id).toBe(
            pressView,
          );

          retry.resolve();
          expect(await replayChecked.promise).toBe(true);
          expect(await send).toMatchObject({ ok: true, deleted: true });
          expect(keys()).toEqual([commandId, commandId]);
          return;
        }

        const paged = await openPagedBeforeSnapshot();
        retry.resolve();
        expect(await replayChecked.promise).toBe(false);
        expect(await send).toMatchObject({
          ok: false,
          mayHaveRun: true,
          failure: { kind: "unknown-outcome" },
        });
        expect(keys()).toEqual([commandId]);
        expect(handle.store.getState().artifactDeleteView).toBeNull();

        paged.emitFrame(stateSnapshot(OTHER, "Paged task"), null);
        await flushProjection();
        expect(handle.store.getState().artifactRecordMode).toMatchObject({
          pair: "state2Index1",
          authorityEpoch: OTHER,
        });
      };
      await checkReplay();
    } finally {
      loseReply.resolve();
      retry.resolve();
      heldRetryReply.resolve();
      handle.dispose();
      client.dispose();
      queries.clear();
      __setEpicRuntimeWorkerFactoryForTests(null);
      vi.useRealTimers();
    }
  });
});
