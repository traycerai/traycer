/**
 * The composition root, as it is built inside the worker.
 *
 * Two halves, deliberately separable:
 *
 *   - {@link buildProxiedStreamFactories} constructs the three typed stream
 *     wrappers over a proxied `IStreamClient` so method-specific Zod decoding
 *     runs off the main thread.
 *   - {@link createEpicRuntimeComposition} takes those factories as an
 *     EXPLICIT option and constructs the runtime.
 *
 * Production builds the factories over the proxy. Tests can pass their
 * own factories through an in-process worker to exercise the same core.
 *
 * What this module does NOT do is decide where its live reads come from. The
 * negotiated manifest and the signed-in user are main-thread facts, pushed in
 * and read here as plain functions - see `stream-proxy-protocol.ts` for why the
 * transport stays where it is, and the protocol header for why `current-user`
 * is its own event rather than a field on the manifest.
 */
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import {
  EPIC_STATE_PAIR_AHEAD_OF_STATUS,
  EpicStateStreamClient,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import { EpicStatusStreamClient } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { ArtifactStreamClient } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type { RuntimeEnvironment } from "@traycer-clients/shared/replica-runtime/runtime-environment";
import type { CommandIdFactory } from "@traycer-clients/shared/replica-runtime/command-overlay";
import {
  createEpicReplicaRuntime,
  type EpicLaneSelectionSources,
  type EpicLaneUnaries,
  type EpicReplicaRuntime,
  type EpicReplicaRuntimeOptions,
} from "../epic-replica-runtime";
import type { EpicRuntimeDelivery } from "../projection-delivery";
import type { EpicWriteCommandSender } from "../epic-write-command";
import type { EpicRuntimeAccountingPort } from "../epic-runtime-accounting-port";

export interface EpicRuntimeStreamFactories {
  readonly laneSelection: EpicLaneSelectionSources;
}

export interface ProxiedStreamFactoryOptions {
  /** The proxy. Its frames cross the bridge; the socket never left main. */
  readonly streams: IStreamClient<HostStreamRpcRegistry>;
  /** The same, for the records stream opened before the task's status answers. */
  readonly streamsAheadOfStatus?:
    | IStreamClient<HostStreamRpcRegistry>
    | undefined;
  /**
   * This connection's negotiated support, read from the pushed manifest.
   *
   * On main this is `wsStreamClient.getMethodSupport(method)` with a cast to
   * the registry's key type. Here it is a lookup in a replicated snapshot, so
   * there is no cast: an unknown method answers `"unknown"`, which is the same
   * answer the relay's `RemoteStreamClient` gives forever and which selection
   * already treats as "not a selection".
   */
  readonly support: (method: string) => "unknown" | "supported" | "unsupported";
  /** Fires when a manifest push lands. */
  readonly subscribeSupport: (listener: () => void) => () => void;
  readonly taskSelectedState?: (() => boolean) | undefined;
  /**
   * The two lane unaries, already crossing the bridge.
   *
   * An option and not something this module builds, for the same reason the
   * streams are: these ride the MAIN thread's requester, so their
   * implementation is a `main/lane-unary` call the worker host owns, and a
   * caller composing its own runtime (the provider's override seam, the
   * suites) supplies its own.
   */
  readonly unaries: EpicLaneUnaries;
}

export function buildProxiedStreamFactories(
  options: ProxiedStreamFactoryOptions,
): EpicRuntimeStreamFactories {
  const { streams, streamsAheadOfStatus } = options;
  return {
    laneSelection: {
      support: options.support,
      subscribeSupport: options.subscribeSupport,
      taskSelectedState: options.taskSelectedState,
      stateStreamClientFactory: (
        epicId,
        callbacks,
        resumeProvider,
        taskSelection,
      ) =>
        new EpicStateStreamClient({
          wsStreamClient: streams,
          epicId,
          callbacks,
          resumeProvider,
          taskSelection,
        }),
      stateAheadStreamClientFactory:
        streamsAheadOfStatus === undefined
          ? undefined
          : (epicId, callbacks) =>
              new EpicStateStreamClient({
                wsStreamClient: streamsAheadOfStatus,
                epicId,
                callbacks,
                resumeProvider: () => null,
                taskSelection: {
                  pair: EPIC_STATE_PAIR_AHEAD_OF_STATUS,
                  authorityEpoch: null,
                },
              }),
      statusStreamClientFactory: (epicId, callbacks) =>
        new EpicStatusStreamClient({
          wsStreamClient: streams,
          epicId,
          callbacks,
        }),
      // One client per BODY, all on the same proxied client. `artifact.subscribe`
      // is a method on the session's one durable socket, so a canvas with twelve
      // open tiles multiplexes twelve subscriptions - it does not dial twelve
      // times, and over the proxy it does not open twelve proxy hosts either.
      // Destructured, not spread: the request and the client's options are two
      // contracts that happen to agree today, and `...request` would forward a
      // field added to one into the other without anyone choosing to.
      artifactStreamClientFactory: ({
        epicId,
        artifactId,
        authorityEpoch,
        callbacks,
        seedOfferProvider,
      }) =>
        new ArtifactStreamClient({
          wsStreamClient: streams,
          epicId,
          artifactId,
          authorityEpoch,
          callbacks,
          seedOfferProvider,
        }),
      unaries: options.unaries,
    },
  };
}

export interface EpicRuntimeCompositionOptions {
  readonly epicId: string;
  readonly environment: RuntimeEnvironment;
  /** EXPLICIT, never derived here - see this module's header. */
  readonly factories: EpicRuntimeStreamFactories;
  readonly delivery: EpicRuntimeDelivery;
  readonly onBodyCutCoverage?: EpicReplicaRuntimeOptions["onBodyCutCoverage"];
  readonly onBodyOffered?: EpicReplicaRuntimeOptions["onBodyOffered"];
  readonly onPlacedRefused?: EpicReplicaRuntimeOptions["onPlacedRefused"];
  /**
   * The signed-in user, read live from the pushed replica.
   *
   * Live and not captured: a session constructed before the auth profile
   * hydrates must pick the id up on its next projection rather than freezing
   * the absence, which is the same reason main reads it live today.
   */
  readonly getCurrentUserId: () => string | null;
  readonly onAuthError: (() => void) | null;
  readonly writeCommandSender: EpicWriteCommandSender;
  readonly commandIdFactory: CommandIdFactory;
  /**
   * Where the composed runtime reports its bytes.
   *
   * Explicit and with NO default, for the same reason the stream factories are:
   * a default here would be a value import of the process accountant from a
   * module the worker composes, creating a second accountant. The worker
   * reports through the port so main owns the process-wide books.
   */
  readonly accounting: EpicRuntimeAccountingPort;
}

export function createEpicRuntimeComposition(
  options: EpicRuntimeCompositionOptions,
): EpicReplicaRuntime {
  return createEpicReplicaRuntime({
    epicId: options.epicId,
    environment: options.environment,
    delivery: options.delivery,
    ...(options.onBodyCutCoverage === undefined
      ? {}
      : { onBodyCutCoverage: options.onBodyCutCoverage }),
    ...(options.onBodyOffered === undefined
      ? {}
      : { onBodyOffered: options.onBodyOffered }),
    ...(options.onPlacedRefused === undefined
      ? {}
      : { onPlacedRefused: options.onPlacedRefused }),
    accounting: options.accounting,
    getCurrentUserId: options.getCurrentUserId,
    onAuthError: options.onAuthError,
    commandIdFactory: options.commandIdFactory,
    writeCommandSender: options.writeCommandSender,
    laneSelection: options.factories.laneSelection,
  });
}
