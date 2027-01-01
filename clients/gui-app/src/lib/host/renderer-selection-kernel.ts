import type { SelectionAuthorityClient } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import { selectionAuthorityLog } from "@/lib/host/authority-log";
import {
  shareRelayLink,
  transportEvidenceRelay,
} from "@/lib/host/transport-evidence";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { appLogger } from "@/lib/logger";

/**
 * The evidence kernel belongs to the renderer load.
 *
 * ## Why the effect could not own it
 *
 * `SelectionAuthorityClient` is attach-once per INSTANCE: the buffering client
 * sets `attachStarted` on the first `attach()` and answers `superseded`
 * forever after, because a consumed generation is exactly what that arm
 * describes. And the client is built ONCE per renderer load - the preload
 * bridge constructs it at bridge-construction time, well above React.
 *
 * Keep the kernel with its client across effect lifetimes. StrictMode
 * repeats setup after cleanup. Attaching a second kernel would return
 * `superseded` and leave the window without leases or an effective host.
 * `mountSelectionAuthorityBridge` applies the existing snapshot when it
 * subscribes so it also sees a binding established before subscription.
 *
 * ## What "released" means here
 *
 * Nothing outlives a renderer load, so there is no unload step to write: the
 * page going away takes the client, the kernel and this module with it. The
 * one real transition is a DIFFERENT client arriving - a second runner host in
 * one process, which is the browser/dev and test topology - and that is
 * handled below by retiring the previous kernel before the new one binds. The
 * relay replaces its target outright rather than stacking (see
 * `TransportEvidenceRelay.bind`), so two live kernels for one window remains a
 * state this design does not have.
 */
let owned: {
  readonly client: SelectionAuthorityClient;
  readonly kernel: SelectionEvidenceKernel;
  readonly leaveRelayLink: (() => void) | null;
} | null = null;

/**
 * Returns this renderer's kernel for `client`, constructing, binding and
 * starting it on first use.
 *
 * Idempotent for a given client, which is the whole point: a caller that runs
 * twice - a StrictMode double-invoke, a remount, an effect re-running because
 * an unrelated dependency changed - gets the SAME started kernel back and must
 * not dispose it. Callers own their subscription to the kernel, never the
 * kernel.
 */
export function acquireRendererSelectionKernel(
  client: SelectionAuthorityClient,
): SelectionEvidenceKernel {
  const existing = owned;
  if (existing !== null) {
    if (existing.client === client) return existing.kernel;
    // A different client means a different renderer host: the previous one's
    // authority is unreachable from here for good, so its kernel is retired
    // rather than left subscribed. Only reachable in the browser/dev and test
    // topologies; production builds exactly one client per load.
    existing.leaveRelayLink?.();
    existing.kernel.dispose();
    owned = null;
  }
  const kernel = new SelectionEvidenceKernel({
    client,
    now: () => Date.now(),
    log: selectionAuthorityLog,
  });
  // BIND BEFORE START. The transports must be able to report from their very
  // first dial: evidence produced before the attach begins is dropped by the
  // buffering client.
  transportEvidenceRelay.bind(kernel);
  const leaveRelayLink =
    typeof BroadcastChannel === "undefined"
      ? null
      : shareRelayLink(new BroadcastChannel("traycer-relay-link"));
  owned = { client, kernel, leaveRelayLink };
  void kernel.start().then((result) => {
    if (result.ok) return;
    // Terminal for this generation by contract: the kernel has published its
    // detached snapshot, which the bridge turns into an unbound directory.
    // Recovery is a fresh load or the next `reattachRequired`, never a retry
    // here.
    appLogger.warn("[host-runtime] authority attach refused", {
      kind: result.kind,
    });
  });
  return kernel;
}

/** Read the installed kernel without starting or attaching a client. */
export function readChatLease(hostId: string) {
  const kernel = owned?.kernel;
  const revision = kernel?.appliedLeasesRevision;
  return {
    storeLease:
      useSelectionAuthorityStore
        .getState()
        .leases.find((row) => row.hostId === hostId)?.status ?? "missing",
    kernelRevision:
      revision !== undefined && revision >= 0 ? revision : "unknown",
    kernelLease: kernel
      ? (kernel.snapshot().leases.find((row) => row.hostId === hostId)
          ?.status ?? "missing")
      : "unknown",
  };
}
