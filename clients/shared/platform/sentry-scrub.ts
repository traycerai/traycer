/**
 * Sentry event shaping shared by every Sentry init a Traycer client runs: the
 * desktop main process (`@sentry/electron/main`), the desktop app-shell
 * renderer (`@sentry/electron/renderer`), the mobile shell
 * (`@sentry/browser`) and the CLI (`@sentry/node`). One policy, one detection
 * leaf, so a credential class caught on one surface is caught on all of them.
 *
 * `@sentry/electron`'s `electronBreadcrumbsIntegration` writes the full
 * renderer URL into every `webContents.*` breadcrumb it records, and the
 * browser SDK does the same for fetch/xhr/navigation; console breadcrumbs
 * carry the joined `console.*` arguments, and an unhandled error uploads its
 * message verbatim in `exception.values[].value`. None of that passes a
 * redactor on its own, and breadcrumbs are persisted (desktop: `scope_v3.json`)
 * and re-attached to a later, unrelated crash.
 *
 * Credential detection comes from `@traycer/protocol/utils/text/redaction`,
 * and the deep walk with its depth/array/key bounds from
 * `@traycer/protocol/utils/text/sentry-scrub`. What lives here is the client
 * Sentry policy: which fields to walk and what to drop outright.
 *
 * Deliberately does NOT use `@traycer/protocol/utils/text/support-scrub`.
 * That module is the support-bundle policy (path pseudonymization, no length
 * cap, line-wise application); telemetry egress must not inherit whatever it
 * decides next.
 */

import {
  redactHomeDirectoryNames,
  redactQueryString,
  redactSensitiveText,
  reduceRequestTargetToPath,
  reduceUrlToOriginAndPath,
} from "@traycer/protocol/utils/text/redaction";
import {
  deepScrubSentryRecord,
  deepScrubSentryValue,
  isPlainRecord,
  scrubStackPathsInPlace,
  type SentryDebugMeta,
  type SentryStacktraceHolder,
} from "@traycer/protocol/utils/text/sentry-scrub";

// The data root can move. Everything under worktrees can name a repository,
// branch or file. The CLI resume hint ends in the raw cursor, including its
// root. Neither spaces nor quotes reliably delimit these paths in free text.
// Stop at each line break so Git diagnostics and nested causes survive.
function scrubClientPaths(value: string): string {
  return redactHomeDirectoryNames(
    value.replace(
      /(resume with --cursor |(?:^|[\\/])worktrees[\\/]).+/gimu,
      "$1<redacted>",
    ),
  );
}

/**
 * For free text, redact credentials before home-folder names. SDK worker and
 * child-process breadcrumbs can include absolute installation paths. The phone
 * also scrubs free text in transport, including SDK processing failures that
 * bypass the hooks.
 */
export function scrubClientText(value: string): string {
  return scrubClientPaths(redactSensitiveText(value));
}

/** The slice of a Sentry event these hooks read and rewrite. */
export interface ClientSentryEvent {
  platform?: string | undefined;
  message?: string | undefined;
  fingerprint?: string[] | undefined;
  transaction?: string | undefined;
  logentry?: { message?: string | undefined; params?: unknown } | undefined;
  exception?:
    | {
        values?:
          | ({
              type?: string | undefined;
              value?: string | undefined;
            } & SentryStacktraceHolder)[]
          | undefined;
      }
    | undefined;
  debug_meta?: SentryDebugMeta | undefined;
  tags?: { [key: string]: unknown } | undefined;
  extra?: { [key: string]: unknown } | undefined;
  contexts?: { [key: string]: unknown } | undefined;
  breadcrumbs?: ClientSentryBreadcrumb[] | undefined;
  request?: ClientSentryRequest | undefined;
}

/**
 * The browser SDK attaches request data to an event. Cookies and headers are
 * removed rather than scrubbed: neither carries anything a maintainer reads,
 * and both carry session credentials whole.
 */
interface ClientSentryRequest {
  url?: string | undefined;
  query_string?: unknown;
  cookies?: unknown;
  headers?: unknown;
  data?: unknown;
}

export interface ClientSentryBreadcrumb extends UrlBearingBreadcrumb {
  message?: string | undefined;
}

export function scrubSentryEventInPlace(event: ClientSentryEvent): void {
  if (event.message !== undefined) {
    event.message = scrubClientText(event.message);
  }
  // Scope fingerprints can carry caller text just like messages and extras.
  // Deterministic redaction preserves grouping and Sentry placeholders.
  if (event.fingerprint !== undefined) {
    event.fingerprint = event.fingerprint.map(scrubClientText);
  }
  if (event.transaction !== undefined) {
    event.transaction = scrubClientText(event.transaction);
  }
  if (event.logentry?.message !== undefined) {
    event.logentry.message = scrubClientText(event.logentry.message);
  }
  if (event.logentry?.params !== undefined) {
    event.logentry.params = deepScrubSentryValue(
      event.logentry.params,
      scrubClientText,
    );
  }
  // The dominant funnel: `captureException(error)` renders the thrown error's
  // message here, and `linkedErrorsIntegration` appends one entry per `cause`.
  for (const exception of event.exception?.values ?? []) {
    if (exception.type !== undefined) {
      exception.type = scrubClientText(exception.type);
    }
    if (exception.value !== undefined) {
      exception.value = scrubClientText(exception.value);
    }
  }
  // Keep frames and images in the same form for matching. Install paths
  // outside worktrees retain their module names without a length cap.
  scrubStackPathsInPlace(event, scrubClientPaths);
  // Tags are indexed and searchable in the Sentry UI, which is exactly why a
  // caller reaches for one - and `setTag("url", …)` / a tag built from an
  // error string carries the same credentials `extra` does. The desktop's
  // minidump-drop policy reads `tags` BEFORE this runs (see its
  // `crash-reporter-guest-scope.ts`), so redacting them here cannot reopen
  // that channel.
  if (event.tags !== undefined) {
    event.tags = deepScrubSentryRecord(event.tags, scrubClientText);
  }
  if (event.extra !== undefined) {
    event.extra = deepScrubSentryRecord(event.extra, scrubClientText);
  }
  if (event.contexts !== undefined) {
    event.contexts = deepScrubSentryRecord(event.contexts, scrubClientText);
  }
  for (const breadcrumb of event.breadcrumbs ?? []) {
    scrubSentryBreadcrumbInPlace(breadcrumb);
  }
  if (event.request !== undefined) {
    scrubRequestInPlace(event.request);
  }
}

function scrubRequestInPlace(request: ClientSentryRequest): void {
  delete request.cookies;
  delete request.headers;
  if (request.url !== undefined) {
    request.url = scrubClientPaths(reduceUrlToOriginAndPath(request.url));
  }
  if (request.query_string !== undefined) {
    request.query_string =
      typeof request.query_string === "string"
        ? redactQueryString(request.query_string)
        : deepScrubSentryValue(request.query_string, scrubClientText);
  }
  if (request.data !== undefined) {
    request.data = deepScrubSentryValue(request.data, scrubClientText);
  }
}

export function scrubSentryBreadcrumbInPlace(
  breadcrumb: ClientSentryBreadcrumb,
): void {
  reduceBreadcrumbUrlsInPlace(breadcrumb);
  if (breadcrumb.message !== undefined) {
    breadcrumb.message = scrubClientText(breadcrumb.message);
  }
  if (breadcrumb.data !== undefined) {
    breadcrumb.data = deepScrubSentryRecord(breadcrumb.data, scrubClientText);
  }
}

/** The slice of a Sentry breadcrumb whose URL fields are reduced. */
interface UrlBearingBreadcrumb {
  data?: { [key: string]: unknown } | undefined;
}

/**
 * Breadcrumb `data` keys that carry a URL across the SDKs we run: `url`
 * (fetch / xhr / the electron integration's renderer properties) and
 * `from`/`to` (navigation).
 */
export const URL_BEARING_KEYS: ReadonlySet<string> = new Set([
  "url",
  "from",
  "to",
]);

function reduceBreadcrumbUrlsInPlace(breadcrumb: UrlBearingBreadcrumb): void {
  const data = breadcrumb.data;
  if (data === undefined) return;
  for (const key of URL_BEARING_KEYS) {
    const value = data[key];
    if (typeof value === "string") {
      data[key] = reduceUrlToOriginAndPath(value);
    }
  }
}

/** A transaction event: the root span's attributes hang off `contexts.trace`. */
export interface ClientSentryTransaction extends ClientSentryEvent {
  transaction?: string | undefined;
  spans?: ClientSentrySpan[] | undefined;
}

export interface ClientSentrySpan {
  description?: string | undefined;
  data?: { [key: string]: unknown } | undefined;
}

/** Span attributes holding a URL or a request target. */
const URL_BEARING_SPAN_ATTRIBUTES = ["url.full", "http.url", "http.target"];

const QUERY_SPAN_ATTRIBUTE = "url.query";

/**
 * `beforeSendTransaction`. Where tracing is on, the http / undici
 * instrumentations stamp the full request URL - query string and all - onto
 * every span with no data collection gate, so the tracing envelope needs its
 * own hooks: `beforeSend` never sees a transaction. Registered even where no
 * tracing integration is installed yet, so that adding one cannot reopen
 * `url.full`.
 */
export function scrubSentryTransactionInPlace(
  event: ClientSentryTransaction,
): void {
  scrubSentryEventInPlace(event);
  if (event.transaction !== undefined) {
    event.transaction = scrubClientText(event.transaction);
  }
  const trace = event.contexts?.["trace"];
  if (isPlainRecord(trace)) {
    reduceSpanAttributesInPlace(trace["data"]);
  }
  for (const span of event.spans ?? []) {
    scrubSentrySpanInPlace(span);
  }
}

/** `beforeSendSpan`: child spans travel outside the transaction event. */
export function scrubSentrySpanInPlace(span: ClientSentrySpan): void {
  if (span.description !== undefined) {
    span.description = scrubClientText(span.description);
  }
  reduceSpanAttributesInPlace(span.data);
}

function reduceSpanAttributesInPlace(data: unknown): void {
  if (!isPlainRecord(data)) return;
  // The whole record first, then the URL attributes. Span data is an OPEN map
  // - any instrumentation, and any of our own code, may put an
  // `authorization`, a `cookie` or a token-bearing custom key in it - so
  // handling only the URL attributes below would send every other one through
  // `beforeSendSpan` untouched. `deepScrubSentryRecord` answers a new record
  // rather than mutating, so its result is written back key by key: the
  // caller holds this object by reference and the reduction below operates on
  // the same one.
  const scrubbed = deepScrubSentryRecord(data, scrubClientText);
  for (const key of Object.keys(data)) delete data[key];
  Object.assign(data, scrubbed);
  delete data[QUERY_SPAN_ATTRIBUTE];
  for (const key of URL_BEARING_SPAN_ATTRIBUTES) {
    const value = data[key];
    if (typeof value === "string") {
      data[key] = scrubClientPaths(reduceRequestTargetToPath(value));
    }
  }
}

export const clientSentryPrivacy = {
  // SDK 11 collects request and instrumentation payloads by default. Keep
  // them out of every transport, including logs which bypass beforeSend.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
  },
  beforeSendLog: () => null,
  // Streaming bypasses the transaction scrubber.
  traceLifecycle: "static" as const,
};
