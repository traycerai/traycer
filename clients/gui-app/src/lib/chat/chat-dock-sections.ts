import type { DockRegionId } from "@/lib/layout/region-id";

/**
 * The dock's model of its customizable members, in `lib` rather than beside the
 * React context that used to own it.
 *
 * This is a MODEL type - which rows the dock has, what the arrangement's
 * region ids are called here, and what a screen reader calls each one. It is
 * read by the Zustand store that remembers which pill a chat has open, and a
 * store may not import from a component: the same rule
 * `chat-dock-panel-height.ts` states in its own header, for the settings store
 * that clamps with it. The React context, its hooks and the chip models stay
 * in `components/chat/chat-dock-compact-context.ts`.
 */
export type ChatDockSection =
  | "filesChanged"
  | "activeAgents"
  | "background"
  | "sandboxes"
  | "todo"
  | "goal";

/**
 * Every list a chip of the dock opens. Two are not in the dock's order: Pull
 * requests always have a compact control beside Files changed, and the Message
 * queue has a fixed place, ahead of the other chips or, as a full row, directly
 * on the composer.
 */
export type ChatDockPanel = ChatDockSection | "pullRequests" | "queue";

/**
 * The dock's own name for one of the dock regions.
 *
 * Two vocabularies, deliberately: the registry words a region for someone
 * reading the layout form ("Running agents"), while the dock names its rows
 * after the panels they mount. This is the one place they meet, so the order
 * the arrangement holds can be read as a list of sections.
 *
 * Todo and Sandboxes are dock members with the same Full row / Chip / Hidden
 * semantics as the other three (L-139/L-142). The Message queue is not in this
 * order, so it has no entry here (`ChatDockPanel`).
 */
const SECTION_BY_REGION: Readonly<Record<DockRegionId, ChatDockSection>> = {
  changedFiles: "filesChanged",
  runningAgents: "activeAgents",
  background: "background",
  sandboxes: "sandboxes",
  todo: "todo",
  goal: "goal",
};

export function chatDockSection(regionId: DockRegionId): ChatDockSection {
  return SECTION_BY_REGION[regionId];
}

/**
 * The short name a screen reader gets for the open pill's panel.
 *
 * Sentence case, the same case the registry gives every region and the same
 * case the panel's own visible header prints: a name that differs from the
 * editor's row by the case of one letter is a typo, not a second vocabulary,
 * and a screen-reader user hears the difference.
 */
export const CHAT_DOCK_SECTION_NAME: Readonly<Record<ChatDockPanel, string>> = {
  filesChanged: "Files changed",
  pullRequests: "Pull requests",
  activeAgents: "Workers",
  background: "Background",
  sandboxes: "Sandboxes",
  todo: "Todo",
  goal: "Goal",
  queue: "Message queue",
};
