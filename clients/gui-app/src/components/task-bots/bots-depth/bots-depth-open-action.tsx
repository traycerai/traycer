import { useCallback, type ReactNode } from "react";
import {
  TaskActionControl,
  type TaskActionSurface,
} from "@/components/epic-canvas/panels/task-action-control";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { makeBotsDepthTileRef } from "@/stores/epics/canvas/tile-schema/bots-depth-tile";

/**
 * Opens the task's bots in 3D, from the task's "…" menu or the button beside
 * its title. The tile's id is the task's, so a second press focuses the open
 * one.
 */
export function BotsDepthOpenAction(props: {
  readonly surface: TaskActionSurface;
  readonly epicId: string;
}): ReactNode {
  const { epicId } = props;
  const { openTile } = useEpicTileNavigation();
  const open = useCallback(() => {
    openTile(
      tileIntent(
        makeBotsDepthTileRef(epicId),
        { epicId },
        "explicit",
        "direct_ui",
      ),
      "user",
    );
  }, [epicId, openTile]);
  return (
    <TaskActionControl
      id="botsDepth"
      surface={props.surface}
      menuTestId="epic-sidebar-more-open-bots-depth"
      disabled={false}
      count={0}
      onSelect={open}
    />
  );
}
