import { readLastComputer } from "@traycer-clients/shared/host-client/last-computer";
import type { KeptHostHello } from "@traycer/protocol/host-transport/remote/session";
import { isRecord } from "@traycer-clients/shared/auth/refresh-request";
import { hostedSignIn } from "@/lib/auth/hosted-flag";
import { getGuiClientIdentity } from "@/lib/host/client-identity";
import { appLogger, describeLogErrorSummary } from "@/lib/logger";

/** One computer's hello, for the page's first connection. Removed at sign-out. */
export const HOST_HELLO_KEY = "traycer-web-host-hello";

/**
 * Keeps what a computer last said it serves, so that the next page can ask it
 * for a task without waiting to hear that again. `null` outside the website's
 * own address: only there does every visit start from nothing, and only its
 * sign-out removes what is kept.
 */
export function keptHostHello(
  userId: string,
  hostId: string,
): KeptHostHello | null {
  if (!hostedSignIn()) return null;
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
      const next = JSON.stringify({ userId, hostId, build, hello });
      try {
        const slot = readSlot();
        if (
          slot !== null &&
          !isOurs(slot) &&
          readLastComputer(userId) !== hostId
        )
          return;
        if (localStorage.getItem(HOST_HELLO_KEY) === next) return;
        // A full store keeps what it held, which may no longer be true.
        localStorage.removeItem(HOST_HELLO_KEY);
        localStorage.setItem(HOST_HELLO_KEY, next);
      } catch (error) {
        appLogger.warn("[host] could not keep what the computer serves", {
          error: describeLogErrorSummary(error),
        });
      }
    },
  };
}

function readSlot(): Record<string, unknown> | null {
  try {
    const slot: unknown = JSON.parse(
      localStorage.getItem(HOST_HELLO_KEY) ?? "null",
    );
    return isRecord(slot) ? slot : null;
  } catch {
    return null;
  }
}
