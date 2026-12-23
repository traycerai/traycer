import { invokeRunnerHost } from "./runner-host-invoke";
import { RunnerHostInvoke } from "../ipc-contracts/ipc-channels";
import type {
  TraycerDetectedShell,
  TraycerEnvOverride,
  TraycerHostStatusSnapshot,
  TraycerShellConfig,
  TraycerShellConfigSetInput,
  TraycerShellProbeResult,
} from "../ipc-contracts/traycer-cli-types";

/**
 * Surface exposed under `runnerHost.traycerCli` in the preload bridge.
 * Each method maps to one `runnerHost:traycer:*` invoke channel handled by
 * `traycer-cli-ipc.ts` in main, which subprocess-invokes the `traycer` CLI.
 *
 * Kept browser-safe: no Electron types leak across `contextBridge`. The
 * renderer-side `DesktopRunnerHost` wraps this as `ITraycerCli`.
 */
export interface TraycerCliBridgeSurface {
  hostStatus(): Promise<TraycerHostStatusSnapshot>;
  shellConfigGet(): Promise<TraycerShellConfig>;
  shellConfigSet(input: TraycerShellConfigSetInput): Promise<void>;
  shellConfigReset(): Promise<void>;
  shellConfigAdd(input: { readonly path: string }): Promise<void>;
  shellConfigRemove(input: { readonly path: string }): Promise<void>;
  shellRevertArgs(input: { readonly path: string }): Promise<void>;
  shellProbe(input: {
    readonly path: string;
  }): Promise<TraycerShellProbeResult>;
  pickShellProgramFile(): Promise<string | null>;
  shellListDetected(): Promise<readonly TraycerDetectedShell[]>;
  envOverrideList(): Promise<readonly TraycerEnvOverride[]>;
  envOverrideSet(input: {
    readonly key: string;
    readonly value: string | null;
  }): Promise<void>;
  envOverrideDelete(input: { readonly key: string }): Promise<void>;
}

export function buildTraycerCliBridge(): TraycerCliBridgeSurface {
  return {
    hostStatus: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerHostStatus,
      ) as Promise<TraycerHostStatusSnapshot>,
    shellConfigGet: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerConfigShellGet,
      ) as Promise<TraycerShellConfig>,
    shellConfigSet: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerConfigShellSet,
        input,
      ) as Promise<void>,
    shellConfigReset: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerConfigShellReset,
      ) as Promise<void>,
    shellConfigAdd: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerConfigShellAdd,
        input,
      ) as Promise<void>,
    shellConfigRemove: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerConfigShellRemove,
        input,
      ) as Promise<void>,
    shellRevertArgs: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerConfigShellRevertArgs,
        input,
      ) as Promise<void>,
    shellProbe: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerConfigShellProbe,
        input,
      ) as Promise<TraycerShellProbeResult>,
    pickShellProgramFile: () =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerConfigShellPickProgramFile,
      ) as Promise<string | null>,
    shellListDetected: () =>
      invokeRunnerHost(RunnerHostInvoke.traycerConfigShellList) as Promise<
        readonly TraycerDetectedShell[]
      >,
    envOverrideList: () =>
      invokeRunnerHost(RunnerHostInvoke.traycerConfigEnvList) as Promise<
        readonly TraycerEnvOverride[]
      >,
    envOverrideSet: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerConfigEnvSet,
        input,
      ) as Promise<void>,
    envOverrideDelete: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.traycerConfigEnvDelete,
        input,
      ) as Promise<void>,
  };
}
