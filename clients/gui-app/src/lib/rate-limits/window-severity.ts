import type { LiveProviderRateLimitSeverity } from "@traycer/protocol/host/rate-limit";

export type RateLimitWindowSeverity = LiveProviderRateLimitSeverity;

/** Binary severity for credit/balance meters that have no reset window. */
export function creditUsageSeverity(
  usedPercent: number,
): RateLimitWindowSeverity {
  return usedPercent > 85 ? "limited" : "healthy";
}

/** Tailwind fill color for a severity tier's bar. */
export function rateLimitWindowSeverityBarClassName(
  severity: RateLimitWindowSeverity,
): string {
  switch (severity) {
    case "limited":
      return "bg-destructive";
    case "running_low":
      return "bg-warning";
    case "healthy":
      return "bg-info";
  }
}

/**
 * Tailwind text color for a severity tier, for the surfaces that print the
 * percentage without room for a bar beside it.
 *
 * The same thresholds as the bar, deliberately: the status bar's collapse
 * ladder drops the mini bar long before it drops the number, and a percentage
 * that changed color only while a bar happened to be drawn would make severity
 * a property of how wide the window is.
 *
 * Bars use base fills, judged by area. Warning and info text use foreground
 * tokens for at least 3:1 contrast against preset surfaces. The limited
 * tier uses the destructive token for both text and fill.
 */
export function rateLimitWindowSeverityTextClassName(
  severity: RateLimitWindowSeverity,
): string {
  switch (severity) {
    case "limited":
      return "text-destructive";
    case "running_low":
      return RUNNING_LOW_TEXT_CLASS_NAME;
    case "healthy":
      return "text-info-foreground";
  }
}

/**
 * Shared with the status bar's degraded glyph, which sits inches from a
 * running_low percentage. Use the same token to avoid mismatched ambers.
 */
export const RUNNING_LOW_TEXT_CLASS_NAME = "text-warning-foreground";

/**
 * The width (0-100) a severity-colored window bar should fill. This tracks the
 * real used percentage, clamped to [0, 100].
 */
export function rateLimitWindowFillPercent(usedPercent: number): number {
  return Math.min(100, Math.max(0, usedPercent));
}
