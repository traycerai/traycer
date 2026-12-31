import { useMemo } from "react";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";

/**
 * The runtime binding a host-scoped panel re-provides so every hook beneath it
 * targets the host the page is SHOWING rather than a spine that names none.
 *
 * Examples of surfaces that bind separately include the following.
 *
 *   - `agent-selection-guide-section.tsx` re-provides on `ready` ONLY, with no
 *     `following` arm. A deliberate narrowing, not an oversight: its gate holds
 *     non-usable children in a hidden `<Activity>`, so it needs no third state.
 *   - `provider-reauth-banner.tsx` is TAB-bound, not scope-bound — its client is
 *     `useTabHostClient()` and its host `useTabHostId()`. It has no `HostScope`
 *     to hand this hook, so it structurally cannot use it.
 *
 * Share a binding across controls that describe one host. Surfaces such as
 * setup and session import need both contexts so the scan and the work it
 * starts use the same machine.
 *
 * Never place a scoped HostRuntimeContext or StreamRuntimeContext above
 * a composer or other microphone path. Host dictation uses the app-wide
 * client for `speech.ensureModel`. `useVoiceDictation` gets the selected
 * host's stream from `useSurfaceHostStreamBinding` for `speech.dictate`.
 * Neither operation may follow a host picked only for administration.
 *
 * Stream binding updates in an effect. After a pick, the first commit may
 * still use the ambient transport. Before starting host-specific work, check
 * that `useStreamRuntimeBinding()` names the picked host.
 *
 * Three arms, and which one you are in is the whole question:
 *
 *   - `status === "ready"` with an explicit pick re-provides `scope.client`.
 *     That client addresses the host the page names, which is what stops one
 *     host's data rendering under another host's name.
 *   - `connecting`, `unreachable` and `vanished` return null. They have no
 *     client at all, re-providing a null one would make `useHostClient()`
 *     throw, and the ambient host may address a different machine.
 *     The panels gate those states rather than render through them.
 *   - `following` uses the effective host client from the scope. The window
 *     binding itself addresses no host. Keep `hostId` null so resolution
 *     tracks changes to the effective host without pinning the current one.
 *
 * Explicitly override `hostId` for `ready`. The spread already satisfies
 * TypeScript with a null ID, which would route requests to the ambient host.
 * `window-host-client-resolution.test.tsx` checks the request destination.
 */
export function useScopedHostBinding(
  scope: Pick<HostScope, "status" | "client" | "hostId">,
): HostRuntimeBinding<HostRpcRegistry> | null {
  const realBinding = useHostBinding();
  return useMemo(() => {
    if (realBinding === null) return null;
    // Fail closed on the status FIRST. `scope.client` is already null for
    // `connecting`/`unreachable`/`vanished`, but that is a guarantee made
    // upstream, and this is the boundary where re-providing the wrong client
    // renders one host's data under another host's name.
    if (scope.status !== "ready" && scope.status !== "following") return null;
    if (scope.client === null) return null;
    // `following` NAMES NO HOST on purpose: the subtree is meant to track the
    // app-wide effective host, so it must fall through to the same resolution
    // every ambient consumer uses and re-point when that moves. Naming
    // `scope.hostId` here would pin the panel to whichever host was effective
    // when it mounted — auto-follow, silently deleted.
    if (scope.status === "following") {
      return { ...realBinding, hostClient: scope.client, hostId: null };
    }
    // `ready` guarantees a host: `deriveHostScopeStatus` returns before `ready`
    // whenever `host === null`, and `scope.hostId` is `host?.hostId`.
    return { ...realBinding, hostClient: scope.client, hostId: scope.hostId };
  }, [scope.status, scope.hostId, scope.client, realBinding]);
}
