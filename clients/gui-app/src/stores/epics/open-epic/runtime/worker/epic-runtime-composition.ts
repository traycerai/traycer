/**
 * The composition root, as it is built inside the worker.
 *
 * Two halves, deliberately separable:
 *
 *   - {@link buildProxiedStreamFactories} constructs the three typed stream
 *     wrappers over a proxied `IStreamClient`. This is the code that moved out
 *     of `epic-session-provider.tsx` - and moving it is the POINT, because the
 *     method-typed zod decode lives in those wrappers and it is the CPU this
 *     relocation exists to shift.
 *   - {@link createEpicRuntimeComposition} takes those factories as an
 *     EXPLICIT option and constructs the runtime.
 *
 * The factories are an option rather than something this module derives, and
 * that is one seam with two users rather than a testing convenience: the
 * production bootstrap passes the proxy-built ones, and a caller that supplies
 * its own stream (the provider's override seam, and `store.test.ts`'s fake)
 * passes those. Before this cut those callers took an in-process bypass; there
 * is no bypass now, so they reach the real host, the real core and this module
 * through an in-process worker instead. One path, exercised by everyone.
 *
 * What this module does NOT do is decide where its live reads come from. The
 * negotiated manifest and the signed-in user are main-thread facts, pushed in
 * and read here as plain functions - see `stream-proxy-protocol.ts` for why the
 * transport stays where it is, and the protocol header for why `current-user`
 * is its own event rather than a field on the manifest.
 */
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import { EpicStateStreamClient } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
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
  const streams = options.streams;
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
  /**
   * No `hostId`, matching `EpicReplicaRuntimeOptions`. It was forwarded
   * straight through to the runtime, and 4e removed the last reader there;
   * carrying it on this options object would be an input nothing consumes,
   * which is the shape a future caller fills in wrongly and never learns.
   */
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
   * module the worker composes, which is precisely the singleton fork 4e
   * exists to close. Today both arms are handed the main-side,
   * process-backed port; at the flip this one becomes the worker's pushing
   * implementation and main keeps the books.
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
