/**
 * An error a host answered a request with, as a crash report may carry it.
 *
 * Its message is the host's own words, from another computer, and can hold
 * anything. The person and the log on this computer get it whole. A report
 * leaves by itself, so it carries the code, the method, the request id and
 * the length of the text instead.
 */

import type { ClientSentryEvent } from "./sentry-scrub";

export interface HostErrorLabels {
  readonly code: string;
  readonly method: string;
  readonly requestId: string;
}

/**
 * The labels of an error a host answered a request with (`HostRpcError`), or
 * of its log record, and `null` for any other. Read from the fields, so that
 * the logger and the report filters need no part of the RPC framework.
 */
export function hostErrorLabels(error: unknown): HostErrorLabels | null {
  if (typeof error !== "object" || error === null) return null;
  try {
    if (!("code" in error && "method" in error && "requestId" in error)) {
      return null;
    }
    const { code, method, requestId } = error;
    return typeof code === "string" &&
      typeof method === "string" &&
      typeof requestId === "string"
      ? { code, method, requestId }
      : null;
  } catch {
    // Any console argument is asked, and reading one may throw.
    return null;
  }
}

/** What stands for a host error's message, or `null` for any other error. */
export function hostErrorSummary(error: Error): string | null {
  const labels = hostErrorLabels(error);
  return labels === null
    ? null
    : `code=${labels.code} method=${labels.method} requestId=${labels.requestId} ${lengthOf(error.message)}`;
}

export function lengthOf(text: string): string {
  return `<${text.length} chars>`;
}

/**
 * `beforeSend`, before the scrub: replaces the message of every host error
 * among the reported error, its causes and its grouped errors, wherever one of
 * the event's exceptions says it. An app error that quotes its cause says it
 * too. The SDK's own breadcrumb for a report is made from what is left here.
 *
 * It looks for the whole message, so no client may set the SDK's
 * `maxValueLength`: that shortens the text before this runs.
 */
export function cutHostErrorTextInPlace(
  event: ClientSentryEvent,
  originalException: unknown,
): void {
  for (const error of linkedErrorsOf(originalException)) {
    const summary = hostErrorSummary(error);
    if (summary === null || error.message === "") continue;
    for (const exception of event.exception?.values ?? []) {
      exception.value = exception.value?.replaceAll(
        error.message,
        () => summary,
      );
    }
  }
}

/** The error and all it links to, each once. */
function linkedErrorsOf(root: unknown): ReadonlySet<Error> {
  const found = new Set<Error>();
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const error = pending.pop();
    if (!(error instanceof Error) || found.has(error)) continue;
    found.add(error);
    pending.push(error.cause);
    if ("errors" in error && Array.isArray(error.errors)) {
      pending.push(...error.errors);
    }
  }
  return found;
}
