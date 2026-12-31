/**
 * jsdom lacks Worker. Share one adapter for consistent transfer handling
 * across suites. It posts via pair.main and dispatches replies as messages.
 */
import type {
  BridgeMessageEventLike,
  BridgeMessageTargetLike,
} from "../bridge-transports";
import type { FakeBridgePair } from "./fake-bridge-pair";

export function createFakeWorkerTarget(
  pair: FakeBridgePair,
): BridgeMessageTargetLike {
  const listeners = new Set<(event: BridgeMessageEventLike) => void>();
  pair.main.subscribe((message) => {
    const event: BridgeMessageEventLike = { data: message };
    // Copied before iterating: a listener that removes itself while being
    // notified would otherwise mutate the set mid-walk.
    for (const listener of [...listeners]) listener(event);
  });
  return {
    postMessage(message, transfer): void {
      // Only `ArrayBuffer`s survive as transfers here. The real `postMessage`
      // accepts other transferables, but the fake pair's `post` moves buffers
      // and nothing else, and silently passing a `MessagePort` through as if
      // it were transferred would make a suite pass on a frame the real
      // structured clone would reject.
      const buffers = transfer.filter(
        (value): value is ArrayBuffer => value instanceof ArrayBuffer,
      );
      pair.main.post(message, buffers);
    },
    addEventListener(
      _type: "message",
      listener: (event: BridgeMessageEventLike) => void,
    ): void {
      listeners.add(listener);
    },
    removeEventListener(
      _type: "message",
      listener: (event: BridgeMessageEventLike) => void,
    ): void {
      listeners.delete(listener);
    },
  };
}
