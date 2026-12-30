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

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isOptionalId(value: unknown): value is string | undefined {
  return value === undefined || isId(value);
}

function activityMembers(memberKey: unknown, siblingKeys: unknown) {
  if (!isOptionalId(memberKey)) return null;
  if (memberKey === undefined) return {};
  if (siblingKeys === undefined) return { memberKey };
  if (!Array.isArray(siblingKeys) || !siblingKeys.every(isId)) return null;
  return { memberKey, siblingKeys };
}

function readFilter(value: unknown): OutsideActivityTileRef["filter"] | null {
  if (value === "answered" || value === "unanswered") return "all";
  return value === "all" || value === "failed" ? value : null;
}

function isDay(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(new Date(value).getTime())
  );
}

function activityTile(
  input: ActivityTarget,
  instanceId: string,
): OutsideActivityTileRef {
  const { epicId, hostId, chatId, ownerUserId, lineId, place } = input;
  return {
    ...input,
    type: TILE_KIND_OUTSIDE_ACTIVITY,
    id: `outside-activity:${JSON.stringify([epicId, hostId, chatId, ownerUserId, lineId, place])}`,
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
      memberKey,
      siblingKeys,
      day,
      place,
      courier,
      name,
    } = value;
    const filter = readFilter(value.filter);
    const members = activityMembers(memberKey, siblingKeys);
    if (
      !isId(epicId) ||
      !isId(hostId) ||
      !isId(chatId) ||
      !isId(lineId) ||
      members === null ||
      !isDay(day) ||
      (place !== null && !isId(place)) ||
      typeof courier !== "boolean" ||
      typeof name !== "string" ||
      !isOptionalId(ownerUserId) ||
      filter === null
    )
      return null;
    return activityTile(
      {
        epicId,
        hostId,
        chatId,
        ownerUserId,
        lineId,
        ...members,
        day,
        place,
        courier,
        name,
        filter,
      },
      readTileInstanceId(value.instanceId),
    );
  },
  serialize: ({ ownerUserId, ...ref }) =>
    ownerUserId === undefined ? ref : { ...ref, ownerUserId },
};
