import { openTileIntoTargetGroup } from "@/lib/commands/actions";
import { openerActionLeaf } from "@/lib/commands/sources/open/open-leaf";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import { makeBotsDepthTileRef } from "@/stores/epics/canvas/tile-schema/bots-depth-tile";

/** Opener leaf for the task's bots in 3D: one per task, so it dedupes as the Worker office does. */
export function botsDepthOpenerItem(ctx: CommandContext): CommandItem {
  return openerActionLeaf({
    id: "open:bots-depth",
    label: "Bots in 3D",
    keywords: ["bots", "threads", "workers", "agents", "archived", "3d"],
    run: () => {
      const epicId = ctx.activeEpicId;
      if (epicId === null) return;
      openTileIntoTargetGroup({
        tabId: ctx.activeTabId,
        groupId: ctx.targetGroupId,
        ref: makeBotsDepthTileRef(epicId),
        dedupe: true,
        navigateNestedFocus: ctx.router.navigateNestedFocus,
      });
    },
  });
}
