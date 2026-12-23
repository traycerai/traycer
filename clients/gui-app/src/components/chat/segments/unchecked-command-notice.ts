/** What the host's warning that a command ran unchecked starts its block id with. */
const UNCHECKED_NOTICE_PREFIX = "shell-gate-unchecked:";

/** Whether a notice is the host's warning that a command ran unchecked. */
export function isUncheckedCommandNotice(segmentId: string): boolean {
  return segmentId.startsWith(UNCHECKED_NOTICE_PREFIX);
}
