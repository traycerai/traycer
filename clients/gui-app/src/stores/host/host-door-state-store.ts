import { create } from "zustand";
import type { HostDoorState } from "@traycer-clients/shared/host-transport/host-door-state";
import { useAuthStore } from "@/stores/auth/auth-store";

// The removed host polls for a new sign-in every 30 seconds. Allow one
// complete poll and another 15 seconds to register and open the connection.
const REGISTRATION_WAIT_MS = 45_000;

export const useRegisteringComputer = create<string | null>(() => null);

let attempt: { hostId: string; stop: () => void } | undefined;

export function finishRegistrationWait(hostId: string): void {
  // An admission can arrive before the browser returns. Retire the
  // pending attempt too, so even a denial cannot restore a stale cover.
  if (attempt?.hostId === hostId) attempt.stop();
}

/** Only the local refusal's retry owns this wait. It outlives the sign-in screen. */
export function retryComputerSignIn(hostId: string): void {
  attempt?.stop();
  const before = useAuthStore.getState().contextMetadata;
  let timer: number | undefined;
  const stop = () => {
    unsubscribe();
    window.clearTimeout(timer);
    attempt = undefined;
    useRegisteringComputer.setState(null);
  };
  const restore = () => {
    if (hostDoorStateFor(hostId) === null)
      noteHostDoorState({ hostId, kind: "not-admitted", detail: null });
    stop();
  };
  const unsubscribe = useAuthStore.subscribe((next, previous) => {
    if (next.status === "signed-out") return stop();
    if (timer !== undefined) {
      if (
        next.status === "signing-in" ||
        previous.contextMetadata?.userId !== next.contextMetadata?.userId
      )
        stop();
      return;
    }
    if (previous.status !== "signing-in" || next.status === "signing-in")
      return;
    // AuthService restores the committed metadata on denial. A validated
    // sign-in creates new metadata even when the person stays the same.
    if (next.contextMetadata === before) return restore();
    timer = window.setTimeout(restore, REGISTRATION_WAIT_MS);
    useRegisteringComputer.setState(hostId);
  });
  attempt = { hostId, stop };
}

interface HostDoorStateStore {
  readonly byHost: ReadonlyMap<string, HostDoorState>;
}

export const useHostDoorStateStore = create<HostDoorStateStore>(() => ({
  byHost: new Map(),
}));

let clearsOnSignOut = false;

/** Every state belongs to the signed-in person: a sign-out or a switch drops them all. */
function clearOnSignOut(): void {
  if (clearsOnSignOut) return;
  clearsOnSignOut = true;
  useAuthStore.subscribe((next, previous) => {
    if (
      next.contextMetadata?.userId !== previous.contextMetadata?.userId ||
      next.status === "signed-out" ||
      next.status === "signing-in"
    ) {
      if (useHostDoorStateStore.getState().byHost.size > 0)
        useHostDoorStateStore.setState({ byHost: new Map() });
    }
  });
}

export function noteHostDoorState(state: HostDoorState): void {
  clearOnSignOut();
  useHostDoorStateStore.setState((previous) => {
    const before = previous.byHost.get(state.hostId);
    if (
      before?.kind === state.kind &&
      before.detail?.code === state.detail?.code &&
      before.detail?.doorReason === state.detail?.doorReason
    )
      return previous;
    const byHost = new Map(previous.byHost);
    byHost.set(state.hostId, state);
    return { byHost };
  });
}

export function clearHostDoorState(hostId: string): void {
  useHostDoorStateStore.setState((previous) => {
    if (!previous.byHost.has(hostId)) return previous;
    const byHost = new Map(previous.byHost);
    byHost.delete(hostId);
    return { byHost };
  });
}

/** Clears `hostId`'s state only while it is `kind`. */
export function clearHostDoorStateOfKind(
  hostId: string,
  kind: HostDoorState["kind"],
): void {
  if (useHostDoorStateStore.getState().byHost.get(hostId)?.kind === kind)
    clearHostDoorState(hostId);
}

export function hostDoorStateFor(hostId: string): HostDoorState | null {
  return useHostDoorStateStore.getState().byHost.get(hostId) ?? null;
}

/**
 * `hostId`'s door says nobody is signed in on it: the one state that refuses
 * for good while its session keeps redialing.
 */
export function hostNobodySignedIn(hostId: string): boolean {
  return hostDoorStateFor(hostId)?.kind === "nobody-signed-in";
}

export function useHostDoorState(hostId: string | null): HostDoorState | null {
  return useHostDoorStateStore((state) =>
    hostId === null ? null : (state.byHost.get(hostId) ?? null),
  );
}
