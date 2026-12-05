import { invokeRunnerHost } from "./runner-host-invoke";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import { subscribe, type Disposable, type Listener } from "./subscribe";

/**
 * Main's shown/not-minimised answer. The renderer ANDs it with Page
 * Visibility, which cannot report hide/minimise while a WebRTC video plane
 * keeps background throttling off
 * (`electron-main/windows/background-rendering.ts`).
 */
export interface WindowVisibilityBridgeSurface {
  /** The startup read; main's replay fires before any renderer subscription. */
  snapshot(): Promise<boolean>;
  /** Fired only when this window's own on-screen answer changes. */
  onChange(handler: Listener<boolean>): Disposable;
}

export function buildWindowVisibilityBridge(): WindowVisibilityBridgeSurface {
  return {
    snapshot: () =>
      invokeRunnerHost(
        RunnerHostInvoke.windowVisibilitySnapshot,
      ) as Promise<boolean>,
    onChange: (handler) =>
      subscribe<boolean>(RunnerHostEvent.windowVisibilityChange, handler),
  };
}
