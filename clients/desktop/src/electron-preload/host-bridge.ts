import type { DirectoryGet } from "@traycer-clients/shared/host-client/directory-get-timing";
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
 * Ask main for the snapshot rather than waiting to be told.
 *
 * `cachedLocalHost` starts at `null`, and `null` is not "unknown" downstream -
 * it is the renderer's ONLY way of saying "this machine has no host", which the
 * directory turns into an explicitly unavailable row and every chat owned by
 * that host turns into a read-only published copy. So any delivery hazard on
 * the push channel does not degrade, it LIES, and it lies in the direction that
 * costs the user their session: a window that registered after the install-time
 * fan-out, a `webContents` reload that resets this module's cache, a send
 * dropped while the renderer was navigating. None of them self-correct on a
 * steady-state host, because the correction was going to be a `change` event
 * and nothing is changing.
 *
 * One invoke on first subscribe closes all of them at once. It runs exactly
 * once per preload instance - so it also covers ⌘R, which re-executes this
 * module - and it defers to any push that arrives while it is in flight.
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
      // A main process that cannot answer leaves the push channel exactly as
      // it was; this is a repair path, not a dependency. But a failed attempt
      // must not consume the once-per-preload slot: with the flag left set, a
      // boot-time rejection would freeze `cachedLocalHost` at `null` - which
      // downstream reads as "this machine has no host", not "unknown" - until
      // a `change` event a steady-state host will never send. Clearing it lets
      // the next subscriber run the repair again.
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
  onDirectoryGet(handler: Listener<DirectoryGet>): Disposable;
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

    onDirectoryGet: (handler) =>
      subscribe<DirectoryGet>(RunnerHostEvent.directoryGetTiming, handler),

    // Main's one registry read, pushed to every window (P4.1/F22). Routed
    // through the generic per-event subscription rather than the cached shape
    // above, and the difference is deliberate: an absent local-host snapshot
    // LIES (`null` means "this machine has no host", not "unknown"), whereas a
    // window that has not heard a registry tick yet has simply not heard one -
    // it has already done its own initial read and the next tick is 60s away.
    // There is nothing for a cache or a first-subscribe pull to repair.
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
