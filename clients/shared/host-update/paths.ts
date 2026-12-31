// The two host-home resources the update transaction is built on.
//
// The host cannot import this package. Shared protocol paths keep client
// writes and host reads on the same files.
//
// The protocol module carries the full rationale - why these take a directory
// instead of an `Environment`, and why the lock and the record are separate
// files with separate lifetimes.

export {
  UPDATE_ATTEMPT_LOCK_FILENAME,
  UPDATE_ATTEMPT_RECORD_FILENAME,
  updateAttemptLockPath,
  updateAttemptRecordPath,
} from "@traycer/protocol/config/host-update-attempt-paths";
