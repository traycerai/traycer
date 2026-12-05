import { invokeRunnerHost } from "./runner-host-invoke";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  AppLifecycleBridge,
  AppUpdateInstallRequest,
  CrossWindowUnsyncableReport,
  FreshUnsyncedSnapshotRequest,
  FreshUnsyncedSnapshotResponse,
  QuitDecisionResponse,
  QuitRequest,
  QuitRequestWithdrawal,
  UnsyncedEditsSnapshot,
} from "../ipc-contracts/app-lifecycle-types";
import { subscribe } from "./subscribe";

export interface LifecycleBridgeSurface {
  /**
   * Desktop-only namespace. Not part of the cross-shell `IRunnerHost`
   * contract - renderer code must feature-detect
   * `window.runnerHost?.appLifecycle` before using it (mobile / gui-app-dev
   * shells leave this undefined).
   */
  appLifecycle: AppLifecycleBridge;
}

export function buildLifecycleBridge(): LifecycleBridgeSurface {
  return {
    appLifecycle: {
      quit: () =>
        invokeRunnerHost(RunnerHostInvoke.appLifecycleQuit) as Promise<void>,
      setUnsyncedEditsSnapshot: (snapshot: UnsyncedEditsSnapshot) =>
        invokeRunnerHost(
          RunnerHostInvoke.setUnsyncedEditsSnapshot,
          snapshot,
        ) as Promise<void>,
      onQuitRequested: (handler) =>
        subscribe<QuitRequest>(RunnerHostEvent.quitRequested, handler),
      onQuitRequestWithdrawn: (handler) =>
        subscribe<QuitRequestWithdrawal>(
          RunnerHostEvent.quitRequestWithdrawn,
          handler,
        ),
      onAppUpdateInstallRequested: (handler) =>
        subscribe<AppUpdateInstallRequest>(
          RunnerHostEvent.appUpdateInstallRequested,
          handler,
        ),
      acknowledgeQuitRequest: (requestId: string) =>
        invokeRunnerHost(
          RunnerHostInvoke.acknowledgeQuitRequest,
          requestId,
        ) as Promise<void>,
      respondToQuitRequest: (response: QuitDecisionResponse) =>
        invokeRunnerHost(
          RunnerHostInvoke.respondToQuitRequest,
          response,
        ) as Promise<void>,
      onGetFreshUnsyncedSnapshot: (handler) =>
        subscribe<FreshUnsyncedSnapshotRequest>(
          RunnerHostEvent.getFreshUnsyncedSnapshot,
          handler,
        ),
      onReleaseUnsyncedExitFence: (handler) =>
        subscribe<string>(RunnerHostEvent.releaseUnsyncedExitFence, handler),
      respondFreshUnsyncedSnapshot: (reply: FreshUnsyncedSnapshotResponse) =>
        invokeRunnerHost(
          RunnerHostInvoke.freshUnsyncedSnapshotResponse,
          reply,
        ) as Promise<void>,
      unsyncableWorkAcrossWindows: () =>
        invokeRunnerHost(
          RunnerHostInvoke.unsyncableWorkAcrossWindows,
        ) as Promise<CrossWindowUnsyncableReport>,
    },
  };
}
