import { v4 as uuidv4 } from "uuid";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { TILE_KIND_DASHBOARD } from "../tile-kinds";
import type { DashboardTileRef } from "../types";
import type { TileSchema } from "./index";
import { readTileInstanceId } from "./instance-id";

interface DashboardTileTarget {
  readonly epicId: string;
  readonly hostId: string;
  readonly dashboardTabId: string | null;
}

/** One dashboard tile per task, on every host the task lives on. */
export function dashboardTileId(epicId: string): string {
  return `dashboard:${encodeURIComponent(epicId)}`;
}

function dashboardRef(
  target: DashboardTileTarget,
  instanceId: string,
): DashboardTileRef {
  return {
    type: TILE_KIND_DASHBOARD,
    id: dashboardTileId(target.epicId),
    name: "Dashboard",
    ...target,
    instanceId,
  };
}

export function makeDashboardTileRef(
  target: DashboardTileTarget,
): DashboardTileRef {
  return dashboardRef(target, uuidv4());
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
      {
        epicId: value.epicId,
        hostId: value.hostId,
        dashboardTabId:
          typeof value.dashboardTabId === "string"
            ? value.dashboardTabId
            : null,
      },
      readTileInstanceId(value.instanceId),
    );
  },
  serialize(ref) {
    return { ...ref };
  },
  isRecordBacked: false,
};
