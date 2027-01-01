/**
 * The phone's and the website's one way out to Sentry. Every envelope the SDK
 * hands its transport is rebuilt here from a closed set of fields before
 * anything is sent, so what leaves is what this file names, never what the
 * SDK, an integration, an event processor or gui-app happened to put on it.
 * The hooks in `page-crash-reports.ts` run the same projections early; this is
 * the guarantee, and the only place that also sees what `beforeSend` never
 * does: the SDK's report of its own processing failures, sessions and client
 * reports.
 *
 * What the bar keeps out: an email address, a credential, a raw object dumped
 * into a report, and the path and query of a URL in the trail. What it keeps
 * in: an error's own wording as written, ids included, unless a host wrote it
 * (another computer's own words; `beforeSend` cuts it from the error a report
 * is about, and the projection from a console line), and everything else a
 * report needs to be read - the trail, the build and device it came from, the
 * tags gui-app and the shell's own code set.
 *
 * Nothing is copied from a report when a trusted source exists: the release
 * and environment come from the shell's config, the SDK's name and version
 * from the SDK itself, the build and device details from what the shell
 * approved. A name - a breadcrumb's category and type, an exception's
 * mechanism, a dropped item's reason, a shell's own tag - is kept only if it
 * is one of the fixed values the SDK and this app emit. Free text goes through `maskReportText`, and a console line
 * gui-app's logger wrote keeps only its record's labels.
 *
 * Per envelope item: an `event` and a `session` are rebuilt, a
 * `client_report` is rebuilt from its counts, and every other item type -
 * attachments, transactions, feedback, replays, logs, and the `sessions`
 * aggregates a browser never sends - is dropped.
 *
 * What differs per shell - the folder its build puts files in, and the tags
 * its own code sets - it hands over in `ShellReportRules`. Only the phone and
 * the website import this folder: the desktop has another version of the SDK
 * and its own configuration.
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
  isError,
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
import { STRUCTURED_LOG_PREFIX } from "@traycer-clients/shared/platform/console-breadcrumb";
import { hostErrorLabels } from "@traycer-clients/shared/platform/host-error-report";
import { REDACTED, maskReportText, originOf } from "./report-text-mask";

/** The tags and contexts the shell itself approved (`page-crash-reports.ts`). */
export interface ApprovedReportDetails {
  readonly tags: Record<string, string>;
  readonly contexts: Record<string, Record<string, string | number | boolean>>;
}

/** What one shell's reports may hold that another's may not. */
export interface ShellReportRules {
  /** Where the shell's build puts its files, slashes included: `/assets/`. */
  readonly bundleFolder: string;
  /** The tags the shell's own code sets on a report, each with its values. */
  readonly ownTags: Readonly<Record<string, readonly string[]>>;
}

/** Where the fields a report must not supply for itself come from. */
export interface TrustedReportSource extends ShellReportRules {
  /** The build's release name, or `undefined` for a build that names none. */
  readonly release: string | undefined;
  readonly environment: string;
  readonly approvedDetails: () => ApprovedReportDetails;
}

export type TransportFactory = NonNullable<BrowserOptions["transport"]>;

/** The name `@sentry/browser` reports itself by. */
const SDK_NAME = "sentry.javascript.browser";

/**
 * The name of a file the build emits, workers' included, directly under the
 * shell's `bundleFolder`: a chunk name of letters, digits, `_` and `-` (module
 * names such as `mermaid.core` keep their dots), and Vite's eight-character
 * hash.
 */
const BUNDLE_FILE_NAME =
  /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*-[A-Za-z0-9_-]{8}\.m?js$/u;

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
 * debug images rebuilt from those files; breadcrumbs projected; the tags its
 * own code sets (`reportTagsOf`); its trace ids; and the trusted fields
 * above. No user, extra, request, event fingerprint, dist or mechanism data.
 * `beforeSend` runs it too, so the shared hooks only ever scan its output.
 */
export function projectEvent(
  raw: unknown,
  source: TrustedReportSource,
): ErrorEvent {
  const pageOrigin = originOf(globalThis.location.href);
  const bundleFiles = bundleFilesWithDebugIds(source.bundleFolder, pageOrigin);
  const exceptions = (
    arrayOf(fieldOf(fieldOf(raw, "exception"), "values")) ?? []
  ).map((exception) =>
    projectException(exception, source.bundleFolder, pageOrigin),
  );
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
    tags: {
      ...reportTagsOf(fieldOf(raw, "tags"), source.ownTags),
      ...details.tags,
    },
    contexts: {
      ...details.contexts,
      ...traceContextOf(fieldOf(fieldOf(raw, "contexts"), "trace")),
    },
    debug_meta: images.length === 0 ? undefined : { images },
  };
}

function projectException(
  raw: unknown,
  bundleFolder: string,
  pageOrigin: string,
): Exception {
  const frames = (
    arrayOf(fieldOf(fieldOf(raw, "stacktrace"), "frames")) ?? []
  ).flatMap((frame) => projectFrame(frame, bundleFolder, pageOrigin));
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
            // How the SDK chains an error to its cause, so Sentry can show
            // them together.
            exception_id: countOf(fieldOf(mechanism, "exception_id")),
            parent_id: countOf(fieldOf(mechanism, "parent_id")),
            source: errorSourceOf(fieldOf(mechanism, "source")),
            is_exception_group: booleanOf(
              fieldOf(mechanism, "is_exception_group"),
            ),
          },
    stacktrace: frames.length === 0 ? undefined : { frames },
  };
}

/**
 * The page's unhandled rejection of anything but an Error, as its type alone,
 * the rule the worker's rejections already follow (`worker-error-reports.ts`).
 * The SDK writes a primitive reason's value, an object's keys or a class
 * instance's `String()` into the event; none of that leaves. `isError` is the
 * test the SDK itself used to decide the reason has wording of its own.
 *
 * Only `beforeSend` sees the reason, so this runs there and not at the
 * transport. Every event the global handler captures passes `beforeSend`:
 * one it throws on is dropped, never sent as it was.
 */
export function withNonErrorRejectionByType(
  event: ErrorEvent,
  reason: unknown,
): ErrorEvent {
  const isPageRejection =
    event.exception?.values?.some(
      (exception) => exception.mechanism?.type === PAGE_REJECTION_MECHANISM,
    ) === true;
  if (!isPageRejection || isError(reason)) return event;
  return {
    ...event,
    message: undefined,
    logentry: undefined,
    exception: {
      values: [
        {
          type: "UnhandledRejection",
          value: `Non-Error rejection: ${typeNameOf(reason)}`,
          mechanism: { type: PAGE_REJECTION_MECHANISM, handled: false },
        },
      ],
    },
  };
}

const PAGE_REJECTION_MECHANISM =
  "auto.browser.global_handlers.onunhandledrejection";

/** A frame from a file of the build's shape (`bundleFileOf`), or no frame. */
function projectFrame(
  raw: unknown,
  bundleFolder: string,
  pageOrigin: string,
): StackFrame[] {
  const file = bundleFileOf(
    textOf(fieldOf(raw, "filename")),
    bundleFolder,
    pageOrigin,
  );
  return file === undefined
    ? []
    : [
        {
          filename: file,
          function: maskedTextOf(fieldOf(raw, "function")),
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
function bundleFileOf(
  url: string | undefined,
  bundleFolder: string,
  pageOrigin: string,
): string | undefined {
  if (url === undefined) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const origin = originOf(parsed);
  return origin !== REDACTED &&
    origin === pageOrigin &&
    parsed.pathname.startsWith(bundleFolder) &&
    BUNDLE_FILE_NAME.test(parsed.pathname.slice(bundleFolder.length))
    ? `${origin}${parsed.pathname}`
    : undefined;
}

/**
 * The debug id of each bundle file that registered one (`_sentryDebugIds`,
 * the page's chunks and through `webWorkerIntegration` its workers'), keyed
 * the same way frames are, so a registry entry of any other shape is never
 * matched.
 */
function bundleFilesWithDebugIds(
  bundleFolder: string,
  pageOrigin: string,
): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  for (const [registered, registeredId] of Object.entries(
    getFilenameToDebugIdMap(defaultStackParser),
  )) {
    // The registry is whatever the page's globals hold, so its values are
    // checked as text before their shape: a one-element array would pass a
    // pattern test by coercion.
    const debugId: unknown = registeredId;
    const file = bundleFileOf(registered, bundleFolder, pageOrigin);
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
 * A trail entry cut to its time, kind, level, masked message (a tap's only as
 * `tapTargetOf` writes it) and the id of an event it records, with `data`
 * only under the keys its category names: a
 * request's origin, method and status code; a navigation's origins; a console
 * line's arguments as masked text. A line gui-app's logger wrote keeps only
 * its record's labels (`logRecordLabelsOnly`).
 * `beforeBreadcrumb` runs it at record time too, since the scope outlives an
 * event.
 */
export function projectBreadcrumb(raw: unknown): Breadcrumb {
  const category = oneOf(PAGE_BREADCRUMB_CATEGORIES, fieldOf(raw, "category"));
  const message = consoleMessageOf(category, raw);
  return {
    timestamp: numberOf(fieldOf(raw, "timestamp")),
    category,
    type: oneOf(BREADCRUMB_TYPES, fieldOf(raw, "type")),
    level: oneOf(SEVERITY_LEVELS, fieldOf(raw, "level")),
    message:
      category === "ui.click" || category === "ui.input"
        ? tapTargetMessageOf(message)
        : maskedLogTextOf(message),
    event_id: eventIdOf(fieldOf(raw, "event_id")),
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

/**
 * An entry's message. The SDK joins a console line's arguments into it, so a
 * line that was passed a host's error is joined again from the reduced ones.
 */
function consoleMessageOf(category: string | undefined, raw: unknown): unknown {
  const args = arrayOf(fieldOf(fieldOf(raw, "data"), "arguments"));
  return category === "console" &&
    args?.some((argument) => hostErrorLabels(argument) !== null) === true
    ? args.map(maskedArgumentOf).join(" ")
    : fieldOf(raw, "message");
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

/**
 * A console argument as text: a value as written, an Error as its name and
 * message - a host's error as its name and labels, without the message - and
 * anything else only as its type, never the object, which the SDK would
 * otherwise send dumped field by field.
 */
function maskedArgumentOf(argument: unknown): string {
  if (
    typeof argument === "string" ||
    typeof argument === "number" ||
    typeof argument === "boolean" ||
    typeof argument === "bigint"
  ) {
    return maskReportText(logRecordLabelsOnly(String(argument)));
  }
  if (argument instanceof Error) {
    // Read at record time, inside the app's own console call: a throwing
    // getter must not become that call's error.
    try {
      const name = textOf(argument.name) ?? "Error";
      const host = hostErrorLabels(argument);
      const detail =
        host === null
          ? (textOf(argument.message) ?? "")
          : `code=${host.code} method=${host.method} requestId=${host.requestId}`;
      return maskReportText(`${name}: ${detail}`);
    } catch {
      return "[error]";
    }
  }
  return `[${typeNameOf(argument)}]`;
}

// How many elements a tap's description names, the tapped one included; the
// SDK's own description stops at the same depth.
const TAP_TARGET_DEPTH = 5;
// Lowercase words and numbers joined by hyphens, as gui-app's own test ids
// and the uuids in them are. A few test ids embed a file or worktree path, a
// repo, a PR's owner or a variable's name, and those carry a `/`, `.`, `:`,
// `_` or a capital letter; such an element is named by its tag alone.
const TEST_ID_PATTERN = "[a-z0-9]+(?:-[a-z0-9]+)*";
const TEST_ID = new RegExp(`^${TEST_ID_PATTERN}$`, "u");
const TEST_ID_MAX_LENGTH = 120;
const TAP_TARGET_ELEMENT = `[a-z][a-z0-9-]{0,63}(?:\\[data-testid="${TEST_ID_PATTERN}"\\])?`;
const TAP_TARGET = new RegExp(
  `^${TAP_TARGET_ELEMENT}(?: > ${TAP_TARGET_ELEMENT}){0,${TAP_TARGET_DEPTH - 1}}$`,
  "u",
);

/**
 * The element a tap or a keystroke landed on, as the trail names it: its tag
 * and gui-app test id, after those of up to four ancestors, e.g.
 * `div[data-testid="tile-canvas"] > button[data-testid="canvas-zoom-menu"]`.
 * Test ids are fixed words and opaque ids. The SDK's own description adds each
 * element's classes and its `aria-label`, `title`, `name` and `alt`, and a
 * label or a title can carry a task's name, so `beforeBreadcrumb` replaces it
 * with this one, built from the element, and `projectBreadcrumb` keeps a tap's
 * message of exactly this shape and no other.
 */
export function tapTargetOf(element: Element): string {
  const path: string[] = [];
  let current: Element | null = element;
  while (
    current !== null &&
    current.tagName !== "HTML" &&
    path.length < TAP_TARGET_DEPTH
  ) {
    const tag = current.tagName.toLowerCase();
    const testId = current.getAttribute("data-testid");
    path.unshift(
      testId !== null &&
        testId.length <= TEST_ID_MAX_LENGTH &&
        TEST_ID.test(testId)
        ? `${tag}[data-testid="${testId}"]`
        : tag,
    );
    current = current.parentElement;
  }
  return path.join(" > ");
}

function tapTargetMessageOf(value: unknown): string | undefined {
  return typeof value === "string" && TAP_TARGET.test(value)
    ? value
    : undefined;
}

function maskedLogTextOf(value: unknown): string | undefined {
  return typeof value === "string"
    ? maskReportText(logRecordLabelsOnly(value))
    : undefined;
}

/**
 * gui-app's logger writes each record to the console as one line, its prefix
 * and then the record as JSON (`appLogger`), and the console integration
 * records that line whole. Its fields carry whatever the call site passed, so
 * a line that parses as such a record keeps only the labels the logger itself
 * writes - source, level, message, and an error's name and message, or a
 * host's error's name, code, method and request id without its message - in
 * the record's own shape, which a second pass leaves as it is. Any other text,
 * one that merely starts like a record included, is unchanged.
 */
function logRecordLabelsOnly(text: string): string {
  if (!text.startsWith(`${STRUCTURED_LOG_PREFIX} {`)) return text;
  let record: unknown;
  try {
    record = JSON.parse(text.slice(STRUCTURED_LOG_PREFIX.length + 1));
  } catch {
    return text;
  }
  const error = fieldOf(fieldOf(record, "fields"), "error");
  const host = hostErrorLabels(error);
  const errorLabels = withoutUndefined({
    name: textOf(fieldOf(error, "name")),
    ...(host ?? { message: textOf(fieldOf(error, "message")) }),
  });
  return `${STRUCTURED_LOG_PREFIX} ${JSON.stringify({
    source: textOf(fieldOf(record, "source")),
    level: textOf(fieldOf(record, "level")),
    message: textOf(fieldOf(record, "message")),
    fields: errorLabels === undefined ? {} : { error: errorLabels },
  })}`;
}

function typeNameOf(value: unknown): string {
  if (value === null) return "null";
  return Array.isArray(value) ? "array" : typeof value;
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

// The fixed values the SDK (with its default browser integrations)
// and this app emit. A value outside them is dropped, never passed on.

/**
 * The page trail's categories. The native allow-lists mirror this list
 * (`CrashReportProjection.java`, `CrashReporting.swift`): an entry the page
 * forwards to the native SDK (`native-crash-context.ts`) is kept whole there
 * when its category is one of these.
 */
export const PAGE_BREADCRUMB_CATEGORIES = [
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
  PAGE_REJECTION_MECHANISM,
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
  "unhandled",
  "abnormal",
];

const DROP_REASONS: readonly EventDropReason[] = [
  "before_send",
  "event_processor",
  "callback_error",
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
  "trace_metric",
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
 * sender's IP address for a JavaScript event, and `dataCollection.userInfo: false` sets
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
 * The tags gui-app's error-boundary report sets
 * (`gui-app/src/lib/report-issue-error-capture.ts`): `correlationId` joins a
 * report to the issue a person files, and the rest classify the failure.
 * Their text is masked like any other.
 */
const REPORT_TAG_NAMES = [
  "correlationId",
  "fingerprint",
  "errorCode",
  "operation",
  "causalProvider",
] as const;

/**
 * The tags a report's own code sets, by name: gui-app's error-boundary tags,
 * and the shell's own when they hold one of their fixed values. Any other tag
 * is dropped.
 */
function reportTagsOf(
  tags: unknown,
  ownTags: ShellReportRules["ownTags"],
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of REPORT_TAG_NAMES) {
    const value = fieldOf(tags, name);
    if (typeof value === "string") kept[name] = maskReportText(value);
  }
  for (const [name, allowed] of Object.entries(ownTags)) {
    const value = oneOf(allowed, fieldOf(tags, name));
    if (value !== undefined) kept[name] = value;
  }
  return kept;
}

/** The SDK's trace ids, so Sentry can show the errors of one launch together. */
function traceContextOf(
  trace: unknown,
): Record<string, Record<string, string>> {
  const traceId = fieldOf(trace, "trace_id");
  const spanId = fieldOf(trace, "span_id");
  return typeof traceId === "string" &&
    /^[0-9a-f]{32}$/u.test(traceId) &&
    typeof spanId === "string" &&
    /^[0-9a-f]{16}$/u.test(spanId)
    ? { trace: { trace_id: traceId, span_id: spanId } }
    : {};
}

/** Where a chained error came from on its parent: `cause`, `errors[0]`. */
function errorSourceOf(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w.[\]-]{1,64}$/u.test(value)
    ? value
    : undefined;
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
