import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { ComputerClient } from "../../client";
import { homeOf, type Remote } from "../../live/directory/rpc";

/** Long enough for a list to hand its stream to the page it opens. */
export const LINGER_MS = 3_000;

/** So the screen that shows what was just done finds the computer connected. */
export const KEPT_MS = 60_000;

export interface HeldOwner {
  readonly computer: ComputerClient;
  readonly remote: Remote;
  /** Ends the hold, a little later. */
  readonly release: () => void;
}

/** The computer something runs on, connected until it is released. */
export async function holdOwner(
  computer: ComputerClient,
  hostId: string,
  keptMs: number,
): Promise<HeldOwner> {
  if (computer.remote?.hostId === hostId)
    return { computer, remote: computer.remote, release: () => undefined };
  // Another computer's connections end with it.
  const home = homeOf(computer);
  if (home.remote?.hostId === hostId)
    return { computer: home, remote: home.remote, release: () => undefined };
  const held = await home.borrow?.(hostId);
  const remote = held?.computer.remote;
  if (held === undefined || !remote) {
    held?.release();
    throw new Error("Couldn't find this device. Try again.");
  }
  return {
    computer: held.computer,
    remote,
    release: () => {
      setTimeout(held.release, keptMs);
    },
  };
}

const keys = new WeakMap<Remote, string>();
let connections = 0;

/** Changes with every new connection: a new one must not reuse a dead stream. */
export function connectionKey(remote: Remote): string {
  const held = keys.get(remote);
  if (held !== undefined) return held;
  connections += 1;
  const key = JSON.stringify([remote.userId, connections]);
  keys.set(remote, key);
  return key;
}

// The shared stream clients need the connected computer's whole client, not one
// that can only subscribe.
function hasHostStreams(
  client: Remote["streamClient"],
): client is IHostStreamClient<HostStreamRpcRegistry> {
  return (
    "instanceId" in client &&
    "isClosed" in client &&
    "onClosed" in client &&
    "reconnectAll" in client
  );
}

/** The app's own connection, so whoever closes this leaves it open. */
export function transportOf(remote: Remote): {
  readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
  readonly close: () => void;
} {
  const { streamClient } = remote;
  if (!hasHostStreams(streamClient))
    throw new Error("Reconnect to this computer.");
  return { wsStreamClient: streamClient, close: () => undefined };
}
