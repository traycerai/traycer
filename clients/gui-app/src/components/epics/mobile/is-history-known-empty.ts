import type { MobileHistoryListProps } from "@/components/epics/mobile/mobile-history-list";
import { historyCoverageIsReduced } from "@/lib/history-composition/compose-history-page";

/**
 * Whether History was read to its end and holds nothing. Rows that are still
 * loading, were withheld or could not all be read are not known to be absent.
 */
export function isHistoryKnownEmpty(
  list: Pick<
    MobileHistoryListProps,
    | "items"
    | "error"
    | "hostRequiresCloudToList"
    | "isPending"
    | "isFetching"
    | "cloudPagePending"
    | "chatHostFilterUnsupported"
    | "filterUnsupported"
    | "completeness"
    | "hasNextPage"
  >,
): boolean {
  const isReading = list.isPending || list.isFetching || list.cloudPagePending;
  const isWithheld =
    list.error !== null ||
    list.hostRequiresCloudToList ||
    list.chatHostFilterUnsupported ||
    list.filterUnsupported !== null;
  return (
    list.items.length === 0 &&
    !isReading &&
    !isWithheld &&
    !list.hasNextPage &&
    !historyCoverageIsReduced(list.completeness)
  );
}
