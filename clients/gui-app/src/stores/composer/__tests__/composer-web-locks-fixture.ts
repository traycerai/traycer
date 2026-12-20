import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";

export interface ComposerWebLocks {
  hold(): { release: () => void };
  idle(): Promise<void>;
}

let active: FakeWebLocks | undefined;

export function installComposerWebLocks(): ComposerWebLocks {
  const locks = installFakeWebLocks();
  active = locks;
  return {
    hold: () => ({ release: locks.holdGrants() }),
    idle: () => requireAccountStorageLock(() => undefined),
  };
}

export function removeComposerWebLocks(): void {
  active?.restore();
  active = undefined;
}
