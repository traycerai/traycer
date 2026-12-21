/**
 * A task-selected `epic.state.subscribe` through both real proxy halves, with
 * two workers on ONE stream client (the shared mux). What is faked is the
 * socket beneath it; the transport slice proves the real mux and its siblings.
 */
import { describe, expect, it } from "vitest";
import { STREAM_DECLARATION_REQUIRES_SELECTION } from "@traycer/protocol/host-transport/remote/stream-codec";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import { STREAM_PROXY_CANNOT_PIN_CODE } from "../stream-proxy-protocol";
import {
  connectOn,
  type StreamProxyRig,
} from "../test-support/stream-proxy-rig";
import {
  createRecordingStreamClient,
  type RecordedSession,
  type RecordingStreamClient,
} from "../test-support/recording-stream-client";

const STATE = "epic.state.subscribe";
const V1_CURSOR = { authorityEpoch: "epoch-1", position: 7 };
const V2_CURSOR = {
  major: 2 as const,
  authorityEpoch: "epoch-1",
  projectedPosition: 11,
};

const STATUS = "epic.status.subscribe";

type SelectedPair = "state1" | "state2Index1";

/** A valid modern status snapshot naming `pair`, with the viewer granted `role`. */
function statusSnapshotFrame(
  authorityEpoch: string,
  pair: SelectedPair,
  role: "owner" | "editor" | null,
) {
  return {
    kind: "snapshot",
    authorityEpoch,
    artifactPair: pair,
    securityEpoch: 1,
    permissionRole: role,
    cloudSyncStatus: "connected",
    durability: "cloud",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
    hasBinaryPayload: false,
  };
}

function permissionChangedFrame(
  authorityEpoch: string,
  securityEpoch: number,
  role: "owner" | "editor" | null,
) {
  return {
    kind: "permissionChanged",
    authorityEpoch,
    securityEpoch,
    permissionRole: role,
    hasBinaryPayload: false,
  };
}

const pairOf = (minimum: SchemaVersion): SelectedPair =>
  minimum.major === 2 ? "state2Index1" : "state1";

/**
 * Opens the worker's status stream for the task and attests it: main requires
 * the status stream's current cycle, as a valid snapshot naming the selected
 * pair under a granted role, before it declares a state line.
 */
function attestStatus(
  rig: StreamProxyRig,
  recording: RecordingStreamClient,
  epicId: string,
  pair: SelectedPair,
): RecordedSession {
  rig.worker.client.subscribe(STATUS, { epicId });
  const status = recording
    .opened()
    .filter((session) => session.method === STATUS)
    .at(-1);
  if (status === undefined) throw new Error("main opened no status session");
  // A status line below 1.4 would strip the snapshot's artifact pair.
  status.setNegotiatedVersion({ major: 1, minor: 4 });
  status.emitStatus("open", null);
  status.emitFrame(statusSnapshotFrame("epoch-1", pair, "editor"), null);
  return status;
}

/** One task on `rig` asking for `minimum`, reading the resume the test holds. */
function openWorker(
  rig: StreamProxyRig,
  epicId: string,
  minimum: SchemaVersion,
) {
  const closes: StreamCloseReason[] = [];
  const session = rig.worker.client.subscribeWithParamsProviderAtVersion?.(
    STATE,
    minimum,
    () =>
      minimum.major === 2
        ? { epicId, resume: V2_CURSOR }
        : { epicId, resume: V1_CURSOR },
  );
  if (session === undefined) throw new Error("the worker client cannot pin");
  session.onStatusChange((status, reason) => {
    if (status === "closed" && reason !== null) closes.push(reason);
  });
  return { rig, closes };
}

/** {@link openWorker} on `rig` for a stream client that is expected to open a session. */
function openOn(
  rig: StreamProxyRig,
  recording: RecordingStreamClient,
  epicId: string,
  minimum: SchemaVersion,
) {
  const worker = openWorker(rig, epicId, minimum);
  const recorded = recording.opened().at(-1);
  if (recorded === undefined) throw new Error("main opened no session");
  return { ...worker, recorded };
}

/** A worker with its status stream attested, then one task on it. */
function openTask(
  recording: RecordingStreamClient,
  epicId: string,
  minimum: SchemaVersion,
) {
  const rig = connectOn(recording);
  const status = attestStatus(rig, recording, epicId, pairOf(minimum));
  return { ...openOn(rig, recording, epicId, minimum), status };
}

function closeCode(reason: StreamCloseReason | undefined): string | null {
  return reason?.kind === "fatalError" ? reason.details.code : null;
}

describe("a task-selected state open through the stream proxy", () => {
  it("opens two tasks on the shared client, each at its own explicit minimum and negotiated line", () => {
    const recording = createRecordingStreamClient();
    const lower = openTask(recording, "task-a", { major: 1, minor: 0 });
    const canonical = openTask(recording, "task-b", { major: 2, minor: 0 });

    const states = recording
      .opened()
      .filter((session) => session.method === STATE);
    expect(states.map((s) => s.requiredVersion)).toEqual([
      { major: 1, minor: 0 },
      { major: 2, minor: 0 },
    ]);
    expect(lower.recorded.initialParams).toBeNull();

    lower.recorded.setNegotiatedVersion({ major: 1, minor: 7 });
    canonical.recorded.setNegotiatedVersion({ major: 2, minor: 0 });

    expect(lower.recorded.declare()).toEqual({
      epicId: "task-a",
      resume: V1_CURSOR,
    });
    expect(canonical.recorded.declare()).toEqual({
      epicId: "task-b",
      resume: V2_CURSOR,
    });
    const declared = (toWorker: readonly { readonly kind: string }[]) =>
      toWorker.filter((event) => event.kind === "stream/state-declaration");
    expect(declared(lower.rig.toWorker)).toHaveLength(1);
    expect(declared(canonical.rig.toWorker)).toHaveLength(1);
  });

  it("refuses a declaration whose negotiated line is not the line the task selected", () => {
    const recording = createRecordingStreamClient();
    const task = openTask(recording, "task-a", { major: 1, minor: 0 });
    task.recorded.setNegotiatedVersion({ major: 2, minor: 0 });

    expect(() => task.recorded.declare()).toThrow(
      "The transport changed the task's selected state line",
    );
  });

  it("licenses one declaration: a held then continued stream spends none, a fresh reconnect needs a new selection, and its sibling is unaffected", () => {
    const recording = createRecordingStreamClient();
    const first = openTask(recording, "task-a", { major: 1, minor: 0 });
    const sibling = openTask(recording, "task-b", { major: 2, minor: 0 });
    first.recorded.setNegotiatedVersion({ major: 1, minor: 7 });
    sibling.recorded.setNegotiatedVersion({ major: 2, minor: 0 });

    first.recorded.declare();
    first.recorded.emitContinuity("reconnecting", "held");
    first.recorded.emitContinuity("open", "continued");
    expect(first.closes).toEqual([]);

    // A fresh reconnect is a new declaration: the spent claim ends the session.
    expect(first.recorded.declare()).toBeNull();
    expect(closeCode(first.closes[0])).toBe(
      STREAM_DECLARATION_REQUIRES_SELECTION,
    );

    expect(sibling.recorded.declare()).toEqual({
      epicId: "task-b",
      resume: V2_CURSOR,
    });
    expect(sibling.closes).toEqual([]);
  });

  it("leaves the first declaration unspent through a held and continued run", () => {
    const recording = createRecordingStreamClient();
    const task = openTask(recording, "task-a", { major: 1, minor: 0 });
    task.recorded.setNegotiatedVersion({ major: 1, minor: 7 });

    task.recorded.emitContinuity("reconnecting", "held");
    task.recorded.emitContinuity("open", "continued");

    expect(task.recorded.declare()).toEqual({
      epicId: "task-a",
      resume: V1_CURSOR,
    });
    expect(task.closes).toEqual([]);
  });

  it("refuses a pending declaration once a fresh status cycle opens, sends no params, and lets a new explicit open declare", () => {
    const recording = createRecordingStreamClient();
    const stale = openTask(recording, "task-a", { major: 1, minor: 0 });
    stale.recorded.setNegotiatedVersion({ major: 1, minor: 7 });
    const declarations = (
      toWorker: readonly { readonly kind: string }[],
    ): number =>
      toWorker.filter((event) => event.kind === "stream/state-declaration")
        .length;

    // The status stream reconnects fresh and re-attests before the first declare.
    stale.status.emitStatus("reconnecting", null);
    stale.status.emitStatus("open", null);
    stale.status.emitFrame(
      statusSnapshotFrame("epoch-1", "state1", "editor"),
      null,
    );

    expect(stale.recorded.declare()).toBeNull();
    expect(closeCode(stale.closes[0])).toBe(
      STREAM_DECLARATION_REQUIRES_SELECTION,
    );
    expect(declarations(stale.rig.toWorker)).toBe(0);

    const next = openOn(stale.rig, recording, "task-a", { major: 1, minor: 0 });
    next.recorded.setNegotiatedVersion({ major: 1, minor: 7 });
    expect(next.recorded.declare()).toEqual({
      epicId: "task-a",
      resume: V1_CURSOR,
    });
    expect(next.closes).toEqual([]);
    expect(declarations(stale.rig.toWorker)).toBe(1);
  });

  it("refuses an unused declaration after a new-epoch snapshot on the same open status, and declares for a new open", () => {
    const recording = createRecordingStreamClient();
    const stale = openTask(recording, "task-a", { major: 1, minor: 0 });
    stale.recorded.setNegotiatedVersion({ major: 1, minor: 7 });

    stale.status.emitFrame(
      statusSnapshotFrame("epoch-2", "state1", "editor"),
      null,
    );

    expect(stale.recorded.declare()).toBeNull();
    expect(closeCode(stale.closes[0])).toBe(
      STREAM_DECLARATION_REQUIRES_SELECTION,
    );
    const next = openOn(stale.rig, recording, "task-a", { major: 1, minor: 0 });
    next.recorded.setNegotiatedVersion({ major: 1, minor: 7 });
    expect(next.recorded.declare()).toEqual({
      epicId: "task-a",
      resume: V1_CURSOR,
    });
  });

  it("refuses an unused declaration once the same epoch's permission is revoked on the same open status, and declares again after a grant", () => {
    const recording = createRecordingStreamClient();
    const stale = openTask(recording, "task-a", { major: 1, minor: 0 });
    stale.recorded.setNegotiatedVersion({ major: 1, minor: 7 });

    stale.status.emitFrame(permissionChangedFrame("epoch-1", 2, null), null);

    expect(stale.recorded.declare()).toBeNull();
    expect(closeCode(stale.closes[0])).toBe(
      STREAM_DECLARATION_REQUIRES_SELECTION,
    );
    stale.status.emitFrame(permissionChangedFrame("epoch-1", 3, "owner"), null);
    const next = openOn(stale.rig, recording, "task-a", { major: 1, minor: 0 });
    next.recorded.setNegotiatedVersion({ major: 1, minor: 7 });
    expect(next.recorded.declare()).toEqual({
      epicId: "task-a",
      resume: V1_CURSOR,
    });
  });

  it("refuses an explicit state@2 request against a state1 attestation before the provider is read", () => {
    const recording = createRecordingStreamClient();
    const rig = connectOn(recording);
    attestStatus(rig, recording, "task-a", "state1");
    const wrong = openOn(rig, recording, "task-a", { major: 2, minor: 0 });
    wrong.recorded.setNegotiatedVersion({ major: 2, minor: 0 });

    expect(wrong.recorded.declare()).toBeNull();

    expect(closeCode(wrong.closes[0])).toBe(
      STREAM_DECLARATION_REQUIRES_SELECTION,
    );
    expect(
      rig.toWorker.filter((event) => event.kind === "stream/state-declaration"),
    ).toHaveLength(0);
  });

  it("keeps a current state's proof when an artifactPairSelected of an expired epoch arrives on its status", () => {
    const recording = createRecordingStreamClient();
    const task = openTask(recording, "task-a", { major: 1, minor: 0 });
    task.recorded.setNegotiatedVersion({ major: 1, minor: 7 });

    task.status.emitFrame(
      {
        kind: "artifactPairSelected",
        authorityEpoch: "epoch-0",
        artifactPair: "state2Index1",
        hasBinaryPayload: false,
      },
      null,
    );

    expect(task.recorded.declare()).toEqual({
      epicId: "task-a",
      resume: V1_CURSOR,
    });
    expect(task.closes).toEqual([]);
  });

  it("closes the open with the cannot-pin code when the stream client cannot pin a line", async () => {
    const recording = createRecordingStreamClient();
    const unpinned: RecordingStreamClient = {
      ...recording,
      client: {
        ...recording.client,
        subscribeWithParamsProviderAtVersion: undefined,
      },
    };
    const rig = connectOn(unpinned);
    // As in production, main's refusal arrives after the open returns.
    rig.pair.setDelivery("queued");
    const task = openWorker(rig, "task-a", { major: 1, minor: 0 });
    await rig.pair.flush();

    expect(recording.opened()).toHaveLength(0);
    expect(closeCode(task.closes[0])).toBe(STREAM_PROXY_CANNOT_PIN_CODE);
  });
});
