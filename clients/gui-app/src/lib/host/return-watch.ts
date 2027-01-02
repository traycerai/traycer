import { waitingSends } from "@/lib/host/send-interest";
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import type { RequestContext } from "@traycer/protocol/auth/request-context";
import type { RequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import {
  hostUnavailability,
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import { authEpochFor } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import {
  hasReadyRemoteSession,
  waitingRemoteSessionHostIds,
  subscribeRemoteSessionReadiness,
  type IRemoteSession,
} from "@traycer-clients/shared/host-transport/remote/index";
import type { RequestIdProvider } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import type { AwakeChatSandboxes } from "@/lib/host/awake-chat-sandboxes";
import { confirmRowWhenHidden } from "@/lib/host/hidden-window-row-confirm";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { buildRawHostMessengerForTarget } from "@/lib/host/host-messenger";
import {
  hostTransportKeyFor,
  connectionIdentity,
} from "@/lib/host/transport-key";
import { isWebApp } from "@/lib/mobile-app";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const KEY_SEPARATOR = "\u0000";

// A fallback that connects first on the web can trigger a second handoff
// while the person is typing.
function dialOrder(
  watched: ReadonlySet<string>,
  preferred: string | null,
): ReadonlySet<string> {
  return isWebApp() &&
    watched.size > 1 &&
    preferred !== null &&
    watched.has(preferred)
    ? new Set([preferred, ...watched])
    : watched;
}

/** A computer to watch, with the identity its session is built for. */
interface WantedWatch {
  readonly mayStart: boolean;
  readonly key: string;
  readonly row: RemoteHostDirectoryEntry;
}

interface ReturnWatchOptions<Registry extends VersionedRpcRegistry> {
  readonly kernel: SelectionEvidenceKernel;
  readonly directory: HostDirectoryService;
  readonly awakeChatSandboxes: AwakeChatSandboxes;
  readonly requestContextProvider: RequestContextProvider;
  readonly registry: Registry;
  readonly auth: StreamAuthRevalidator;
  readonly authnBaseUrl: string;
  readonly hostTokens: HostTokenSource;
  readonly requestId: RequestIdProvider;
}

/**
 * Holds one reference on the remote session of each computer the selection
 * names in `returnWatchHostIds`, of each listed computer whose lease is
 * dead `offline` while its row reads reachable, and of each awake sandbox with
 * a chat open here, so that a computer coming back is heard. The sandbox's
 * chat may show the cloud's copy, which dials nothing, and this app may not
 * have seen it wake.
 *
 * Only a live session proves a computer back: a phone or browser lease is
 * `ready` only with one in the page, and a session nobody holds closes after
 * its linger, after which the relay's `host_attached` has nothing to wake.
 * The held session's own park waits for `host_attached`, and its own backoff
 * redials when the relay closes the park. The watch adds no timer and no
 * poll, and stores nothing: a reloaded window watches again from the
 * selection and the leases.
 *
 * It acquires with the identity and the build the runtime messenger uses, so
 * the consumer that serves from the computer adopts the warm session, and it
 * releases through the ordinary linger for the same reason. It dials only
 * what the dial gate allows: a computer listed offline past the relay fuse
 * waits for a listing that shows it reachable.
 *
 * A session that ended on a fatal is the host's or the account's answer, so
 * it is asked again only once the directory moves or the identity it was
 * built for changes. One the app closed itself (the auth boundary's sweep)
 * is replaced at once.
 */
export function mountReturnWatch<Registry extends VersionedRpcRegistry>(
  options: ReturnWatchOptions<Registry>,
): { readonly dispose: () => void } {
  const sends = waitingSends(options.directory);
  const held = new Map<
    string,
    {
      readonly key: string;
      readonly session: IRemoteSession<Registry, HostStreamRpcRegistry>;
    }
  >();
  let disposed = false;
  let reconciling = false;
  // `null` when no call is waiting; otherwise whether one of them may replace
  // a session that ended on a fatal.
  let pendingRetryFatal: boolean | null = null;

  const confirmRowBeforeSignIn = confirmRowWhenHidden(() => options.directory);

  const build = (
    row: RemoteHostDirectoryEntry,
    userId: string,
  ): IRemoteSession<Registry, HostStreamRpcRegistry> | null =>
    buildRawHostMessengerForTarget({
      target: row,
      resolveTarget: (hostId) => options.directory.findById(hostId),
      registrationOf: (row) => options.directory.registrationOf(row),
      confirmRowBeforeSignIn,
      registry: options.registry,
      bearer: () =>
        options.requestContextProvider.current()?.credentials ?? null,
      cloudAuthorized: () =>
        authorizesCloudCapability(useAuthStore.getState().status),
      auth: options.auth,
      authnBaseUrl: options.authnBaseUrl,
      hostTokens: options.hostTokens,
      requestId: options.requestId,
      userId,
    })?.remoteTransport?.session ?? null;

  // A grant can already be pending when a sibling window gives up its
  // last socket. Recheck on lease changes and attach as well as dial start.
  let reported = new Set<string>();
  let attachment: symbol | null = null;
  let epoch: string | undefined;
  const reportDemand = (userId: string, authEpoch: string): void => {
    const token = options.kernel.settledAttachment;
    if (token !== attachment || epoch !== authEpoch) {
      reported.clear();
      attachment = token;
      epoch = authEpoch;
    }
    const awaiting = waitingRemoteSessionHostIds(userId, authEpoch);
    const pending = new Set<string>();
    for (const lease of options.kernel.snapshot().leases) {
      if (
        token &&
        lease.status === "connecting" &&
        awaiting.has(lease.hostId)
      ) {
        pending.add(lease.hostId);
        if (!reported.has(lease.hostId))
          options.kernel.reportRelayDemand(lease.hostId);
      }
    }
    reported = pending;
  };

  // Named by the selection, an awake sandbox with a chat open here, or read
  // unreachable off a dead lease (below); listed remote, and dialable.
  const wantedWatches = (
    context: RequestContext,
  ): ReadonlyMap<string, WantedWatch> => {
    const authEpoch = authEpochFor(context.credentials);
    const wanted = new Map<string, WantedWatch>();
    const snapshot = options.kernel.snapshot();
    reportDemand(context.identity.userId, authEpoch);
    const offline = new Set<string>();
    const watched = new Set([
      ...(snapshot.returnWatchHostIds ?? []),
      ...options.awakeChatSandboxes.read(),
    ]);
    // A computer whose lease is dead `offline` while its row still reads
    // reachable reads unreachable to every surface bound to it
    // (`useHostReachability`), and those surfaces dial nothing meanwhile.
    // Only a live session takes a lease out of dead, so without this one a
    // computer that comes back would stay unreachable until a reload.
    for (const lease of snapshot.leases) {
      if (lease.status !== "dead" || lease.dead.reason !== "offline") continue;
      offline.add(lease.hostId);
      const row = options.directory.findById(lease.hostId);
      if (row !== null && hostUnavailability(row) !== "offline") {
        watched.add(lease.hostId);
      }
    }
    const watchKey = (row: RemoteHostDirectoryEntry) =>
      [connectionIdentity(row, context.identity.userId), authEpoch].join(
        KEY_SEPARATOR,
      );
    const retainOnly = new Set<string>();
    sends.addWanted(context.identity.userId, watched, retainOnly);
    for (const id of retainOnly) {
      if (watched.has(id)) retainOnly.delete(id);
      else if (held.has(id)) watched.add(id);
    }
    observeSandboxSetup(options.directory.snapshot(), offline);
    // The selection already names the account's whole fleet while the rows may
    // still be those of the last launch, which cannot say who is gone since.
    if (
      options.directory.awaitsFirstListing() &&
      options.directory.listedEntries() === null
    )
      return wanted;
    for (const hostId of dialOrder(watched, snapshot.effectiveHostId)) {
      const row = options.directory.findById(hostId);
      if (
        row === null ||
        !isRemoteHostDirectoryEntry(row) ||
        hostTransportKeyFor(row, hasReadyRemoteSession(hostId)) === null
      )
        continue;
      wanted.set(hostId, {
        key: watchKey(row),
        mayStart: !retainOnly.has(hostId),
        row,
      });
    }
    return wanted;
  };

  const startMissing = (
    wanted: ReadonlyMap<string, WantedWatch>,
    userId: string,
  ): void => {
    for (const [hostId, { key, row, mayStart }] of wanted) {
      if (!mayStart || held.has(hostId)) continue;
      const session = build(row, userId);
      if (session === null) continue;
      held.set(hostId, { key, session });
      session.start();
    }
  };

  let owner: string | undefined;
  const reconcile = (retryFatal: boolean): void => {
    const context = disposed ? null : options.requestContextProvider.current();
    if (owner !== context?.identity.userId) {
      reported.clear();
      owner = context?.identity.userId;
      setup.resetSandboxSetupOwner();
    }
    const wanted =
      context === null
        ? new Map<string, WantedWatch>()
        : wantedWatches(context);
    for (const [hostId, watch] of held) {
      const ended =
        watch.session.isClosed() &&
        (retryFatal || watch.session.terminalFatal() === null);
      if (!ended && wanted.get(hostId)?.key === watch.key) continue;
      held.delete(hostId);
      watch.session.close();
    }
    if (context !== null) startMissing(wanted, context.identity.userId);
  };

  // Starting a session reports evidence into the kernel, whose change can call
  // back in here; a call made meanwhile runs once the current one is done.
  const update = (retryFatal: boolean): void => {
    pendingRetryFatal = retryFatal || pendingRetryFatal === true;
    if (reconciling) return;
    reconciling = true;
    try {
      while (pendingRetryFatal !== null) {
        const next = pendingRetryFatal;
        pendingRetryFatal = null;
        reconcile(next);
      }
    } finally {
      reconciling = false;
    }
  };

  const releaseSends = sends.subscribe(() => update(false));
  const selection = options.kernel.onChange(() => {
    update(false);
  });
  const readiness = subscribeRemoteSessionReadiness(() => {
    update(false);
  });
  const directory = options.directory.onChange(() => {
    update(true);
  });
  const awakeChatSandboxes = options.awakeChatSandboxes.subscribe(() => {
    update(false);
  });
  update(false);

  return {
    dispose: () => {
      disposed = true;
      releaseSends();
      selection.dispose();
      readiness();
      directory.dispose();
      awakeChatSandboxes();
      update(false);
    },
  };
}

/** Directory omission cannot clear a known outage. Only a new list can retire it. */
export function observeSandboxSetup(
  entries: readonly HostDirectoryEntry[],
  dead: ReadonlySet<string>,
) {
  const next = new Map(setup.useSetupAfter.getState());
  const since = setup.sandboxListReadBoundary();
  for (const host of dead)
    if (!hasReadyRemoteSession(host)) next.set(host, { since, proof: null });
  for (const entry of entries) {
    setup.observeHostRegistration(entry.hostId, entry);
    if (!isRemoteHostDirectoryEntry(entry) || !entry.sandbox) continue;
    const { hostId } = entry;
    const old = next.get(hostId);
    const ready = hasReadyRemoteSession(hostId);
    if (!ready && (dead.has(hostId) || hostUnavailability(entry) === "offline"))
      next.set(hostId, { since, proof: null });
    else if (
      old?.proof === null &&
      (ready || entry.transportDialability === "dialable")
    )
      next.set(hostId, { ...old, since, proof: new WeakSet() });
  }
  setup.useSetupAfter.setState(next, true);
}
