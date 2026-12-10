import type { VisibleScreenKind } from "@traycer-clients/shared/platform/runner-host";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";
import type { TabRef } from "@/stores/tabs/types";

/** The screens that are not a task's tile. */
type TopLevelScreenKind = Extract<
  VisibleScreenKind,
  | "home"
  | "new_task"
  | "task_history"
  | "tracy"
  | "settings"
  | "sample_workspace"
>;

/**
 * The screen a focused tab shows, or `task` for a task, whose screen is the
 * tile in front ({@link SCREEN_KIND_OF_TILE}). No focus is Home, which is never
 * a strip tab of its own.
 */
function screenKindOfTab(focused: TabRef | null): TopLevelScreenKind | "task" {
  if (focused === null) return "home";
  switch (focused.kind) {
    case "home":
      return "home";
    case "draft":
      return "new_task";
    case "epic":
      return "task";
    // This line opens a tab per Tracy bot; main's one Tracy surface reports
    // the same word.
    case "bot":
      return "tracy";
    case "history":
      return "task_history";
    case "settings":
      return "settings";
    case "sample-workspace":
      return "sample_workspace";
  }
}

/** The screen a task's tile shows; `blank` is a task with no tile open. */
const SCREEN_KIND_OF_TILE: Readonly<Record<TileKindId, VisibleScreenKind>> = {
  chat: "chat",
  "published-chat": "chat",
  canvas: "canvas",
  html: "page",
  spec: "document",
  ticket: "document",
  story: "document",
  review: "document",
  file: "file",
  "workspace-file": "file",
  terminal: "terminal",
  "terminal-agent": "terminal",
  "managed-command-output": "terminal",
  "browser-session": "browser",
  "git-diff": "diff",
  "snapshot-diff": "diff",
  "pr-diff": "diff",
  "pr-detail": "pull_request",
  simulator: "simulator",
  "comm-graph": "graph",
  blank: "task",
  "deleted-artifacts": "other",
};

/** The screens drawn without the app shell: sign-in and the tour. */
export type StandaloneScreenKind = Extract<
  VisibleScreenKind,
  "sign_in" | "onboarding"
>;

/**
 * Which screen is in front: sign-in or the tour when one fills the window,
 * the notifications sheet while it is open over a screen, otherwise the
 * focused tab's screen, and inside a task the kind of the tile in front.
 */
export function resolveVisibleScreenKind(input: {
  readonly standalone: StandaloneScreenKind | null;
  readonly notificationsOpen: boolean;
  readonly focused: TabRef | null;
  readonly tile: TileKindId | null;
}): VisibleScreenKind {
  if (input.standalone !== null) return input.standalone;
  if (input.notificationsOpen) return "notifications";
  const tabKind = screenKindOfTab(input.focused);
  if (tabKind === "task" && input.tile !== null) {
    return SCREEN_KIND_OF_TILE[input.tile];
  }
  return tabKind;
}

/** Sign-in or the tour, when either fills the window instead of the app. */
export function standaloneScreenOf(
  showsTour: boolean,
  admitted: boolean,
): StandaloneScreenKind | null {
  if (showsTour) return "onboarding";
  return admitted ? null : "sign_in";
}
