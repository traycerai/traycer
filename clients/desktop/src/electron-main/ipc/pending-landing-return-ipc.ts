import { z } from "zod";
import { log } from "../app/logger";
import {
  pendingLandingConfirmExistingSchema,
  pendingLandingReturnPrepareSchema,
  pendingLandingSourceRemoveSchema,
  pendingLandingSourceRetireSchema,
  pendingLandingReturnSyncSchema,
  type PendingLandingReturnPrepared,
  type PendingLandingReturnFinish,
  type PendingLandingSourceRemoveResult,
  type PendingLandingConfirmSourceResult,
  type PendingLandingDriverProofResult,
  type PendingLandingDriverObservationResult,
  type PendingLandingConfirmExistingResult,
} from "@traycer-clients/shared/pending-landing-return-operations";
import {
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";
import type { PendingLandingReturnMain } from "./pending-landing-return-main";
import type { ProofDocument } from "./pending-return-proof-slot";

export interface PendingLandingReturnIpcEvent {
  readonly sender: ProofDocument;
  readonly senderFrame: object | null | undefined;
}

interface PendingLandingReturnBridge {
  readonly disposeFns: Array<() => void>;
  readonly windowRegistry: {
    getRecordByWebContentsId(id: number): { readonly windowId: string } | null;
  };
  handleInvoke(
    channel: string,
    handler: (
      event: PendingLandingReturnIpcEvent,
      ...args: unknown[]
    ) => unknown | Promise<unknown>,
  ): void;
  handleSync(
    channel: string,
    handler: (
      event: PendingLandingReturnIpcEvent,
      ...args: unknown[]
    ) => unknown,
  ): void;
}

/** Each operation uses the sender's currently registered main frame. */
export function registerPendingLandingReturnIpc(
  bridge: PendingLandingReturnBridge,
  returns: PendingLandingReturnMain,
): void {
  bridge.handleInvoke(
    RunnerHostInvoke.pendingLandingReturnPrepare,
    async (
      event,
      raw,
    ): Promise<
      | PendingLandingReturnPrepared
      | PendingLandingSourceRemoveResult
      | PendingLandingConfirmExistingResult
      | { readonly kind: "source-retired" }
    > => {
      const frame = event.senderFrame;
      const windowId = bridge.windowRegistry.getRecordByWebContentsId(
        event.sender.id,
      )?.windowId;
      if (
        frame === null ||
        frame === undefined ||
        frame !== event.sender.mainFrame ||
        windowId === undefined
      )
        return { kind: "held" };
      const removal = pendingLandingSourceRemoveSchema.safeParse(raw);
      if (removal.success) {
        const token = await returns.removeSource(
          event.sender,
          frame,
          windowId,
          removal.data,
        );
        return token === null
          ? { kind: "held" }
          : { kind: "source-removed", token };
      }
      const existing = pendingLandingConfirmExistingSchema.safeParse(raw);
      if (existing.success)
        return await returns.confirmExisting(
          event.sender,
          frame,
          windowId,
          existing.data,
        );
      const retirement = pendingLandingSourceRetireSchema.safeParse(raw);
      if (retirement.success)
        return (await returns.retireSource(
          event.sender,
          frame,
          windowId,
          retirement.data,
        ))
          ? { kind: "source-retired" }
          : { kind: "held" };
      const request = pendingLandingReturnPrepareSchema.safeParse(raw);
      if (!request.success) return { kind: "held" };
      const result = await returns.prepare(
        event.sender,
        frame,
        windowId,
        request.data,
      );
      return result === null
        ? { kind: "held" }
        : { kind: "prepared", ...result };
    },
  );
  bridge.handleSync(
    RunnerHostSync.pendingLandingReturn,
    (
      event,
      raw,
    ):
      | PendingLandingReturnFinish
      | PendingLandingConfirmSourceResult
      | PendingLandingDriverProofResult
      | PendingLandingDriverObservationResult
      | "cancelled"
      | "source-absent"
      | "driver-current"
      | "source-current"
      | "source-retired"
      | "claimed"
      | "recorded"
      | "source-removal-v1" => {
      const request = pendingLandingReturnSyncSchema.safeParse(raw);
      const frame = event.senderFrame;
      const windowId = bridge.windowRegistry.getRecordByWebContentsId(
        event.sender.id,
      )?.windowId;
      if (
        !request.success ||
        frame === null ||
        frame === undefined ||
        frame !== event.sender.mainFrame ||
        windowId === undefined
      )
        return "held";
      switch (request.data.kind) {
        case "source-removal-capability":
          return returns.sourceRemovalInstalled()
            ? "source-removal-v1"
            : "held";
        case "unclaimed-source-absence":
          return returns.unclaimedSourceAbsent(
            event.sender,
            frame,
            windowId,
            request.data,
          )
            ? "source-absent"
            : "held";
        case "source-current":
          return returns.sourceCurrent(
            event.sender,
            frame,
            windowId,
            request.data.pendingId,
            request.data.token,
          )
            ? "source-current"
            : "held";
        case "source-retired":
          return returns.sourceRetired(
            event.sender,
            frame,
            windowId,
            request.data,
          )
            ? "source-retired"
            : "held";
        case "confirm-source":
          return returns.confirmSource(
            event.sender,
            frame,
            windowId,
            request.data,
          );
        case "prepare-driver":
          return returns.prepareDriver(
            event.sender,
            frame,
            windowId,
            request.data,
          );
        case "record-driver-receipt": {
          const startedAt = performance.now();
          const recorded = returns.recordDriverReceipt(
            event.sender,
            frame,
            windowId,
            request.data,
          );
          // Main's side of the renderer's blocking call. Logged after the
          // reply: the log's file write is synchronous.
          const receiptWriteMs = Math.round(performance.now() - startedAt);
          const { pendingId } = request.data;
          setImmediate(() => {
            log.info("[sandbox-delivery] receipt write", {
              // The IPC contract also accepts arbitrary legacy strings.
              ...(z.uuidv4().safeParse(pendingId).success ? { pendingId } : {}),
              receiptWriteMs,
              recorded,
            });
          });
          return recorded;
        }
        case "observe-driver":
          return returns.observeDriver(
            event.sender,
            frame,
            windowId,
            request.data,
          );
        case "refuse-driver":
          return returns.refuseDriver(
            event.sender,
            frame,
            windowId,
            request.data,
          );
        case "uncertain-driver":
          return returns.markDriverUncertain(
            event.sender,
            frame,
            windowId,
            request.data,
          );
        case "wake-failed-driver":
          return returns.markDriverWakeFailed(
            event.sender,
            frame,
            windowId,
            request.data,
          );
        case "retry-driver":
          return returns.retryDriver(
            event.sender,
            frame,
            windowId,
            request.data,
          );
        case "return-driver":
          return returns.returnDriver(
            event.sender,
            frame,
            windowId,
            request.data,
          );
        case "stop-driver":
          return returns.stopDriver(
            event.sender,
            frame,
            windowId,
            request.data,
          );
        case "presence-driver":
          return returns.presenceDriver(
            event.sender,
            frame,
            windowId,
            request.data,
          );
        case "claim-driver":
          return returns.claimDriver(
            event.sender,
            frame,
            windowId,
            request.data,
          );
        case "check-driver":
          return returns.checkDriver(
            event.sender,
            frame,
            windowId,
            request.data.pendingId,
            request.data.token,
          )
            ? "driver-current"
            : "held";
        case "finish":
          return returns.finish(
            event.sender,
            frame,
            windowId,
            request.data.pendingId,
            request.data.token,
          );
        case "cancel":
          returns.cancel(
            event.sender,
            frame,
            request.data.pendingId,
            request.data.token,
          );
          return "cancelled";
      }
    },
  );
  bridge.disposeFns.push(() => returns.dispose());
}
