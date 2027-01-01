import { z } from "zod";
import {
  hostListItemSchema,
  hostListItemSchemaV13,
  type HostListItem,
} from "@traycer/protocol/host/host-status";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  phoneTargetsKey,
  rememberedHostsKey,
  rememberedHostsKeyPrefix,
} from "@/lib/persist";
import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { installRegistrationStore } from "@traycer-clients/shared/host-client/host-key-pin";
import { hostRegistryUrl } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  phoneRegistrations,
  type PhoneRegistrations,
} from "./phone-registrations";

const rememberedHostsSchema = z.array(hostListItemSchemaV13);
const targetsSchema = z.object({
  registry: z.string(),
  hosts: z.array(hostListItemSchema),
});

function targets(hosts: readonly HostListItem[]) {
  return hosts
    .filter(
      (host) =>
        host.kind !== "sandbox" && host.status.connectivity !== "offline",
    )
    .map((host) => ({ ...host, status: { ...host.status, lastSeenAt: null } }));
}

/**
 * The account's computers as the registry last listed them, kept across
 * launches of the phone app. Its page starts from nothing each time the system
 * ends it, and until the registry answers it could not even name the computer
 * an open chat runs on.
 *
 * A remembered row is a place to start dialing, never evidence that a
 * computer is away. One listed offline is left out: kept as anything else, it
 * would be dialed at launch along with every other retired computer of the
 * account. Sandboxes are left out too: whether one may be dialed or must be
 * woken is only true now.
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
    const next = JSON.stringify(
      targets(hosts).map(({ registrationRevision: _revision, ...row }) => row),
    );
    if (window.localStorage.getItem(key) === next) return;
    // Removed first, so a write that fails leaves no older list to come back.
    window.localStorage.removeItem(key);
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
  return readReleasedList(rememberedHostsKey(identity));
}

function readReleasedList(key: string): readonly HostListItem[] | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage.getItem(key);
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

/** Every account's list, as a released version of the app left it. */
function readReleasedLists(): readonly HostListItem[] {
  try {
    const { localStorage } = window;
    return Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.key(index),
    ).flatMap((key) =>
      key?.startsWith(rememberedHostsKeyPrefix())
        ? (readReleasedList(key) ?? [])
        : [],
    );
  } catch {
    return [];
  }
}

export interface PhoneDirectory {
  registry: string;
  store: PhoneRegistrations;
}

/** Both listing paths project only their own current admissions. Retirement
 * takes this same lock. A stale save cannot put either account view back. */
export async function savePhoneTargets(
  directory: PhoneDirectory,
  identity: string,
  hosts: readonly HostListItem[],
  current: () => boolean,
): Promise<void> {
  try {
    await requireAccountStorageLock(() => {
      if (!current()) return;
      const rows = targets(hosts).filter((row) =>
        directory.store.canSeed(directory.registry, row, false),
      );
      const key = phoneTargetsKey(identity);
      const value = JSON.stringify({
        registry: directory.registry,
        hosts: rows,
      });
      if (window.localStorage.getItem(key) !== value) {
        window.localStorage.removeItem(rememberedHostsKey(identity));
        window.localStorage.removeItem(key);
        window.localStorage.setItem(key, value);
      }
      rememberHosts(identity, rows);
    });
  } catch (error) {
    appLogger.warn("[host-directory] remembering the host list failed", {
      error: describeLogError(error),
    });
  }
}

/** Startup takes no writer lock and never fills in a missing key or revision. */
export function readPhoneTargets(
  directory: PhoneDirectory,
  identity: string,
): readonly HostListItem[] | null {
  try {
    const raw = window.localStorage.getItem(phoneTargetsKey(identity));
    if (raw === null) {
      const legacy = readRememberedHosts(identity);
      return (
        legacy?.filter((row) =>
          directory.store.canSeed(directory.registry, row, true),
        ) ?? null
      );
    }
    const saved = targetsSchema.parse(JSON.parse(raw));
    if (saved.registry !== directory.registry) return null;
    return saved.hosts.filter((row) =>
      directory.store.canSeed(directory.registry, row, false),
    );
  } catch {
    return null;
  }
}

/** The installed app's own list, and the registrations it is checked against. */
export interface SavedHosts {
  read(identity: string): readonly HostListItem[] | null;
  /** Nothing live has been seen of this computer since a release saved it. */
  unobserved(row: HostListItem): boolean;
  save(
    identity: string,
    hosts: readonly HostListItem[],
    current: () => boolean,
  ): void;
}

/**
 * Called once, by the installed app, before its first registry read: the pairs
 * a released version saved must bound that read, whichever finishes first.
 */
export function installSavedHosts(authnBaseUrl: string): SavedHosts {
  const registry = hostRegistryUrl(authnBaseUrl);
  const store = phoneRegistrations();
  const directory = { registry, store };
  store.keepReleased(registry, readReleasedLists());
  installRegistrationStore(store);
  return {
    read: (identity) => readPhoneTargets(directory, identity),
    unobserved: (row) =>
      !store.get(registry, row.hostId) &&
      !store.legacy(registry, row.hostId) &&
      store.canSeed(registry, row, true),
    save(identity, hosts, current) {
      void savePhoneTargets(directory, identity, hosts, current);
    },
  };
}
