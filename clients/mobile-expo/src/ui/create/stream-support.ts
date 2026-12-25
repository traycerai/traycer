import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { StreamMethodSupport } from "@traycer/protocol/host-transport/stream-session";
import { useCallback, useSyncExternalStore } from "react";
import type { Remote } from "./creation";

/** Whether a computer serves a stream. "unknown" until it has said so. */
export function useStreamSupport(
  remote: Remote | null,
  method: keyof HostStreamRpcRegistry & string,
): StreamMethodSupport {
  const stream = remote?.streamClient ?? null;
  return useSyncExternalStore(
    useCallback(
      (listener) =>
        stream === null
          ? () => undefined
          : stream.subscribeMethodSupport(listener),
      [stream],
    ),
    () => stream?.getMethodSupport(method) ?? "unknown",
  );
}
