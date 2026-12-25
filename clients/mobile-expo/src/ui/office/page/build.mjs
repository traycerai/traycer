// Run after a change in this folder: bun src/ui/office/page/build.mjs
import { bundlePage } from "../../tools/page/bundle.mjs";

const graph = "components/epic-canvas/comm-graph";

await bundlePage({
  here: import.meta.dir,
  /** What the app answers itself, by the file that replaces it here. */
  replaced: {
    data: [
      `${graph}/use-comm-graph-agents`,
      `${graph}/use-comm-graph-snapshot`,
      `${graph}/use-comm-graph-jump`,
      "hooks/epic/use-epic-session-host-id",
      "hooks/host/use-host-directory-list-query",
      "hooks/agent/use-host-reachability",
      "lib/epic-selectors",
      "lib/tab-navigation",
      "stores/epics/canvas/store",
      "stores/settings/settings-store",
      `${graph}/office/office-flag-kind`,
      "components/notifications/notification-indicator-context",
      "components/notifications/notification-indicator-tones",
      "stores/notifications/notification-indicator-state",
      "stores/notifications/app-local-notifications-store",
      "providers/use-resolved-theme",
      "providers/use-theme-revision",
      "lib/markdown/markdown-to-plain-text",
    ],
    marks: [
      "components/task-bots/task-chat-mark-icon",
      "components/task-bots/use-task-chat-mark",
      "components/task-bots/task-chat-mark",
      "components/epic-canvas/epic-node-tab-icon",
    ],
    view: [
      "components/epic-canvas/canvas/tab-body-selected-context",
      "components/epic-canvas/tile-find/tile-find-adapter-context",
      "components/epic-canvas/sidebar/agent-hover-tooltip",
      "components/ui/tooltip-wrapper",
    ],
    controls: [
      "components/ui/button",
      "components/ui/agent-spinning-dots",
    ],
    details: [
      `${graph}/comm-graph-agent-detail-surface`,
      `${graph}/comm-graph-thread-panel`,
    ],
  },
});
