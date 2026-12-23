/** The vocabulary the reparent rules and the drag-and-drop surfaces share. */
export type NodeFamily = "artifact" | "agent";
export type ReparentRejectionReason =
  | "missing-node"
  | "cross-panel"
  | "cycle"
  | "same-parent";
