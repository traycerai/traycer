// Desktop and the CLI contend on the same file with O_CREAT | O_EXCL.
// Desktop uses its own PID and start identity. The shared protocol arbitrates
// breaks via .break and requires positive evidence before breaking a lock.
// Busy is an outcome so HostController can retry within its bound.
export type {
  LockHandle as DesktopCliLockHandle,
  LockMetadata as DesktopCliLockMetadata,
  AcquireLockOptions as AcquireDesktopCliLockOptions,
  AcquireLockOutcome as AcquireDesktopCliLockOutcome,
  WithLockOutcome as WithDesktopCliLockOutcome,
} from "@traycer-clients/shared/host-lock/cross-process-lock";
export {
  acquireLock as acquireDesktopCliLock,
  withLock as withDesktopCliLock,
} from "@traycer-clients/shared/host-lock/cross-process-lock";
