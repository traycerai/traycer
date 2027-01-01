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
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  readRememberedHosts,
  rememberHosts,
} from "@/lib/host/remembered-hosts";
import { isMobileApp } from "@/lib/mobile-app";

/**
 * The production `RemoteHostFetcher` used whenever a caller does not override
 * one (S2): every shell today passes `remoteFetcher={null}` down through
 * `TraycerApp`, which used to fall back to `HostDirectoryService`'s built-in
 * always-empty stub (S1 - "visible in My Hosts, not in the selectable
 * directory"). Reuses `AuthService.fetchRegisteredHosts()` - the same
 * bearer-gated `GET /api/v3/hosts` call My Hosts already makes - rather than
 * exposing a separate raw-bearer getter (the bearer deliberately never leaves
 * `AuthService`).
 *
 * The era is passed straight through to the fetch, and the CREDENTIAL check
 * stays out of this layer: it does not hold the bearer, so any is-this-the
 * -right-credential check it performed would be on some other reading of the
 * auth state than the one the request will actually use. `AuthService` holds
 * both the bearer and the era that bearer belongs to, and refuses a mismatch
 * there. The one thing this layer DOES read off the era is `identity`, below,
 * to classify a `null` answer - that is interpreting the outcome it was
 * handed, not second-guessing which credential to send.
 *
 * Maps `fetchRegisteredHosts()`'s contract onto `RemoteHostFetchOutcome`
 * (T20 / audit P4). A `null` return is TWO different facts, and the era the
 * refresh was issued for is what tells them apart:
 *
 *  - `era.identity === null` - the refresh was issued for a signed-out
 *    session, and `AuthService` answered from its absent bearer. That is the
 *    authoritative clear (`signed-out`), exactly as before.
 *  - `era.identity !== null` - the fetch passed the issue-time era check (the
 *    live credential still IS this era's, so a bearer was on the wire) and
 *    the registry 401'd it anyway: the rare mid-rotation 401 `AuthService`
 *    itself deliberately does not sign out on. Mapping it to `signed-out`
 *    made the directory clear every remote entry and unbind the active
 *    remote host mid-session on a transient credential blip, with recovery
 *    waiting on the next poll. It is `failed` - the retain-last-known path -
 *    and a REAL sign-out still clears: sign-out commits a new era (identity
 *    `null`, generation bumped) before announcing, so an in-flight fetch for
 *    the old era throws `SupersededAuthEraError` (`not-asked`, below) and the
 *    transition-driven refresh under the new era performs the clear.
 *
 * A read that never went out is `not-asked`, never `failed`: a refused era
 * (`SupersededAuthEraError`), or a read issued while a verdict is being
 * projected for its era (`AuthService.isProjectingVerdictFor`). Both keep the
 * last-known rows, and neither concludes discovery: the edge that ends the
 * wait refreshes again. Counting the second as a failure is what showed
 * "Couldn't load your hosts" on every fresh sign-in while the real reads were
 * still in flight.
 *
 * A listing the runner host acknowledges its selection fleet already holds
 * (`IRunnerHost.fleetHoldsListing`, asked of this very response) is
 * `hosts-in-fleet`. The native runner publishes a held listing directly.
 * Its return settles the request without installing the same rows twice.
 *
 * A thrown network error becomes `failed` so
 * `HostDirectoryService.refresh()` retains the last-known remote entries
 * instead of wiping the merged directory and unbinding an active remote
 * selection.
 *
 * The client projects only the registry's liveness information.
 */
export function buildDefaultRemoteFetcher(
  auth: AuthService,
  runnerHost: IRunnerHost,
): RemoteHostFetcher {
  return async (era, read) => {
    // Read in the same synchronous run as the bearer gate it explains:
    // `fetchRegisteredHosts` refuses (or sends) before its first await, so the
    // projection cannot end between this read and that refusal.
    const awaitingVerdict = auth.isProjectingVerdictFor(era);
    try {
      const response = await auth.fetchRegisteredHosts(era, read);
      if (response === null) {
        // See the mapping contract above: only a refresh issued for a
        // signed-out era may read `null` as the authoritative clear. For an era
        // that names an identity, `null` is never evidence the account has no
        // hosts.
        //
        // THREE causes reach it, and none is a clear. The registry may have
        // 401-ed a bearer that is still current (`failed`). The session may be
        // `unverified`, in which case `AuthService.cloudBearer()` refused to
        // send because the check came back without a verdict (`failed`: the
        // honest "could not load"). Do NOT "simplify" that one to `signed-out`:
        // it would wipe a user's remote host list because their laptop woke up
        // on a dead network, which is the exact tear-down this guard exists to
        // stop. Or the verdict is being projected for this very era, and the
        // edge that ends the projection asks again (`not-asked`).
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
        if (runnerHost.fleetHoldsListing(response))
          return { kind: "published" };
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
      const fleet = runnerHost.fleetHoldsListing(response);
      if (isMobileApp() && era.identity !== null) {
        rememberHosts(era.identity, pinned.hosts);
      }
      // Asked of THIS response object, the one the person is about to see:
      // an in-process shell adopted it into the selection fleet before
      // resolving, so the directory needs no second read of the registry to
      // know the fleet has it.
      return fleet
        ? { kind: "hosts-in-fleet", entries }
        : { kind: "hosts", entries };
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
  /** Forwarded to {@link HostDirectoryService}; see its own doc (F22). */
  readonly onRegistryPollTick:
    | ((reason: "timer" | "ring" | "focus") => void)
    | null;
}

/**
 * Builds the `HostDirectoryService` the app runs on, bound to an
 * `AuthService`.
 *
 * A named factory rather than an object literal inside the provider's effect,
 * because the three auth-derived arguments below ARE the fix, and they were
 * previously reachable only by mounting React. Every
 * round of this bug was signed off against tests that re-typed these
 * arguments — a plausible accessor, a hand-driven counter — and passed while
 * production wired something subtly different underneath. A composition test
 * calls this function, so the accessors it exercises are these ones.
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
              current.response.hosts,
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
    localHostIdSeeder: options.localHostIdSeeder,
    onRegistryPollTick: options.onRegistryPollTick,
    // Both accessors are halves of the SAME era, read from the same method the
    // fetch layer checks a request against. That is deliberate: the directory
    // builds an ambient era from these two, `AuthService.fetchRegisteredHosts`
    // compares the request's era with `currentAuthEra()`, and if those two
    // notions of "now" came from different sources they could disagree.
    //
    // The identity half is the USER id, never the bearer — that deliberately
    // never leaves `AuthService`, and telling two accounts apart does not need
    // it. The generation half is the CREDENTIAL counter, not the identity one:
    // `getIdentityGeneration()` sat here for a round, because it type-checks
    // and reads plausibly, and it moves only on sign-in/sign-out/dispose — so
    // the destructive fence it fed was open on exactly the case that fence
    // exists for, an ordinary same-user rotation.
    authContextId: () => auth.currentAuthEra().identity,
    credentialGeneration: () => auth.currentAuthEra().credentialGeneration,
  });
}
