import { useCallback, useSyncExternalStore } from "react";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";

export type SandboxStartAuth = HostRuntimeBinding<HostRpcRegistry>["auth"];

interface SandboxStart {
  /** The task whose composer or chat was pressed, `null` outside a task. */
  readonly epicId: string | null;
  /** The New bot tab it was pressed in, which alone takes the sandbox. */
  readonly draftId: string | null;
  readonly isCurrent: () => boolean;
  /** The created sandbox, once the server named it. */
  hostId: string | null;
}

// An accepted start can outlive its composer. Only the run that took this
// slot can release it, and a sign-in change or a Clear leaves the slot free.
const starts = new WeakMap<SandboxStartAuth, Map<string, SandboxStart>>();
const listeners = new Set<() => void>();

export function subscribeSandboxStarts(onChange: () => void): () => void {
  listeners.add(onChange);
  const unsubscribeAuth = useAuthStore.subscribe(onChange);
  return () => {
    listeners.delete(onChange);
    unsubscribeAuth();
  };
}

function notify(): void {
  for (const listener of listeners) listener();
}

function runningStarts(auth: SandboxStartAuth | null): readonly SandboxStart[] {
  if (auth === null) return [];
  return [...(starts.get(auth)?.values() ?? [])].filter((start) =>
    start.isCurrent(),
  );
}

/** The sandboxes a "Start a sandbox" press created and is still setting up. */
export function startingSandboxHostIds(
  auth: SandboxStartAuth | null,
): readonly string[] {
  return runningStarts(auth).flatMap(({ hostId }) =>
    hostId === null ? [] : [hostId],
  );
}

/** Whether a "Start a sandbox" press made in this task is still running. */
export function taskStartsSandbox(
  auth: SandboxStartAuth | null,
  epicId: string,
): boolean {
  return runningStarts(auth).some((start) => start.epicId === epicId);
}

/**
 * Whether the sandbox of a running press will go to this draft: the task's
 * New bot dialog (`draftId` null) or one New bot tab. A press in a chat or in
 * the dialog places its sandbox on the task's next bot, which any draft with
 * no host of its own is.
 */
export function draftAwaitsSandbox(
  auth: SandboxStartAuth | null,
  epicId: string,
  draftId: string | null,
): boolean {
  return runningStarts(auth).some(
    (start) =>
      start.epicId === epicId &&
      (start.draftId === null || start.draftId === draftId),
  );
}

/**
 * Whether the button of `surfaceKey` waits: its own start is running, or
 * another one of its task is, which will place its sandbox there too.
 */
export function useSandboxStartRunning(
  auth: SandboxStartAuth,
  surfaceKey: string,
  epicId: string | null,
): boolean {
  return useSyncExternalStore(
    subscribeSandboxStarts,
    useCallback(
      () =>
        starts.get(auth)?.get(surfaceKey)?.isCurrent() === true ||
        (epicId !== null && taskStartsSandbox(auth, epicId)),
      [auth, epicId, surfaceKey],
    ),
  );
}

/** Takes the button's slot, or `null` when its task already has a start running. */
export function claimSandboxStart(
  auth: SandboxStartAuth,
  press: {
    readonly surfaceKey: string;
    readonly epicId: string | null;
    readonly draftId: string | null;
    readonly isCurrent: () => boolean;
    readonly releaseNamedHost: (() => boolean) | undefined;
  },
): {
  readonly created: (hostId: string) => void;
  readonly release: () => void;
} | null {
  const { surfaceKey, epicId, draftId, isCurrent } = press;
  if (!isCurrent()) return null;
  const active = starts.get(auth) ?? new Map<string, SandboxStart>();
  if (
    active.get(surfaceKey)?.isCurrent() ||
    (epicId !== null && taskStartsSandbox(auth, epicId))
  )
    return null;
  if (press.releaseNamedHost?.() === false) return null;
  const start: SandboxStart = { epicId, draftId, isCurrent, hostId: null };
  starts.set(auth, active);
  active.set(surfaceKey, start);
  notify();
  return {
    created: (hostId) => {
      start.hostId = hostId;
      notify();
    },
    release: () => {
      if (active.get(surfaceKey) !== start) return;
      active.delete(surfaceKey);
      notify();
    },
  };
}
