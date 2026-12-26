import { z } from "zod";
import {
  hostListItemSchema,
  type HostListItem,
} from "@traycer/protocol/host/host-status";
import { appLogger, describeLogError } from "@/lib/logger";
import { rememberedHostsKey } from "@/lib/persist";

const rememberedHostsSchema = z.array(hostListItemSchema);

/**
 * The account's computers as the registry last listed them, kept across
 * launches for a shell that owns no local host. A phone's page starts from
 * nothing each time the system ends it, and until the registry answers it
 * could not even name the computer an open chat runs on.
 *
 * A remembered row is a place to start dialing, never evidence that a
 * computer is away: a stored `offline` is read back as `unknown`, except for a
 * sandbox, whose stored state says whether it may be dialed at all.
 */
export function rememberHosts(
  identity: string,
  hosts: readonly HostListItem[],
): void {
  if (typeof window === "undefined") return;
  const key = rememberedHostsKey(identity);
  try {
    // `lastSeenAt` moves on every read of a computer that is up. Left out, a
    // poll that changes nothing else writes nothing.
    const next = JSON.stringify(hosts.map(rememberedRow));
    if (window.localStorage.getItem(key) === next) return;
    window.localStorage.setItem(key, next);
  } catch (error) {
    appLogger.warn("[host-directory] remembering the host list failed", {
      error: describeLogError(error),
    });
  }
}

export function readRememberedHosts(
  identity: string,
): readonly HostListItem[] | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage.getItem(rememberedHostsKey(identity));
    if (stored === null) return null;
    const parsed = rememberedHostsSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : null;
  } catch (error) {
    appLogger.warn("[host-directory] reading the remembered hosts failed", {
      error: describeLogError(error),
    });
    return null;
  }
}

function rememberedRow(host: HostListItem): HostListItem {
  const connectivity =
    host.status.connectivity === "offline" && host.kind !== "sandbox"
      ? "unknown"
      : host.status.connectivity;
  return { ...host, status: { ...host.status, connectivity, lastSeenAt: null } };
}
