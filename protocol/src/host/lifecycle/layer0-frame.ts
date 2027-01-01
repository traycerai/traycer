/**
 * The Layer 0 status frame: a host -> client wire payload.
 *
 * It lives here because that is what it is. The host emits these frames on its
 * status fd during startup and the CLI's probe reads them, which makes the
 * shape a client<->host contract and `@traycer/protocol` its owner by the
 * repo's own rule. Both sides must import this declaration so an
 * exhaustiveness check sees additions to the wire union.
 */

/** Why Layer 0 could not establish a trusted verdict. */
export type Layer0UnavailableCause =
  | "addon-load-failed"
  | "fs-unsupported"
  | "lock-path-invalid"
  // Windows only. The lock file could not be opened exclusively, but nothing
  // corroborates that another host holds it.
  //
  // POSIX `flock` returning EWOULDBLOCK means *another flock holder*, and
  // nothing else in the system takes an flock on this path. The Windows
  // acquire is a share-mode-0 `CreateFileW`, where `ERROR_SHARING_VIOLATION`
  // means *anyone has the file open at all* - Defender's real-time filter,
  // the Search indexer, a VSS/backup agent, or OneDrive when `~/.traycer`
  // sits in a synced folder. Treating that as a held lock would decline
  // startup against an incumbent that does not exist, which is the one place
  // a lock problem could block a start that should proceed.
  | "sharing-violation-unattested"
  | {
      readonly kind: "os-error";
      readonly syscall: string;
      readonly code: string;
      readonly fsType: string | null;
    };

/** What the loser of a contention learned about the winner. */
export type Layer0IncumbentEvidence =
  | {
      readonly kind: "pid-metadata";
      readonly pid: number;
      readonly hostId: string;
      readonly startedAt: string;
    }
  | {
      readonly kind: "held-retry-window";
      readonly lockPath: string;
      readonly observedForMs: number;
    };

/**
 * Exactly three outcomes, because `layer0PreventsStartup` is total over them
 * and only `declined` may stop a start. There is deliberately no
 * `unavailable` variant: an unavailable lock is a `degraded` start, not a
 * fourth state - a new safety mechanism must never make availability worse
 * than not having it.
 */
export type Layer0Frame =
  | { readonly attemptId: string; readonly layer0: "acquired" }
  | {
      readonly attemptId: string;
      readonly layer0: "declined";
      readonly incumbentEvidence: Layer0IncumbentEvidence;
    }
  | {
      readonly attemptId: string;
      readonly layer0: "degraded";
      readonly cause: Layer0UnavailableCause;
      readonly evidence: string;
    };
