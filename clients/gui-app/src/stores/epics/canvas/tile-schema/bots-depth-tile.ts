import { v4 as uuidv4 } from "uuid";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import type { DesktopJsonValue } from "@/lib/windows/types";
import { TILE_KIND_BOTS_DEPTH } from "../tile-kinds";
import type { BotsDepthTileRef } from "../types";
import type { TileSchema } from "./index";
import { readTileInstanceId } from "./instance-id";

export const BOTS_DEPTH_TILE_NAME = "Bots in 3D";

export function makeBotsDepthTileRef(epicId: string): BotsDepthTileRef {
  return {
    id: `bots-depth:${epicId}`,
    instanceId: uuidv4(),
    type: TILE_KIND_BOTS_DEPTH,
    name: BOTS_DEPTH_TILE_NAME,
    hostId: UNKNOWN_HOST_PLACEHOLDER,
    epicId,
  };
}

function parseBotsDepthTileRef(value: unknown): BotsDepthTileRef | null {
  if (!isRecord(value)) return null;
  if (value.type !== TILE_KIND_BOTS_DEPTH) return null;
  if (typeof value.epicId !== "string" || value.epicId.length === 0) {
    return null;
  }
  return {
    ...makeBotsDepthTileRef(value.epicId),
    instanceId: readTileInstanceId(value.instanceId),
  };
}

function serializeBotsDepthTileRef(ref: BotsDepthTileRef): DesktopJsonValue {
  return {
    id: ref.id,
    instanceId: ref.instanceId,
    type: ref.type,
    name: ref.name,
    hostId: ref.hostId,
    epicId: ref.epicId,
  };
}

export const botsDepthTileSchema: TileSchema<BotsDepthTileRef> = {
  parse: parseBotsDepthTileRef,
  serialize: serializeBotsDepthTileRef,
  isRecordBacked: false,
};
