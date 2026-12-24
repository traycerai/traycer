import type { Event, EventHint } from "@sentry/core";

/** `hint.data` of a report sent with its Diagnostics switch off. */
export const REPORT_WITHOUT_DIAGNOSTICS = "report-without-diagnostics";

/** The tags `support.ts` sets for a report whatever its switches say. */
const OWN_TAGS = ["reportId", "fingerprint", "correlationId"] as const;

/**
 * A report as its Diagnostics switch shows it when off: what the person wrote
 * and attached, and the report's own ids.
 *
 * `support.ts` withholds this app's own diagnostics. The SDK adds more to
 * every event by itself, reports included: breadcrumbs (a trail of recent app
 * and network activity), the device, OS and runtime contexts, and the release.
 * Kept by name rather than removed by name, so a field a later SDK adds stays
 * out too.
 */
export function withoutDiagnostics(event: Event, hint: EventHint): Event {
  if (hint.data !== REPORT_WITHOUT_DIAGNOSTICS) return event;
  const tags = event.tags ?? {};
  return {
    event_id: event.event_id,
    type: event.type,
    timestamp: event.timestamp,
    level: event.level,
    platform: event.platform,
    environment: event.environment,
    sdk: event.sdk,
    tags: Object.fromEntries(
      OWN_TAGS.filter((name) => name in tags).map((name) => [name, tags[name]]),
    ),
    contexts:
      event.contexts?.feedback === undefined
        ? {}
        : { feedback: event.contexts.feedback },
    // The SDK writes these into the envelope's header after this runs, with
    // the app's version among them, unless the event already has its own.
    sdkProcessingMetadata: { dynamicSamplingContext: undefined },
  };
}
