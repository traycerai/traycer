import { ipcRenderer } from "electron";
import type {
  LandingSendStamps,
  LandingSendsRequest,
  LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { RunnerHostEvent, RunnerHostSync } from "../ipc-contracts/ipc-channels";
import { subscribe, type Disposable, type Listener } from "./subscribe";

/** `window.runnerHost.landingSends`: `landing-send-store.ts` in main. */
export interface LandingSendsBridge {
  /** Synchronous: a change is answered once main has it on disk. */
  call(request: LandingSendsRequest): LandingSendsResponse;
  onChange(handler: Listener<LandingSendStamps>): Disposable;
}

export function buildLandingSendsBridge(): LandingSendsBridge {
  return {
    call: (request) => {
      const answer: unknown = ipcRenderer.sendSync(
        RunnerHostSync.landingSends,
        request,
      );
      // Main answers `null` to a sender it does not trust or a failed handler.
      return typeof answer === "object" && answer !== null && "kind" in answer
        ? (answer as LandingSendsResponse)
        : { kind: "unavailable", reason: "main did not answer" };
    },
    onChange: (handler) =>
      subscribe<LandingSendStamps>(RunnerHostEvent.landingSendsChange, handler),
  };
}
