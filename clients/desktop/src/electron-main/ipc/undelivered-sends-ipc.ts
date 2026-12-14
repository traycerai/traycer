import {
  UNDELIVERED_SEND_STORE_NAMES,
  undeliveredSendsRequestSchema,
  type UndeliveredSendsResponse,
} from "@traycer-clients/shared/undelivered-sends-operations";
import type {
  UndeliveredSendsAnswer,
  UndeliveredSendsStore,
} from "../desktop-state/undelivered-sends-store";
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

/** Capture the recipient set before a write, as for the ordinary sync path. */
export function captureUndeliveredSendsNotifier(
  bridge: UndeliveredSendsIpcBridge,
  writer: string | null,
  invalidate: ((keys: readonly string[], wholeStore: boolean) => void) | null,
): (answer: UndeliveredSendsAnswer) => void {
  const windows = bridge.windowRegistry.records();
  return (answer) => {
    if (answer.changedKeys.length === 0 && answer.evictedKeys.length === 0)
      return;
    invalidate?.([...answer.changedKeys, ...answer.evictedKeys], false);
    for (const { windowId } of windows) {
      const keys =
        windowId === writer ? answer.evictedKeys : answer.changedKeys;
      if (keys.length === 0) continue;
      bridge.safeSendToWindow(
        windowId,
        RunnerHostEvent.undeliveredSendsChange,
        keys,
      );
    }
  };
}

/**
 * One synchronous channel for every read and write of the undelivered sends.
 * A change reaches every other window as its keys. The writer already holds
 * the answer for what it put, and hears only what the delivered cap evicted,
 * its own puts included, so it can reload them.
 */
export function registerUndeliveredSendsIpc(
  bridge: UndeliveredSendsIpcBridge,
  store: UndeliveredSendsStore,
  invalidate: ((keys: readonly string[], wholeStore: boolean) => void) | null,
): void {
  bridge.handleSync(
    RunnerHostSync.undeliveredSends,
    (event, raw): UndeliveredSendsResponse => {
      const request = undeliveredSendsRequestSchema.safeParse(raw);
      if (!request.success) {
        return { kind: "unavailable", reason: "not a request" };
      }
      const writer =
        bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)
          ?.windowId ?? null;
      const notify = captureUndeliveredSendsNotifier(
        bridge,
        writer,
        invalidate,
      );
      const answer = store.call(request.data, { windowId: writer });
      notify(answer);
      return answer.response;
    },
  );
  bridge.disposeFns.push(
    store.onChange((keys) => {
      invalidate?.(
        keys,
        keys.includes(UNDELIVERED_SEND_STORE_NAMES[1]) ||
          keys.includes(UNDELIVERED_SEND_STORE_NAMES[2]),
      );
      bridge.fanOut(RunnerHostEvent.undeliveredSendsChange, keys);
    }),
  );
}
