/**
 * The `epic.getWorkspaceContext@1.0` fetch-and-REFETCH policy.
 *
 * ## What is easy to lose
 *
 * Read at tab open. A reported reconnect, migration event or permission
 * change requests a refresh to keep repository and role displays current.
 *
 * The control lane is what tells a client its workspace context may have moved;
 * this read is how it finds out what to.
 *
 * ## Coalescing, and why it is not optional
 *
 * An upload can send dozens of progress frames while the host is busy.
 *
 * Allow one in-flight read and remember the last pending trigger. The
 * trailing fetch must start after that trigger or the final migration
 * update can leave the context stale.
 *
 * ## Completion is an epoch change, not a frame
 *
 * Call noteAuthorityEpochChanged separately. Control events alone cannot
 * signal the epoch change that completes migration.
 */
import type {
  ControlEvent,
  RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";

/** Why a fetch was issued. Carried to the consumer for logs and telemetry. */
export type WorkspaceContextRefreshCause =
  | "initial"
  | "reconnect"
  | "permission"
  | "migration"
  /** The authority epoch moved - a replacement, or a migration completing. */
  | "authority-epoch-changed";

export interface WorkspaceContextRefreshSources {
  readonly epicId: string;
  readonly environment: RuntimeEnvironment;
  /** The caller owns transport options. This policy schedules reads. */
  readonly fetch: (epicId: string) => Promise<EarlyMetaEpic>;
  readonly onContext: (
    context: EarlyMetaEpic,
    cause: WorkspaceContextRefreshCause,
  ) => void;
  /**
   * A failed read. Reported, never latched: a host that does not serve this
   * method is a host still serving `epic.subscribe@1`, whose `earlyMeta` frame
   * IS this payload, so the degrade is the legacy adapter rather than a blank
   * surface - and deciding that is the composition's call, not this policy's.
   */
  readonly onError: (
    error: unknown,
    cause: WorkspaceContextRefreshCause,
  ) => void;
  readonly isDisposed: () => boolean;
}

export interface WorkspaceContextRefreshPolicy {
  /** The read at tab open. Idempotent: a second call is ignored. */
  start(): void;
  /**
   * Fold a transport transition. Only a return to `"open"` after the transport
   * had left it refetches - the first `"open"` of a session is the tab opening,
   * which {@link start} already covered, and refetching there would double
   * every cold open.
   */
  noteTransportStatus(status: StreamConnectionStatus): void;
  noteControlEvent(event: ControlEvent): void;
  noteAuthorityEpochChanged(): void;
  /** Terminal. Later triggers are ignored and an in-flight answer is dropped. */
  dispose(): void;
}

export function createWorkspaceContextRefreshPolicy(
  sources: WorkspaceContextRefreshSources,
): WorkspaceContextRefreshPolicy {
  const { epicId, environment, fetch, onContext, onError, isDisposed } =
    sources;

  let started = false;
  let disposed = false;
  let inFlight = false;
  /** Keep the latest cause so the trailing fetch reports its trigger. */
  let pendingCause: WorkspaceContextRefreshCause | null = null;
  let transportLeftOpen = false;
  /**
   * A quiet lane may never trigger another read. If no fetch has succeeded,
   * allow one retry after both a failure and transport open, in either order.
   * Waiting for failure avoids doubling cold opens. The latch prevents a
   * rejection loop. Count success before delivery because refetching cannot fix
   * a consumer exception. Later reconnects trigger their own reads.
   */
  let everFetched = false;
  let initialReadFailed = false;
  let initialRetryUsed = false;
  let transportEverOpened = false;

  function alive(): boolean {
    return !disposed && !isDisposed();
  }

  /**
   * Log and swallow consumer throws. They would otherwise surface as
   * detached rejections. Routing them through onError would misreport
   * a successful fetch as a host failure.
   */
  function deliver(
    context: EarlyMetaEpic,
    cause: WorkspaceContextRefreshCause,
  ): void {
    try {
      onContext(context, cause);
    } catch {
      environment.logger.warn(
        "epic.getWorkspaceContext consumer threw on delivery",
        { epicId, cause },
      );
    }
  }

  /** Check after a fetch settles and on open, whichever comes last. */
  function retryInitialReadIfOwed(): void {
    if (everFetched || initialRetryUsed) return;
    if (!initialReadFailed || !transportEverOpened) return;
    initialRetryUsed = true;
    // Report the retry as part of the same initial read.
    run("initial");
  }

  function run(cause: WorkspaceContextRefreshCause): void {
    if (!alive()) return;
    if (inFlight) {
      pendingCause = cause;
      return;
    }
    inFlight = true;
    void fetch(epicId)
      .then(
        (context) => {
          everFetched = true;
          if (!alive()) return;
          deliver(context, cause);
        },
        (error: unknown) => {
          if (!everFetched) initialReadFailed = true;
          if (!alive()) return;
          environment.logger.warn("epic.getWorkspaceContext refresh failed", {
            epicId,
            cause,
          });
          onError(error, cause);
        },
      )
      .finally(() => {
        inFlight = false;
        const next = pendingCause;
        pendingCause = null;
        // Give pending work priority. It may satisfy the initial read
        // without spending the recovery attempt.
        if (next !== null) {
          run(next);
          return;
        }
        // After `inFlight` is cleared, never from inside the rejection handler:
        // running there would route the retry through `pendingCause`, where the
        // next arriving trigger would overwrite it.
        retryInitialReadIfOwed();
      });
  }

  return {
    start(): void {
      if (started) return;
      started = true;
      run("initial");
    },

    noteTransportStatus(status: StreamConnectionStatus): void {
      if (status !== "open") {
        transportLeftOpen = true;
        return;
      }
      transportEverOpened = true;
      if (!transportLeftOpen) {
        retryInitialReadIfOwed();
        return;
      }
      transportLeftOpen = false;
      run("reconnect");
    },

    noteControlEvent(event: ControlEvent): void {
      if (event.kind === "permission-changed") {
        run("permission");
        return;
      }
      if (event.kind === "migration") {
        run("migration");
      }
      // `cloud-sync-status`, `aggregate-dirty` and `epic-deleted` deliberately
      // do NOT refetch. None of them changes what the workspace context says -
      // repos, workspace folders, repo mapping, `epicLight`, the role - and
      // dirtiness in particular flips often enough that reading on it would
      // turn an idle epic into a poll.
    },

    noteAuthorityEpochChanged(): void {
      run("authority-epoch-changed");
    },

    dispose(): void {
      disposed = true;
      pendingCause = null;
    },
  };
}
