import { stubMainCallHandlers } from "./stub-main-call-handlers";
import {
  createWorkerStreamClient,
  type WorkerStreamClientHandle,
} from "../worker-stream-client";
import {
  createStreamProxyHost,
  type StreamProxyHost,
} from "../stream-proxy-host";
import {
  createRecordingStreamClient,
  type RecordingStreamClient,
} from "./recording-stream-client";
import { createFakeBridgePair, type FakeBridgePair } from "./fake-bridge-pair";
import { stubRuntimeWorkerCallHandlers } from "./stub-runtime-worker-call-handlers";
import {
  createMainBridgeEndpoint,
  createWorkerBridgeEndpoint,
  type MainBridgeEndpoint,
} from "../bridge-endpoint";
import { isStreamProxyEvent, type MainToWorkerEvent } from "../bridge-protocol";

/**
 * Use production bridge endpoints over the fake transport. Direct callbacks
 * would still deliver traffic after bridge disposal, masking lost messages.
 */
export function connect() {
  return connectOn(createRecordingStreamClient());
}

/** The two proxy halves {@link connectOn} wires through one bridge pair. */
export interface StreamProxyRig {
  readonly recording: RecordingStreamClient;
  readonly worker: WorkerStreamClientHandle;
  readonly host: StreamProxyHost;
  readonly toWorker: MainToWorkerEvent[];
  readonly rejected: string[];
  readonly mainBridge: MainBridgeEndpoint;
  readonly pair: FakeBridgePair;
}

/** {@link connect} over a stream client other workers share, as several workers share one mux. */
export function connectOn(recording: RecordingStreamClient): StreamProxyRig {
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
    // Use the same event filter as spawnEpicRuntimeWorker.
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
        worker.deliverStatus(event.status);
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
