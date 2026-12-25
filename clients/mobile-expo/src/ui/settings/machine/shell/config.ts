import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { ResponseOfMethod } from "@traycer/protocol/host-transport/remote/rpc-types";
import { rpc, type Remote } from "../../controls";
import { Cell } from "../cell";

interface ShellConfig {
  readonly config: Cell<ResponseOfMethod<HostRpcRegistry, "config.shell.get">>;
  readonly detected: Cell<
    ResponseOfMethod<HostRpcRegistry, "config.shell.listDetected">
  >;
  readonly variables: Cell<
    ResponseOfMethod<HostRpcRegistry, "config.env.list">
  >;
}

const held = new WeakMap<Remote, ShellConfig>();

/** One computer's own shell settings, shared by the pages that show them. */
export function shellConfigOf(remote: Remote): ShellConfig {
  const known = held.get(remote);
  if (known !== undefined) return known;
  const opened: ShellConfig = {
    config: new Cell(() => rpc(remote, "config.shell.get", {}), null),
    detected: new Cell(
      () => rpc(remote, "config.shell.listDetected", {}),
      null,
    ),
    variables: new Cell(() => rpc(remote, "config.env.list", {}), null),
  };
  held.set(remote, opened);
  return opened;
}
