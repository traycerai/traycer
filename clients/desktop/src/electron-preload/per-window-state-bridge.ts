import { invokeRunnerHost } from "./runner-host-invoke";
import {
  desktopStateFaultMessage,
  parseDesktopStateFault,
} from "@traycer-clients/shared/platform/desktop-state-fault";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  PerWindowSnapshot,
  PerWindowStateCapabilities,
  PerWindowStatePatch,
  PerWindowStateUpdateAcknowledgement,
} from "../ipc-contracts/window-types";

import { subscribe, type Disposable, type Listener } from "./subscribe";

/** Main kept the change but could not write it: the renderer sees a failed write. */
function rejectUnwritten(answer: unknown): unknown {
  if (
    typeof answer === "object" &&
    answer !== null &&
    "unwritten" in answer &&
    answer.unwritten === true
  ) {
    const fault =
      "reason" in answer && typeof answer.reason === "string"
        ? parseDesktopStateFault(answer.reason)
        : null;
    throw new Error(
      desktopStateFaultMessage(fault ?? { code: null, name: null }),
    );
  }
  return answer;
}

export interface PerWindowStateBridgeSurface {
  get(): Promise<PerWindowSnapshot>;
  capabilities(): Promise<PerWindowStateCapabilities>;
  update(
    patch: PerWindowStatePatch,
  ): Promise<PerWindowStateUpdateAcknowledgement | void>;
  project(
    patch: PerWindowStatePatch,
  ): Promise<PerWindowStateUpdateAcknowledgement | void>;
  requestWrite(): Promise<void>;
  clear(): Promise<void>;
  onChange(handler: Listener<PerWindowSnapshot>): Disposable;
}

export function buildPerWindowStateBridge(): PerWindowStateBridgeSurface {
  return {
    get: () =>
      invokeRunnerHost(
        RunnerHostInvoke.perWindowStateGet,
      ) as Promise<PerWindowSnapshot>,
    capabilities: () =>
      invokeRunnerHost(
        RunnerHostInvoke.perWindowStateCapabilities,
      ) as Promise<PerWindowStateCapabilities>,
    update: (patch) =>
      invokeRunnerHost(RunnerHostInvoke.perWindowStateUpdate, patch).then(
        rejectUnwritten,
      ) as Promise<PerWindowStateUpdateAcknowledgement | void>,
    project: (patch) =>
      invokeRunnerHost(
        RunnerHostInvoke.perWindowStateUpdate,
        patch,
        "projection",
      ).then(
        rejectUnwritten,
      ) as Promise<PerWindowStateUpdateAcknowledgement | void>,
    requestWrite: () =>
      invokeRunnerHost<void>(RunnerHostInvoke.perWindowStateRequestWrite),
    clear: () =>
      invokeRunnerHost(RunnerHostInvoke.perWindowStateClear)
        .then(rejectUnwritten)
        .then(() => undefined),
    onChange: (handler) =>
      subscribe<PerWindowSnapshot>(
        RunnerHostEvent.perWindowStateChange,
        handler,
      ),
  };
}
