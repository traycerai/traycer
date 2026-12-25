import {
  type PrBaseCoordinates,
  type PrLightItem,
  prSubscribeListForEpicServerFrameSchema,
} from "@traycer/protocol/host/pr-schemas";
import { useMemo } from "react";
import { openLane } from "../../../../live/directory/lane";
import {
  createPlane,
  perComputer,
  type Plane,
  type Readable,
} from "../../../../live/directory/plane";
import type { Remote } from "../../../../live/directory/rpc";
import { useReadable } from "../../../../live/directory/use-readable";
import type { WorkPlace } from "./data";

type Items = readonly PrLightItem[];

export type ChatPull = PrLightItem & {
  readonly prUrl: string;
  readonly base: PrBaseCoordinates;
};

const NONE: Items = [];
const NOTHING: Readable<Items> = {
  get: () => NONE,
  subscribe: () => () => undefined,
};

const KEPT = 6;

/**
 * One stream for each task, shared by the chip and its sheet. The last lists
 * stay, so a chat opened again shows its pull requests at once.
 */
const lists = perComputer((remote) => {
  const held = new Map<string, Plane<Items>>();
  return (taskId: string): Plane<Items> => {
    const known = held.get(taskId);
    if (known !== undefined) return known;
    const [oldest] = held.keys();
    if (held.size >= KEPT) held.delete(oldest);
    const list = openList(remote, taskId);
    held.set(taskId, list);
    return list;
  };
});

function openList(remote: Remote, taskId: string): Plane<Items> {
  return createPlane<Items>(NONE, (plane) =>
    openLane(
      remote,
      (lane) => {
        const stream = remote.streamClient.subscribe(
          "pr.subscribeListForEpic",
          {
            epicId: taskId,
            mode: "background",
          },
        );
        stream.onServerFrame((envelope) => {
          if (!lane.current()) return;
          lane.received();
          const frame =
            prSubscribeListForEpicServerFrameSchema.safeParse(envelope).data;
          if (frame !== undefined && frame.kind !== "error")
            plane.set(frame.items);
        });
        stream.onStatusChange(lane.status);
        return stream;
      },
      () => undefined,
    ),
  );
}

/** The pull requests this bot or thread made, one row for each. */
export function usePulls(
  { computer, taskId, chat }: WorkPlace,
  wanted: boolean,
): readonly ChatPull[] {
  const own =
    wanted &&
    computer.remote !== null &&
    (chat.kind === "bot" || chat.kind === "thread");
  const items = useReadable(own ? lists(computer)(taskId) : NOTHING);
  return useMemo(() => {
    const seen = new Set<string>();
    return items.filter((item): item is ChatPull => {
      if (item.base === null || item.prUrl === null || seen.has(item.prUrl))
        return false;
      const mine = item.owners.some(
        ({ ownerId, ownerKind }) => ownerId === chat.id && ownerKind === "chat",
      );
      if (mine) seen.add(item.prUrl);
      return mine;
    });
  }, [items, chat.id]);
}
