const UNCHECKED_NOTICE_PREFIX = "shell-gate-unchecked:";

export function isUncheckedCommandNotice(segmentId: string): boolean {
  return segmentId.startsWith(UNCHECKED_NOTICE_PREFIX);
}
