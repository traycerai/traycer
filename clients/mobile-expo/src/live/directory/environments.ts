import {
  computerGroupName,
  taskListEnvironments,
  type TaskListEnvironmentOption,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { afterCurrent } from "./after-current";
import { keptRead } from "./kept-read";
import { onHistoryChange } from "./organization/view";
import { createPlane, perHome, type Readable } from "./plane";
import { accountPeer, call } from "./rpc";

const METHOD = "environment.list";
const FRESH_MS = 60_000;

export interface TaskEnvironments {
  /** Personal, each team, then this computer's own group. */
  readonly environments: readonly TaskListEnvironmentOption[];
  /** The environments as the server lists them, with the person's role. */
  readonly directory: readonly EnvironmentDescriptorV11[];
  /** Until this, a task's unknown environment is not yet someone else's. */
  readonly answered: boolean;
  readonly viewerId: string | null;
}

interface EnvironmentPlane extends Readable<TaskEnvironments> {
  refresh(): Promise<void>;
}

/** The environments the person's tasks are filed under. */
export const taskEnvironments = perHome<EnvironmentPlane>(
  (remote, computer) => {
    const { hostId } = remote;
    const here = [
      {
        hostId,
        label: hostLabelAtSentenceStart(
          computerGroupName(computer.name, hostId),
        ),
      },
    ];
    const reads = keptRead(remote, METHOD, FRESH_MS, async (signal) => {
      const peer = accountPeer(computer, METHOD);
      const { environments } = await call(peer, METHOD, {}, signal);
      const held = plane.get();
      const directory = replaceEqualDeep(held.directory, environments);
      if (held.answered && directory === held.directory) return;
      plane.set({
        environments: taskListEnvironments(directory, here),
        directory,
        answered: true,
        viewerId: remote.userId,
      });
    });
    const plane = createPlane<TaskEnvironments>(
      {
        environments: taskListEnvironments([], here),
        directory: [],
        answered: false,
        viewerId: remote.userId,
      },
      () => {
        const reread = afterCurrent(reads.run);
        const stops = [
          reads.watch(),
          // Joining or leaving a team moves the same marker as its tasks.
          onHistoryChange(computer, (change) => {
            if (change === "every-list") reread();
          }),
        ];
        return () => {
          for (const stop of stops) stop();
        };
      },
    );
    return {
      get: plane.get,
      subscribe: plane.subscribe,
      refresh: reads.run,
    };
  },
);
