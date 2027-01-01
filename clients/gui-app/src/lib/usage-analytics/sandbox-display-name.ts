/**
 * Resolves a charged sandbox's display name: live `displayName` first, then the
 * report's `label`, else `undefined` (rendered as `"Sandbox"`).
 */
export function resolveSandboxUsageName(
  liveDisplayName: string | undefined,
  // Earlier @2 peers omit the label instead of sending null.
  reportLabel: string | null | undefined,
): string | undefined {
  if (liveDisplayName !== undefined && liveDisplayName.trim() !== "") {
    return liveDisplayName;
  }
  if (typeof reportLabel === "string" && reportLabel.trim() !== "") {
    return reportLabel;
  }
  return undefined;
}
