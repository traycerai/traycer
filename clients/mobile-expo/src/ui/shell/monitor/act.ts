import type { ComputerClient } from "../../../client";
import { call } from "../../../live/directory/rpc";
import { remoteOf } from "../../tools/terminal/computers";
import { toast } from "../toast";
import type { Target } from "./model";

/** Ends each of these, on the computer it runs on. One failure stops no other. */
export async function end(
  computer: ComputerClient,
  targets: readonly Target[],
) {
  const pids = new Map<string, number[]>();
  const stops: Promise<unknown>[] = [];
  for (const target of targets) {
    if (target.kind === "kill")
      pids.set(target.hostId, [
        ...(pids.get(target.hostId) ?? []),
        ...target.pids,
      ]);
    else stops.push(stop(computer, target));
  }
  const kills = [...pids].map(async ([hostId, list]) =>
    call(
      await remoteOf(computer, hostId),
      "resources.kill",
      { pids: list },
      null,
    ),
  );
  const [stopped, killed] = await Promise.all([
    Promise.allSettled(stops),
    Promise.allSettled(kills),
  ]);
  const failed = (list: readonly PromiseSettledResult<unknown>[]) =>
    list.some((result) => result.status === "rejected");
  if (failed(killed))
    toast({ tone: "error", message: "Couldn’t kill the processes." });
  else if (failed(stopped))
    toast({ tone: "error", message: "Couldn’t stop it." });
}

async function stop(
  computer: ComputerClient,
  target: Exclude<Target, { kind: "kill" }>,
) {
  const remote = await remoteOf(computer, target.hostId);
  return target.kind === "shell"
    ? call(
        remote,
        "managedCommand.stop",
        { epicId: target.taskId, commandId: target.commandId },
        null,
      )
    : call(remote, "terminal.kill", { sessionId: target.sessionId }, null);
}
