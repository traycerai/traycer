/**
 * A real runtime core driven through state declarations, with a recording
 * stream client on the other side of its bridge. The helpers emit the status
 * and records frames that declare an artifact pair.
 */
import { expect } from "vitest";
import type { EpicArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
import {
  createMessagePortTransport,
  type BridgeMessageEventLike,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import type { WriteCommandOutcome } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { createRecordingStreamClient } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import type {
  RecordedSession,
  RecordingStreamClient,
} from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import { createRecordingAccountingPort } from "../../../test-support/accounting-port-fixture";
import { startEpicRuntimeWorkerHost } from "../epic-runtime-worker-host";
import {
  buildProxiedRuntimeFactories,
  installEpicRuntimeCore,
} from "../install-epic-runtime-core";
import type { EpicRuntimeProjection } from "../../epic-runtime-projection";
import {
  spawnEpicRuntimeWorker,
  type EpicRuntimeWorkerHandle,
  type RuntimeWorkerLike,
} from "../spawn-epic-runtime-worker";

/** A worker opened by {@link openRecordsWorker}, and what it has published. */
export interface RecordsWorker {
  readonly handle: EpicRuntimeWorkerHandle;
  readonly recording: RecordingStreamClient;
  readonly status: RecordedSession;
  readonly latest: (method: string) => RecordedSession;
  readonly sessions: (method: string) => RecordedSession[];
  readonly applied: Partial<EpicRuntimeProjection>[];
  readonly settle: () => Promise<void>;
  readonly writes: unknown[];
  readonly view: () => Partial<EpicRuntimeProjection>;
  /**
   * Posts one call frame of the given kind and request as it is, with no
   * type behind it, and resolves with the result frame the worker answers.
   */
  readonly postRawCall: (kind: string, request: unknown) => Promise<unknown>;
}

/** Main's answers to the worker about which methods the computer serves. */
export interface MethodSupportControl {
  readonly set: (
    method: string,
    support: "unknown" | "supported" | "unsupported",
  ) => void;
}

export function bootProbeWorker(): Worker {
  return new Worker(
    new URL("../test-support/boot-probe-worker-entry.ts", import.meta.url),
    { type: "module" },
  );
}

function messageChannelWorker(): RuntimeWorkerLike {
  // Both ports deliver cloned messages in send order, after the posting call
  // returns. Each pair owns its own worker host, core and stream proxy.
  const { port1, port2 } = new MessageChannel();
  const host = startEpicRuntimeWorkerHost(createMessagePortTransport(port2));
  installEpicRuntimeCore(host, buildProxiedRuntimeFactories);
  port1.start();
  return {
    postMessage: (message, transfers) => port1.postMessage(message, transfers),
    addEventListener: (kind, listener) =>
      port1.addEventListener(kind, listener),
    removeEventListener: (kind, listener) =>
      port1.removeEventListener(kind, listener),
    terminate: () => {
      host.shutdown();
      port1.close();
      port2.close();
    },
    onWorkerFault: () => {},
  };
}

/** The pair a status lead declares to select the `major` records line. */
function defaultPair(
  major: 1 | 2,
  statusMinor: 3 | 4 | 7,
): EpicArtifactPair | null {
  if (major === 2) return "state2Index1";
  return statusMinor === 3 ? null : "state1";
}

function recordsWorkerTarget(bootProbe: true | undefined): RuntimeWorkerLike {
  if (bootProbe !== true) return messageChannelWorker();
  const worker = bootProbeWorker();
  return {
    postMessage: (message, transfers) => worker.postMessage(message, transfers),
    addEventListener: (_kind, listener) =>
      worker.addEventListener("message", listener),
    removeEventListener: (_kind, listener) =>
      worker.removeEventListener("message", listener),
    terminate: () => worker.terminate(),
    onWorkerFault: (listener) =>
      worker.addEventListener("error", (error) => listener(error.message)),
  };
}

export const RECORDS = "epic.state.subscribe";
export const STATUS = "epic.status.subscribe";
export const EPOCH = "task-epoch";
export const OTHER = "next-task-epoch";

export function openOn(
  session: RecordedSession,
  major: number,
  minor: number,
): void {
  session.setNegotiatedVersion({ major, minor });
  session.emitStatus("open", null);
}

export function statusSnapshot(
  authorityEpoch: string,
  artifactPair: EpicArtifactPair | null,
) {
  return {
    kind: "snapshot",
    authorityEpoch,
    artifactPair,
    securityEpoch: 1,
    permissionRole: "editor",
    cloudSyncStatus: "connected",
    durability: "cloud",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
    hasBinaryPayload: false,
  };
}

export function stateSnapshot(authorityEpoch: string, title: string) {
  return {
    kind: "snapshot",
    authorityEpoch,
    position: 4,
    basis: "cold",
    reconciledWithCloud: true,
    epicMeta: { revision: 1, meta: { title, updatedAt: 1 } },
    commentThreads: [
      {
        artifactId: "artifact",
        threadId: "thread",
        resolved: false,
        createdAt: 1,
        comments: [],
        data: { createdByUserId: "user" },
        revision: 1,
      },
    ],
    hasBinaryPayload: false,
  };
}

export function laterStateSnapshot(authorityEpoch: string, title: string) {
  const snapshot = stateSnapshot(authorityEpoch, title);
  return {
    ...snapshot,
    position: 5,
    epicMeta: {
      revision: 2,
      meta: { ...snapshot.epicMeta.meta, updatedAt: 2 },
    },
  };
}

export const LEGACY_ROWS = {
  artifactRecords: [
    {
      kind: "spec",
      id: "artifact",
      folderName: "artifact",
      title: "Artifact",
      createdAt: 1,
      updatedAt: 1,
      createdManually: false,
      parentId: null,
      layout: "folder",
      revision: 1,
    },
  ],
  deletedArtifacts: [
    {
      kind: "spec",
      id: "retired",
      title: "Retired",
      deletedAt: "2026-01-01T00:00:00.000Z",
      revision: 1,
    },
  ],
};

/** A worker with a real store on its projection: main's end, and its writes. */
export interface RecordsWorkerMain {
  readonly hostId: string | null;
  /** Answers each write the worker sends, with what its request carries. */
  readonly writeCommand: (
    commandId: string,
    intent: unknown,
    attempt: number,
    fieldValues: readonly (string | number | null)[] | null,
  ) => Promise<WriteCommandOutcome>;
  /** Receives every projection publication, as the store's own handler. */
  readonly projection: {
    readonly apply: (
      patch: Partial<EpicRuntimeProjection>,
      revision: number,
    ) => void;
  } | null;
}

export async function openRecordsWorker(options: {
  readonly major: 1 | 2;
  readonly statusMinor: 3 | 4 | 7;
  readonly hostId?: string;
  readonly waitForRecordsLead?: boolean;
  readonly bootProbe?: true | undefined;
  /** Answers each write the worker sends; committed to `hostId` when absent. */
  readonly writeCommand?: (
    commandId: string,
    intent: unknown,
    attempt: number,
    fieldValues: readonly (string | number | null)[] | null,
  ) => Promise<WriteCommandOutcome>;
}): Promise<RecordsWorker> {
  const { writeCommand } = options;
  return openRecordsWorkerWith(
    {
      major: options.major,
      statusMinor: options.statusMinor,
      waitForRecordsLead: options.waitForRecordsLead === true,
      bootProbe: options.bootProbe,
    },
    {
      hostId: options.hostId ?? null,
      writeCommand: (commandId, intent, attempt, fieldValues) =>
        writeCommand?.(commandId, intent, attempt, fieldValues) ??
        Promise.resolve({
          ok: true,
          hostId: options.hostId ?? "worker-records-host",
          lane: null,
        }),
      projection: null,
    },
  );
}

/** {@link openRecordsWorker} with main's end given: a store, or `null`. */
export async function openRecordsWorkerWith(
  options: {
    readonly major: 1 | 2;
    readonly statusMinor: 3 | 4 | 7;
    readonly waitForRecordsLead: boolean;
    readonly bootProbe?: true | undefined;
    /**
     * Given, the streams share one remote connection, so the worker opens its
     * records beside the status: called with that stream, before the status
     * answers.
     */
    readonly onRecordsAhead?: (session: RecordedSession) => void;
    /** Receives the control for main's method support; every method is supported until set. */
    readonly onSupportControl?: (control: MethodSupportControl) => void;
  },
  main: RecordsWorkerMain,
): Promise<RecordsWorker> {
  const { major, statusMinor } = options;
  const hostId = main.hostId ?? "worker-records-host";
  const recording = createRecordingStreamClient();
  const worker = recordsWorkerTarget(options.bootProbe);
  const supportOverrides = new Map<
    string,
    "unknown" | "supported" | "unsupported"
  >();
  const supportListeners = new Set<() => void>();
  options.onSupportControl?.({
    set: (method, support) => {
      supportOverrides.set(method, support);
      for (const listener of supportListeners) listener();
    },
  });
  const applied: Partial<EpicRuntimeProjection>[] = [];
  const writes: unknown[] = [];
  const faults: string[] = [];
  let view: Partial<EpicRuntimeProjection> = {
    artifactRecordMode: null,
    snapshotFetchError: null,
  };
  recording.setMethodVersion(RECORDS, { major, minor: major === 1 ? 7 : 0 });
  recording.setMethodVersion(STATUS, { major: 1, minor: statusMinor });
  const handle = spawnEpicRuntimeWorker<Partial<EpicRuntimeProjection>>({
    epicId: "worker-records-task",
    hostId,
    windowLabel: "records-worker-test",
    createWorker: () => worker,
    relay: {
      log: () => {},
      fatal: (message) => faults.push(message),
    },
    methodSupport: {
      getMethodSupport: (method) => supportOverrides.get(method) ?? "supported",
      subscribeMethodSupport: (listener) => {
        supportListeners.add(listener);
        return () => {
          supportListeners.delete(listener);
        };
      },
    },
    streams:
      options.onRecordsAhead === undefined
        ? recording.client
        : { ...recording.client, sharesRemoteConnection: true },
    accounting: createRecordingAccountingPort().port,
    body: { applyDocUpdate: () => {}, applyAwareness: () => {} },
    laneUnary: () =>
      Promise.resolve({ ok: false, reason: "Unavailable in fixture" }),
    writeCommand: (commandId, intent, attempt, { fieldValues }) => {
      writes.push(intent);
      return main.writeCommand(commandId, intent, attempt, fieldValues);
    },
    projection: {
      accept: (value): Partial<EpicRuntimeProjection> | null =>
        typeof value === "object" && value !== null ? value : null,
      apply: (patch, revision) => {
        applied.push(patch);
        view = { ...view, ...patch };
        main.projection?.apply(patch, revision);
      },
      reject: (reason) => faults.push(reason),
    },
  });
  // The port answers behind prior inbound stream frames on the same bridge.
  const settle = async (): Promise<void> => {
    await handle.port.call(
      "body/session-records",
      { artifactId: "settle", docGuid: "settle", sessions: [] },
      [],
    );
    expect(faults).toEqual([]);
  };
  const sessions = (method: string) =>
    recording.opened().filter((session) => session.method === method);
  const latest = (method: string): RecordedSession => {
    const found = sessions(method).at(-1);
    if (found === undefined) throw new Error(`No ${method} session`);
    return found;
  };
  let rawCallId = 1_000_000;
  const postRawCall = (kind: string, request: unknown): Promise<unknown> => {
    rawCallId += 1;
    const callId = rawCallId;
    return new Promise((resolve) => {
      const onMessage = (event: BridgeMessageEventLike): void => {
        const frame: unknown = event.data;
        if (
          typeof frame === "object" &&
          frame !== null &&
          Reflect.get(frame, "frame") === "result" &&
          Reflect.get(frame, "callId") === callId
        ) {
          worker.removeEventListener("message", onMessage);
          resolve(Reflect.get(frame, "result"));
        }
      };
      worker.addEventListener("message", onMessage);
      worker.postMessage(
        { frame: "call", callId, call: { kind, request } },
        [],
      );
    });
  };
  try {
    await handle.ready;
    await settle();
    const status = latest(STATUS);
    options.onRecordsAhead?.(latest(RECORDS));
    openOn(status, 1, statusMinor);
    if (!options.waitForRecordsLead) {
      // The shipped selection opens records only behind a status lead.
      status.emitFrame(
        statusSnapshot(EPOCH, defaultPair(major, statusMinor)),
        null,
      );
      await settle();
      openOn(latest(RECORDS), major, major === 1 ? 7 : 0);
    }
    return {
      handle,
      recording,
      status,
      latest,
      sessions,
      applied,
      settle,
      writes,
      view: () => view,
      postRawCall,
    };
  } catch (error) {
    handle.dispose();
    throw error;
  }
}

export function projectedPosition(authorityEpoch: string, position: number) {
  return { major: 2, authorityEpoch, projectedPosition: position };
}

export function resumeState(
  session: RecordedSession,
  authorityEpoch: string,
  position: number,
): void {
  session.emitFrame(
    {
      kind: "resumed",
      authorityEpoch,
      position,
      reconciledWithCloud: true,
      hasBinaryPayload: false,
    },
    null,
  );
}

export function refuseRecords(session: RecordedSession): void {
  session.emitStatus("closed", {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code: "PAIR_NOT_SELECTED",
      reason: "Pair was refused",
      retryable: false,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  });
}

export function grantOwner(
  status: RecordedSession,
  securityEpoch: number,
): void {
  status.emitFrame(
    {
      kind: "permissionChanged",
      authorityEpoch: EPOCH,
      securityEpoch,
      permissionRole: "owner",
      hasBinaryPayload: false,
    },
    null,
  );
}
