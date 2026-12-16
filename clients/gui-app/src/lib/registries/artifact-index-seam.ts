/**
 * The artifact index seam: the one place that decides, per task session,
 * whether the session reads its artifacts through the index lane
 * (`epic.index.subscribe`). When it does, the session controller opens an
 * index session (`stores/epics/artifact-index/artifact-index-session.ts`)
 * beside the task session and disposes it with that session, and the tab's
 * providers hand it to the components under the task
 * (`ArtifactIndexSessionContext`).
 *
 * A session uses the lane only once it has negotiated
 * `epic.state.subscribe@2` with a computer that serves the lane: `@2` carries
 * no artifact rows, so the two arrive together or not at all. The app offers
 * `epic.state.subscribe@1` only (`CLIENT_SERVED_STREAM_MAJORS`), so today no
 * session uses the lane and every reader keeps the whole index; lifting that
 * pin is what turns it on. A test turns it on with a source of its own.
 *
 * Decided once per session, as soon as its transport knows what the computer
 * serves, and held for the session's life: nothing moves between the whole
 * index and the lane while a session lasts. A session that loses the lane
 * shows the lane's own stale and unavailable states.
 */
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { EpicIndexStreamClientFactory } from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import { EpicIndexStreamClient } from "@traycer-clients/shared/host-transport/epic-index-stream-client";
import {
  createArtifactIndexSession,
  type ArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session";
import { indexHeldRowCount } from "@/stores/epics/artifact-index/artifact-index-store";
import type { ArtifactIndexAccount } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { ensureProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";

/** Where a task session's index lane comes from. */
export interface ArtifactIndexLaneSource {
  /**
   * Whether the session on `client` reads its artifacts through the index
   * lane: `null` while its transport cannot say yet.
   */
  readonly serves: (
    client: IHostStreamClient<HostStreamRpcRegistry>,
  ) => boolean | null;
  /** The stream client the session's index lane subscribes on. */
  readonly streamClientFor: (
    client: IHostStreamClient<HostStreamRpcRegistry>,
  ) => IStreamClient<HostStreamRpcRegistry>;
}

/**
 * Whether `client` negotiated the index lane's state major with a computer
 * that serves the lane; `null` until its handshake says.
 */
export function artifactIndexLaneServed(
  client: IHostStreamClient<HostStreamRpcRegistry>,
): boolean | null {
  const state = client.getMethodSchemaVersion("epic.state.subscribe");
  if (state === null) {
    // A computer that refuses the state lane serves no index lane beside it.
    return client.getMethodSupport("epic.state.subscribe") === "unsupported"
      ? false
      : null;
  }
  if (state.major !== 2) return false;
  const lane = client.getMethodSupport("epic.index.subscribe");
  if (lane === "unknown") return null;
  return lane === "supported";
}

/** The app's source: the lane rides the task session's own transport. */
export const SESSION_ARTIFACT_INDEX_LANE: ArtifactIndexLaneSource = {
  serves: artifactIndexLaneServed,
  streamClientFor: (client) => client,
};

/** Index lane subscriptions on `streamClient`. */
export function indexLaneOn(
  streamClient: IStreamClient<HostStreamRpcRegistry>,
): EpicIndexStreamClientFactory {
  return (laneEpicId, callbacks) =>
    new EpicIndexStreamClient({
      wsStreamClient: streamClient,
      epicId: laneEpicId,
      callbacks,
    });
}

/**
 * An index session for `epicId` on `streamClient`, its rows counted in the
 * process's memory telemetry and its bytes charged to `account` (the task's
 * book), until it is disposed. A session with no account is not charged.
 */
export function openArtifactIndexSession(
  epicId: string,
  streamClient: IStreamClient<HostStreamRpcRegistry>,
  account: ArtifactIndexAccount | null,
): ArtifactIndexSession {
  const session = createArtifactIndexSession({
    epicId,
    streamClientFactory: indexLaneOn(streamClient),
    schedule: queueMicrotask,
    now: () => performance.now(),
  });
  const stopCounting = ensureProcessMemoryRuntime(
    createRendererRuntimeEnvironment(),
  ).artifactIndexes.attach(() => indexHeldRowCount(session.store.getState()));
  const stopCharging =
    account === null ? () => undefined : chargeToBook(session, account);
  return {
    ...session,
    dispose: () => {
      stopCharging();
      stopCounting();
      session.dispose();
    },
  };
}

/**
 * Charge what `session` holds to its task's book: once now, and once after
 * each run of changes to it, as the coverage flush batches them.
 */
function chargeToBook(
  session: ArtifactIndexSession,
  account: ArtifactIndexAccount,
): () => void {
  const charge = account.charge(session);
  let scheduled = false;
  const unsubscribe = session.subscribeMemory(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      charge.settle();
    });
  });
  charge.settle();
  return () => {
    unsubscribe();
    charge.release();
  };
}
