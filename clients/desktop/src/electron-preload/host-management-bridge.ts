import { invokeRunnerHost } from "./runner-host-invoke";
import { ipcRenderer, type IpcRendererEvent } from "electron";
import type { HostActivationDeferTarget } from "@traycer-clients/shared/platform/runner-host";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  ActivateInstalledOk,
  ApplyStagedOk,
  ApplyStagedTrigger,
  CliInstallManifestSnapshot,
  ConvergeReadyOk,
  HostAvailableSnapshot,
  HostAvailableVersionsInput,
  HostControllerStatus,
  HostDoctorReport,
  HostInstalledRecord,
  HostLogsTailResult,
  HostNameSettings,
  HostRegistryUpdateState,
  HostRemovalState,
  HostRestartRequestResult,
  HostServiceRestartResult,
  HostStartStatus,
  StartStoppedHostInput,
  HostTrayCommand,
  HostUninstallResult,
  InstallVersionOk,
  DoctorRepairDispatch,
  QueuedDoctorRepair,
  QueuedDoctorRepairResult,
  DoctorRepairIntent,
  MutationOutcome,
  ServiceRegistrationOk,
  TraycerRemovalCheck,
  TraycerUninstallResult,
  FreePortAndRestartInput,
  FreePortAndRestartResult,
} from "../ipc-contracts/host-management-types";

/**
 * Browser-safe surface for the host gate, update banner, Settings → Host,
 * and the Doctor failure card. Query commands resolve once with the CLI's
 * final NDJSON `result` data payload; mutation intents resolve a
 * `MutationOutcome` for controller failures. IPC faults can still reject
 * these calls. Live status for both lanes is
 * consumed via `getHostControllerStatus` + the desktop-only
 * `hostControllerStatus` push bridge (see `desktop-runner-host.ts`).
 *
 * The renderer never spawns the CLI directly; this bridge is the only seam.
 */
export interface HostManagementBridgeSurface {
  getHostStartStatus?(): Promise<HostStartStatus | null>;
  startStoppedHost?(
    input: StartStoppedHostInput,
  ): Promise<HostRestartRequestResult>;
  openHostLoginItems?(): Promise<void>;
  getHostControllerStatus(): Promise<HostControllerStatus>;
  reopenForHostUpdate(): Promise<void>;
  convergeReady(force: boolean): Promise<MutationOutcome<ConvergeReadyOk>>;
  applyStaged(
    trigger: ApplyStagedTrigger,
    force: boolean,
  ): Promise<MutationOutcome<ApplyStagedOk>>;
  activateInstalled(
    force: boolean,
    retryWhenIdle: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>>;
  deferIdleActivation(target: HostActivationDeferTarget): Promise<boolean>;
  activateIdleHandoff(
    target: Extract<HostActivationDeferTarget, { readonly kind: "host" }>,
    force: boolean,
    retryWhenIdle: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>>;
  installVersion(
    pin: string,
    force: boolean,
  ): Promise<MutationOutcome<InstallVersionOk>>;
  uninstallHost(input: { readonly all: boolean }): Promise<HostUninstallResult>;
  checkTraycerRemoval(): Promise<TraycerRemovalCheck>;
  uninstallTraycer(): Promise<TraycerUninstallResult>;
  getRemovalState(): Promise<HostRemovalState>;
  clearRemoval(): Promise<void>;
  restartHost(): Promise<HostRestartRequestResult>;
  getHostLogs(input: {
    readonly tailLines: number;
    readonly expectedHostId: string;
  }): Promise<HostLogsTailResult>;
  runDoctor(input: {
    readonly expectedHostId: string;
  }): Promise<HostDoctorReport>;
  availableVersions(
    input: HostAvailableVersionsInput,
  ): Promise<HostAvailableSnapshot>;
  installedRecord(): Promise<HostInstalledRecord | null>;
  registerService(): Promise<MutationOutcome<ServiceRegistrationOk>>;
  deregisterService(): Promise<void>;
  registryCheck(input: {
    readonly force: boolean;
  }): Promise<HostRegistryUpdateState>;
  freePortAndRestart(
    input: FreePortAndRestartInput & { readonly expectedHostId: string },
  ): Promise<FreePortAndRestartResult>;
  freePortAndRestartIfIdle(
    input: FreePortAndRestartInput & { readonly expectedHostId: string },
  ): Promise<DoctorRepairDispatch>;
  cliManifest(): Promise<CliInstallManifestSnapshot | null>;
  restartHostIfIdle(input: {
    readonly expectedHostId: string;
  }): Promise<HostRestartRequestResult>;
  restartHostServiceIfHostIdle(input: {
    readonly expectedHostId: string;
  }): Promise<HostServiceRestartResult>;
  runDoctorRepairQueued(input: {
    readonly repair: QueuedDoctorRepair;
    readonly expectedHostId: string;
  }): Promise<QueuedDoctorRepairResult>;
  runDoctorRepairIfIdle(input: {
    readonly repair: DoctorRepairIntent;
    readonly expectedHostId: string;
  }): Promise<DoctorRepairDispatch>;
  getHostName(): Promise<HostNameSettings>;
  setHostName(input: {
    readonly customName: string | null;
  }): Promise<HostNameSettings>;
}

export function buildHostManagementBridge(): HostManagementBridgeSurface {
  return {
    ...(process.platform === "darwin"
      ? {
          getHostStartStatus: () =>
            invokeRunnerHost(
              RunnerHostInvoke.traycerHostStartStatus,
            ) as Promise<HostStartStatus | null>,
          startStoppedHost: ({
            expectedHostId,
            expectedInstallGeneration,
            enableFallback,
          }: StartStoppedHostInput) =>
            invokeRunnerHost(RunnerHostInvoke.traycerHostStartStopped, {
              expectedHostId,
              expectedInstallGeneration,
              enableFallback,
            }) as Promise<HostRestartRequestResult>,
          openHostLoginItems: () =>
            invokeRunnerHost(
              RunnerHostInvoke.traycerHostOpenLoginItems,
            ) as Promise<void>,
        }
      : {}),
    getHostControllerStatus: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerHostControllerStatusGet,
      ) as Promise<HostControllerStatus>,
    reopenForHostUpdate: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerHostReopenForUpdate,
      ) as Promise<void>,
    convergeReady: (force) =>
      invokeRunnerHost(RunnerHostInvoke.traycerHostConvergeReady, {
        force,
      }) as Promise<MutationOutcome<ConvergeReadyOk>>,
    applyStaged: (trigger, force) =>
      invokeRunnerHost(RunnerHostInvoke.traycerHostApplyStaged, {
        trigger,
        force,
      }) as Promise<MutationOutcome<ApplyStagedOk>>,
    activateInstalled: (force, retryWhenIdle) =>
      invokeRunnerHost(RunnerHostInvoke.traycerHostActivateInstalled, {
        force,
        retryWhenIdle,
      }) as Promise<MutationOutcome<ActivateInstalledOk>>,
    deferIdleActivation: (target) =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerHostDeferIdleActivation,
        target,
      ) as Promise<boolean>,
    activateIdleHandoff: (handoff, force, retryWhenIdle) =>
      invokeRunnerHost(RunnerHostInvoke.traycerHostActivateInstalled, {
        force,
        handoff,
        retryWhenIdle,
      }) as Promise<MutationOutcome<ActivateInstalledOk>>,
    installVersion: (pin, force) =>
      invokeRunnerHost(RunnerHostInvoke.traycerHostInstallVersion, {
        pin,
        force,
      }) as Promise<MutationOutcome<InstallVersionOk>>,
    uninstallHost: ({ all }) =>
      invokeRunnerHost(RunnerHostInvoke.traycerHostUninstall, {
        all,
      }) as Promise<HostUninstallResult>,
    checkTraycerRemoval: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerRemovalCheck,
      ) as Promise<TraycerRemovalCheck>,
    uninstallTraycer: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerAppUninstall,
      ) as Promise<TraycerUninstallResult>,
    getRemovalState: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerHostRemovalGet,
      ) as Promise<HostRemovalState>,
    clearRemoval: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerHostRemovalClear,
      ) as Promise<void>,
    restartHost: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerHostRestart,
      ) as Promise<HostRestartRequestResult>,
    getHostLogs: ({ tailLines, expectedHostId }) =>
      invokeRunnerHost(RunnerHostInvoke.traycerHostLogs, {
        tailLines,
        expectedHostId,
      }) as Promise<HostLogsTailResult>,
    runDoctor: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerHostDoctor,
        input,
      ) as Promise<HostDoctorReport>,
    availableVersions: ({ includePreReleases }) =>
      invokeRunnerHost(RunnerHostInvoke.traycerHostAvailable, {
        includePreReleases,
      }) as Promise<HostAvailableSnapshot>,
    installedRecord: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerHostInstalled,
      ) as Promise<HostInstalledRecord | null>,
    registerService: () =>
      invokeRunnerHost(RunnerHostInvoke.traycerServiceRegister) as Promise<
        MutationOutcome<ServiceRegistrationOk>
      >,
    deregisterService: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerServiceDeregister,
      ) as Promise<void>,
    registryCheck: ({ force }) =>
      invokeRunnerHost(RunnerHostInvoke.traycerRegistryCheck, {
        force,
      }) as Promise<HostRegistryUpdateState>,
    freePortAndRestart: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerFreePortAndRestart,
        input,
      ) as Promise<FreePortAndRestartResult>,
    freePortAndRestartIfIdle: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerFreePortAndRestartIfIdle,
        input,
      ) as Promise<DoctorRepairDispatch>,
    cliManifest: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerCliManifestRead,
      ) as Promise<CliInstallManifestSnapshot | null>,
    restartHostIfIdle: ({ expectedHostId }) =>
      invokeRunnerHost(RunnerHostInvoke.traycerHostRestartIfIdle, {
        expectedHostId,
      }) as Promise<HostRestartRequestResult>,
    restartHostServiceIfHostIdle: ({ expectedHostId }) =>
      invokeRunnerHost(RunnerHostInvoke.traycerHostServiceRestartIfHostIdle, {
        expectedHostId,
      }) as Promise<HostServiceRestartResult>,
    runDoctorRepairQueued: ({ repair, expectedHostId }) =>
      invokeRunnerHost(RunnerHostInvoke.traycerDoctorRepairQueued, {
        repair,
        expectedHostId,
      }) as Promise<QueuedDoctorRepairResult>,
    runDoctorRepairIfIdle: ({ repair, expectedHostId }) =>
      invokeRunnerHost(RunnerHostInvoke.traycerDoctorRepairIfIdle, {
        repair,
        expectedHostId,
      }) as Promise<DoctorRepairDispatch>,
    getHostName: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerHostNameGet,
      ) as Promise<HostNameSettings>,
    setHostName: ({ customName }) =>
      invokeRunnerHost(RunnerHostInvoke.traycerHostNameSet, {
        customName,
      }) as Promise<HostNameSettings>,
  };
}

/**
 * Desktop-only status updates for both HostController lanes, outside
 * the cross-shell IHostManagement interface.
 */
export interface HostControllerStatusBridgeSurface {
  onChange(handler: (status: HostControllerStatus) => void): {
    dispose: () => void;
  };
}

export function buildHostControllerStatusSubscriber(): HostControllerStatusBridgeSurface {
  return {
    onChange(handler) {
      const listener = (_event: IpcRendererEvent, payload: unknown): void => {
        if (!isHostControllerStatus(payload)) return;
        handler(payload);
      };
      ipcRenderer.on(RunnerHostEvent.hostControllerStatusChange, listener);
      return {
        dispose: () =>
          ipcRenderer.removeListener(
            RunnerHostEvent.hostControllerStatusChange,
            listener,
          ),
      };
    },
  };
}

function isHostControllerStatus(value: unknown): value is HostControllerStatus {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.updateReady === "boolean" &&
    typeof candidate.reachable === "boolean" &&
    typeof candidate.removedByUser === "boolean" &&
    typeof candidate.checkedAt === "string" &&
    (candidate.activation === "activated" ||
      candidate.activation === "pendingActivation" ||
      candidate.activation === "activationUnknown" ||
      candidate.activation === "unavailable")
  );
}

/**
 * Subscribes to tray-side host commands forwarded from main.
 * Renderer wires this to the Doctor / Settings router so a tray click
 * deep-links into the right surface.
 */
export interface HostTrayBridgeSurface {
  onCommand(handler: (command: HostTrayCommand) => void): {
    dispose: () => void;
  };
}

export function buildHostTrayCommandSubscriber(): HostTrayBridgeSurface {
  return {
    onCommand(handler: (command: HostTrayCommand) => void): {
      dispose: () => void;
    } {
      const listener = (_event: IpcRendererEvent, payload: unknown): void => {
        if (!isHostTrayCommand(payload)) return;
        handler(payload);
      };
      ipcRenderer.on(RunnerHostEvent.hostTrayCommand, listener);
      return {
        dispose: () =>
          ipcRenderer.removeListener(RunnerHostEvent.hostTrayCommand, listener),
      };
    },
  };
}

function isHostTrayCommand(value: unknown): value is HostTrayCommand {
  if (value === null || typeof value !== "object") return false;
  const kind = (value as { kind?: unknown }).kind;
  if (kind === "openSettingsHost") return true;
  if (kind === "restartHost") return true;
  if (kind === "openLogs") return true;
  if (kind === "installUpdate") {
    return typeof (value as { version?: unknown }).version === "string";
  }
  return false;
}
