/**
 * Restore the prior slot or its absence so overrides cannot leak across tests.
 */
import { DEV_DESKTOP_SLOT_ENV } from "../platform/dev-desktop-slot";

function setDevDesktopSlotEnv(slot: string): () => void {
  const previous = process.env[DEV_DESKTOP_SLOT_ENV];
  process.env[DEV_DESKTOP_SLOT_ENV] = slot;
  return () => {
    if (previous === undefined) {
      delete process.env[DEV_DESKTOP_SLOT_ENV];
    } else {
      process.env[DEV_DESKTOP_SLOT_ENV] = previous;
    }
  };
}

export function withDevDesktopSlot(slot: string, fn: () => void): void {
  const restore = setDevDesktopSlotEnv(slot);
  try {
    fn();
  } finally {
    restore();
  }
}

export async function withDevDesktopSlotAsync(
  slot: string,
  fn: () => Promise<void>,
): Promise<void> {
  const restore = setDevDesktopSlotEnv(slot);
  try {
    await fn();
  } finally {
    restore();
  }
}
