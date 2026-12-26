import { parseLaunchPanel } from "../ipc-contracts/launch-panel";
import { ipcRenderer } from "electron";

export function readWindowLaunch(channel: string) {
  const reply: unknown = ipcRenderer.sendSync(channel, true);
  if (reply && typeof reply === "object" && "route" in reply) {
    return {
      route: nullableStringOf(reply.route),
      panel: "panel" in reply ? parseLaunchPanel(reply.panel) : null,
    };
  }
  return { route: nullableStringOf(reply), panel: null };
}

export function readSyncString(channel: string, fallback: string): string {
  const value = ipcRenderer.sendSync(channel);
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

/** A synchronous string read; anything but a non-empty string is null. */
export function readSyncNullableString(channel: string): string | null {
  return nullableStringOf(ipcRenderer.sendSync(channel));
}

export function readSyncBoolean(channel: string, fallback: boolean): boolean {
  const value = ipcRenderer.sendSync(channel);
  return typeof value === "boolean" ? value : fallback;
}

/**
 * A synchronous numeric read. `fallback` is what the preload uses when main
 * declines to answer (an unknown or untrusted sender returns `null`), so
 * callers pass a value their own domain treats as "not issued" rather than a
 * plausible number.
 */
export function readSyncNumber(channel: string, fallback: number): number {
  return syncNumberOf(ipcRenderer.sendSync(channel), fallback);
}

export function readSyncNumberFor(
  channel: string,
  argument: string,
  fallback: number,
): number {
  return syncNumberOf(ipcRenderer.sendSync(channel, argument), fallback);
}

/** A synchronous string read for one argument; anything but a non-empty string is null. */
export function readSyncNullableStringFor(
  channel: string,
  argument: string,
): string | null {
  return nullableStringOf(ipcRenderer.sendSync(channel, argument));
}

/** A synchronous numeric read for one argument; anything but a safe integer is null. */
export function readSyncNullableNumberFor(
  channel: string,
  argument: string,
): number | null {
  return syncNumberOf(ipcRenderer.sendSync(channel, argument), null);
}

function nullableStringOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function syncNumberOf<F>(value: unknown, fallback: F): number | F {
  return typeof value === "number" && Number.isSafeInteger(value)
    ? value
    : fallback;
}
