/**
 * Every region the layout editor can address, as one flat union.
 *
 * Zero imports by design: the value model, the arrangement, the region
 * registry and the settings-search index all name these ids, and a module
 * that owned the union alongside anything else would put one of them in a
 * cycle with the rest.
 *
 * A region is a THING ON SCREEN, not a setting: `usageLimits` is the one
 * region the three old usage rows collapsed into (L-28), and the sidebar rail
 * is ten regions rather than one list, because each icon is hoverable,
 * selectable and separately shown or hidden.
 */

/** The composer toolbar's movable elements. Send is not one - it renders last. */
export type ToolbarRegionId =
  | "attachImage"
  | "access"
  | "model"
  | "mic"
  | "call";

/**
 * The six rows above the message box, which share one order.
 *
 * Each obeys ONE rule - Full row, Chip or Hidden, reorderable in the dock, a
 * pill in the compact strip. The Message queue is not one of them: it has a
 * size, but it is never hidden and never reordered (`messageQueue` below).
 */
export type DockRegionId =
  | "runningAgents"
  | "changedFiles"
  | "background"
  | "sandboxes"
  | "todo"
  | "goal";

/**
 * The sidebar rail's panels. Named for what they are rather than for the
 * panel ids they map onto, which is what the rail shows and what a person
 * searching for one would type.
 */
export type RailRegionId =
  | "railBots"
  | "railTerminals"
  | "railBrowsers"
  | "railSimulators"
  | "railArtifacts"
  | "railGitDiff"
  | "railPullRequests"
  | "railFileTree"
  | "railSharing"
  | "railComments";

/**
 * What the transcript itself draws: the activity rows that fold a run of tool
 * calls, the reasoning blocks, and the time on each user message. Each is a
 * thing on screen with its own right-click, so each is a region rather than a
 * Chat area row.
 */
export type ChatDisplayRegionId = "toolActivity" | "thinking" | "timestamps";

/** The rail panels whose presence rule can leave them out, and so offer Auto. */
export type AutoRailRegionId =
  | "railSimulators"
  | "railPullRequests"
  | "railComments";

export type RegionId =
  | "tracyTab"
  | "usageLimits"
  | "resourceMonitor"
  | "minimap"
  | "contextUsage"
  | ChatDisplayRegionId
  /**
   * The chat's queued messages, above the message box whenever it holds any:
   * the first chip, or as a full row the one directly on the box.
   */
  | "messageQueue"
  | DockRegionId
  | ToolbarRegionId
  | RailRegionId;
