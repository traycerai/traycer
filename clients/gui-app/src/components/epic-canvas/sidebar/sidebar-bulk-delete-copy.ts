import type { OwnerHostBatchWriteCopy } from "@/lib/owner-host-write-error-toast";

/** The notice counts the selected rows, including rows deleted with a parent. */
export const sidebarBulkDeleteCopy: OwnerHostBatchWriteCopy = {
  single: "Couldn't delete artifact.",
  partial: (applied, failed) =>
    `Deleted ${applied} of ${applied + failed} selected artifacts. ${failed} couldn't be deleted.`,
  none: (attempted) =>
    `Couldn't delete any of the ${attempted} selected artifacts.`,
  unconfirmed: (attempted) =>
    `Couldn't confirm all ${attempted} selected artifacts were deleted. Check them and delete any that weren't.`,
};
