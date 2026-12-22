import type { ReactNode } from "react";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";

/**
 * The tile kinds whose content is a task record: they follow the server that
 * holds the task, so a tile keeps reading as the task moves between a computer
 * and Traycer cloud. Every other kind holds one machine's content (a chat or
 * terminal's owner, a workspace, a checkout, a browser) and keeps the host
 * stamped when it opened.
 */
const TASK_RECORD_TILE_KINDS: ReadonlySet<TileKindId> = new Set<TileKindId>([
  "spec",
  "ticket",
  "story",
  "review",
  "html",
  "file",
  "canvas",
  "dashboard",
  "deleted-artifacts",
]);

/**
 * Resolves a tile's one host and renders the tile with it: the task session's
 * host for a task record, falling back to the stamp while no session is open;
 * the stamp otherwise. `renderTile` is the only caller, so one place decides a
 * tile's host.
 */
export function TileHostBinding(props: {
  readonly node: EpicCanvasTileRef;
  readonly children: (hostId: string) => ReactNode;
}): ReactNode {
  const sessionHostId = useEpicSessionHostId();
  const followsTask = TASK_RECORD_TILE_KINDS.has(props.node.type);
  return props.children(
    followsTask ? (sessionHostId ?? props.node.hostId) : props.node.hostId,
  );
}
