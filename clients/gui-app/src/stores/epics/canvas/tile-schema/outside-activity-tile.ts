import { v4 as uuidv4 } from "uuid";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { TILE_KIND_OUTSIDE_ACTIVITY } from "../tile-kinds";
import type { OutsideActivityTileRef } from "../types";
import type { TileSchema } from "./index";
import { readTileInstanceId } from "./instance-id";

type ActivityTarget = Omit<
  OutsideActivityTileRef,
  "type" | "id" | "instanceId"
>;

function activityTile(
  input: ActivityTarget,
  instanceId: string,
): OutsideActivityTileRef {
  const { epicId, hostId, chatId, ownerUserId, lineId } = input;
  return {
    ...input,
    type: TILE_KIND_OUTSIDE_ACTIVITY,
    id: `outside-activity:${JSON.stringify([epicId, hostId, chatId, ownerUserId, lineId])}`,
    instanceId,
  };
}

export function makeOutsideActivityTileRef(
  input: ActivityTarget,
): OutsideActivityTileRef {
  return activityTile(input, uuidv4());
}

export const outsideActivityTileSchema: TileSchema<OutsideActivityTileRef> = {
  isRecordBacked: false,
  parse(value) {
    if (!isRecord(value) || value.type !== TILE_KIND_OUTSIDE_ACTIVITY)
      return null;
    const {
      epicId,
      hostId,
      chatId,
      ownerUserId,
      lineId,
      courier,
      name,
      filter,
    } = value;
    if (
      typeof epicId !== "string" ||
      !epicId ||
      typeof hostId !== "string" ||
      !hostId ||
      typeof chatId !== "string" ||
      !chatId ||
      typeof lineId !== "string" ||
      !lineId ||
      typeof courier !== "boolean" ||
      typeof name !== "string" ||
      !(
        ownerUserId === null ||
        (typeof ownerUserId === "string" && ownerUserId)
      ) ||
      !(filter === "all" || filter === "answered" || filter === "unanswered")
    )
      return null;
    return activityTile(
      { epicId, hostId, chatId, ownerUserId, lineId, courier, name, filter },
      readTileInstanceId(value.instanceId),
    );
  },
  serialize: (ref) => ({ ...ref }),
};
