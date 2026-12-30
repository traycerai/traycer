/**
 * Resolves a charged sandbox's display name: live `displayName` first, then the
 * report's `label`, else `undefined` (rendered as `"Sandbox"`).
 */
export function resolveSandboxUsageName(
  liveDisplayName: string | undefined,
  reportLabel: string | null,
): string | undefined {
  if (liveDisplayName !== undefined && liveDisplayName.trim() !== "") {
    return liveDisplayName;
  }
  if (reportLabel !== null && reportLabel.trim() !== "") {
    return reportLabel;
  }
  return undefined;
}
