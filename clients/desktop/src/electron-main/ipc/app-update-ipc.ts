import { isValidCompatibilityEpoch } from "@traycer/protocol/framework/index";
import { isDevBuild } from "../../config";
import type {
  DesktopAppUpdateCheckIntent,
  DesktopAppUpdateSnapshot,
} from "../../ipc-contracts/app-update-types";
import type { AppUpdateInstallRequest } from "../../ipc-contracts/app-lifecycle-types";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import {
  checkForUpdatesNow,
  getAppUpdateSnapshot,
  installDownloadedUpdate,
  isInstallingUpdate,
  onAppUpdateChange,
  resolveCompatRecovery,
  setAllowPrereleaseUpdates,
  startUpdateDownload,
} from "../app/updater";
import { log } from "../app/logger";
import { readCrossWindowUnsyncableReport } from "./lifecycle-ipc";
import type { IpcWindowRecord, RunnerIpcBridge } from "./runner-ipc-bridge";

const UPDATE_TEARDOWN_DRAIN_TIMEOUT_MS = 300;

export function registerAppUpdateIpc(bridge: RunnerIpcBridge): void {
  bridge.handleInvoke(RunnerHostInvoke.appUpdateGetSnapshot, () =>
    getAppUpdateSnapshot(),
  );

  bridge.handleInvoke(RunnerHostInvoke.appUpdateCheck, (_event, intent) =>
    checkForUpdatesNow(isDevBuild, parseAppUpdateCheckIntent(intent)),
  );

  bridge.handleInvoke(RunnerHostInvoke.appUpdateDownload, () =>
    startUpdateDownload(),
  );

  bridge.handleInvoke(RunnerHostInvoke.appUpdateInstall, (event) => {
    if (isInstallingUpdate()) return getAppUpdateSnapshot();
    const windowId = bridge.resolveSenderWindowId(event);
    const target =
      windowId === null ? null : bridge.windowRegistry.getRecordById(windowId);
    if (target === null) return getAppUpdateSnapshot();

    const response = Promise.withResolvers<DesktopAppUpdateSnapshot>();
    void bridge.unsyncedExitGate
      .run(
        {
          kind: "custom",
          windowId: null,
          confirm: () =>
            confirmInstall(bridge, target, () => {
              response.resolve(getAppUpdateSnapshot());
            }),
        },
        async () => {
          if (isInstallingUpdate()) return getAppUpdateSnapshot();
          // Squirrel.Mac closes all windows before emitting `before-quit`, so
          // drain the renderers once here while they are still alive.
          await bridge
            .requestFreshUnsyncedSnapshot(UPDATE_TEARDOWN_DRAIN_TIMEOUT_MS)
            .catch((error: unknown) => {
              log.warn(
                "[updater] pre-install renderer drain failed - installing anyway",
                error,
              );
            });
          bridge.markUpdateInstallRendererDrained();
          const snapshot = installDownloadedUpdate();
          if (!isInstallingUpdate()) {
            bridge.consumeUpdateInstallRendererDrained();
          }
          return snapshot;
        },
      )
      .then(
        (snapshot) => response.resolve(snapshot ?? getAppUpdateSnapshot()),
        (error: unknown) => {
          log.warn("[updater] update install request failed", error);
          response.reject(error);
        },
      );
    return response.promise;
  });

  // The RC opt-in the compatibility-recovery surface offers, and deliberately
  // the ONLY way a channel change is reachable: there is no general Settings
  // toggle, so consent is always given against a named RC build that a probe
  // has already proven clears the rejecting host's floor.
  //
  // The full `DesktopAppUpdateChannelChange` crosses back, not just the
  // snapshot. `refused-update-pending` is a standing state on macOS (a natively
  // staged update cannot be withdrawn), and a caller that saw only a snapshot
  // would read the unchanged `allowPrerelease` as a silent failure rather than
  // as the instruction it is.
  bridge.handleInvoke(
    RunnerHostInvoke.appUpdateSetAllowPrerelease,
    async (_event, allowPrerelease) => {
      const change = await setAllowPrereleaseUpdates(allowPrerelease === true);
      if (change.outcome === "changed") {
        // The new channel has never been queried. Ask now so the surface that
        // requested the switch can move straight to the download affordance
        // instead of sitting on a snapshot that describes the old feed.
        void checkForUpdatesNow(isDevBuild, "manual");
      }
      return change;
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.appUpdateResolveCompatRecovery,
    (_event, request) =>
      resolveCompatRecovery(parseCompatRecoveryRequest(request)),
  );

  bridge.disposeFns.push(
    onAppUpdateChange((snapshot) => {
      bridge.fanOut(RunnerHostEvent.appUpdateChange, snapshot);
    }),
  );
}

async function confirmInstall(
  bridge: RunnerIpcBridge,
  target: IpcWindowRecord,
  onPromptSent: () => void,
): Promise<boolean> {
  const report = await readCrossWindowUnsyncableReport(bridge);
  if (report.epics.length === 0) return true;
  try {
    const decision = await bridge.quitDecisions.request(
      target,
      (windowId, requestId) => {
        if (
          bridge.windowRegistry.getRecordById(windowId)?.window !==
          target.window
        ) {
          return false;
        }
        const sent = bridge.safeSendToWindow(
          windowId,
          RunnerHostEvent.appUpdateInstallRequested,
          { requestId, ...report } satisfies AppUpdateInstallRequest,
        );
        if (sent) onPromptSent();
        return sent;
      },
      // The update dialog host can answer on the sign-in surface as well.
      { requireReady: false, retryable: false },
    );
    return decision === "userConfirmedDiscard";
  } catch {
    return false;
  }
}

function parseAppUpdateCheckIntent(
  value: unknown,
): DesktopAppUpdateCheckIntent {
  return value === "automatic" ? "automatic" : "manual";
}

/**
 * Normalizes the recovery request arriving over IPC.
 *
 * Both members fail CLOSED. A floor that is not a positive safe integer becomes
 * `Number.MAX_SAFE_INTEGER`, so no candidate can clear it and the plan degrades
 * to the manual link - the opposite of defaulting to a low floor, which would
 * offer a build that the host then refuses. `hostAllowsRcRecovery` must be
 * exactly `true`; anything else means no RC hop is authorized.
 *
 * This is a renderer of ours over a contextIsolated bridge, not an untrusted
 * peer, so the point is not defence - it is that a shape bug here would
 * otherwise present as a mysteriously permissive gate rather than as a visibly
 * conservative one.
 */
function parseCompatRecoveryRequest(value: unknown): {
  readonly minimumEpoch: number;
  readonly hostAllowsRcRecovery: boolean;
} {
  if (value === null || typeof value !== "object") {
    return {
      minimumEpoch: Number.MAX_SAFE_INTEGER,
      hostAllowsRcRecovery: false,
    };
  }
  const record: Record<string, unknown> = { ...value };
  const minimumEpoch = record.minimumEpoch;
  return {
    minimumEpoch:
      typeof minimumEpoch === "number" &&
      isValidCompatibilityEpoch(minimumEpoch)
        ? minimumEpoch
        : Number.MAX_SAFE_INTEGER,
    hostAllowsRcRecovery: record.hostAllowsRcRecovery === true,
  };
}
