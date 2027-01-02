import { applyHostKeyPinsGuarded } from "@traycer-clients/shared/host-client/host-key-pin";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostFetcher,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  SupersededAuthEraError,
  type AuthService,
} from "@/lib/auth/auth-service";
import {
  HostDirectoryService,
  type DirectoryFetcher,
} from "@/lib/host/host-directory-service";
import {
  readRememberedHosts,
  rememberHosts,
} from "@/lib/host/remembered-hosts";
import { isMobileApp } from "@/lib/mobile-app";

/**
 * Use the same registry read as My Hosts. AuthService holds the bearer and
 * checks the requested era against the credential it will send. A separate auth
 * read here could race rotation.
 *
 * A null response clears remote entries only for a signed-out era. On a
 * 401, an unverified session or a network failure, retain only the same
 * account's hosts so an active remote can stay bound.
 *
 * A superseded era or a read deferred during verdict projection leaves
 * discovery open. The transition triggers another refresh. Sign-out installs a
 * new era with null identity before announcing it, so its refresh can clear the
 * directory.
 *
 * Use the registry's liveness information. The runner can acknowledge that its
 * selection fleet already holds the returned listing.
 */
export function buildDefaultRemoteFetcher(
  auth: AuthService,
  runnerHost: IRunnerHost,
): DirectoryFetcher {
  return async (era, read, independent) => {
    // Read in the same synchronous run as the bearer gate it explains:
    // `fetchRegisteredHosts` refuses (or sends) before its first await, so the
    // projection cannot end between this read and that refusal.
    const awaitingVerdict = auth.isProjectingVerdictFor(era);
    try {
      const response = await (independent
        ? auth.fetchRegisteredHosts(era, read, true)
        : auth.fetchRegisteredHosts(era, read));
      if (response === null) {
        // An unverified session can lack a usable bearer even while signed in.
        // Projection defers the read until the verdict arrives.
        if (era.identity === null) return { kind: "signed-out" };
        return awaitingVerdict ? { kind: "not-asked" } : { kind: "failed" };
      }
      const current = (): boolean => {
        const live = auth.currentAuthEra();
        return (
          live.identity === era.identity &&
          live.credentialGeneration === era.credentialGeneration
        );
      };
      if (runnerHost.nativeHostListings) {
        if (!current()) throw new SupersededAuthEraError();
        const view = runnerHost.nativeHostListings.directoryFor?.(response);
        const published = runnerHost.fleetHoldsListing(response);
        if (view) return { kind: "directory", view, published };
        if (published) return { kind: "published" };
        // An unadopted read whose credential reread failed still reconciles.
        return {
          kind: "hosts",
          entries: response.hosts.map((item) =>
            hostListItemToDirectoryEntry(item, runnerHost.relayBaseUrl),
          ),
        };
      }
      const pinned = await applyHostKeyPinsGuarded(response.hosts, current);
      if (!current()) throw new SupersededAuthEraError();
      pinned.notify();
      if (!current()) throw new SupersededAuthEraError();
      const entries = pinned.hosts.map((item) =>
        hostListItemToDirectoryEntry(item, runnerHost.relayBaseUrl),
      );
      // The runner needs the exact response to confirm fleet adoption.
      return {
        kind: runnerHost.fleetHoldsListing(response)
          ? "hosts-in-fleet"
          : "hosts",
        entries,
        onCommit: () => {
          if (isMobileApp() && era.identity !== null)
            rememberHosts(era.identity, pinned.hosts);
        },
      };
    } catch (error) {
      return error instanceof SupersededAuthEraError
        ? { kind: "not-asked" }
        : { kind: "failed" };
    }
  };
}

/**
 * Puts the last launch's computers in a directory whose registry has not
 * answered yet (`remembered-hosts.ts`), through the same key pins a listing
 * passes. The phone app only: a desktop's main process keeps its list, and the
 * key pins that would check a remembered row, outside the window.
 */
export async function seedRememberedHosts(
  auth: AuthService,
  runnerHost: IRunnerHost,
  directory: HostDirectoryService,
): Promise<void> {
  const { identity } = auth.currentAuthEra();
  if (!isMobileApp() || identity === null) return;
  const native = runnerHost.nativeHostListings;
  if (native) {
    // Each row comes with the admission it is dialed under until the first
    // listing confirms or ends it. Nothing here teaches a key.
    const saved = native.saved?.(identity);
    if (saved)
      directory.seedRememberedRows(
        identity,
        saved.map((item) =>
          hostListItemToDirectoryEntry(item, runnerHost.relayBaseUrl),
        ),
      );
    return;
  }
  const remembered = readRememberedHosts(identity);
  if (remembered === null) return;
  const isCurrent = (): boolean => auth.currentAuthEra().identity === identity;
  const pinned = await applyHostKeyPinsGuarded(remembered, isCurrent);
  if (!isCurrent()) return;
  pinned.notify();
  directory.seedRememberedRows(
    identity,
    pinned.hosts.map((item) =>
      hostListItemToDirectoryEntry(item, runnerHost.relayBaseUrl),
    ),
  );
}

export interface AuthBoundHostDirectoryOptions {
  readonly auth: AuthService;
  readonly runnerHost: IRunnerHost;
  /** Shell/test override; `null` uses {@link buildDefaultRemoteFetcher}. */
  readonly remoteFetcher: RemoteHostFetcher | null;
  readonly localHostIdSeeder: () => Promise<string | null>;
  readonly onRegistryPollTick:
    | ((reason: "timer" | "ring" | "focus") => void)
    | null;
}

/**
 * Composition tests use this factory to exercise the production auth accessors
 * without mounting React or duplicating the wiring.
 */
export function createAuthBoundHostDirectory(
  options: AuthBoundHostDirectoryOptions,
): HostDirectoryService {
  const { auth, runnerHost } = options;
  const native =
    options.remoteFetcher === null ? runnerHost.nativeHostListings : undefined;
  return new HostDirectoryService({
    runnerHost,
    startNative: native
      ? (directory) => {
          let active = true;
          const stage = (): (() => void) | null => {
            const current = auth.currentNativeListing();
            if (!active || !current) return null;
            return directory.stageNativeListing(
              auth.currentAuthEra(),
              current.read,
              native.directoryFor?.(current.response) ?? current.response.hosts,
            );
          };
          let stop: (() => void) | undefined;
          // Take the old account seed before a replay can replace it on disk.
          const ready = seedRememberedHosts(auth, runnerHost, directory).then(
            () => {
              if (!active) return;
              stop = native.subscribe(stage);
            },
          );
          return {
            ready,
            probe: native.probe
              ? async (era, accept) =>
                  // A deferred probe could overtake a subsequent ordinary read.
                  active &&
                  stop !== undefined &&
                  (await auth.probeNativeHosts(era, accept))
              : null,
            pendingRead: (era) => auth.pendingNativeRead(era),
            dispose() {
              active = false;
              stop?.();
            },
          };
        }
      : null,
    remoteFetcher:
      options.remoteFetcher ?? buildDefaultRemoteFetcher(auth, runnerHost),
    idleHostsReadVersion: () => auth.idleHostsReadVersion(),
    localHostIdSeeder: options.localHostIdSeeder,
    onRegistryPollTick: options.onRegistryPollTick,
    // Use the same era as fetchRegisteredHosts. Identity is the user ID,
    // keeping the bearer inside AuthService. Only credential generation catches
    // a rotation for the same user.
    authContextId: () => auth.currentAuthEra().identity,
    credentialGeneration: () => auth.currentAuthEra().credentialGeneration,
  });
}
