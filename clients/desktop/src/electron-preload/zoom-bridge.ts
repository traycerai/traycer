import { invokeRunnerHost } from "./runner-host-invoke";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import {
  ZOOM_PERCENT_LADDER,
  type ZoomPercent,
} from "../ipc-contracts/zoom-types";
import { subscribe, type Disposable, type Listener } from "./subscribe";

export interface ZoomBridgeSurface {
  zoom: {
    readonly ladder: readonly ZoomPercent[];
    get(): Promise<ZoomPercent>;
    set(percent: ZoomPercent): Promise<ZoomPercent>;
    stepIn(): Promise<ZoomPercent>;
    stepOut(): Promise<ZoomPercent>;
    reset(): Promise<ZoomPercent>;
    onChange(handler: Listener<ZoomPercent>): Disposable;
  };
}

export function buildZoomBridge(): ZoomBridgeSurface {
  return {
    zoom: {
      ladder: ZOOM_PERCENT_LADDER,
      get: () =>
        invokeRunnerHost(RunnerHostInvoke.zoomGet) as Promise<ZoomPercent>,
      set: (percent) =>
        invokeRunnerHost(
          RunnerHostInvoke.zoomSet,
          percent,
        ) as Promise<ZoomPercent>,
      stepIn: () =>
        invokeRunnerHost(RunnerHostInvoke.zoomStepIn) as Promise<ZoomPercent>,
      stepOut: () =>
        invokeRunnerHost(RunnerHostInvoke.zoomStepOut) as Promise<ZoomPercent>,
      reset: () =>
        invokeRunnerHost(RunnerHostInvoke.zoomReset) as Promise<ZoomPercent>,
      onChange: (handler) =>
        subscribe<ZoomPercent>(RunnerHostEvent.zoomChange, handler),
    },
  };
}
