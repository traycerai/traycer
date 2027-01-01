import { readLastComputer } from "@traycer-clients/shared/host-client/last-computer";
import type { KeptHostHello } from "@traycer/protocol/host-transport/remote/session";
import { isRecord } from "@traycer-clients/shared/auth/refresh-request";
import { getGuiClientIdentity } from "@/lib/host/client-identity";
import { appLogger, describeLogErrorSummary } from "@/lib/logger";
import { isWebApp } from "@/lib/mobile-app";

/** One computer's hello, for the page's first connection. Removed at sign-out. */
export const HOST_HELLO_KEY = "traycer-web-host-hello";

/**
 * Keeps what a computer last said it serves, so that the next page can ask it
 * for a task without waiting to hear that again. `null` outside the website:
 * only there does every visit start from nothing.
 */
export function keptHostHello(
  userId: string,
  hostId: string,
): KeptHostHello | null {
  if (!isWebApp()) return null;
  // An answer depends on what this build asked with.
  const build = JSON.stringify(getGuiClientIdentity());
  const isOurs = (slot: Record<string, unknown>): boolean =>
    slot.userId === userId && slot.hostId === hostId;
  return {
    read: () => {
      const slot = readSlot();
      return slot !== null &&
        isOurs(slot) &&
        slot.build === build &&
        typeof slot.hello === "string"
        ? slot.hello
        : null;
    },
    keep: (hello) => {
      const slot = readSlot();
      if (slot !== null && !isOurs(slot) && readLastComputer(userId) !== hostId)
        return;
      const next = JSON.stringify({ userId, hostId, build, hello });
      try {
        if (localStorage.getItem(HOST_HELLO_KEY) !== next)
          localStorage.setItem(HOST_HELLO_KEY, next);
      } catch (error) {
        // A full store. What it holds may no longer be this computer's answer.
        localStorage.removeItem(HOST_HELLO_KEY);
        appLogger.warn("[host] could not keep what the computer serves", {
          error: describeLogErrorSummary(error),
        });
      }
    },
  };
}

function readSlot(): Record<string, unknown> | null {
  const raw = localStorage.getItem(HOST_HELLO_KEY);
  if (raw === null) return null;
  try {
    const slot: unknown = JSON.parse(raw);
    return isRecord(slot) ? slot : null;
  } catch {
    return null;
  }
}
