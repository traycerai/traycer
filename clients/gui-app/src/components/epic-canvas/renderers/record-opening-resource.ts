import {
  fileVersionTarget,
  htmlVersionTarget,
} from "@traycer-clients/shared/host-transport/artifact-version-target";
import type { OpenViewResource } from "@traycer/protocol/host/open-view";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

// A tab-local reading address, never a document or a permission answer.
export interface RecordPosition {
  readonly anchor: string;
  readonly offset: number;
  readonly page?: string;
  readonly viewport?: { x: number; y: number; zoom: number };
}
const positions = new Map<string, RecordPosition>();
export function positionKey(instanceId: string) {
  return JSON.stringify([signedInUserId(useAuthStore.getState()), instanceId]);
}
export function recordPosition(key: string) {
  return positions.get(key);
}
export function rememberPosition(key: string, position: RecordPosition) {
  positions.delete(key);
  positions.set(key, position);
  if (positions.size > 128) {
    const first = positions.keys().next();
    if (!first.done) positions.delete(first.value);
  }
}

function savedTarget(instanceId: string) {
  return recordPosition(positionKey(instanceId))?.anchor ?? null;
}
export function recordOpeningResource(
  node: EpicCanvasTileRef,
): OpenViewResource | null {
  switch (node.type) {
    case "spec":
    case "review":
    case "story":
    case "ticket":
    case "canvas":
      return {
        kind: "artifact",
        artifactId: node.id,
        ...(node.type === "canvas" ? { canvas: true as const } : {}),
        target: savedTarget(node.instanceId),
      };
    case "html": {
      const selected = node.htmlVersion;
      return {
        kind: "artifact",
        artifactId: node.id,
        read: true,
        target: selected ? htmlVersionTarget(selected) : null,
      };
    }
    case "file":
      return {
        kind: "artifact",
        artifactId: node.id,
        read: true,
        target: node.fileVersion ? fileVersionTarget(node.fileVersion) : null,
      };
    case "comm-graph":
      return { kind: "graph" };
    case "deleted-artifacts":
      return { kind: "deleted" };
    case "blank":
      return { kind: "blank" };
    default:
      return null;
  }
}
