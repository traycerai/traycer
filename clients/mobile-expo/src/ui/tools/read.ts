import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { RequestOfMethod } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { ComputerClient } from "../../client";

type Remote = NonNullable<ComputerClient["remote"]>;
export interface ReadContext {
  remote: Remote;
  epicId: string;
}

type ReadMethod =
  | "browser.catalog.read"
  | "config.simulator.get"
  | "simulator.list"
  | "simulator.catalog.read"
  | "simulator.screenshot"
  | "terminal.list"
  | "terminal.plain.list"
  | "epic.readArtifactObject";

export function read<M extends ReadMethod>(
  { remote }: ReadContext,
  method: M,
  params: RequestOfMethod<HostRpcRegistry, M>,
) {
  if (remote.signal.aborted) throw new Error("Disconnected");
  return remote.session.sendUnary(
    method,
    params,
    null,
    remote.signal,
    null,
    undefined,
    false,
    null,
  );
}

export function unsupported(error: unknown) {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "E_HOST_UNSUPPORTED"
  );
}

// The typed browser and terminal clients require the lifecycle surface of the
// connected host. A plain subscribe-only adapter can't serve these previews.
export function hasHostStreams(
  client: Remote["streamClient"],
): client is IHostStreamClient<HostStreamRpcRegistry> {
  return (
    "instanceId" in client &&
    "isClosed" in client &&
    "onClosed" in client &&
    "reconnectAll" in client
  );
}

// Read one snapshot per visit or refresh. Closing drops the viewer's hold on
// the host even when a request stalls, the phone navigates away or access ends.
export async function snapshot<T>(
  signal: AbortSignal,
  start: (accept: (value: T) => void, fail: () => void) => { close(): void },
): Promise<T> {
  if (signal.aborted) throw new Error("Cancelled");
  let subscription: { close(): void } | undefined;
  let cleanup: (() => void) | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      const cancel = () => reject(new Error("Snapshot unavailable"));
      signal.addEventListener("abort", cancel, { once: true });
      const timeout = setTimeout(cancel, 15000);
      cleanup = () => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", cancel);
      };
      subscription = start(resolve, cancel);
    });
  } finally {
    cleanup?.();
    subscription?.close();
  }
}
