import { create } from "zustand";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";

/** A sandbox the list named asleep or on its way while this app was open. */
export interface WokenSandbox {
  /** When the list first said awake after that, epoch ms; `null` until then. */
  readonly awakeAt: number | null;
  /** Whether the app has had a session with it since. */
  readonly reached: boolean;
}

interface WokenSandboxState {
  readonly byHostId: Readonly<Partial<Record<string, WokenSandbox>>>;
}

/** In memory only: a reloaded window has seen no sandbox wake. */
export const useWokenSandboxStore = create<WokenSandboxState>(() => ({
  byHostId: {},
}));

const NOT_AWAKE: WokenSandbox = { awakeAt: null, reached: false };

/** Notes what an answer about the person's sandboxes says of their waking. */
export function recordSandboxWakes(rows: readonly SandboxSummary[]): void {
  const { byHostId } = useWokenSandboxStore.getState();
  const next = { ...byHostId };
  let changed = false;
  for (const { hostId, state, frozen } of rows) {
    const seen = next[hostId];
    if (state === "awake" && !frozen) {
      if (seen === undefined || seen.awakeAt !== null) continue;
      next[hostId] = {
        awakeAt: Date.now(),
        reached: hasReadyRemoteSession(hostId),
      };
    } else if (frozen || restsOrMoves(state)) {
      if (seen?.awakeAt === null) continue;
      next[hostId] = NOT_AWAKE;
    } else {
      if (seen === undefined) continue;
      delete next[hostId];
    }
    changed = true;
  }
  if (changed) setSandboxes(next);
}

function restsOrMoves(state: SandboxSummary["state"]): boolean {
  switch (state) {
    case "suspended":
    case "stopped":
    case "resuming":
    case "starting":
    case "suspending":
    case "stopping":
      return true;
    default:
      return false;
  }
}

let stopWatching: (() => void) | null = null;

/** Sessions are watched only while a woken sandbox has had none. */
function setSandboxes(byHostId: WokenSandboxState["byHostId"]): void {
  useWokenSandboxStore.setState({ byHostId });
  const waits = Object.values(byHostId).some(isUnreached);
  if (waits) {
    stopWatching ??= subscribeRemoteSessionReadiness(noteReached);
  } else {
    stopWatching?.();
    stopWatching = null;
  }
}

function isUnreached(sandbox: WokenSandbox | undefined): boolean {
  return sandbox !== undefined && sandbox.awakeAt !== null && !sandbox.reached;
}

function noteReached(): void {
  const { byHostId } = useWokenSandboxStore.getState();
  const reached = Object.entries(byHostId).flatMap(([hostId, sandbox]) =>
    sandbox !== undefined &&
    isUnreached(sandbox) &&
    hasReadyRemoteSession(hostId)
      ? [[hostId, { ...sandbox, reached: true }] as const]
      : [],
  );
  if (reached.length > 0)
    setSandboxes({ ...byHostId, ...Object.fromEntries(reached) });
}

clearOnAccountChange(() => setSandboxes({}));
