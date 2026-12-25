import { getNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { SimulatorPlatform } from "@traycer/protocol/host/simulator/schemas";
import { SIMULATOR_OPEN_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/simulator-open-response-timeout";
import { simulatorVerbsAreV11 } from "@/lib/simulator-view/simulator-host-version";
import {
  call,
  type Answer,
  type HostMethod,
  type Params,
  type Remote,
} from "../../../live/directory/rpc";
import { Cell } from "../../settings/machine/cell";
import { liveOf } from "../../settings/machine/hosts/live";

/** The first version with copies, session ids and the catalog. */
export const V11: SchemaVersion = { major: 1, minor: 1 };

/** One simulator on one computer, as a screen shows it. */
export interface Device {
  readonly hostId: string;
  readonly simulatorId: string;
  readonly platform: SimulatorPlatform;
  readonly name: string;
  /** The copy `simulatorId` is the id of, when what named it said so. */
  readonly instanceKey: string | null;
}

/** Null until the computer has said what it serves. */
export function serves(remote: Remote, method: HostMethod): boolean | null {
  return getNegotiatedHostMethods(remote.hostId)?.has(method) ?? null;
}

/** Whether the computer has copies and session ids. Null until it has said. */
export function hasCopies(remote: Remote): boolean | null {
  return serves(remote, "simulator.open") === false
    ? false
    : simulatorVerbsAreV11(remote.unaryVersion("simulator.open"));
}

/** Answers once the simulator is up, which for a cold one takes minutes. */
export async function openSimulator(
  remote: Remote,
  params: Params<"simulator.open">,
  from: SchemaVersion | null,
): Promise<Answer<"simulator.open">> {
  if (remote.signal.aborted) throw new Error("Reconnect to this computer.");
  const answer = remote.session.sendUnary(
    "simulator.open",
    params,
    null,
    remote.signal,
    null,
    SIMULATOR_OPEN_RESPONSE_TIMEOUT_MS,
    false,
    from === null ? null : { method: "simulator.open", version: from },
  );
  // A lost answer may still have booted it.
  void answer.catch(() => undefined).then(() => reread(remote));
  return answer;
}

const lists = new WeakMap<
  Remote,
  Map<string, Cell<Answer<"simulator.list">>>
>();

/** What the computer can run, and what of it this task has open. */
export function devicesOf(
  remote: Remote,
  taskId: string,
): Cell<Answer<"simulator.list">> {
  let tasks = lists.get(remote);
  if (tasks === undefined) lists.set(remote, (tasks = new Map()));
  const held = tasks.get(taskId);
  if (held !== undefined) return held;
  const cell = new Cell(
    () => call(remote, "simulator.list", { epicId: taskId }, null),
    null,
  );
  tasks.set(taskId, cell);
  return cell;
}

/** Asks again for what a boot, a power off or the switch just changed. */
export function reread(remote: Remote): void {
  for (const cell of [
    liveOf(remote).simulators,
    ...(lists.get(remote)?.values() ?? []),
  ])
    if (cell.getSnapshot().data !== null && !remote.signal.aborted)
      void cell.reread();
}
