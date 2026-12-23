/**
 * Mode line under a pending question with listed options. Cardinality lives
 * on the radio/checkbox glyph; this string names what a click does: a single
 * pick sends or moves on at once, a multi pick waits for the footer button.
 */
export function interviewChoiceModeHint(
  multiSelect: boolean,
  isLastQuestion: boolean,
): string {
  if (multiSelect) {
    return "Pick any";
  }
  return isLastQuestion ? "Pick one to send" : "Pick one to continue";
}
