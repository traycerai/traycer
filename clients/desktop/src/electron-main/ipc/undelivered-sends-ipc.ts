import {
  undeliveredSendStoreOf,
  undeliveredSendsRequestSchema,
  type UndeliveredSendsRequest,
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
 * A change reaches every other window as its keys. The writer already holds
 * the answer for what it put, and hears only what its batch changed beyond
 * that (the delivered cap's evictions): it lists them, so its observation
 * stops holding back their tombstones.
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
      const writer =
        bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)
          ?.windowId ?? null;
      const windows = bridge.windowRegistry.records();
      const answer = store.call(request.data, {
        windowId: writer,
        liveWindowIds: windows.map(({ windowId }) => windowId),
      });
      if (answer.changedKeys.length > 0) {
        const unwritten = keysNotPut(request.data, answer.changedKeys);
        for (const { windowId } of windows) {
          const keys = windowId === writer ? unwritten : answer.changedKeys;
          if (keys.length === 0) continue;
          bridge.safeSendToWindow(
            windowId,
            RunnerHostEvent.undeliveredSendsChange,
            keys,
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

/** Changed keys the request named in no put and no removed store. */
function keysNotPut(
  request: UndeliveredSendsRequest,
  changedKeys: readonly string[],
): readonly string[] {
  if (request.kind !== "write") return [];
  const put = new Set<string>();
  const removed = new Set<string>();
  for (const write of request.writes) {
    if (write.kind === "put" || write.kind === "put-retry") put.add(write.key);
    else if (write.kind === "remove-store") removed.add(write.name);
  }
  return changedKeys.filter((key) => {
    const name = undeliveredSendStoreOf(key);
    return !put.has(key) && (name === null || !removed.has(name));
  });
}
