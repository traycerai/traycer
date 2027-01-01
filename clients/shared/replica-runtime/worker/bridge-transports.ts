/**
 * Adapt Worker handles, worker globals and MessagePorts to BridgeTransport.
 * With `lib: DOM`, `self` is a Window whose `postMessage` takes targetOrigin
 * before the transfer list. Structural types allow a worker's two-argument
 * call without a cast.
 */
import type { BridgeTransport } from "./bridge-endpoint";

export interface BridgeMessageEventLike {
  readonly data: unknown;
}

/**
 * The two-way message target both a `Worker` and a worker's global scope
 * satisfy.
 */
export interface BridgeMessageTargetLike {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: BridgeMessageEventLike) => void,
  ): void;
  removeEventListener(
    type: "message",
    listener: (event: BridgeMessageEventLike) => void,
  ): void;
}

/** A `MessagePort`: a message target that must be started before it delivers. */
export interface BridgePortLike extends BridgeMessageTargetLike {
  start(): void;
}

/** Copy readonly lists here because `postMessage` takes `Transferable[]`. */
export function createMessageTargetTransport(
  target: BridgeMessageTargetLike,
): BridgeTransport {
  return {
    post(message, transfer): void {
      target.postMessage(message, [...transfer]);
    },
    subscribe(listener): () => void {
      const handler = (event: BridgeMessageEventLike): void => {
        listener(event.data);
      };
      target.addEventListener("message", handler);
      return () => {
        target.removeEventListener("message", handler);
      };
    },
  };
}

/**
 * Ports queue messages until `start()`. Register the first listener before
 * starting delivery so messages queued before subscription reach it.
 */
export function createMessagePortTransport(
  port: BridgePortLike,
): BridgeTransport {
  const target = createMessageTargetTransport(port);
  let started = false;
  return {
    post(message, transfer): void {
      target.post(message, transfer);
    },
    subscribe(listener): () => void {
      const unsubscribe = target.subscribe(listener);
      if (!started) {
        started = true;
        port.start();
      }
      return unsubscribe;
    },
  };
}

/**
 * Reject main-thread imports. Windows also satisfy the message-target shape
 * but post frames into the page, leaving the runtime silent. Measurements
 * from Chromium and the test scopes follow.
 *
 * | member          | Window | DedicatedWorkerGlobalScope | jsdom window | `@vitest/web-worker` `self` |
 * | --------------- | ------ | -------------------------- | ------------ | --------------------------- |
 * | `document`      | yes    | **no**                     | yes          | yes (via prototype)         |
 * | `importScripts` | no     | **yes**                    | no           | no                          |
 * | `postMessage.length` | 1 | 1                          | 2            | 0                           |
 *
 * `postMessage.length` differs only in tests. Both Chromium scopes report 1.
 * Require `importScripts` to exclude plain message targets. Module workers
 * inherit it too, though calling it throws. The worker shim fails both
 * markers and cannot boot the real entry.
 */
export function resolveWorkerScopeTransport(scope: unknown): BridgeTransport {
  if (!isMessageTarget(scope)) {
    throw new Error(
      "epic-runtime-worker-entry: the runtime worker entry was loaded on a " +
        "scope that cannot send or receive messages",
    );
  }
  if (!isWorkerGlobalScope(scope)) {
    throw new Error(
      "epic-runtime-worker-entry was loaded on the main thread. This module " +
        "is a dedicated worker's entry point and must only be reached by " +
        "spawning it as a worker; on a window its frames post into the page " +
        "and the runtime answers nothing.",
    );
  }
  return createMessageTargetTransport(scope);
}

function isMessageTarget(value: unknown): value is BridgeMessageTargetLike {
  if (typeof value !== "object" || value === null) return false;
  return (
    hasFunction(value, "postMessage") &&
    hasFunction(value, "addEventListener") &&
    hasFunction(value, "removeEventListener")
  );
}

function isWorkerGlobalScope(value: object): boolean {
  return !hasDefined(value, "document") && hasFunction(value, "importScripts");
}

/** Worker globals inherit methods, so checking own properties misses them. */
function hasFunction(value: object, member: string): boolean {
  return typeof Reflect.get(value, member) === "function";
}

/** The worker shim inherits `document` from the jsdom global. */
function hasDefined(value: object, member: string): boolean {
  return Reflect.get(value, member) !== undefined;
}
