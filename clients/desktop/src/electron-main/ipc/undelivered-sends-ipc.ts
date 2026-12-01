import {
  undeliveredSendsRequestSchema,
  type UndeliveredSendsResponse,
} from "@traycer-clients/shared/undelivered-sends-operations";
import type { UndeliveredSendsStore } from "../desktop-state/undelivered-sends-store";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";

export interface UndeliveredSendsIpcBridge {
  readonly disposeFns: Array<() => void>;
  readonly windowRegistry: {
    records(): readonly { readonly windowId: string }[];
    getRecordByWebContentsId(
      webContentsId: number,
    ): { readonly windowId: string } | null;
  };
  handleSync(
    channel: string,
    compute: (
      event: { readonly sender: { readonly id: number } },
      ...args: unknown[]
    ) => unknown,
  ): void;
  fanOut(channel: string, payload: unknown): void;
  safeSendToWindow(windowId: string, channel: string, payload: unknown): void;
}

/**
 * One synchronous channel for every read and write of the undelivered sends.
 * A change reaches every other window as its keys; the writer already holds
 * the answer.
 */
export function registerUndeliveredSendsIpc(
  bridge: UndeliveredSendsIpcBridge,
  store: UndeliveredSendsStore,
): void {
  bridge.handleSync(
    RunnerHostSync.undeliveredSends,
    (event, raw): UndeliveredSendsResponse => {
      const request = undeliveredSendsRequestSchema.safeParse(raw);
      if (!request.success) {
        return { kind: "unavailable", reason: "not a request" };
      }
      const answer = store.call(request.data);
      if (answer.changedKeys.length > 0) {
        const writer =
          bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)
            ?.windowId ?? null;
        for (const { windowId } of bridge.windowRegistry.records()) {
          if (windowId === writer) continue;
          bridge.safeSendToWindow(
            windowId,
            RunnerHostEvent.undeliveredSendsChange,
            answer.changedKeys,
          );
        }
      }
      return answer.response;
    },
  );
  bridge.disposeFns.push(
    store.onChange((keys) => {
      bridge.fanOut(RunnerHostEvent.undeliveredSendsChange, keys);
    }),
  );
}
