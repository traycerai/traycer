import {
  Bot,
  Files,
  FolderTree,
  GitBranch,
  GitPullRequest,
  Globe2,
  MessageSquareText,
  Smartphone,
  Terminal,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { DEFAULT_LEFT_PANEL_ID } from "@/stores/epics/left-panel-store";
import { visibleRailPanelIds, type RailEntry } from "@/lib/layout/rail";
import {
  type RailPanelId,
  type PanelVisibilityOverrideById,
} from "@/lib/left-panel-ids";

export const COMMENTS_AUTO_HINT =
  "Auto: appears when the active artifact has an open thread, or after you open or start one.";

export const SIMULATORS_AUTO_HINT =
  "Auto: appears when this machine can run simulators or this task has one open.";

export interface LeftPanelAvailabilityContext {
  /** The open task is the person's assistant task. */
  readonly assistantTask: boolean;
  readonly commentsPanelRevealed: boolean;
  readonly hasActiveCommentableArtifact: boolean;
  /** The active artifact has a thread nobody has resolved. */
  readonly hasOpenCommentThread: boolean;
  /** At least one PR was discovered from this epic's chats. */
  readonly hasPullRequests: boolean;
  /** This machine's host reports a simulator platform it can run. */
  readonly localHostRunsSimulators: boolean;
  /** The task's simulator catalog holds at least one record. */
  readonly hasSimulatorRecords: boolean;
  /**
   * Explicit show/hide the user chose from the rail context menu. Wins over
   * `isAutoVisible`, never over {@link isLeftPanelAvailable}; an absent entry
   * means the panel follows its own rule.
   */
  readonly visibilityOverrideById: PanelVisibilityOverrideById;
}

/** Props for the panel `Body` and `Actions` slots in the registry. */
export interface LeftPanelSlotProps {
  readonly epicId: string;
  readonly tabId: string;
}

export interface LeftPanelMetadataDefinition {
  readonly id: RailPanelId;
  readonly title: string;
  readonly icon: LucideIcon;
  /**
   * Whether the panel earns a rail slot on its own. Most panels are
   * unconditional; `pull-requests` and `comments` are presence-gated. This is
   * the DEFAULT, not the answer: the user's override is applied on top of it by
   * {@link isLeftPanelVisible}, which is what every render path calls.
   */
  readonly isAutoVisible: (context: LeftPanelAvailabilityContext) => boolean;
  /**
   * Muted note shown beside this panel in the rail context menu while the user
   * is forcing it visible against `isAutoVisible` - it explains up front why
   * the panel they just revealed can be empty. `null` for panels that are
   * always auto-visible, where the case cannot arise.
   */
  readonly forcedOnHint: string | null;
  /**
   * Whether this panel's header row can be traded for a search input while
   * searching (see `panel-header-search-store`). Panels that opt out never
   * render the portal target, so their header is always the standard row.
   */
  readonly supportsHeaderSearch: boolean;
}

export const LEFT_PANEL_DEFINITIONS: ReadonlyArray<LeftPanelMetadataDefinition> =
  [
    {
      id: "bots",
      title: "Bots",
      icon: Bot,
      isAutoVisible: () => true,
      forcedOnHint: null,
      supportsHeaderSearch: false,
    },
    {
      id: "terminals",
      title: "Terminals",
      icon: Terminal,
      isAutoVisible: () => true,
      forcedOnHint: null,
      supportsHeaderSearch: false,
    },
    {
      id: "browsers",
      title: "Browsers",
      icon: Globe2,
      isAutoVisible: () => true,
      forcedOnHint: null,
      supportsHeaderSearch: true,
    },
    {
      // Presence-gated: a machine that cannot run simulators, in a task that
      // holds none on any other machine, has nothing to list here.
      id: "simulators",
      title: "Mobile simulators",
      icon: Smartphone,
      isAutoVisible: (context) =>
        context.localHostRunsSimulators || context.hasSimulatorRecords,
      forcedOnHint: "No simulators here yet",
      supportsHeaderSearch: false,
    },
    {
      id: "artifacts",
      title: "Artifacts",
      icon: Files,
      isAutoVisible: () => true,
      forcedOnHint: null,
      supportsHeaderSearch: true,
    },
    {
      id: "git-diff",
      title: "Git Diff",
      icon: GitBranch,
      isAutoVisible: () => true,
      forcedOnHint: null,
      supportsHeaderSearch: false,
    },
    {
      // Presence-gated like `comments`: an epic whose chats produced no PR
      // gets no rail slot for one. Checking it in the rail context menu is the
      // escape hatch for a user who wants the panel there before any PR
      // exists (see `isLeftPanelVisible`).
      id: "pull-requests",
      title: "Pull Requests",
      icon: GitPullRequest,
      isAutoVisible: (context) => context.hasPullRequests,
      forcedOnHint: "No PRs yet",
      supportsHeaderSearch: false,
    },
    {
      id: "file-tree",
      title: "File Tree",
      icon: FolderTree,
      isAutoVisible: () => true,
      forcedOnHint: null,
      supportsHeaderSearch: false,
    },
    {
      id: "sharing",
      title: "Sharing",
      icon: UserPlus,
      isAutoVisible: () => true,
      forcedOnHint: null,
      supportsHeaderSearch: false,
    },
    {
      id: "comments",
      title: "Comments",
      icon: MessageSquareText,
      isAutoVisible: (context) =>
        context.hasOpenCommentThread ||
        (context.commentsPanelRevealed && context.hasActiveCommentableArtifact),
      forcedOnHint: "Needs an open artifact",
      supportsHeaderSearch: false,
    },
  ];

const PANEL_DEFINITION_BY_ID = new Map(
  LEFT_PANEL_DEFINITIONS.map((definition) => [definition.id, definition]),
);

/**
 * A panel's label and icon by id, for any surface rendering panels in the
 * user's own order (the rail, and Layout settings' panel list). Falls back to
 * the first definition rather than widening every caller to a nullable, since
 * every `RailPanelId` has a definition by construction and a persisted id this
 * build does not know is already dropped when the rail is normalized.
 */
export function getLeftPanelDefinition(
  panelId: RailPanelId,
): LeftPanelMetadataDefinition {
  return PANEL_DEFINITION_BY_ID.get(panelId) ?? LEFT_PANEL_DEFINITIONS[0];
}

/** The assistant task has one bot, no folders, and is not shared. */
const PANELS_NOT_IN_ASSISTANT_TASK: ReadonlySet<RailPanelId> = new Set([
  "bots",
  "simulators",
  "git-diff",
  "pull-requests",
  "file-tree",
  "sharing",
]);

/**
 * Whether the task has the panel at all. The person's show/hide choices are
 * kept for every task at once, so they cannot add a panel a task does not have.
 */
export function isLeftPanelAvailable(
  panelId: RailPanelId,
  assistantTask: boolean,
): boolean {
  return !assistantTask || !PANELS_NOT_IN_ASSISTANT_TASK.has(panelId);
}

/**
 * The one visibility answer every render path uses: never a panel the task
 * does not have, else the user's explicit choice if they made one, the panel's
 * own rule otherwise.
 */
export function isLeftPanelVisible(
  definition: LeftPanelMetadataDefinition,
  context: LeftPanelAvailabilityContext,
): boolean {
  if (!isLeftPanelAvailable(definition.id, context.assistantTask)) return false;
  const override = context.visibilityOverrideById[definition.id];
  if (override !== undefined) return override;
  return definition.isAutoVisible(context);
}

/**
 * Which visible panel the sidebar body draws - `activePanelId` when it is
 * visible, and the fallback the body lands on when it is not.
 *
 * Rail and body both resolve through here so hiding the active panel cannot
 * leave them disagreeing: the icon that lights up is the one whose body is on
 * screen. `null` means nothing is visible at all, which the body answers with
 * the default panel.
 */
export function resolveDisplayedPanelId(
  visiblePanelIds: ReadonlyArray<RailPanelId>,
  activePanelId: RailPanelId,
): RailPanelId | null {
  if (visiblePanelIds.includes(activePanelId)) return activePanelId;
  if (visiblePanelIds.includes(DEFAULT_LEFT_PANEL_ID))
    return DEFAULT_LEFT_PANEL_ID;
  return visiblePanelIds.at(0) ?? null;
}

/**
 * Retain the PR panel while its host has no rows yet and it is the panel the
 * user is looking at.
 *
 * The one thing a flat rail still has to ask in two steps: whether the PR
 * panel is drawn depends on the context, and the context depends on whether
 * the PR panel is the one being drawn. Asked by resolving the body's panel
 * against a context that assumes the rows are there, and keeping that
 * assumption only if the answer was `pull-requests`.
 */
export function retainDisplayedPrPanel(
  rail: ReadonlyArray<RailEntry>,
  activePanelId: RailPanelId,
  context: LeftPanelAvailabilityContext,
): LeftPanelAvailabilityContext {
  const candidateContext = { ...context, hasPullRequests: true };
  const displayed = resolveDisplayedPanelId(
    visibleRailPanelIds(rail, (panelId) =>
      isLeftPanelVisible(getLeftPanelDefinition(panelId), candidateContext),
    ),
    activePanelId,
  );
  return displayed === "pull-requests" ? candidateContext : context;
}
