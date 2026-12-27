import {
  BotMessageSquare,
  Building2,
  LayoutDashboard,
  Paintbrush,
  type LucideIcon,
} from "lucide-react";
import type { TaskTitleActionId } from "@/lib/layout/layout-arrangement";

/**
 * What each of the task menu's pinnable actions is called and drawn as: the
 * menu's row, the button beside the task's title and the Settings checkbox all
 * read it here.
 */
export const TASK_TITLE_ACTIONS: Readonly<
  Record<
    TaskTitleActionId,
    { readonly label: string; readonly icon: LucideIcon }
  >
> = {
  dashboard: { label: "Dashboard", icon: LayoutDashboard },
  botsDepth: { label: "Workers", icon: BotMessageSquare },
  workerOffice: { label: "Worker office", icon: Building2 },
  cleanUpWorktrees: { label: "Clean up worktrees", icon: Paintbrush },
};
