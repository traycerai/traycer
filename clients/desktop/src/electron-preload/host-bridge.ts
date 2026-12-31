import { invokeRunnerHost } from "./runner-host-invoke";
import { ipcRenderer } from "electron";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  DesktopPublishedHostSnapshot,
  DesktopSystemWake,
  LocalHostUnresponsive,
  LocalHostUnresponsiveOffer,
  RegisteredHostsPush,
  VoiceTrayAction,
} from "../ipc-contracts/host-types";
import type { HostRestartRequestResult } from "../ipc-contracts/host-management-types";
import { subscribe, type Disposable, type Listener } from "./subscribe";

/**
 * Eagerly subscribe at module load so the initial host snapshot pushed
 * during `RunnerIpcBridge.install()` is captured even if the renderer
 * constructs its `DesktopRunnerHost` after that push. New subscribers receive
 * the cached value synchronously and every subsequent transition via fan-out.
 */
let cachedLocalHost: DesktopPublishedHostSnapshot | null = null;
/**
 * Bumped on every PUSH. The pull below carries the value it saw before its
 * `invoke`, so a push that lands while the round trip is in flight always
 * wins - the pull is a floor, never an overwrite.
 */
let localHostPushGeneration = 0;
let localHostPullStarted = false;
const localHostHandlers = new Set<
  Listener<DesktopPublishedHostSnapshot | null>
>();

ipcRenderer.on(
  RunnerHostEvent.localHostChange,
  (_event: unknown, payload: unknown): void => {
    const snapshot = payload as DesktopPublishedHostSnapshot | null;
    localHostPushGeneration += 1;
    cachedLocalHost = snapshot;
    for (const handler of localHostHandlers) {
      handler(snapshot);
    }
  },
);

/**
 * A late or reloaded window can miss a push and see null as no local host,
 * leaving chats read-only until a change that may never come. Pull on first
 * subscription per preload and let any intervening push win.
 */
function pullLocalHostOnce(): void {
  if (localHostPullStarted) return;
  localHostPullStarted = true;
  const generationAtRequest = localHostPushGeneration;
  void (
    invokeRunnerHost(RunnerHostInvoke.localHostSnapshot) as Promise<unknown>
  )
    .then((payload: unknown) => {
      if (localHostPushGeneration !== generationAtRequest) return;
      const snapshot = payload as DesktopPublishedHostSnapshot | null;
      if (snapshot === null && cachedLocalHost === null) return;
      cachedLocalHost = snapshot;
      for (const handler of localHostHandlers) {
        handler(snapshot);
      }
    })
    .catch(() => {
      // Let the next subscriber retry after a failed pull.
      localHostPullStarted = false;
    });
}

function subscribeLocalHost(
  handler: Listener<DesktopPublishedHostSnapshot | null>,
): Disposable {
  localHostHandlers.add(handler);
  handler(cachedLocalHost);
  pullLocalHostOnce();
  return {
    dispose: () => {
      localHostHandlers.delete(handler);
    },
  };
}

/**
 * The health monitor's "alive but not responding" verdict, cached the same
 * way as the snapshot above and for the same reason: the push is
 * edge-triggered, so a window that subscribes after it pulls once instead.
 * A missed `null` here is harmless (no prompt), but a missed state would hide
 * the one offer a person with a wedged host has, so the pull is not optional.
 */
let cachedUnresponsive: LocalHostUnresponsive | null = null;
let unresponsivePushGeneration = 0;
let unresponsivePullStarted = false;
const unresponsiveHandlers = new Set<Listener<LocalHostUnresponsive | null>>();

ipcRenderer.on(
  RunnerHostEvent.localHostUnresponsiveChange,
  (_event: unknown, payload: unknown): void => {
    const state = payload as LocalHostUnresponsive | null;
    unresponsivePushGeneration += 1;
    cachedUnresponsive = state;
    for (const handler of unresponsiveHandlers) {
      handler(state);
    }
  },
);

function pullUnresponsiveOnce(): void {
  if (unresponsivePullStarted) return;
  unresponsivePullStarted = true;
  const generationAtRequest = unresponsivePushGeneration;
  void (
    invokeRunnerHost(RunnerHostInvoke.localHostUnresponsive) as Promise<unknown>
  )
    .then((payload: unknown) => {
      if (unresponsivePushGeneration !== generationAtRequest) return;
      const state = payload as LocalHostUnresponsive | null;
      if (state === null && cachedUnresponsive === null) return;
      cachedUnresponsive = state;
      for (const handler of unresponsiveHandlers) {
        handler(state);
      }
    })
    .catch(() => {
      // As for the snapshot pull: a failed attempt frees the slot so the next
      // subscriber tries again.
      unresponsivePullStarted = false;
    });
}

function subscribeUnresponsive(
  handler: Listener<LocalHostUnresponsive | null>,
): Disposable {
  unresponsiveHandlers.add(handler);
  handler(cachedUnresponsive);
  pullUnresponsiveOnce();
  return {
    dispose: () => {
      unresponsiveHandlers.delete(handler);
    },
  };
}

export interface HostBridgeSurface {
  onLocalHostChange(
    handler: Listener<DesktopPublishedHostSnapshot | null>,
  ): Disposable;
  onRegisteredHostsChange(handler: Listener<RegisteredHostsPush>): Disposable;
  onLocalHostUnresponsive(
    handler: Listener<LocalHostUnresponsive | null>,
  ): Disposable;
  onSystemResumed(handler: Listener<DesktopSystemWake>): Disposable;
  onSystemSuspended(handler: () => void): Disposable;
  onVoiceTrayAction(handler: Listener<VoiceTrayAction>): Disposable;
  requestHostRespawn(): Promise<HostRestartRequestResult>;
  forceRestartUnresponsiveHost(
    offer: LocalHostUnresponsiveOffer,
  ): Promise<HostRestartRequestResult>;
  getLastKnownLocalHostId(): Promise<string | null>;
}

export function buildHostBridge(): HostBridgeSurface {
  return {
    onLocalHostChange: (handler) => subscribeLocalHost(handler),

    onLocalHostUnresponsive: (handler) => subscribeUnresponsive(handler),

    // Each window reads the registry at startup, so it can wait for the
    // next 60-second poll without caching or pulling on subscription.
    onRegisteredHostsChange: (handler) =>
      subscribe<RegisteredHostsPush>(
        RunnerHostEvent.registeredHostsChange,
        handler,
      ),

    // A transient "machine woke" pulse - no snapshot to cache, so it routes
    // through the generic per-event subscription (unlike the cached
    // local-host snapshot above).
    onSystemResumed: (handler) =>
      subscribe<DesktopSystemWake>(RunnerHostEvent.systemResumed, handler),

    // The matching "the person is leaving" pulse: sleep or screen lock.
    onSystemSuspended: (handler) =>
      subscribe<void>(RunnerHostEvent.systemSuspended, handler),

    // The voice item's Mute, Unmute or End, for this window's session.
    onVoiceTrayAction: (handler) =>
      subscribe<VoiceTrayAction>(RunnerHostEvent.voiceTrayAction, handler),

    requestHostRespawn: () =>
      invokeRunnerHost(
        RunnerHostInvoke.requestHostRespawn,
      ) as Promise<HostRestartRequestResult>,

    forceRestartUnresponsiveHost: (offer) =>
      invokeRunnerHost(RunnerHostInvoke.forceRestartUnresponsiveHost, {
        pid: offer.pid,
        offerId: offer.offerId,
      }) as Promise<HostRestartRequestResult>,

    getLastKnownLocalHostId: () =>
      invokeRunnerHost(RunnerHostInvoke.lastKnownLocalHostId) as Promise<
        string | null
      >,
  };
}
