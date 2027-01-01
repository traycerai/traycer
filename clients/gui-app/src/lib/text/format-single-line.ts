/**
 * Single-line text formatting, kept free of any rendering dependency.
 *
 * Chat search imports this module directly to avoid pulling in the class
 * merger and its compiled tables through the re-export in lib/utils.ts.
 */

export interface FormatSingleLineOptions {
  maxLength: number;
  ellipsis: string;
}

/**
 * Trim and collapse whitespace onto one line, WITHOUT a length cap. Returns the
 * empty string when the input has no non-whitespace characters.
 *
 * For text rendered into an element that already cuts itself to the width it
 * is given (`truncate`, `line-clamp-*`): that cut follows the reading width, so
 * a character cap in front of it could only end the text early on a wide
 * column. Use {@link formatSingleLine} where no layout does the cutting (an
 * accessible name, a search preview, a persisted log line).
 */
export function collapseToSingleLine(input: string): string {
  return input.trim().replace(/\s+/g, " ");
}

/**
 * Trim, collapse whitespace, and truncate with an ellipsis. Returns the
 * empty string when the input has no non-whitespace characters.
 */
export function formatSingleLine(
  input: string,
  options: FormatSingleLineOptions,
): string {
  const singleLine = collapseToSingleLine(input);
  if (singleLine.length === 0) return "";
  const { maxLength, ellipsis } = options;
  if (singleLine.length <= maxLength) return singleLine;
  const cutoff = Math.max(0, maxLength - ellipsis.length);
  return `${singleLine.slice(0, cutoff)}${ellipsis}`;
}
