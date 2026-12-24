import {
  formatRelativeTimestamp,
  useSampledNowForDisplay,
} from "@/lib/relative-time";

/** When something happened, worded for the middle of a sentence. */
export function useSetupTime(at: string | undefined): string | null {
  const now = useSampledNowForDisplay(at !== undefined);
  if (at === undefined) return null;
  const said = formatRelativeTimestamp(Date.parse(at), now);
  // A date keeps its capital.
  return said === "Just now" || said === "Yesterday"
    ? said.toLowerCase()
    : said;
}
