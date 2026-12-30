import { ipcRenderer } from "electron";
import type {
  UndeliveredSendsRequest,
  UndeliveredSendsResponse,
} from "@traycer-clients/shared/undelivered-sends-operations";
import type {
  PendingLandingPrepareCommand,
  PendingLandingReturnSync,
} from "@traycer-clients/shared/pending-landing-return-operations";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../ipc-contracts/ipc-channels";
import { subscribe, type Disposable, type Listener } from "./subscribe";

/** `window.runnerHost.undeliveredSends`: `undelivered-sends-store.ts` in main. */
export interface UndeliveredSendsBridge {
  /** Synchronous: answered once main has it on disk. */
  call(request: UndeliveredSendsRequest): UndeliveredSendsResponse;
  onChange(handler: Listener<readonly string[]>): Disposable;
  prepareLandingReturn?(
    request: PendingLandingPrepareCommand,
  ): Promise<unknown>;
  finishLandingReturn?(request: PendingLandingReturnSync): unknown;
}

export function buildUndeliveredSendsBridge(): UndeliveredSendsBridge {
  return {
    call: (request) => {
      const answer: unknown = ipcRenderer.sendSync(
        RunnerHostSync.undeliveredSends,
        request,
      );
      // Main answers `null` to a sender it does not trust or a failed handler.
      return typeof answer === "object" && answer !== null && "kind" in answer
        ? (answer as UndeliveredSendsResponse)
        : { kind: "unavailable", reason: "main did not answer" };
    },
    prepareLandingReturn: (request): Promise<unknown> =>
      ipcRenderer.invoke(
        RunnerHostInvoke.pendingLandingReturnPrepare,
        request,
        true,
      ),
    finishLandingReturn: (request): unknown =>
      ipcRenderer.sendSync(RunnerHostSync.pendingLandingReturn, request),
    onChange: (handler) =>
      subscribe<readonly string[]>(
        RunnerHostEvent.undeliveredSendsChange,
        handler,
      ),
  };
}
