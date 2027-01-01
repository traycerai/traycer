import {
  createContext,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import type {
  ProviderCliState,
  ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import type {
  AmbientLoginWait,
  AmbientLoginOwner,
} from "@/components/settings/panels/use-provider-profile-login-flow";
import { isProviderAmbientAuthenticated } from "@/lib/providers/provider-ambient-auth";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  ProviderReauthGate,
  ProviderReauthReason,
} from "./use-provider-reauth-gate";

export const ChatSignInContext = createContext<AmbientLoginOwner | null>(null);

interface Pending {
  readonly wait: AmbientLoginWait;
  readonly row: ProviderCliState;
  readonly viewers: Set<() => void>;
  timer: number | null;
}

// Only in memory, and only while the original request is outstanding. A
// replaced composer can observe the same reply without starting another login.
const waits = new WeakMap<QueryClient, Map<string, Pending>>();

function chatSignIn(client: QueryClient | undefined, key: string) {
  const listeners = new Set<() => void>();
  function current() {
    return client === undefined ? undefined : waits.get(client)?.get(key);
  }
  function publish() {
    for (const listener of listeners) listener();
  }
  function finish(pending: Pending) {
    if (pending.timer !== null) window.clearTimeout(pending.timer);
    if (current() !== pending || client === undefined) return;
    waits.get(client)?.delete(key);
    for (const notify of pending.viewers) notify();
    pending.viewers.clear();
  }
  return {
    current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hold(wait: AmbientLoginWait, row: ProviderCliState) {
      if (client === undefined || wait.controller.signal.aborted) return;
      if (current()?.wait.answer === wait.answer) return;
      const entries = waits.get(client) ?? new Map<string, Pending>();
      waits.set(client, entries);
      const pending: Pending = {
        wait,
        row,
        timer: null,
        viewers: new Set([publish]),
      };
      entries.set(key, pending);
      publish();
      const signal = wait.controller.signal;
      const done = () => {
        signal.removeEventListener("abort", done);
        finish(pending);
      };
      signal.addEventListener("abort", done);
      void wait.answer.then(done, done);
    },
    attach: () => {
      const pending = current();
      if (pending === undefined) return null;
      if (pending.timer !== null) window.clearTimeout(pending.timer);
      pending.timer = null;
      pending.viewers.add(publish);
      return pending.wait;
    },
    detach: (controller: AbortController) => {
      const pending = current();
      if (!pending || pending.wait.controller !== controller) return false;
      pending.viewers.delete(publish);
      if (pending.viewers.size > 0 || pending.timer !== null) return true;
      // No keep-alives without a viewer. Bound even a parked transport retry
      // to the host's unattended interval.
      pending.timer = window.setTimeout(() => controller.abort(), 180_000);
      return true;
    },
  };
}

// Narrowed props for `ProviderReauthBanner`, resolved once so neither the
// `topBannerKind` derivation nor the JSX re-derives the same three-way
// `signedOut && providerId !== null && reason !== null` check.
function resolveReauthBannerProps(gate: ProviderReauthGate): {
  readonly providerId: ProviderId;
  readonly reason: ProviderReauthReason;
} | null {
  if (!gate.signedOut || gate.providerId === null || gate.reason === null) {
    return null;
  }
  return { providerId: gate.providerId, reason: gate.reason };
}

export function useChatSignIn(
  hostId: string | null,
  chatId: string,
  gate: ProviderReauthGate,
) {
  const client = useContext(QueryClientContext);
  const account = useAuthStore((state) => state.profile?.userId ?? null);
  // A reopened chat gets a new view tab. Its host, account and chat ID persist.
  const key = JSON.stringify([
    account,
    hostId,
    chatId,
    gate.providerId,
    gate.profileId,
  ]);
  const slot = useMemo(() => chatSignIn(client, key), [client, key]);
  const pending = useSyncExternalStore(slot.subscribe, slot.current);
  const row = pending?.row ?? gate.state;
  const owner = useMemo<AmbientLoginOwner | null>(
    () =>
      row === null || gate.profileId !== null
        ? null
        : {
            attach: slot.attach,
            detach: slot.detach,
            hold: (wait) => slot.hold(wait, row),
          },
    [slot, row, gate.profileId],
  );
  const signedIn =
    gate.state !== null && isProviderAmbientAuthenticated(gate.state);
  const banner =
    pending === undefined || signedIn
      ? resolveReauthBannerProps(gate)
      : {
          providerId: pending.row.providerId,
          reason: "provider_unauthenticated" as const,
        };
  return { key, owner, row, banner };
}
