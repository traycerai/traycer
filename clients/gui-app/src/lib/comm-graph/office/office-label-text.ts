/**
 * Floor desk plates and agent tags share this initial cap and the same
 * baseline offset (OFFICE_LABEL_GAP) so a name starts in the same place
 * when its owner leaves. The canvas can shorten or hide a seated tag to
 * fit the seat at the current zoom. Room signs use separate tile limits.
 */
export const OFFICE_MAX_LABEL_CHARS = 14;

/** Count the ellipsis toward the limit to avoid overflowing the tag. */
export function officeTruncateLabel(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1)}…`;
}
