/**
 * The phone's one way out to Sentry. Every envelope the SDK hands its
 * transport is rebuilt here from a closed set of fields before anything is
 * sent, so what leaves the phone is what this file names, never what the SDK,
 * an integration, an event processor or gui-app happened to put on it. The
 * hooks in `sentry.ts` clean early; this is the guarantee, and the only place
 * that also sees what `beforeSend` never does: the SDK's report of its own
 * processing failures, sessions and attachments.
 *
 * Per envelope item:
 * - `event`: rebuilt from scratch (`projectEvent`).
 * - `session`: counts, status, timestamps, release and environment, and the
 *   session's own random id, without which Sentry cannot join a session's
 *   updates. No device id, User-Agent or address.
 * - `client_report`: passes; it is counts of dropped items by reason.
 * - Anything else - attachments, transactions, feedback, replays, logs, and
 *   the `sessions` aggregates a browser never sends - is dropped.
 *
 * Phone only: the desktop keeps its own configuration.
 */
import {
  defaultStackParser,
  type Breadcrumb,
  type BrowserOptions,
  type Event,
  type Exception,
  type SeverityLevel,
  type StackFrame,
} from "@sentry/browser";
import {
  getFilenameToDebugIdMap,
  type ClientReportEnvelope,
  type ClientReportItem,
  type DebugImage,
  type Envelope,
  type EnvelopeItem,
  type EventEnvelope,
  type EventItem,
  type SdkInfo,
  type SerializedSession,
  type SessionEnvelope,
  type SessionItem,
  type SessionStatus,
} from "@sentry/core";
import { REDACTED, maskIdentifyingText, originOf } from "./report-text-mask";

/** The tags and contexts the shell itself approved (`sentry.ts`). */
export interface ApprovedReportDetails {
  readonly tags: Record<string, string>;
  readonly contexts: Record<string, Record<string, string | boolean>>;
}

export type TransportFactory = NonNullable<BrowserOptions["transport"]>;

/** `network`, with every envelope projected before it is handed over. */
export function closedReportTransport(
  network: TransportFactory,
  approvedDetails: () => ApprovedReportDetails,
): TransportFactory {
  return (options) => {
    const transport = network(options);
    return {
      send: (envelope) =>
        transport.send(projectEnvelope(envelope, approvedDetails())),
      flush: (timeout) => transport.flush(timeout),
    };
  };
}

/**
 * The SDK never mixes item families in one envelope, so the projection keeps
 * the first family it finds - events, then sessions, then client reports -
 * and nothing else. Envelope headers keep the event id, the send time and the
 * SDK's name and version: no DSN, no trace context.
 */
function projectEnvelope(
  envelope: Envelope,
  details: ApprovedReportDetails,
): Envelope {
  const headers = envelope[0];
  const items: readonly EnvelopeItem[] = envelope[1];
  const sentAt = textOf(headers["sent_at"]) ?? new Date().toISOString();
  const sdk = sdkOf(headers.sdk);

  const events = items.flatMap((item): EventItem[] =>
    item[0].type === "event"
      ? [[{ type: "event" }, projectEvent(item[1], details)]]
      : [],
  );
  if (events.length > 0) {
    const eventEnvelope: EventEnvelope = [
      { event_id: eventIdOf(headers["event_id"]) ?? "", sent_at: sentAt, sdk },
      events,
    ];
    return eventEnvelope;
  }

  const sessions = items.flatMap((item): SessionItem[] => {
    if (item[0].type !== "session") return [];
    const session = projectSession(item[1]);
    return session === undefined ? [] : [[{ type: "session" }, session]];
  });
  if (sessions.length > 0) {
    const sessionEnvelope: SessionEnvelope = [
      { sent_at: sentAt, sdk },
      sessions,
    ];
    return sessionEnvelope;
  }

  const reportEnvelope: ClientReportEnvelope = [
    { sdk },
    items.filter(isClientReportItem),
  ];
  return reportEnvelope;
}

function isClientReportItem(item: EnvelopeItem): item is ClientReportItem {
  return item[0].type === "client_report";
}

/**
 * An event rebuilt from these fields alone. Free text is masked
 * (`report-text-mask.ts`); tags and contexts are the shell's approved copies,
 * never the event's; a stack frame keeps its position and, only when the app
 * serves it, its file; debug images are rebuilt from those files. No user,
 * extra, request, fingerprint, mechanism data or function names: the uploaded
 * sourcemaps restore a frame's function from its line and column.
 */
function projectEvent(raw: unknown, details: ApprovedReportDetails): Event {
  const bundleFiles = bundleFilesWithDebugIds();
  const exceptions = (
    arrayOf(fieldOf(fieldOf(raw, "exception"), "values")) ?? []
  ).map((exception) => projectException(exception, bundleFiles));
  const images = debugImagesFor(exceptions, bundleFiles);
  const logMessage = maskedTextOf(fieldOf(fieldOf(raw, "logentry"), "message"));
  return {
    event_id: eventIdOf(fieldOf(raw, "event_id")),
    timestamp: numberOf(fieldOf(raw, "timestamp")),
    platform: sdkNameOf(fieldOf(raw, "platform")),
    level: severityOf(fieldOf(raw, "level")),
    release: textOf(fieldOf(raw, "release")),
    environment: textOf(fieldOf(raw, "environment")),
    dist: textOf(fieldOf(raw, "dist")),
    sdk: sdkOf(fieldOf(raw, "sdk")),
    message: maskedTextOf(fieldOf(raw, "message")),
    logentry: logMessage === undefined ? undefined : { message: logMessage },
    exception: exceptions.length === 0 ? undefined : { values: exceptions },
    breadcrumbs: arrayOf(fieldOf(raw, "breadcrumbs"))?.map(projectBreadcrumb),
    tags: details.tags,
    contexts: details.contexts,
    debug_meta: images.length === 0 ? undefined : { images },
  };
}

/**
 * The files the app serves, each with its debug id: every bundle file the
 * build stamped reports itself (`_sentryDebugIds`) - the page's chunks, and
 * through `webWorkerIntegration` its workers'. A build that uploads no
 * sourcemaps stamps none, and its frames keep no file.
 */
function bundleFilesWithDebugIds(): ReadonlyMap<string, string> {
  return new Map(Object.entries(getFilenameToDebugIdMap(defaultStackParser)));
}

function projectException(
  raw: unknown,
  bundleFiles: ReadonlyMap<string, string>,
): Exception {
  const frames = (
    arrayOf(fieldOf(fieldOf(raw, "stacktrace"), "frames")) ?? []
  ).map((frame) => projectFrame(frame, bundleFiles));
  const mechanism = fieldOf(raw, "mechanism");
  const mechanismType = sdkNameOf(fieldOf(mechanism, "type"));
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

/**
 * A frame's file is compared as its full path with any query or fragment cut,
 * so `bundle.js?account=…` keeps nothing of the query and a file the app does
 * not serve keeps nothing at all.
 */
function projectFrame(
  raw: unknown,
  bundleFiles: ReadonlyMap<string, string>,
): StackFrame {
  const filename = textOf(fieldOf(raw, "filename"));
  const file = filename?.split(/[?#]/u, 1)[0];
  return {
    filename: file !== undefined && bundleFiles.has(file) ? file : REDACTED,
    lineno: numberOf(fieldOf(raw, "lineno")),
    colno: numberOf(fieldOf(raw, "colno")),
    in_app: booleanOf(fieldOf(raw, "in_app")),
  };
}

function debugImagesFor(
  exceptions: readonly Exception[],
  bundleFiles: ReadonlyMap<string, string>,
): DebugImage[] {
  const files = new Set(
    exceptions.flatMap((exception) =>
      (exception.stacktrace?.frames ?? []).map((frame) => frame.filename),
    ),
  );
  return [...files].flatMap((file): DebugImage[] => {
    const debugId = file === undefined ? undefined : bundleFiles.get(file);
    return file === undefined || debugId === undefined
      ? []
      : [{ type: "sourcemap", code_file: file, debug_id: debugId }];
  });
}

/**
 * A trail entry cut to its time, kind, level and masked message, with `data`
 * only under the keys its category names: a request's origin, method and
 * status code; a navigation's origins; a console line's arguments, masked.
 * Run at record time too (`sentry.ts`), since the scope outlives an event.
 */
export function projectBreadcrumb(raw: unknown): Breadcrumb {
  const category = sdkNameOf(fieldOf(raw, "category"));
  return {
    timestamp: numberOf(fieldOf(raw, "timestamp")),
    category,
    type: sdkNameOf(fieldOf(raw, "type")),
    level: severityOf(fieldOf(raw, "level")),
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
        method: httpMethodOf(fieldOf(data, "method")),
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

function httpMethodOf(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z]{1,10}$/u.test(value)
    ? value.toUpperCase()
    : undefined;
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
    ? maskIdentifyingText(String(argument))
    : REDACTED;
}

const SESSION_STATUSES: readonly SessionStatus[] = [
  "ok",
  "exited",
  "crashed",
  "abnormal",
];

function projectSession(raw: unknown): SerializedSession | undefined {
  const sid = textOf(fieldOf(raw, "sid"));
  const init = booleanOf(fieldOf(raw, "init"));
  const started = isoTimeOf(fieldOf(raw, "started"));
  const timestamp = isoTimeOf(fieldOf(raw, "timestamp"));
  const status = SESSION_STATUSES.find(
    (candidate) => candidate === fieldOf(raw, "status"),
  );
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
  const attrs = fieldOf(raw, "attrs");
  return {
    sid,
    init,
    started,
    timestamp,
    status,
    errors,
    duration: numberOf(fieldOf(raw, "duration")),
    attrs: {
      release: textOf(fieldOf(attrs, "release")),
      environment: textOf(fieldOf(attrs, "environment")),
    },
  };
}

const SEVERITY_LEVELS: readonly SeverityLevel[] = [
  "fatal",
  "error",
  "warning",
  "log",
  "info",
  "debug",
];

function severityOf(value: unknown): SeverityLevel | undefined {
  return SEVERITY_LEVELS.find((level) => level === value);
}

/** A name the SDK uses for a kind of thing: `ui.click`, `onunhandledrejection`. */
function sdkNameOf(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z][a-z_.-]{0,63}$/u.test(value)
    ? value
    : undefined;
}

function sdkOf(value: unknown): SdkInfo | undefined {
  const name = textOf(fieldOf(value, "name"));
  const version = textOf(fieldOf(value, "version"));
  return name === undefined || version === undefined
    ? undefined
    : { name, version };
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
  return typeof value === "string" ? maskIdentifyingText(value) : undefined;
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
