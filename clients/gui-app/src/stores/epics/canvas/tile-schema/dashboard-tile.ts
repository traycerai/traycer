import { v4 as uuidv4 } from "uuid";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { TILE_KIND_DASHBOARD } from "../tile-kinds";
import type { DashboardTileRef } from "../types";
import type { TileSchema } from "./index";
import { readTileInstanceId } from "./instance-id";

function dashboardRef(
  epicId: string,
  hostId: string,
  instanceId: string,
): DashboardTileRef {
  // The dashboard follows the task across hosts, so a move keeps its tab identity.
  return {
    type: TILE_KIND_DASHBOARD,
    id: `dashboard:${encodeURIComponent(epicId)}`,
    name: "Dashboard",
    epicId,
    hostId,
    instanceId,
  };
}

export function makeDashboardTileRef(
  epicId: string,
  hostId: string,
): DashboardTileRef {
  return dashboardRef(epicId, hostId, uuidv4());
}

export const dashboardTileSchema: TileSchema<DashboardTileRef> = {
  parse(value) {
    if (
      !isRecord(value) ||
      value.type !== TILE_KIND_DASHBOARD ||
      typeof value.hostId !== "string" ||
      !value.hostId ||
      typeof value.epicId !== "string" ||
      !value.epicId
    )
      return null;
    return dashboardRef(
      value.epicId,
      value.hostId,
      readTileInstanceId(value.instanceId),
    );
  },
  serialize(ref) {
    return { ...ref };
  },
  isRecordBacked: false,
};
