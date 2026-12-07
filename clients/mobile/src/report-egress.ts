/**
 * The phone's one way out to Sentry. Every envelope the SDK hands its
 * transport is rebuilt here from a closed set of fields before anything is
 * sent, so what leaves the phone is what this file names, never what the SDK,
 * an integration, an event processor or gui-app happened to put on it. The
 * hooks in `sentry.ts` run the same projections early; this is the guarantee,
 * and the only place that also sees what `beforeSend` never does: the SDK's
 * report of its own processing failures, sessions and client reports.
 *
 * Nothing is copied from a report when a trusted source exists: the release
 * and environment come from the shell's config, the SDK's name and version
 * from the SDK itself, tags and contexts from what the shell approved. Every
 * other name - push registration's failure classification, a breadcrumb's
 * category and type, an exception's mechanism, a dropped item's reason - is
 * kept only if it is one of the fixed values the
 * SDK and this app emit. Free text goes through `maskReportText`.
 *
 * Per envelope item: an `event` and a `session` are rebuilt, a
 * `client_report` is rebuilt from its counts, and every other item type -
 * attachments, transactions, feedback, replays, logs, and the `sessions`
 * aggregates a browser never sends - is dropped.
 *
 * Phone only: the desktop keeps its own configuration.
 */
import {
  SDK_VERSION,
  defaultStackParser,
  type Breadcrumb,
  type BrowserOptions,
  type ErrorEvent,
  type Exception,
  type SeverityLevel,
  type StackFrame,
} from "@sentry/browser";
import {
  getFilenameToDebugIdMap,
  type ClientReport,
  type ClientReportEnvelope,
  type ClientReportItem,
  type DataCategory,
  type DebugImage,
  type Envelope,
  type EnvelopeItem,
  type EventDropReason,
  type EventEnvelope,
  type EventItem,
  type SdkInfo,
  type SerializedSession,
  type SessionEnvelope,
  type SessionItem,
  type SessionStatus,
} from "@sentry/core";
import type { PushRegistrationFailure } from "./push-registration";
import { REDACTED, maskReportText, originOf } from "./report-text-mask";

/** The tags and contexts the shell itself approved (`sentry.ts`). */
export interface ApprovedReportDetails {
  readonly tags: Record<string, string>;
  readonly contexts: Record<string, Record<string, string | boolean>>;
}

/** Where the fields a report must not supply for itself come from. */
export interface TrustedReportSource {
  /** The build's release name, or `undefined` for a build that names none. */
  readonly release: string | undefined;
  readonly environment: string;
  readonly approvedDetails: () => ApprovedReportDetails;
}

export type TransportFactory = NonNullable<BrowserOptions["transport"]>;

/** The name `@sentry/browser` reports itself by. */
const SDK_NAME = "sentry.javascript.browser";

/**
 * The path of a file the build emits, workers' included: one segment under
 * `/assets/`, a chunk name of letters, digits, `_` and `-` (module names such
 * as `mermaid.core` keep their dots), and Vite's eight-character hash.
 */
const BUNDLE_FILE_PATH =
  /^\/assets\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*-[A-Za-z0-9_-]{8}\.m?js$/u;

/** `network`, with every envelope projected before it is handed over. */
export function closedReportTransport(
  network: TransportFactory,
  source: TrustedReportSource,
): TransportFactory {
  return (options) => {
    const transport = network(options);
    return {
      send: (envelope) => transport.send(projectEnvelope(envelope, source)),
      flush: (timeout) => transport.flush(timeout),
    };
  };
}

/**
 * The SDK never mixes item families in one envelope, so the projection keeps
 * the first family it finds - events, then sessions, then client reports -
 * and nothing else. Envelope headers carry the event id, the send time and
 * the SDK: no DSN, no trace context.
 */
function projectEnvelope(
  envelope: Envelope,
  source: TrustedReportSource,
): Envelope {
  const headers = envelope[0];
  const items: readonly EnvelopeItem[] = envelope[1];
  const sentAt = new Date().toISOString();

  const events = items.flatMap((item): EventItem[] =>
    item[0].type === "event"
      ? [[{ type: "event" }, projectEvent(item[1], source)]]
      : [],
  );
  if (events.length > 0) {
    const eventEnvelope: EventEnvelope = [
      {
        event_id: eventIdOf(headers["event_id"]) ?? "",
        sent_at: sentAt,
        sdk: envelopeSdk(),
      },
      events,
    ];
    return eventEnvelope;
  }

  const sessions = items.flatMap((item): SessionItem[] => {
    if (item[0].type !== "session") return [];
    const session = projectSession(item[1], source);
    return session === undefined ? [] : [[{ type: "session" }, session]];
  });
  if (sessions.length > 0) {
    const sessionEnvelope: SessionEnvelope = [
      { sent_at: sentAt, sdk: envelopeSdk() },
      sessions,
    ];
    return sessionEnvelope;
  }

  const reports = items.flatMap((item): ClientReportItem[] =>
    item[0].type === "client_report"
      ? [[{ type: "client_report" }, projectClientReport(item[1])]]
      : [],
  );
  const reportEnvelope: ClientReportEnvelope = [
    { sdk: envelopeSdk() },
    reports,
  ];
  return reportEnvelope;
}

/**
 * An error event rebuilt from these fields alone: masked text; exceptions
 * whose frames have the shape of the build's own files (`bundleFileOf`);
 * debug images rebuilt from those files; breadcrumbs projected; and the trusted fields above. No user,
 * extra, request, fingerprint, dist, mechanism data or function names - the
 * uploaded sourcemaps restore a frame's function from its line and column.
 * `beforeSend` runs it too, so the shared hooks only ever scan its output.
 */
export function projectEvent(
  raw: unknown,
  source: TrustedReportSource,
): ErrorEvent {
  const bundleFiles = bundleFilesWithDebugIds();
  const exceptions = (
    arrayOf(fieldOf(fieldOf(raw, "exception"), "values")) ?? []
  ).map(projectException);
  const images = debugImagesFor(exceptions, bundleFiles);
  const details = source.approvedDetails();
  const logMessage = maskedTextOf(fieldOf(fieldOf(raw, "logentry"), "message"));
  return {
    type: undefined,
    event_id: eventIdOf(fieldOf(raw, "event_id")),
    timestamp: numberOf(fieldOf(raw, "timestamp")),
    platform: "javascript",
    level: oneOf(SEVERITY_LEVELS, fieldOf(raw, "level")),
    release: source.release,
    environment: source.environment,
    sdk: eventSdk(),
    message: maskedTextOf(fieldOf(raw, "message")),
    logentry: logMessage === undefined ? undefined : { message: logMessage },
    exception: exceptions.length === 0 ? undefined : { values: exceptions },
    breadcrumbs: arrayOf(fieldOf(raw, "breadcrumbs"))?.map(projectBreadcrumb),
    tags: { ...details.tags, ...pushFailureTagOf(fieldOf(raw, "tags")) },
    contexts: details.contexts,
    debug_meta: images.length === 0 ? undefined : { images },
  };
}

function projectException(raw: unknown): Exception {
  const frames = (
    arrayOf(fieldOf(fieldOf(raw, "stacktrace"), "frames")) ?? []
  ).flatMap(projectFrame);
  const mechanism = fieldOf(raw, "mechanism");
  const mechanismType = oneOf(MECHANISM_TYPES, fieldOf(mechanism, "type"));
  return {
    type: maskedTextOf(fieldOf(raw, "type")),
    value: maskedTextOf(fieldOf(raw, "value")),
    mechanism:
      mechanismType === undefined
        ? undefined
        : {
            type: mechanismType,
            handled: booleanOf(fieldOf(mechanism, "handled")),
          },
    stacktrace: frames.length === 0 ? undefined : { frames },
  };
}

/** A frame from a file of the build's shape (`bundleFileOf`), or no frame. */
function projectFrame(raw: unknown): StackFrame[] {
  const file = bundleFileOf(textOf(fieldOf(raw, "filename")));
  return file === undefined
    ? []
    : [
        {
          filename: file,
          lineno: numberOf(fieldOf(raw, "lineno")),
          colno: numberOf(fieldOf(raw, "colno")),
          in_app: booleanOf(fieldOf(raw, "in_app")),
        },
      ];
}

/**
 * `url` without its query or fragment when it has the page's own origin and
 * exactly the path shape the build emits. It checks the shape, not that the
 * build wrote the file: a made-up name of the same shape passes. No other
 * evidence counts, the SDK's debug-id registry included.
 */
function bundleFileOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const origin = originOf(parsed.href);
  return origin !== REDACTED &&
    origin === originOf(globalThis.location.href) &&
    BUNDLE_FILE_PATH.test(parsed.pathname)
    ? `${origin}${parsed.pathname}`
    : undefined;
}

/**
 * The debug id of each bundle file that registered one (`_sentryDebugIds`,
 * the page's chunks and through `webWorkerIntegration` its workers'), keyed
 * the same way frames are, so a registry entry of any other shape is never
 * matched.
 */
function bundleFilesWithDebugIds(): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  for (const [registered, registeredId] of Object.entries(
    getFilenameToDebugIdMap(defaultStackParser),
  )) {
    // The registry is whatever the page's globals hold, so its values are
    // checked as text before their shape: a one-element array would pass a
    // pattern test by coercion.
    const debugId: unknown = registeredId;
    const file = bundleFileOf(registered);
    if (
      file !== undefined &&
      typeof debugId === "string" &&
      DEBUG_ID.test(debugId)
    ) {
      files.set(file, debugId);
    }
  }
  return files;
}

function debugImagesFor(
  exceptions: readonly Exception[],
  bundleFiles: ReadonlyMap<string, string>,
): DebugImage[] {
  const files = new Set(
    exceptions.flatMap((exception) =>
      (exception.stacktrace?.frames ?? []).flatMap((frame) =>
        frame.filename === undefined ? [] : [frame.filename],
      ),
    ),
  );
  return [...files].flatMap((file): DebugImage[] => {
    const debugId = bundleFiles.get(file);
    return debugId === undefined
      ? []
      : [{ type: "sourcemap", code_file: file, debug_id: debugId }];
  });
}

/**
 * A trail entry cut to its time, kind, level and masked message, with `data`
 * only under the keys its category names: a request's origin, method and
 * status code; a navigation's origins; a console line's arguments, masked.
 * `beforeBreadcrumb` runs it at record time too, since the scope outlives an
 * event.
 */
export function projectBreadcrumb(raw: unknown): Breadcrumb {
  const category = oneOf(BREADCRUMB_CATEGORIES, fieldOf(raw, "category"));
  return {
    timestamp: numberOf(fieldOf(raw, "timestamp")),
    category,
    type: oneOf(BREADCRUMB_TYPES, fieldOf(raw, "type")),
    level: oneOf(SEVERITY_LEVELS, fieldOf(raw, "level")),
    message: maskedTextOf(fieldOf(raw, "message")),
    data: projectBreadcrumbData(category, fieldOf(raw, "data")),
  };
}

function projectBreadcrumbData(
  category: string | undefined,
  data: unknown,
): Breadcrumb["data"] {
  switch (category) {
    case "fetch":
    case "xhr":
      return withoutUndefined({
        url: trailUrlOf(fieldOf(data, "url")),
        method: oneOf(HTTP_METHODS, upperCaseOf(fieldOf(data, "method"))),
        status_code: statusCodeOf(fieldOf(data, "status_code")),
      });
    case "navigation":
      return withoutUndefined({
        from: trailUrlOf(fieldOf(data, "from")),
        to: trailUrlOf(fieldOf(data, "to")),
      });
    case "console": {
      const args = arrayOf(fieldOf(data, "arguments"));
      return args === undefined
        ? undefined
        : { arguments: args.map(maskedArgumentOf) };
    }
    default:
      return undefined;
  }
}

/** The trail's URL fields keep their origin, as approved for the trail. */
function trailUrlOf(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" ? originOf(value) : REDACTED;
}

function statusCodeOf(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 999
    ? value
    : undefined;
}

function maskedArgumentOf(argument: unknown): string {
  return typeof argument === "string" ||
    typeof argument === "number" ||
    typeof argument === "boolean"
    ? maskReportText(String(argument))
    : REDACTED;
}

/**
 * A session's counts, status and timestamps, with the release and environment
 * from the shell. `sid` is the one protocol field kept beyond those: the SDK's
 * random id for this one session, which Sentry needs to join its updates - a
 * session without it is rejected. No device id, User-Agent or address.
 */
function projectSession(
  raw: unknown,
  source: TrustedReportSource,
): SerializedSession | undefined {
  const sid = textOf(fieldOf(raw, "sid"));
  const init = booleanOf(fieldOf(raw, "init"));
  const started = isoTimeOf(fieldOf(raw, "started"));
  const timestamp = isoTimeOf(fieldOf(raw, "timestamp"));
  const status = oneOf(SESSION_STATUSES, fieldOf(raw, "status"));
  const errors = countOf(fieldOf(raw, "errors"));
  if (
    sid === undefined ||
    !/^[0-9a-f]{32}$/u.test(sid) ||
    init === undefined ||
    started === undefined ||
    timestamp === undefined ||
    status === undefined ||
    errors === undefined
  ) {
    return undefined;
  }
  return {
    sid,
    init,
    started,
    timestamp,
    status,
    errors,
    duration: numberOf(fieldOf(raw, "duration")),
    attrs: { release: source.release, environment: source.environment },
  };
}

/** Counts of dropped items, each by one of the SDK's reasons and categories. */
function projectClientReport(raw: unknown): ClientReport {
  return {
    timestamp: numberOf(fieldOf(raw, "timestamp")) ?? Date.now() / 1000,
    discarded_events: (arrayOf(fieldOf(raw, "discarded_events")) ?? []).flatMap(
      (outcome) => {
        const reason = oneOf(DROP_REASONS, fieldOf(outcome, "reason"));
        const category = oneOf(DATA_CATEGORIES, fieldOf(outcome, "category"));
        const quantity = countOf(fieldOf(outcome, "quantity"));
        return reason === undefined ||
          category === undefined ||
          quantity === undefined
          ? []
          : [{ reason, category, quantity }];
      },
    ),
  };
}

// The fixed values the SDK (10.70, with its default browser integrations)
// and this app emit. A value outside them is dropped, never passed on.

const BREADCRUMB_CATEGORIES = [
  "console",
  "fetch",
  "xhr",
  "navigation",
  "ui.click",
  "ui.input",
  "sentry.event",
] as const;

const BREADCRUMB_TYPES = ["http"] as const;

const MECHANISM_TYPES = [
  "generic",
  "internal",
  "chained",
  "auto.browser.global_handlers.onerror",
  "auto.browser.global_handlers.onunhandledrejection",
  "auto.browser.browserapierrors.setTimeout",
  "auto.browser.browserapierrors.setInterval",
  "auto.browser.browserapierrors.requestAnimationFrame",
  "auto.browser.browserapierrors.xhr.onload",
  "auto.browser.browserapierrors.xhr.onerror",
  "auto.browser.browserapierrors.xhr.onprogress",
  "auto.browser.browserapierrors.xhr.onreadystatechange",
  "auto.browser.browserapierrors.addEventListener",
  "auto.browser.browserapierrors.handleEvent",
  // gui-app's epic runtime worker reports (`worker-error-reports.ts`).
  "epic_runtime_worker.fatal",
  "epic_runtime_worker.rejection",
] as const;

const HTTP_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;

const SEVERITY_LEVELS: readonly SeverityLevel[] = [
  "fatal",
  "error",
  "warning",
  "log",
  "info",
  "debug",
];

const SESSION_STATUSES: readonly SessionStatus[] = [
  "ok",
  "exited",
  "crashed",
  "abnormal",
];

const DROP_REASONS: readonly EventDropReason[] = [
  "before_send",
  "event_processor",
  "network_error",
  "queue_overflow",
  "ratelimit_backoff",
  "sample_rate",
  "send_error",
  "internal_sdk_error",
  "buffer_overflow",
  "ignored",
  "invalid",
  "no_parent_span",
];

const DATA_CATEGORIES: readonly DataCategory[] = [
  "default",
  "error",
  "transaction",
  "replay",
  "security",
  "attachment",
  "session",
  "internal",
  "profile",
  "monitor",
  "feedback",
  "span",
  "log_item",
  "log_byte",
  "metric",
  "unknown",
];

const DEBUG_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Built fresh for every header and every event: a later hook that edits an
 * event's metadata must not reach another event or envelope through a shared
 * object.
 */
function envelopeSdk(): SdkInfo {
  return { name: SDK_NAME, version: SDK_VERSION };
}

/**
 * An event's metadata, with `infer_ip: "never"`: without it Sentry infers the
 * sender's IP address for a JavaScript event, and `sendDefaultPii: false` sets
 * it on the SDK's own events for that reason.
 */
function eventSdk(): SdkInfo {
  return {
    name: SDK_NAME,
    version: SDK_VERSION,
    settings: { infer_ip: "never" },
  };
}

/**
 * Push registration's failure classification (`push-registration.ts`), the
 * one tag a report supplies for itself: kept only as one of its fixed values.
 * Listed as a record so the type holds this list to the classification both
 * ways - a value added there fails to compile here until it is added.
 */
const PUSH_REGISTRATION_FAILURES: Readonly<
  Record<PushRegistrationFailure, true>
> = {
  "provider-error": true,
  "provider-timeout": true,
  "listener-error": true,
  "registration-error": true,
  "upload-error": true,
  unauthorized: true,
  rejected: true,
  "network-error": true,
};

function pushFailureTagOf(tags: unknown): Record<string, string> {
  const failure = fieldOf(tags, "push.failure");
  return typeof failure === "string" &&
    Object.hasOwn(PUSH_REGISTRATION_FAILURES, failure)
    ? { "push.failure": failure }
    : {};
}

/** `value` when it is one of `allowed`, typed as that value. */
function oneOf<T extends string>(
  allowed: readonly T[],
  value: unknown,
): T | undefined {
  return allowed.find((candidate) => candidate === value);
}

function upperCaseOf(value: unknown): string | undefined {
  return typeof value === "string" ? value.toUpperCase() : undefined;
}

function eventIdOf(value: unknown): string | undefined {
  return typeof value === "string" && /^[0-9a-f]{32}$/u.test(value)
    ? value
    : undefined;
}

function isoTimeOf(value: unknown): string | undefined {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u.test(value)
    ? value
    : undefined;
}

function maskedTextOf(value: unknown): string | undefined {
  return typeof value === "string" ? maskReportText(value) : undefined;
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

function booleanOf(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function arrayOf(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function withoutUndefined(
  record: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const entries = Object.entries(record).filter(
    ([, value]) => value !== undefined,
  );
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}
