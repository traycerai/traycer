import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  createHostRuntime,
  createHostRuntimeState,
  type HostRuntimeState,
} from "@/providers/host-runtime-provider";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { readEffectiveHostIdSnapshot } from "@/stores/host/selection-authority-store";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { HOST_STATUS_CREDENTIAL_RENEWAL_PROBE } from "@/lib/host/host-messenger";
import { openPoolSessionIfNeeded } from "@/lib/host/pool-session-opener";
import {
  resolveAppWideHostClient,
  resolveSubtreeHostClient,
} from "@/lib/host/binding-host-client";

type AppHostRuntimeState = HostRuntimeState<HostRpcRegistry>;

interface HostRuntimeDevGlobals {
  __TRAYCER_HOST_RUNTIME_STATE__: AppHostRuntimeState | undefined;
}

function createStableHostRuntimeState(): AppHostRuntimeState {
  // A normal page load evaluates this module once. During Vite HMR, however,
  // React can briefly retain a provider from one module generation while a
  // refreshed consumer reads hooks from the next. Keep the whole runtime
  // state stable across those generations; a real reload resets globalThis.
  // Vitest's import.meta.hot stub exercises this same module-reimport path.
  if (import.meta.hot === undefined) {
    return createHostRuntimeState<HostRpcRegistry>();
  }

  const devGlobals = globalThis as typeof globalThis & HostRuntimeDevGlobals;
  const existing = devGlobals.__TRAYCER_HOST_RUNTIME_STATE__;
  if (existing !== undefined) {
    return existing;
  }

  const state = createHostRuntimeState<HostRpcRegistry>();
  devGlobals.__TRAYCER_HOST_RUNTIME_STATE__ = state;
  return state;
}

/**
 * Typed host-runtime hook bundle bound to the host's published
 * registry.
 *
 * Every consumer that needs to call `host.*` methods, observe the active
 * binding, reach the GUI-owned `AuthService`, or inspect the directory
 * reads from this bundle so the typing flows from one declared registry
 * instead of being widened back to `VersionedRpcRegistry`.
 */
const runtime = createHostRuntime<HostRpcRegistry>(
  hostRpcSchedulingPolicy,
  createStableHostRuntimeState(),
  HOST_STATUS_CREDENTIAL_RENEWAL_PROBE,
  openPoolSessionIfNeeded,
);

export const HostRuntimeProvider = runtime.HostRuntimeProvider;
export const HostRuntimeContext = runtime.HostRuntimeContext;

/**
 * The window's ONE `HostClient` instance - the transport spine that owns the
 * messenger, the request coordinator, the binding-authority registry and the
 * request context.
 *
 * The spine has no host identity. Its `getActiveHostId()` returns `null`.
 * Use the explicit-host hooks or `binding-host-client.ts` to resolve
 * a pinned requester, even when accessing the spine via `binding.hostClient`.
 */
export const useHostRuntimeClient = runtime.useHostClient;

/**
 * The host client for THIS SUBTREE: the binding's own host when it names one,
 * and otherwise the selection layer's `effectiveHostId`, resolved through the
 * same pinned-requester mechanism as a surface pin. A scoped binding
 * keeps the page on its own host when the app selection changes.
 * When the resolved host changes, consumers render with a new requester.
 * In-flight calls keep their original destination.
 *
 * `null` (∅ - nothing usable) resolves to a requester that addresses no host:
 * `getActiveHostId()` is `null` and requests reject with the preflight error,
 * exactly as an unbound client always did, so every readiness gate keeps
 * reading the value it read before.
 */
export function useHostClient(): HostClient<HostRpcRegistry> {
  const binding = useHostBinding();
  const effectiveHostId = useEffectiveHostId();
  const client = useMemo(
    () => resolveSubtreeHostClient(binding, effectiveHostId),
    [binding, effectiveHostId],
  );
  // AFTER every hook, never before one: this is the no-provider case, and an
  // early return above a hook call would make the hook order conditional.
  if (client === null) {
    throw new Error(
      "Host runtime hooks must be used inside a <HostRuntimeProvider>.",
    );
  }
  return client;
}

/**
 * {@link useHostClient} for a surface that can legitimately render with NO
 * host runtime above it - a shell the layout mounts bare, a tile under test.
 * `null` means "there is no provider", which is a different answer from the
 * unbound requester `useHostClient()` returns when the provider is present
 * and no host is usable; a consumer that treats a host as optional wants the
 * first, and throwing at it makes the surface's mountability a property of
 * one child's data needs.
 */
export function useOptionalHostClient(): HostClient<HostRpcRegistry> | null {
  const binding = useHostBinding();
  const effectiveHostId = useEffectiveHostId();
  return useMemo(
    () => resolveSubtreeHostClient(binding, effectiveHostId),
    [binding, effectiveHostId],
  );
}

/**
 * {@link useHostClient} for a caller that has no render to hang a hook on -
 * router context, a command action, anything reading the app-wide host once at
 * an event edge.
 *
 * Resolves the effective host id and the client to address it in ONE read, so
 * a caller that needs both cannot be handed a client for a host whose id it
 * read a moment earlier (`client.getActiveHostId()` is the id, and it answers
 * `null` under the same conditions as the id-pinned requester).
 */
export function getAppHostClientSnapshot(): HostClient<HostRpcRegistry> | null {
  // Outside React we can read the provider binding but cannot see a
  // subtree's context override.
  return resolveAppWideHostClient(
    runtime.getBindingSnapshot(),
    readEffectiveHostIdSnapshot(),
  );
}

export const useHostDirectory = runtime.useHostDirectory;
export const useAuthService = runtime.useAuthService;
export const useHostBinding = runtime.useHostBinding;
export const getHostBindingSnapshot = runtime.getBindingSnapshot;
export const subscribeHostBindingSnapshot = runtime.subscribeBindingSnapshot;

/**
 * The app-wide effective host id, imperatively, for callers outside React (the
 * command palette's actions, tab navigation, the landing draft store). `null`
 * when nothing is usable yet - the same "follow the app-wide default, and
 * there isn't one" case the host-scoped stores treat as a no-op. Lives here so
 * the read has ONE home: the per-host stores are read from several non-hook
 * call sites, and a later fix to this chain must not land in only some.
 *
 * Use the same authority projection as {@link getAppHostClientSnapshot}.
 * The spine always returns `null`, which selects the unresolved bucket
 * and hides the current host's saved settings and workspace folders.
 */
export function activeHostIdOrNull(): string | null {
  return readEffectiveHostIdSnapshot();
}
