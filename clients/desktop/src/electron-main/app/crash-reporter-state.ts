export interface SentryMessageContext {
  readonly level: "info" | "warning";
  readonly tags: Record<string, string>;
}

export type SentryMessageCapture = (
  message: string,
  context: SentryMessageContext,
) => void;

let capture: SentryMessageCapture | null = null;

export function isSentryEnabled(): boolean {
  return capture !== null;
}

export function markSentryEnabled(captureMessage: SentryMessageCapture): void {
  capture = captureMessage;
}

/**
 * Report without importing the Sentry SDK, which only loads inside Electron.
 * Does nothing while Sentry is off.
 */
export function captureSentryMessage(
  message: string,
  context: SentryMessageContext,
): void {
  capture?.(message, context);
}
