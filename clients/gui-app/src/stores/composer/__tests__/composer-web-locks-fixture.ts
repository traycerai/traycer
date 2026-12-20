import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";

const COMPOSER_LOCK_NAME = "traycer-composer:v1";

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
    idle: () => navigator.locks.request(COMPOSER_LOCK_NAME, () => undefined),
  };
}

export function removeComposerWebLocks(): void {
  active?.restore();
  active = undefined;
}
