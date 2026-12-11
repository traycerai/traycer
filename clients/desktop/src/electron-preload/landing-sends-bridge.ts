import { ipcRenderer } from "electron";
import type {
  LandingSendsView,
  LandingSendClaim,
  LandingSendClaimResponse,
  LandingDraftRetirementSnapshot,
  LandingSendsRequest,
  LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../ipc-contracts/ipc-channels";
import { subscribe, type Disposable, type Listener } from "./subscribe";

/** `window.runnerHost.landingSends`: `landing-send-store.ts` in main. */
export interface LandingSendsBridge {
  /** Synchronous: a change is answered once main has it on disk. */
  call(request: LandingSendsRequest): LandingSendsResponse;
  claim?(request: LandingSendClaim): Promise<LandingSendClaimResponse>;
  onRetirementsChange(
    handler: Listener<LandingDraftRetirementSnapshot>,
  ): Disposable;
  onChange(handler: Listener<LandingSendsView | null>): Disposable;
}

export function buildLandingSendsBridge(): LandingSendsBridge {
  return {
    claim: async (request) => {
      const answer: unknown = await ipcRenderer.invoke(
        RunnerHostInvoke.claimLandingSend,
        request,
      );
      return typeof answer === "object" && answer !== null && "kind" in answer
        ? (answer as LandingSendClaimResponse)
        : { kind: "unavailable" };
    },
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
    onRetirementsChange: (handler) =>
      subscribe<LandingDraftRetirementSnapshot>(
        RunnerHostEvent.landingDraftRetirementsChange,
        handler,
      ),
    onChange: (handler) =>
      subscribe<LandingSendsView | null>(
        RunnerHostEvent.landingSendsChange,
        handler,
      ),
  };
}
