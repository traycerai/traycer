import type { OwnerHostBatchWriteCopy } from "@/lib/owner-host-write-error-toast";

/** Asks about one item whose title is not known. */
export const UNTITLED_DELETE_TITLE = "Delete selected item?";

/** Why an indexed Delete is off. A summary still to come needs no reason. */
export function indexedDeleteBlockedReason(
  canConfirm: boolean,
  summaryFailed: boolean,
): string | null {
  if (canConfirm) return null;
  return summaryFailed ? "Couldn't load this selection." : "";
}

/** The notice names the selected rows, including rows covered by a cascade. */
export function sidebarBulkDeleteCopy(
  targets: readonly { readonly kind: "chat" | "artifact" }[],
): OwnerHostBatchWriteCopy {
  const hasArtifacts = targets.some((target) => target.kind === "artifact");
  const hasAgents = targets.some((target) => target.kind !== "artifact");
  let noun = "agents";
  let single = "Couldn't delete agent.";
  if (hasArtifacts && hasAgents) {
    noun = "items";
    single = "Couldn't delete item.";
  } else if (hasArtifacts) {
    noun = "artifacts";
    single = "Couldn't delete artifact.";
  }
  return {
    single,
    partial: (applied, failed) =>
      `Deleted ${applied} of ${applied + failed} selected ${noun}. ${failed} couldn't be deleted.`,
    none: (attempted) =>
      `Couldn't delete any of the ${attempted} selected ${noun}.`,
    unconfirmed: (attempted) =>
      `Couldn't confirm all ${attempted} selected ${noun} were deleted. Check them and delete any that weren't.`,
  };
}
