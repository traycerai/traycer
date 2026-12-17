import { stubMainCallHandlers } from "./stub-main-call-handlers";
import { createWorkerStreamClient } from "../worker-stream-client";
import { createStreamProxyHost } from "../stream-proxy-host";
import { createRecordingStreamClient } from "./recording-stream-client";
import { createFakeBridgePair } from "./fake-bridge-pair";
import { stubRuntimeWorkerCallHandlers } from "./stub-runtime-worker-call-handlers";
import {
  createMainBridgeEndpoint,
  createWorkerBridgeEndpoint,
} from "../bridge-endpoint";
import { isStreamProxyEvent, type MainToWorkerEvent } from "../bridge-protocol";

/**
 * Wires the two halves through the REAL bridge pair.
 *
 * An earlier version of this helper handed each side's event straight to the
 * other through a callback. Every pin in this file passed against it - and one
 * of them was asserting about traffic that, in production, was posted into a
 * bridge that had already been disposed. A harness that bypasses the channel
 * cannot observe the channel; it reports on a path the code does not take. So
 * the pipe here is the production pipe, and only the thread is not.
 */
export function connect() {
  const recording = createRecordingStreamClient();
  const pair = createFakeBridgePair("sync");
  const toWorker: MainToWorkerEvent[] = [];
  const rejected: string[] = [];

  const workerBridge = createWorkerBridgeEndpoint(
    pair.worker,
    stubRuntimeWorkerCallHandlers({}),
  );
  const worker = createWorkerStreamClient(
    (event, transfer) => {
      workerBridge.emit(event, transfer);
    },
    (reason) => rejected.push(reason),
  );
  const mainBridge = createMainBridgeEndpoint(
    pair.main,
    stubMainCallHandlers({}),
  );
  const host = createStreamProxyHost(
    recording.client,
    (event, transfer) => {
      toWorker.push(event);
      mainBridge.emit(event, transfer);
    },
    (reason) => rejected.push(reason),
  );

  mainBridge.onEvent((event) => {
    // The SAME peel main does in `spawn-epic-runtime-worker.ts`, through the
    // same imported predicate. This rig used to forward the whole worker->main
    // union and lean on the host's `default` arm to ignore what was not its
    // own - so it exercised `handle` on inputs production never delivers, and
    // it is the reason that arm looked load-bearing. The host now takes the
    // narrowed family, and this line is where the rig earns it.
    if (isStreamProxyEvent(event)) host.handle(event);
  });
  workerBridge.onEvent((event) => {
    switch (event.kind) {
      case "stream/frame":
        worker.deliverFrame(event.frame);
        return;
      case "stream/session-version":
        worker.deliverSessionVersion(
          event.version.streamId,
          event.version.version,
        );
        return;
      case "stream/state-declaration":
        worker.deliverStateDeclaration(event.streamId);
        return;
      case "stream/status":
        worker.deliverStatus(
          event.status.streamId,
          event.status.status,
          event.status.reason,
          event.status.retryCause,
          event.status.continuity,
          event.status.openRequestSent,
        );
        return;
      case "stream/manifest":
        worker.deliverManifest(event.manifest);
        return;
      default:
        return;
    }
  });

  return { recording, worker, host, toWorker, rejected, mainBridge, pair };
}
