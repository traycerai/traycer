import {
  sandboxSetupSubscribeServerFrameSchema,
  type SandboxSetupTaskCard,
} from "@traycer/protocol/host/sandbox-setup";
import type { ComputerClient } from "../../../client";
import { openLane } from "../../../live/directory/lane";
import {
  createPlane,
  perComputer,
  type Plane,
  type Readable,
} from "../../../live/directory/plane";
import { linkOf } from "../../../live/directory/rpc";

const NONE: readonly SandboxSetupTaskCard[] = [];
const tasksOf = perComputer(
  () => new Map<string, Plane<readonly SandboxSetupTaskCard[]>>(),
);

/**
 * The setups a computer offers or asks to review in a task. One stream runs
 * while any card is on screen, and the last cards stay readable after it.
 */
export function setupCardsOf(
  computer: ComputerClient,
  epicId: string,
): Readable<readonly SandboxSetupTaskCard[]> {
  const remote = linkOf(computer);
  const held = tasksOf(computer);
  const existing = held.get(epicId);
  if (existing !== undefined) return existing;
  const plane = createPlane(NONE, (own) =>
    openLane(
      remote,
      (lane) => {
        const session = remote.streamClient.subscribe(
          "sandboxSetup.subscribe",
          { kind: "task", epicId },
        );
        session.onServerFrame((frame) => {
          if (!lane.current()) return;
          lane.received();
          const read = sandboxSetupSubscribeServerFrameSchema.safeParse(frame);
          if (read.success) own.set(read.data.state?.cards ?? NONE);
        });
        session.onStatusChange(lane.status);
        return session;
      },
      () => undefined,
    ),
  );
  held.set(epicId, plane);
  return plane;
}
