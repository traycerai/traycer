import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, statSync, utimesSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  REPORT_LOG_TAIL_MAX_BYTES,
  REPORT_OTHER_HOST_LOG_MAX_BYTES,
} from "@traycer-clients/shared/support/image-attachment-guards";
import { BrowserClient } from "@sentry/browser";
import {
  createEnvelope,
  createTransport,
  parseEnvelope,
  type BaseTransportOptions,
  type EventEnvelope,
  type Transport,
  type TransportMakeRequestResponse,
} from "@sentry/core";
import { REPORT_WITHOUT_DIAGNOSTICS } from "../support-report-without-diagnostics";

interface CapturedAttachment {
  readonly filename: string;
  /** Log tails ship as strings; image attachments ship as Uint8Array. */
  readonly data: string | Uint8Array;
  readonly contentType?: string;
}

interface CapturedHint {
  readonly event_id: string;
  readonly data: string | undefined;
  readonly captureContext: {
    readonly tags: Record<string, string>;
    readonly contexts?: Record<string, unknown>;
  };
  readonly attachments: readonly CapturedAttachment[];
}

/**
 * The headers shape `TransportMakeRequestResponse` declares: an index
 * signature PLUS both named keys, REQUIRED and `string | null`
 * (`@sentry/core@10.70.0` `types/transport.d.ts`). Every fake response below
 * is built through {@link responseHeaders} so it carries both, which is what
 * the real transport hands the `afterSendEvent` hook - Sentry's own response
 * normalization fills both keys, `null` when the server sent neither, and
 * `updateRateLimits` reads a `null` value and an absent header identically.
 * A `Record<string, string | null>` here would have let the one fixture that
 * feeds the REAL `sentryReportRateLimitWindow.observe` pass a shape the
 * transport never produces.
 */
interface FakeSentryResponseHeaders {
  [key: string]: string | null;
  "x-sentry-rate-limits": string | null;
  "retry-after": string | null;
}

function responseHeaders(values: {
  readonly rateLimits: string | null;
  readonly retryAfter: string | null;
}): FakeSentryResponseHeaders {
  return {
    "x-sentry-rate-limits": values.rateLimits,
    "retry-after": values.retryAfter,
  };
}

interface FakeSendResponse {
  readonly statusCode?: number;
  readonly headers?: FakeSentryResponseHeaders;
}

interface FakeAfterSendEventListener {
  (event: { readonly event_id?: string }, sendResponse: FakeSendResponse): void;
}

interface FakeSentryClient {
  readonly on: (
    hook: "afterSendEvent",
    callback: FakeAfterSendEventListener,
  ) => () => void;
  readonly emitAfterSendEvent: FakeAfterSendEventListener;
  readonly listenerCount: () => number;
}

const sentryMock = vi.hoisted(() => ({
  isInitialized: vi.fn<() => boolean>(),
  captureFeedback: vi.fn<(feedback: unknown, hint: CapturedHint) => string>(),
  flush: vi.fn<(timeout: number) => Promise<boolean>>(),
  getClient: vi.fn<() => FakeSentryClient | undefined>(),
}));

const loggerMock = vi.hoisted(() => ({
  desktopLogPath: "",
  log: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// Mutated per-test in `beforeEach` (real userData dir under this test's
// tempDir) so the offline-queue tests can write fixtures at the exact path
// `wasReportQueuedOffline` derives via `sentryOfflineQueuePath(app.getPath
// ("userData"))` - the same helper the production code uses, so the reader
// and this test's writer cannot silently look at two different directories.
const electronMock = vi.hoisted(() => ({ userDataPath: "" }));

vi.mock("electron", () => ({
  app: {
    getVersion: (): string => "1.1.9",
    getPath: (): string => electronMock.userDataPath,
  },
  shell: { showItemInFolder: vi.fn() },
}));

vi.mock("@sentry/electron/main", () => sentryMock);

vi.mock("../logger", () => ({
  log: loggerMock.log,
  resolveDesktopLogPath: (): string => loggerMock.desktopLogPath,
}));

const reportLedgerMock = vi.hoisted(() => ({
  recordFingerprintSighting: vi.fn(async (): Promise<void> => undefined),
  recordFiledReport: vi.fn(async (): Promise<void> => undefined),
  getFingerprintOccurrence: vi.fn(async () => null),
}));

vi.mock("../report-ledger", () => reportLedgerMock);

// Real-shaped `app.getAppMetrics()` output: `cpu`/`memory` nest two levels
// deep, which is exactly what Sentry's normalizeDepth flattens to "[Object]"
// placeholders past its budget - the bug this fixture exercises.
const FAKE_PROCESS_METRICS = {
  main: { private: 102_400, residentSet: 204_800, shared: 51_200 },
  cpuUsage: { user: 123_456, system: 7_890 },
  appMetrics: [
    {
      type: "Browser" as const,
      pid: 1111,
      name: undefined,
      serviceName: undefined,
      cpu: { cpuSharePercent: 1.5, idleWakeupsPerSecond: 2 },
      memory: { workingSetSize: 51_200, peakWorkingSetSize: 61_440 },
    },
    {
      type: "Utility" as const,
      pid: 2222,
      name: "Network Service",
      serviceName: undefined,
      cpu: { cpuSharePercent: 0.2, idleWakeupsPerSecond: 0 },
      memory: { workingSetSize: 10_240, peakWorkingSetSize: 12_288 },
    },
  ],
};

const diagnosticsMock = vi.hoisted(() => ({
  handleGetMetrics: vi.fn<() => Promise<typeof FAKE_PROCESS_METRICS>>(),
}));

vi.mock("../diagnostics", () => diagnosticsMock);

/**
 * The process-wide `sentryReportRateLimitWindow` replaced by a REAL window
 * with a per-test lifetime.
 *
 * Everything under test stays real: the object below delegates to an actual
 * `createSentryRateLimitWindow()` instance, so core's own header parsing and
 * its per-data-category semantics decide every answer - a limit naming
 * `error` still does not limit a report, because `isRateLimited` says so and
 * not because a stub said so. Only the LIFETIME changes, from process-wide to
 * per test, and that is what lets these tests drive a window at all: the real
 * singleton has no reset hook, so the one pre-existing test that fed it a
 * limit had to sleep past a 5-second window to avoid stranding every later
 * test in the file. It no longer does.
 *
 * `observe`'s `nowMs` is the test's lever for expiry - observing at a
 * back-dated timestamp makes a window that is already closed when
 * `submitReport` reads it, with no clock control and no waiting.
 */
const rateLimitWindowMock = vi.hoisted(() => {
  const state: { inner: SentryRateLimitWindow | null } = { inner: null };
  return {
    state,
    window: {
      observe: (
        response: TransportMakeRequestResponse,
        nowMs: number,
      ): void => {
        if (state.inner === null) throw new Error("window not installed");
        state.inner.observe(response, nowMs);
      },
      current: (nowMs: number): SentryReportRateLimit => {
        if (state.inner === null) throw new Error("window not installed");
        return state.inner.current(nowMs);
      },
    },
  };
});

vi.mock("../sentry-delivery-observer", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../sentry-delivery-observer")>();
  return { ...actual, sentryReportRateLimitWindow: rateLimitWindowMock.window };
});

import { DesktopSupportService } from "../support";
import type { HostEnsureFailure } from "../../host/host-controller-types";
import {
  createSentryRateLimitWindow,
  observeSentryTransportFeedback,
  sentryOfflineQueuePath,
  sentryReportRateLimitWindow,
  sentryFeedbackInclusion,
  type SentryRateLimitWindow,
  type SentryReportRateLimit,
} from "../sentry-delivery-observer";
import type { HostFsLayout } from "../../host/host-paths";
import type {
  SupportEnvironmentItem,
  SupportEnvironmentRotationProducer,
  SupportEnvironmentSection,
  SupportEnvironmentSetupAttempt,
  SupportPrivateDiagnostics,
  SupportSubmitReportRequest,
} from "../../../ipc-contracts/window-types";

// The frozen-evidence key is composed in the IPC layer (sender id + draftId) -
// the service itself just takes an opaque string, so tests stand in with a
// fixed key rather than a bare draftId.
const KEY = "sender-1:1";

const FORM: SupportSubmitReportRequest = {
  draftId: 1,
  type: "bug",
  intent: "It hangs on launch",
  frequency: null,
  location: null,
  allowContact: false,
  includeDesktopLog: true,
  includeHostLog: true,
  includeBrowserDiagnostics: true,
  includeOtherHostLogs: true,
  includeDiagnostics: true,
  images: [],
  overrideTitle: null,
  // Most tests below exercise a confirmed-delivery buildPublicDraft call;
  // the handful exercising unavailable/failed routes override this to
  // "none" explicitly (see the "buildPublicDraft outcome honesty" describe).
  privateOutcome: "delivered",
};

const DELIVERY_FORM: SupportSubmitReportRequest = {
  ...FORM,
  privateDiagnostics: {
    cause: null,
    registry: {
      routeTemplate: { status: "unavailable" },
      hostId: { status: "unavailable" },
      tabHostId: { status: "unavailable" },
      epicId: { status: "unavailable" },
      tabId: { status: "unavailable" },
      artifactId: { status: "unavailable" },
      chatId: { status: "unavailable" },
      agentId: { status: "unavailable" },
      harnessId: { status: "unavailable" },
      model: { status: "unavailable" },
      profileId: { status: "unavailable" },
      providerSelectionClass: { status: "unavailable" },
      providerVersion: { status: "unavailable" },
    },
    fingerprint: "fp:v1:transport",
    stackFamily: null,
    correlationId: "corr-transport",
    environment: { status: "unavailable" },
  },
};

// A populated environment section with distinctive item and secret names, so a
// leak is a plain substring check.
const ENV_ITEM_KEY = "ZZ_SUPPORT_ENV_KEY";
const ENV_SECRET_NAME = "ZZ_SUPPORT_SECRET";

const ENVIRONMENT_SECTION: SupportEnvironmentSection = {
  hostId: "host-env-1",
  principal: "team",
  reachability: "reachable",
  bindingGeneration: 3,
  desiredRevision: 7,
  receivedRevision: 7,
  appliedRevision: 6,
  receiptAgeMs: 1200,
  items: [
    {
      kind: "env_var",
      key: ENV_ITEM_KEY,
      os: "all",
      status: "applied",
      code: "ok",
      args: { exitStatus: null, stage: null, durationMs: null, kind: null },
    },
    {
      kind: "setup_script",
      key: "setup",
      os: "linux",
      status: "failed",
      code: "setup_failed",
      args: {
        exitStatus: 2,
        stage: "install",
        durationMs: 4100,
        kind: "script",
      },
    },
  ],
  setupAttempts: [
    {
      attemptId: "attempt-1",
      scriptHash: "hash-1",
      trigger: "manual",
      startedAt: 1_700_000_000_000,
      endedAt: null,
      exitStatus: null,
      stageReached: "install",
      result: null,
    },
  ],
  policy: {
    source: "account",
    readState: "ready",
    teamState: null,
    teamPolicyVersion: null,
  },
  rotations: [
    {
      secretName: ENV_SECRET_NAME,
      state: "rotating",
      producers: [
        {
          producer: "worker",
          workerClass: "sandbox",
          hostId: null,
          hostName: null,
          status: "pending",
          evidence: [{ kind: "sessions", count: 2 }],
        },
      ],
    },
  ],
  reachDenials: null,
  servedTask: null,
};

/** `DELIVERY_FORM` carrying `environment`, with the diagnostics toggle as given. */
function formWithEnvironment(
  environment: SupportPrivateDiagnostics["environment"],
  includeDiagnostics: boolean,
): SupportSubmitReportRequest {
  const { privateDiagnostics } = DELIVERY_FORM;
  if (privateDiagnostics === undefined) {
    throw new Error("DELIVERY_FORM lost its privateDiagnostics");
  }
  return {
    ...DELIVERY_FORM,
    includeDiagnostics,
    privateDiagnostics: { ...privateDiagnostics, environment },
  };
}

/** The `environment` Sentry context of the last captured report, as a record. */
function lastEnvironmentContext(): Record<string, unknown> {
  const environment = lastHint().captureContext.contexts?.environment;
  if (
    typeof environment !== "object" ||
    environment === null ||
    Array.isArray(environment)
  ) {
    throw new Error("the report carries no environment context");
  }
  return Object.fromEntries(Object.entries(environment));
}

function parseContextJson(value: unknown): unknown {
  if (typeof value !== "string") {
    throw new Error("expected a JSON string in the environment context");
  }
  const parsed: unknown = JSON.parse(value);
  return parsed;
}

const LOG_ATTACHMENT_MAX_BYTES = REPORT_LOG_TAIL_MAX_BYTES;

let tempDir = "";
let hostLogPath = "";
let hostEnsureFailure: HostEnsureFailure | null = null;
let hostEnsureFailureReader: (() => Promise<HostEnsureFailure | null>) | null =
  null;

function buildService(
  signedInEmail: string | null | (() => string | null),
): DesktopSupportService {
  const hostLayout: HostFsLayout = {
    rootDir: tempDir,
    pidMetadataFile: join(tempDir, "pid.json"),
    identityEnrollmentFile: join(tempDir, "identity", "enrollment.json"),
    logFile: hostLogPath,
    installDir: join(tempDir, "install"),
    installRecordFile: join(tempDir, "install.json"),
    stagedDir: join(tempDir, "staged"),
    stagedRecordFile: join(tempDir, "staged.json"),
    pendingLoginItemRevisionFile: join(tempDir, "login-item"),
    substrateFile: join(tempDir, "substrate.json"),
    transitionJournalFile: join(tempDir, "transition.json"),
    browserTelemetryFile: join(tempDir, "browser-telemetry.jsonl"),
    browserTelemetryRotatedFile: join(tempDir, "browser-telemetry.jsonl.1"),
    browserTraceFile: join(tempDir, "browser-trace.jsonl"),
    browserTraceRotatedFile: join(tempDir, "browser-trace.jsonl.1"),
    environment: "production",
  };
  return new DesktopSupportService({
    appName: "Traycer",
    host: { getSnapshot: () => null },
    readHostEnsureFailure: () =>
      hostEnsureFailureReader === null
        ? Promise.resolve(hostEnsureFailure)
        : hostEnsureFailureReader(),
    authSession: {
      get: () => {
        const email =
          typeof signedInEmail === "function" ? signedInEmail() : signedInEmail;
        return email === null
          ? {
              status: "signed-out",
              token: null,
              profile: null,
              credentialVersion: 0,
            }
          : {
              status: "signed-in",
              token: "token",
              profile: {
                userId: "user-1",
                userName: "Test User",
                email,
              },
              credentialVersion: 0,
            };
      },
    },
    hostLayout,
  });
}

async function freezeAndSubmit(service: DesktopSupportService) {
  await service.freezeEvidence(KEY, null);
  return service.submitReport(FORM, KEY);
}

function lastHint(): CapturedHint {
  const call = sentryMock.captureFeedback.mock.calls.at(-1);
  if (call === undefined) throw new Error("captureFeedback was never called");
  return call[1];
}

function makeFakeSentryClient(): FakeSentryClient {
  const listeners = new Set<FakeAfterSendEventListener>();
  return {
    on: (_hook, callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    emitAfterSendEvent: (event, sendResponse) => {
      for (const listener of listeners) listener(event, sendResponse);
    },
    listenerCount: () => listeners.size,
  };
}

interface ObservedTransportHarness {
  readonly transport: Transport;
  readonly requestItemTypes: string[][];
  readonly droppedEvents: Array<{
    readonly reason: string;
    readonly category: string;
    readonly count: number;
  }>;
}

function makeObservedTransport(
  makeRequest: (request: {
    readonly body: string | Uint8Array;
  }) => PromiseLike<TransportMakeRequestResponse>,
): ObservedTransportHarness {
  const requestItemTypes: string[][] = [];
  const droppedEvents: ObservedTransportHarness["droppedEvents"] = [];
  const options: BaseTransportOptions = {
    url: "https://sentry.invalid/api/1/envelope/",
    recordDroppedEvent: (reason, category, count) => {
      droppedEvents.push({ reason, category, count: count ?? 1 });
    },
  };
  const transport = observeSentryTransportFeedback(options, (wrapped) =>
    createTransport(wrapped, async (request) => {
      const envelope = parseEnvelope(request.body);
      requestItemTypes.push(envelope[1].map(([header]) => header.type));
      return makeRequest(request);
    }),
  );
  return { transport, requestItemTypes, droppedEvents };
}

async function observedSendOutcome(
  eventId: string,
  sendResponse: FakeSendResponse,
  seedResponse: TransportMakeRequestResponse | null,
): Promise<TransportMakeRequestResponse> {
  const responses: Array<FakeSendResponse | TransportMakeRequestResponse> =
    seedResponse === null ? [sendResponse] : [seedResponse, sendResponse];
  const transportHarness = makeObservedTransport(async () => {
    const nextResponse = responses.shift();
    if (nextResponse === undefined || nextResponse.statusCode === undefined) {
      throw new Error("simulated network failure");
    }
    const response: TransportMakeRequestResponse = {
      statusCode: nextResponse.statusCode,
      ...(nextResponse.headers === undefined
        ? {}
        : { headers: nextResponse.headers }),
    };
    sentryReportRateLimitWindow.observe(response, Date.now());
    return response;
  });
  if (seedResponse !== null) {
    await transportHarness.transport.send(reportEnvelope("seed-event"));
  }
  try {
    return await transportHarness.transport.send(reportEnvelope(eventId));
  } catch {
    return {};
  }
}

function reportEnvelope(eventId: string): EventEnvelope {
  return createEnvelope<EventEnvelope>(
    { event_id: eventId, sent_at: new Date().toISOString() },
    [
      [
        { type: "feedback" },
        {
          event_id: eventId,
          type: "feedback",
          contexts: { feedback: { message: "support report" } },
        },
      ],
      [{ type: "attachment", length: 1, filename: "desktop.log" }, "x"],
      [{ type: "attachment", length: 1, filename: "local-host.log" }, "x"],
    ],
  );
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolvePromise: ((value: T) => void) | null = null;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve: (value) => {
      if (resolvePromise === null) throw new Error("deferred is unresolved");
      resolvePromise(value);
    },
  };
}

/**
 * Writes a fixture directly under the offline-queue path
 * `sentryOfflineQueuePath(app.getPath("userData"))` derives - the same one
 * `wasReportQueuedOffline` reads. Each entry is `{id, eventId}`: when
 * `eventId` is a string, the body's envelope header carries it as
 * `event_id`; `null` writes a header with NO `event_id` key at all (the
 * "index names an entry, but its body doesn't identify our envelope"
 * shape), and omitting a body entirely (`hasBody: false`) simulates the
 * store's own index write landing while the body write did not.
 */
async function writeOfflineQueueFixture(
  entries: ReadonlyArray<{
    readonly id: string;
    readonly eventId: string | null;
    readonly hasBody?: boolean;
  }>,
): Promise<void> {
  const queuePath = sentryOfflineQueuePath(electronMock.userDataPath);
  await mkdir(queuePath, { recursive: true });
  await writeFile(
    join(queuePath, "queue-v2.json"),
    JSON.stringify(
      entries.map((e) => ({ id: e.id, date: new Date().toISOString() })),
    ),
    "utf8",
  );
  for (const entry of entries) {
    if (entry.hasBody === false) continue;
    const header =
      entry.eventId === null
        ? JSON.stringify({ sent_at: new Date().toISOString() })
        : JSON.stringify({
            event_id: entry.eventId,
            sent_at: new Date().toISOString(),
          });
    const itemHeader = JSON.stringify({ type: "event" });
    const payload =
      entry.eventId === null
        ? "{}"
        : JSON.stringify({ event_id: entry.eventId });
    await writeFile(
      join(queuePath, entry.id),
      `${header}\n${itemHeader}\n${payload}\n`,
      "utf8",
    );
  }
}

let defaultFakeClient: FakeSentryClient;

/** A log entry header as `host.log` and electron-log write it. */
const LOG_HEADER = "[2026-11-03 10:00:00.000] [INFO]";

beforeEach(async () => {
  hostEnsureFailure = null;
  hostEnsureFailureReader = null;
  tempDir = await mkdtemp(join(tmpdir(), "traycer-support-"));
  loggerMock.desktopLogPath = join(tempDir, "traycer-desktop.log");
  hostLogPath = join(tempDir, "host.log");
  electronMock.userDataPath = join(tempDir, "userdata");
  await writeFile(
    loggerMock.desktopLogPath,
    `${LOG_HEADER} desktop log line\n`,
    "utf8",
  );
  await writeFile(hostLogPath, `${LOG_HEADER} host log line\n`, "utf8");
  sentryMock.isInitialized.mockReturnValue(true);
  // Default happy path: a real observed 2xx on OUR event, not the bare
  // `flush` boolean. `resolveDeliveryOutcome` now requires an explicit 2xx
  // to call anything "delivered" - the old code's null-outcome fallthrough
  // to "delivered" is gone, so every test below that doesn't itself drive a
  // different outcome needs a client whose `afterSendEvent` genuinely fires
  // with a 200, or it would see `unconfirmed` instead.
  defaultFakeClient = makeFakeSentryClient();
  sentryMock.getClient.mockReturnValue(defaultFakeClient);
  sentryMock.flush.mockImplementation(async () => {
    const eventId = lastHint().event_id;
    const response = await observedSendOutcome(
      eventId,
      { statusCode: 200 },
      null,
    );
    defaultFakeClient.emitAfterSendEvent({ event_id: eventId }, response);
    return true;
  });
  diagnosticsMock.handleGetMetrics.mockResolvedValue(FAKE_PROCESS_METRICS);
  rateLimitWindowMock.state.inner = createSentryRateLimitWindow();
});

afterEach(async () => {
  // resetAllMocks (not clearAllMocks): a test that sets a throwing
  // `mockImplementation` on captureFeedback (the "failed" describe block)
  // would otherwise leak that implementation into every later test -
  // clearing only wipes call history, not the implementation itself.
  vi.resetAllMocks();
  await rm(tempDir, { recursive: true, force: true });
});

describe("DesktopSupportService.submitReport - delivered", () => {
  it("returns delivered with the report id once the upload is confirmed flushed", async () => {
    const result = await freezeAndSubmit(buildService(null));

    expect(result.status).toBe("delivered");
    expect(result.status === "delivered" && result.reportId).toMatch(
      /^rpt_[0-9a-f]{32}$/,
    );
    expect(sentryMock.captureFeedback).toHaveBeenCalledTimes(1);
  });

  it("records a filed report on delivered only when a fingerprint is present", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    const result = await service.submitReport(
      {
        ...FORM,
        privateDiagnostics: {
          cause: null,
          registry: {
            routeTemplate: { status: "unavailable" },
            hostId: { status: "unavailable" },
            tabHostId: { status: "unavailable" },
            epicId: { status: "unavailable" },
            tabId: { status: "unavailable" },
            artifactId: { status: "unavailable" },
            chatId: { status: "unavailable" },
            agentId: { status: "unavailable" },
            harnessId: { status: "unavailable" },
            model: { status: "unavailable" },
            profileId: { status: "unavailable" },
            providerSelectionClass: { status: "unavailable" },
            providerVersion: { status: "unavailable" },
          },
          fingerprint: "fp:v1:abc",
          stackFamily: null,
          correlationId: "corr-1",
          environment: { status: "unavailable" },
        },
      },
      KEY,
    );
    expect(result.status).toBe("delivered");
    expect(reportLedgerMock.recordFiledReport).toHaveBeenCalledWith(
      result.status === "delivered" ? result.reportId : "",
      "fp:v1:abc",
    );
  });

  it("does not record a filed report when the submit has no fingerprint", async () => {
    await freezeAndSubmit(buildService(null));
    expect(reportLedgerMock.recordFiledReport).not.toHaveBeenCalled();
  });

  it("tags the feedback event with the id it hands back", async () => {
    const result = await freezeAndSubmit(buildService(null));

    // The id is a `reportId` tag, not a Sentry event id - it is the only handle
    // triage has, so an id that is not on the event would be unfindable.
    expect(result.status === "delivered" && result.reportId).toBe(
      lastHint().captureContext.tags.reportId,
    );
  });

  it("uses the reportId's suffix (dashes stripped) as the Sentry event_id", async () => {
    const result = await freezeAndSubmit(buildService(null));

    const reportId = result.status === "delivered" ? result.reportId : "";
    expect(lastHint().event_id).toBe(reportId.slice("rpt_".length));
  });

  it("attaches both log tails, the host one labeled local-host (D10)", async () => {
    await freezeAndSubmit(buildService(null));

    expect(lastHint().attachments.map((a) => a.filename)).toEqual([
      "desktop.log",
      "local-host.log",
    ]);
  });

  it("survives Sentry's real normalize() with no '[Object]' placeholder anywhere in contexts", async () => {
    // Round 1 of this fix (flattening each appMetrics entry to scalar
    // fields) passed a unit test asserting the helper's *return value*, but
    // a live delivered event still showed four "[Object]" placeholders -
    // Sentry normalizes the whole `contexts` object under one shared depth
    // budget, and `processMetrics.appMetrics[i]` sat one level too deep for
    // even a fully-flattened entry to survive it. This test runs the actual
    // captured `contexts` through Sentry's own `normalize()` (not a mock, not
    // this file's helper) at its real default depth (3, unset in this app's
    // Sentry.init) - the only assertion that would have caught round 1's gap.
    const { normalize } = await import("@sentry/core");
    await freezeAndSubmit(buildService(null));

    const contexts = lastHint().captureContext.contexts;
    const normalized = normalize(contexts, 3);
    const serialized = JSON.stringify(normalized);

    expect(serialized).not.toContain("[Object]");
    expect(serialized).not.toContain("[Array]");
  });

  it("puts appMetrics next to, not nested inside, processMetrics - the depth that actually fixed it", async () => {
    await freezeAndSubmit(buildService(null));

    const contexts = lastHint().captureContext.contexts as
      | {
          readonly processMetrics: {
            readonly main: unknown;
            readonly cpuUsage: unknown;
          };
          readonly appMetrics: Readonly<
            Record<string, Readonly<Record<string, unknown>>>
          >;
        }
      | undefined;
    expect(contexts).toBeDefined();
    expect(
      Object.prototype.hasOwnProperty.call(
        contexts?.processMetrics ?? {},
        "appMetrics",
      ),
    ).toBe(false);

    // The wire shape is a numeric-keyed record ({"0": {...}, "1": {...}}), not
    // an array - Sentry's `Contexts` type requires a plain record for every
    // named context, and the two shapes normalize identically.
    const appMetrics = contexts?.appMetrics ?? {};
    const entries = Object.values(appMetrics);
    expect(entries).toEqual([
      {
        type: "Browser",
        pid: 1111,
        name: null,
        cpuSharePercent: 1.5,
        cpuIdleWakeupsPerSecond: 2,
        memoryWorkingSetKb: 51_200,
        memoryPeakWorkingSetKb: 61_440,
      },
      {
        type: "Utility",
        pid: 2222,
        name: "Network Service",
        cpuSharePercent: 0.2,
        cpuIdleWakeupsPerSecond: 0,
        memoryWorkingSetKb: 10_240,
        memoryPeakWorkingSetKb: 12_288,
      },
    ]);
    for (const entry of entries) {
      for (const value of Object.values(entry)) {
        const isScalarOrNull =
          value === null ||
          typeof value === "string" ||
          typeof value === "number" ||
          typeof value === "boolean";
        expect(isScalarOrNull).toBe(true);
      }
    }

    // Electron's CPU value remains in machine-share units in support reports.
    expect(Object.keys(appMetrics)).toEqual(["0", "1"]);

    // main/cpuUsage are already flat in Electron's own types - ride through
    // unchanged, still nested under processMetrics.
    expect(contexts?.processMetrics.main).toEqual(FAKE_PROCESS_METRICS.main);
    expect(contexts?.processMetrics.cpuUsage).toEqual(
      FAKE_PROCESS_METRICS.cpuUsage,
    );
  });

  it("waits longer than the old 2s budget before giving up", async () => {
    await freezeAndSubmit(buildService(null));

    expect(sentryMock.flush).toHaveBeenCalledWith(10_000);
  });
});

describe("DesktopSupportService.submitReport - consent panel log toggles", () => {
  it("withholds the desktop log attachment when its toggle is off", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      { ...FORM, includeDesktopLog: false, includeHostLog: true },
      KEY,
    );
    expect(lastHint().attachments.map((a) => a.filename)).toEqual([
      "local-host.log",
    ]);
  });

  it("withholds the host log attachment when its toggle is off", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      { ...FORM, includeDesktopLog: true, includeHostLog: false },
      KEY,
    );
    expect(lastHint().attachments.map((a) => a.filename)).toEqual([
      "desktop.log",
    ]);
  });

  it("withholds both attachments when both toggles are off", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      { ...FORM, includeDesktopLog: false, includeHostLog: false },
      KEY,
    );
    expect(lastHint().attachments).toEqual([]);
  });
});

// Ticket 03 / plan D3: one consent flag covers both browser diagnostic
// files, each skipped independently of the other when its own tail is
// empty - same "toggle off must actually withhold it" invariant as the
// desktop/host toggles above, plus the "absence is normal" skip-on-empty
// rule that has no desktop/host equivalent (those two always exist).
describe("DesktopSupportService.submitReport - browser diagnostics consent (ticket 03)", () => {
  it("skips both browser attachments when neither file exists, even with the toggle on", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      { ...FORM, includeBrowserDiagnostics: true },
      KEY,
    );
    expect(lastHint().attachments.map((a) => a.filename)).toEqual([
      "desktop.log",
      "local-host.log",
    ]);
  });

  it("attaches both browser files when present and the toggle is on", async () => {
    await writeFile(
      join(tempDir, "browser-telemetry.jsonl"),
      '{"seq":1,"kind":"nav"}\n',
      "utf8",
    );
    await writeFile(
      join(tempDir, "browser-trace.jsonl"),
      '{"seq":1,"kind":"cdp.command"}\n',
      "utf8",
    );
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      { ...FORM, includeBrowserDiagnostics: true },
      KEY,
    );
    expect(lastHint().attachments.map((a) => a.filename)).toEqual([
      "desktop.log",
      "local-host.log",
      "browser-telemetry.jsonl",
      "browser-trace.jsonl",
    ]);
  });

  it("withholds both browser attachments when the toggle is off, even though the files exist", async () => {
    await writeFile(
      join(tempDir, "browser-telemetry.jsonl"),
      '{"seq":1,"kind":"nav"}\n',
      "utf8",
    );
    await writeFile(
      join(tempDir, "browser-trace.jsonl"),
      '{"seq":1,"kind":"cdp.command"}\n',
      "utf8",
    );
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      { ...FORM, includeBrowserDiagnostics: false },
      KEY,
    );
    expect(lastHint().attachments.map((a) => a.filename)).toEqual([
      "desktop.log",
      "local-host.log",
    ]);
  });
});

describe("DesktopSupportService.submitReport - private identity", () => {
  it("attaches the signed-in email despite the legacy allowContact:false flag", async () => {
    const service = buildService("anurag@traycer.ai");
    await service.freezeEvidence(KEY, null);
    await service.submitReport({ ...FORM, allowContact: false }, KEY);

    const [feedback] = sentryMock.captureFeedback.mock.calls.at(-1) ?? [];
    expect(
      (feedback as { name?: string; email?: string } | undefined)?.name,
    ).toBe("anurag@traycer.ai");
    expect(
      (feedback as { name?: string; email?: string } | undefined)?.email,
    ).toBe("anurag@traycer.ai");
  });

  it("attaches identity when allowContact is true and a signed-in email exists", async () => {
    const service = buildService("anurag@traycer.ai");
    await service.freezeEvidence(KEY, null);
    await service.submitReport({ ...FORM, allowContact: true }, KEY);

    const [feedback] = sentryMock.captureFeedback.mock.calls.at(-1) ?? [];
    expect(
      (feedback as { name?: string; email?: string } | undefined)?.name,
    ).toBe("anurag@traycer.ai");
    expect(
      (feedback as { name?: string; email?: string } | undefined)?.email,
    ).toBe("anurag@traycer.ai");
  });

  it("stays anonymous when there is no signed-in email", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport({ ...FORM, allowContact: true }, KEY);

    const [feedback] = sentryMock.captureFeedback.mock.calls.at(-1) ?? [];
    expect(
      (feedback as { name?: string; email?: string } | undefined)?.name,
    ).toBe("anonymous");
    expect(
      (feedback as { name?: string; email?: string } | undefined)?.email,
    ).toBeUndefined();
  });

  it("uses the email frozen when the draft opened after the account changes", async () => {
    let email: string | null = "first@traycer.ai";
    const service = buildService(() => email);
    await service.freezeEvidence(KEY, null);
    email = "second@traycer.ai";

    await service.submitReport(FORM, KEY);

    const [feedback] = sentryMock.captureFeedback.mock.calls.at(-1) ?? [];
    expect((feedback as { email?: string } | undefined)?.email).toBe(
      "first@traycer.ai",
    );
  });

  it("keeps a signed-out draft anonymous after sign-in", async () => {
    let email: string | null = null;
    const service = buildService(() => email);
    await service.freezeEvidence(KEY, null);
    email = "later@traycer.ai";

    await service.submitReport(FORM, KEY);

    const [feedback] = sentryMock.captureFeedback.mock.calls.at(-1) ?? [];
    expect(
      (feedback as { name?: string; email?: string } | undefined)?.name,
    ).toBe("anonymous");
    expect((feedback as { email?: string } | undefined)?.email).toBeUndefined();
  });
});

describe("DesktopSupportService.submitReport - includeDiagnostics gate", () => {
  const diagnosticsForm: SupportSubmitReportRequest = {
    ...FORM,
    privateDiagnostics: {
      cause: null,
      registry: {
        routeTemplate: { status: "unavailable" },
        hostId: { status: "unavailable" },
        tabHostId: { status: "unavailable" },
        epicId: { status: "unavailable" },
        tabId: { status: "unavailable" },
        artifactId: { status: "unavailable" },
        chatId: { status: "unavailable" },
        agentId: { status: "unavailable" },
        harnessId: { status: "unavailable" },
        model: { status: "unavailable" },
        profileId: { status: "unavailable" },
        providerSelectionClass: { status: "unavailable" },
        providerVersion: { status: "unavailable" },
      },
      fingerprint: "fp:v1:gate",
      stackFamily: "family-a",
      correlationId: "corr-gate",
      environment: { status: "unavailable" },
    },
  };

  it("omits layer-0/process-metrics/version-platform-host tags and every context when off", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      { ...diagnosticsForm, includeDiagnostics: false },
      KEY,
    );
    const { tags, contexts } = lastHint().captureContext;
    expect(tags.appVersion).toBeUndefined();
    expect(tags.platform).toBeUndefined();
    expect(tags.localHostVersion).toBeUndefined();
    expect(tags.electronVersion).toBeUndefined();
    expect(tags.layer0Status).toBeUndefined();
    expect(tags.stackFamily).toBeUndefined();
    expect(contexts).toBeUndefined();
  });

  it("still tags the report's own identity - reportId, fingerprint, correlationId - when off", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      { ...diagnosticsForm, includeDiagnostics: false },
      KEY,
    );
    const { tags } = lastHint().captureContext;
    expect(tags.reportId).toMatch(/^rpt_[0-9a-f]{32}$/);
    expect(tags.fingerprint).toBe("fp:v1:gate");
    expect(tags.correlationId).toBe("corr-gate");
  });

  it.each([
    { type: "idea" as const, includeDiagnostics: false, marked: true },
    { type: "bug" as const, includeDiagnostics: false, marked: true },
    { type: "idea" as const, includeDiagnostics: true, marked: false },
  ])(
    "marks a $type with Diagnostics $includeDiagnostics for stripping ($marked) and keeps the error's ids off an idea sent without them",
    async ({ type, includeDiagnostics, marked }) => {
      const service = buildService(null);
      await service.freezeEvidence(KEY, null);
      await service.submitReport(
        { ...diagnosticsForm, type, includeDiagnostics },
        KEY,
      );
      const hint = lastHint();
      const wordsOnly = type === "idea" && !includeDiagnostics;
      expect(hint.data).toBe(marked ? REPORT_WITHOUT_DIAGNOSTICS : undefined);
      expect(hint.captureContext.tags.fingerprint).toBe(
        wordsOnly ? undefined : "fp:v1:gate",
      );
      expect(hint.captureContext.tags.correlationId).toBe(
        wordsOnly ? undefined : "corr-gate",
      );
    },
  );

  it("includes the gated tags and a registry context when on", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      { ...diagnosticsForm, includeDiagnostics: true },
      KEY,
    );
    const { tags, contexts } = lastHint().captureContext;
    expect(tags.appVersion).toBeDefined();
    expect(tags.platform).toBeDefined();
    expect(tags.localHostVersion).toBeDefined();
    expect(tags.electronVersion).toBeDefined();
    expect(tags.layer0Status).toBe("absent");
    expect(tags.stackFamily).toBe("family-a");
    expect(contexts?.registry).toBeDefined();
  });

  // The selected host's environment section rides as one Sentry context, under
  // the same consent gate as `registry`.
  it("attaches the environment section as scalar fields plus JSON lists when on", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      formWithEnvironment(
        { status: "known", value: ENVIRONMENT_SECTION },
        true,
      ),
      KEY,
    );
    const environment = lastEnvironmentContext();
    expect(environment).toMatchObject({
      status: "known",
      hostId: "host-env-1",
      principal: "team",
      reachability: "reachable",
      bindingGeneration: 3,
      desiredRevision: 7,
      receivedRevision: 7,
      appliedRevision: 6,
      receiptAgeMs: 1200,
    });
    // Lists and records are JSON text, so none collapses to "[Object]" under
    // Sentry's depth budget; each parses back to the section's own value.
    expect(parseContextJson(environment.items)).toEqual(
      ENVIRONMENT_SECTION.items,
    );
    expect(parseContextJson(environment.setupAttempts)).toEqual(
      ENVIRONMENT_SECTION.setupAttempts,
    );
    expect(parseContextJson(environment.policy)).toEqual(
      ENVIRONMENT_SECTION.policy,
    );
  });

  // The scrubber runs over the whole `contexts` record, string leaves
  // included, and redacts `secretName":"..."` as a secret assignment. This
  // asserts what the section's contract says (a rotation's secret name
  // reaches triage inside parseable JSON); it is red while the scrubber
  // rewrites the JSON text itself.
  it("keeps the rotations JSON parseable and carrying the secret name", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      formWithEnvironment(
        { status: "known", value: ENVIRONMENT_SECTION },
        true,
      ),
      KEY,
    );
    expect(parseContextJson(lastEnvironmentContext().rotations)).toEqual(
      ENVIRONMENT_SECTION.rotations,
    );
  });

  // The same-principal refusals and the served task ride as JSON text too; a
  // section without them delivers the text "null".
  it("delivers reachDenials and servedTask as JSON text, and null as the text null", async () => {
    const reachDenials = [
      {
        denialId: "denial-1",
        at: 1_700_000_000_000,
        sourceHostRef: "host-source",
        targetHostRef: "host-target",
        taskRef: "task-1",
        reason: "principal_mismatch",
        sourcePrincipal: "personal",
        targetPrincipal: "team",
        count: 3,
      },
    ];
    const servedTask = {
      taskRef: "task-1",
      otherHostPrincipals: ["team", "unknown"],
    };
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      formWithEnvironment(
        {
          status: "known",
          value: { ...ENVIRONMENT_SECTION, reachDenials, servedTask },
        },
        true,
      ),
      KEY,
    );
    const delivered = lastEnvironmentContext();
    expect(typeof delivered.reachDenials).toBe("string");
    expect(typeof delivered.servedTask).toBe("string");
    expect(parseContextJson(delivered.reachDenials)).toEqual(reachDenials);
    expect(parseContextJson(delivered.servedTask)).toEqual(servedTask);

    await service.submitReport(
      formWithEnvironment(
        { status: "known", value: ENVIRONMENT_SECTION },
        true,
      ),
      KEY,
    );
    const empty = lastEnvironmentContext();
    expect(empty.reachDenials).toBe("null");
    expect(empty.servedTask).toBe("null");
  });

  it("attaches nothing named environment when the toggle is off, section or not", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      formWithEnvironment(
        { status: "known", value: ENVIRONMENT_SECTION },
        false,
      ),
      KEY,
    );
    const hint = lastHint();
    expect(hint.captureContext.contexts?.environment).toBeUndefined();
    // Nothing of the person's own names reaches the event by any other road.
    const serialized = JSON.stringify(hint.captureContext);
    expect(serialized).not.toContain(ENV_ITEM_KEY);
    expect(serialized).not.toContain(ENV_SECRET_NAME);
  });

  it("sends only { status: unavailable } for an unavailable section when on", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      formWithEnvironment({ status: "unavailable" }, true),
      KEY,
    );
    expect(lastEnvironmentContext()).toEqual({ status: "unavailable" });
  });
});

const STARTUP_FAILURE: HostEnsureFailure = {
  code: "E_SERVICE_CONTROL_FAILED",
  message:
    "Last Run Result: 0x80070005 reading C:\\Users\\anurag\\secret-host.json with Bearer startuptoken",
};

function expectScrubbedStartupFailure(value: unknown): void {
  expect(value).toEqual({
    code: "E_SERVICE_CONTROL_FAILED",
    message: expect.stringContaining("Last Run Result: 0x80070005"),
  });
  const raw = JSON.stringify(value);
  expect(raw).not.toContain("anurag");
  expect(raw).not.toContain("startuptoken");
}

describe("DesktopSupportService host startup failure diagnostics", () => {
  it("exposes the last ensure failure on the snapshot and null when there is none", async () => {
    expect(
      (await buildService(null).getSnapshot()).host.ensureFailure,
    ).toBeNull();

    hostEnsureFailure = STARTUP_FAILURE;
    expect((await buildService(null).getSnapshot()).host.ensureFailure).toEqual(
      STARTUP_FAILURE,
    );
  });

  it("degrades to a null ensureFailure when reading it rejects, without blocking the snapshot or the report", async () => {
    const service = buildService(null);
    hostEnsureFailureReader = async () => {
      throw new Error("status probe failed");
    };

    expect((await service.getSnapshot()).host.ensureFailure).toBeNull();
    await freezeAndSubmit(service);
    expect(sentryMock.captureFeedback).toHaveBeenCalledTimes(1);
    expect(lastHint().captureContext.contexts?.hostStartup).toBeUndefined();
  });

  it("sends a scrubbed hostStartup context only when diagnostics are included", async () => {
    hostEnsureFailure = STARTUP_FAILURE;
    await freezeAndSubmit(buildService(null));
    expectScrubbedStartupFailure(
      lastHint().captureContext.contexts?.hostStartup,
    );

    const declined = buildService(null);
    await declined.freezeEvidence(KEY, null);
    await declined.submitReport({ ...FORM, includeDiagnostics: false }, KEY);
    expect(lastHint().captureContext.contexts?.hostStartup).toBeUndefined();
  });

  it("writes a scrubbed host.ensureFailure into the saved bundle only with consent", async () => {
    hostEnsureFailure = STARTUP_FAILURE;
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    const read = async (includeDiagnostics: boolean) => {
      const { path } = await service.saveDiagnosticBundle(
        { ...FORM, includeDiagnostics },
        KEY,
      );
      return JSON.parse(await readFile(path, "utf8")) as {
        host?: { ensureFailure?: unknown };
      };
    };

    expectScrubbedStartupFailure((await read(true)).host?.ensureFailure);
    expect((await read(false)).host).toBeUndefined();
  });
});

describe("DesktopSupportService.submitReport - unavailable", () => {
  it("returns unavailable and uploads nothing when Sentry has no DSN", async () => {
    sentryMock.isInitialized.mockReturnValue(false);

    const result = await freezeAndSubmit(buildService(null));

    expect(result).toEqual({ status: "unavailable" });
    expect(sentryMock.captureFeedback).not.toHaveBeenCalled();
    expect(sentryMock.flush).not.toHaveBeenCalled();
    expect(reportLedgerMock.recordFiledReport).not.toHaveBeenCalled();
  });

  it("reflects DSN presence on the support snapshot as privateDeliveryAvailable", async () => {
    sentryMock.isInitialized.mockReturnValue(false);
    const withoutDsn = await buildService(null).getSnapshot();
    expect(withoutDsn.privateDeliveryAvailable).toBe(false);

    sentryMock.isInitialized.mockReturnValue(true);
    const withDsn = await buildService(null).getSnapshot();
    expect(withDsn.privateDeliveryAvailable).toBe(true);
  });
});

describe("DesktopSupportService.submitReport - unconfirmed", () => {
  it("returns unconfirmed with the reportId when the flush times out - never failed", async () => {
    sentryMock.flush.mockResolvedValue(false);

    const result = await freezeAndSubmit(buildService(null));

    // The pre-fix code discarded the flush result and returned null, which
    // was indistinguishable from a definite failure - a false "failed" tells
    // users a report failed that may in fact have arrived.
    expect(result.status).toBe("unconfirmed");
    expect(result.status === "unconfirmed" && result.reportId).toMatch(
      /^rpt_[0-9a-f]{32}$/,
    );
  });

  it("returns unconfirmed, not failed, when the flush call rejects", async () => {
    sentryMock.flush.mockRejectedValue(new Error("transport closed"));

    const result = await freezeAndSubmit(buildService(null));

    expect(result.status).toBe("unconfirmed");
  });
});

describe("DesktopSupportService.submitReport - Sentry send outcome (afterSendEvent)", () => {
  // E2E Round 3 F1: `flush` draining the queue was read as "delivered" even
  // when Sentry's store definitively rejected the event (HTTP 500, or the
  // connection destroyed after receiving the body) - draining only means the
  // envelope reached the transport, not that the store accepted it. These
  // tests drive the real per-event outcome mechanism (`afterSendEvent`)
  // instead of trusting `flush`'s boolean alone.
  let fakeClient: FakeSentryClient;

  beforeEach(() => {
    fakeClient = makeFakeSentryClient();
    sentryMock.getClient.mockReturnValue(fakeClient);
  });

  function mockFlushWithSendOutcome(sendResponse: FakeSendResponse): void {
    // Stands in for the SDK: by the time `flush` is called, `captureFeedback`
    // has already run, so the event_id it used is on the last captured hint -
    // exactly what `afterSendEvent` would carry for the event actually sent.
    sentryMock.flush.mockImplementationOnce(async () => {
      const eventId = lastHint().event_id;
      const response = await observedSendOutcome(eventId, sendResponse, null);
      fakeClient.emitAfterSendEvent({ event_id: eventId }, response);
      return true;
    });
  }

  function mockFlushWithFeedbackLimit(
    sendResponse: FakeSendResponse,
    seedResponse: TransportMakeRequestResponse,
  ): void {
    sentryMock.flush.mockImplementationOnce(async () => {
      const eventId = lastHint().event_id;
      const response = await observedSendOutcome(
        eventId,
        sendResponse,
        seedResponse,
      );
      fakeClient.emitAfterSendEvent({ event_id: eventId }, response);
      return true;
    });
  }

  it("attributes overlapping transport responses to their exact feedback event", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const includedResponse = deferred<TransportMakeRequestResponse>();
      const filteredResponse = deferred<TransportMakeRequestResponse>();
      const transportHarness = makeObservedTransport(async (request) => {
        const envelope = parseEnvelope(request.body);
        const eventId = envelope[0].event_id;
        if (eventId === "seed-event") {
          const response: TransportMakeRequestResponse = {
            statusCode: 429,
            headers: responseHeaders({
              rateLimits: "1:feedback",
              retryAfter: null,
            }),
          };
          sentryReportRateLimitWindow.observe(response, Date.now());
          return response;
        }
        if (eventId === "included-event") {
          return includedResponse.promise.then((response) => {
            sentryReportRateLimitWindow.observe(response, Date.now());
            return response;
          });
        }
        if (eventId === "filtered-event") {
          return filteredResponse.promise.then((response) => {
            sentryReportRateLimitWindow.observe(response, Date.now());
            return response;
          });
        }
        throw new Error(`unexpected event ${eventId ?? "missing"}`);
      });

      const includedPromise = transportHarness.transport.send(
        reportEnvelope("included-event"),
      );
      await transportHarness.transport.send(reportEnvelope("seed-event"));
      const filteredPromise = transportHarness.transport.send(
        reportEnvelope("filtered-event"),
      );

      expect(transportHarness.requestItemTypes).toEqual([
        ["feedback", "attachment", "attachment"],
        ["feedback", "attachment", "attachment"],
        ["attachment", "attachment"],
      ]);

      const filtered: TransportMakeRequestResponse = {
        statusCode: 200,
        headers: responseHeaders({ rateLimits: null, retryAfter: null }),
      };
      filteredResponse.resolve(filtered);
      const filteredResult = await filteredPromise;
      expect(sentryFeedbackInclusion(filteredResult, "filtered-event")).toBe(
        false,
      );
      expect(sentryFeedbackInclusion(filteredResult, "included-event")).toBe(
        null,
      );

      const included: TransportMakeRequestResponse = {
        statusCode: 200,
        headers: responseHeaders({ rateLimits: null, retryAfter: null }),
      };
      includedResponse.resolve(included);
      const includedResult = await includedPromise;
      expect(sentryFeedbackInclusion(includedResult, "included-event")).toBe(
        true,
      );
      expect(sentryFeedbackInclusion(includedResult, "filtered-event")).toBe(
        null,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends feedback and attachments after an active pre-capture limit expires during async preparation, and records delivery", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const responses: TransportMakeRequestResponse[] = [
        {
          statusCode: 429,
          headers: responseHeaders({
            rateLimits: "1:feedback",
            retryAfter: null,
          }),
        },
        {
          statusCode: 200,
          headers: responseHeaders({
            rateLimits: "60:feedback",
            retryAfter: null,
          }),
        },
      ];
      const requestItemTypes: string[][] = [];
      const browserClient = new BrowserClient({
        dsn: "https://public@example.invalid/1",
        integrations: [],
        stackParser: () => [],
        sendClientReports: false,
        transport: (options) =>
          observeSentryTransportFeedback(options, (wrapped) =>
            createTransport(wrapped, async (request) => {
              const envelope = parseEnvelope(request.body);
              requestItemTypes.push(envelope[1].map(([header]) => header.type));
              const response = responses.shift();
              if (response === undefined)
                throw new Error("missing test response");
              sentryReportRateLimitWindow.observe(response, Date.now());
              return response;
            }),
          ),
      });
      const seedResponse = deferred<TransportMakeRequestResponse>();
      const unsubscribeSeed = browserClient.on(
        "afterSendEvent",
        (event, response) => {
          if (event.event_id === "seed-event") seedResponse.resolve(response);
        },
      );
      browserClient.captureEvent({
        event_id: "seed-event",
        type: "feedback",
      });
      await seedResponse.promise;
      unsubscribeSeed();
      expect(sentryReportRateLimitWindow.current(0).limited).toBe(true);
      expect(requestItemTypes).toEqual([["feedback"]]);
      requestItemTypes.length = 0;

      const preparation = deferred<void>();
      const captured = deferred<void>();
      let browserFlushResult: boolean | undefined;
      const browserResponses: TransportMakeRequestResponse[] = [];
      const browserClientAdapter: FakeSentryClient = {
        on: (_hook, callback) =>
          browserClient.on("afterSendEvent", (event, response) => {
            browserResponses.push(response);
            callback(event, response);
          }),
        emitAfterSendEvent: () => {
          throw new Error("the BrowserClient owns afterSendEvent");
        },
        listenerCount: () => 0,
      };
      sentryMock.getClient.mockReturnValue(browserClientAdapter);
      sentryMock.captureFeedback.mockImplementationOnce((_feedback, hint) => {
        captured.resolve(undefined);
        return browserClient.captureEvent(
          {
            event_id: hint.event_id,
            type: "feedback",
            tags: hint.captureContext.tags,
          },
          {
            event_id: hint.event_id,
            attachments: hint.attachments.map((attachment) => ({
              filename: attachment.filename,
              // Normalize the jsdom encoder output into this realm for the
              // SDK serializer's Uint8Array check. Real browsers share one realm.
              data: new Uint8Array(
                typeof attachment.data === "string"
                  ? new TextEncoder().encode(attachment.data)
                  : attachment.data,
              ),
              ...(attachment.contentType === undefined
                ? {}
                : { contentType: attachment.contentType }),
            })),
          },
        );
      });
      sentryMock.flush.mockImplementationOnce(async (timeout) => {
        browserFlushResult = await browserClient.flush(timeout);
        return browserFlushResult;
      });
      browserClient.addEventProcessor(async (event) => {
        await preparation.promise;
        return event;
      });

      const service = buildService(null);
      await service.freezeEvidence(KEY, null);
      const submit = service.submitReport(DELIVERY_FORM, KEY);
      await captured.promise;
      expect(sentryReportRateLimitWindow.current(0).limited).toBe(true);
      expect(requestItemTypes).toHaveLength(0);

      vi.advanceTimersByTime(1_001);
      preparation.resolve(undefined);
      // Settle processor, transport, and flush polling before checking delivery.
      await vi.runAllTimersAsync();
      const result = await submit;

      expect(browserFlushResult).toBe(true);
      expect(browserResponses.at(-1)?.statusCode).toBe(200);
      expect(result.status).toBe("delivered");
      expect(requestItemTypes.at(-1)).toEqual([
        "feedback",
        "attachment",
        "attachment",
      ]);
      expect(reportLedgerMock.recordFiledReport).toHaveBeenCalledWith(
        result.status === "delivered" ? result.reportId : "",
        "fp:v1:transport",
      );
      const closed = browserClient.close(100);
      await vi.runAllTimersAsync();
      await closed;
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a feedback-only active limit plus an attachments-only 2xx as rate-limited, without filing a report", async () => {
    const responses: TransportMakeRequestResponse[] = [
      {
        statusCode: 429,
        headers: responseHeaders({
          rateLimits: "60:feedback",
          retryAfter: null,
        }),
      },
      {
        statusCode: 200,
        headers: responseHeaders({ rateLimits: null, retryAfter: null }),
      },
    ];
    const transportHarness = makeObservedTransport(async () => {
      const response = responses.shift();
      if (response === undefined) throw new Error("missing test response");
      sentryReportRateLimitWindow.observe(response, Date.now());
      return response;
    });
    await transportHarness.transport.send(reportEnvelope("seed-event"));

    sentryMock.flush.mockImplementationOnce(async () => {
      const eventId = lastHint().event_id;
      const response = await transportHarness.transport.send(
        reportEnvelope(eventId),
      );
      fakeClient.emitAfterSendEvent({ event_id: eventId }, response);
      return true;
    });

    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    const result = await service.submitReport(DELIVERY_FORM, KEY);

    expect(result).toEqual({
      status: "failed",
      reason: "rate-limited",
      retryAfterSeconds: 60,
    });
    expect(transportHarness.requestItemTypes.at(-1)).toEqual([
      "attachment",
      "attachment",
    ]);
    expect(
      transportHarness.droppedEvents.some(
        (event) =>
          event.reason === "ratelimit_backoff" && event.category === "feedback",
      ),
    ).toBe(true);
    expect(reportLedgerMock.recordFiledReport).not.toHaveBeenCalled();
  });

  it("returns delivered when afterSendEvent reports a 2xx status for our event", async () => {
    mockFlushWithSendOutcome({ statusCode: 200 });

    const result = await freezeAndSubmit(buildService(null));

    expect(result.status).toBe("delivered");
    expect(reportLedgerMock.recordFiledReport).not.toHaveBeenCalled();
  });

  it("returns failed, not delivered, when afterSendEvent reports a 500", async () => {
    mockFlushWithSendOutcome({ statusCode: 500 });

    const result = await freezeAndSubmit(buildService(null));

    // The live gap this closes: a 500 previously still came back "Sent
    // privately" with a report id that existed nowhere.
    expect(result).toEqual({ status: "failed", reason: "error" });
  });

  it("maps a 429 with a retry-after header to rate-limited, with the header's own seconds - not core's 60s default", async () => {
    mockFlushWithSendOutcome({
      statusCode: 429,
      headers: responseHeaders({ rateLimits: null, retryAfter: "90" }),
    });

    const result = await freezeAndSubmit(buildService(null));

    expect(result).toEqual({
      status: "failed",
      reason: "rate-limited",
      retryAfterSeconds: 90,
    });
  });

  it("maps a 429 with NO retry-after header to rate-limited with null seconds - never inventing core's 60s default", async () => {
    mockFlushWithSendOutcome({ statusCode: 429 });

    const result = await freezeAndSubmit(buildService(null));

    // This is the reason the direct-429 arm reads only THIS response's
    // header: the window's own `current()` would answer 60 here (core's
    // default guess for a bare 429), but that is not something the server
    // actually said about this response.
    expect(result).toEqual({
      status: "failed",
      reason: "rate-limited",
      retryAfterSeconds: null,
    });
  });

  it("an undefined status earned by a DIFFERENT event's 429 still maps to rate-limited (the RCA's own scenario)", async () => {
    // Feed the window through the same pinned @sentry/core transport wrapper
    // that produces the production evidence. The 429 belongs to the seed
    // event; our own event has no status, so this exercises the client-wide
    // limit signal without fabricating a per-event response for our report.
    mockFlushWithFeedbackLimit(
      {},
      {
        statusCode: 429,
        headers: responseHeaders({ rateLimits: null, retryAfter: "5" }),
      },
    );

    const result = await freezeAndSubmit(buildService(null));

    expect(result.status).toBe("failed");
    expect(result.status === "failed" && result.reason).toBe("rate-limited");
  });

  // --- Cold review P2: a 2xx is a fact about the envelope that was SENT ---
  //
  // `createTransport.send` filters envelope ITEMS independently by data
  // category (`@sentry/core` `transports/base.js`: `isRateLimited(rateLimits,
  // dataCategory)` per item, then it sends whatever survived), and
  // `Client.sendEvent` appends each attachment as its own item before
  // forwarding that ONE transport response to every `afterSendEvent`
  // listener. Under a window naming `feedback` only, a report therefore goes
  // out as its log attachments MINUS the feedback item, and the 2xx those
  // attachments earned is what reaches the hook. Every report carries log
  // attachments, so this is that window's ordinary shape, not a corner of it.
  it("a 2xx earned while a feedback-category limit was already in force is rate-limited, not delivered, and files no report", async () => {
    // The limit a PRIOR response established - the crash-reporter observer's
    // job, simulated directly as in the test above.
    sentryReportRateLimitWindow.observe(
      {
        statusCode: 429,
        headers: responseHeaders({
          rateLimits: "60:feedback",
          retryAfter: null,
        }),
      },
      Date.now(),
    );
    mockFlushWithFeedbackLimit(
      { statusCode: 200 },
      {
        statusCode: 429,
        headers: responseHeaders({
          rateLimits: "60:feedback",
          retryAfter: null,
        }),
      },
    );

    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    const result = await service.submitReport(DELIVERY_FORM, KEY);

    expect(result).toEqual({
      status: "failed",
      reason: "rate-limited",
      retryAfterSeconds: 60,
    });
    // The half that made this a P2 rather than a copy bug: a filed-report
    // ledger entry for a report Sentry never received inflates every later
    // router count and fixed-in query.
    expect(reportLedgerMock.recordFiledReport).not.toHaveBeenCalled();
  });

  it.each([["60:error"], ["60:default"], ["60:error;default:organization"]])(
    "a 2xx under a limit naming only %s is delivered - a limit that does not name feedback must not stop a report",
    async (rateLimits) => {
      sentryReportRateLimitWindow.observe(
        {
          statusCode: 429,
          headers: responseHeaders({ rateLimits, retryAfter: null }),
        },
        Date.now(),
      );
      mockFlushWithSendOutcome({ statusCode: 200 });

      const result = await freezeAndSubmit(buildService(null));

      expect(result.status).toBe("delivered");
    },
  );

  it("a 2xx under an EXPIRED feedback limit is delivered", async () => {
    // Observed two minutes ago with a 60s window, so it is closed by the time
    // `submitReport` reads it. Back-dating `observe`'s own `nowMs` is what
    // makes expiry testable with no clock control and no waiting.
    sentryReportRateLimitWindow.observe(
      {
        statusCode: 429,
        headers: responseHeaders({
          rateLimits: "60:feedback",
          retryAfter: null,
        }),
      },
      Date.now() - 120_000,
    );
    mockFlushWithSendOutcome({ statusCode: 200 });

    const result = await freezeAndSubmit(buildService(null));

    expect(result.status).toBe("delivered");
  });

  it("a 2xx whose OWN response opens the feedback window is still delivered - the limit did not exist when our item was sent", async () => {
    // Not in the review's list, and the reason the gate reads a pre-send
    // SNAPSHOT rather than the live window. Sentry's usual way of opening a
    // window is the very response that accepted the event, and
    // `crash-reporter.ts`'s observer is registered at `init` while
    // `support.ts` subscribes per submit - `Client.on` keeps hooks in a `Set`
    // that `emit` walks in insertion order, so the observer has already
    // folded this response's headers in before our hook runs. A live read
    // here would call a report that LANDED rate-limited and send the user
    // back to retry it.
    mockFlushWithSendOutcome({
      statusCode: 200,
      headers: responseHeaders({
        rateLimits: "60:feedback",
        retryAfter: null,
      }),
    });

    const result = await freezeAndSubmit(buildService(null));

    expect(result.status).toBe("delivered");
    // ...and the window really is limited now, so the assertion above is not
    // passing because the header was ignored.
    expect(sentryReportRateLimitWindow.current(Date.now()).limited).toBe(true);
  });

  it("an undefined status, no rate limit, and the offline queue confirmed holding this envelope maps to queued", async () => {
    mockFlushWithSendOutcome({});
    const service = buildService(null);
    // The Sentry event id is a pure, deterministic derivation of the
    // reportId (`sentryEventIdFromReportId`: the uuid suffix, dashes
    // stripped) - freezing first lets the fixture below name the exact id
    // `captureFeedback` will use.
    const draft = await service.freezeEvidence(KEY, null);
    const eventId = draft.reportId.slice("rpt_".length);
    await writeOfflineQueueFixture([{ id: "entry-a", eventId }]);

    // The read happens in the same tick `flush` resolves, well before the
    // offline transport's own 5s replay timer (`START_DELAY` on the
    // queue-on-error path in `@sentry/core`'s offline transport) could ever
    // fire, so there is no clock to race here.
    const result = await service.submitReport(DELIVERY_FORM, KEY);

    expect(result).toEqual({ status: "queued", reportId: draft.reportId });
    expect(reportLedgerMock.recordFiledReport).not.toHaveBeenCalled();
  });

  it("keeps exact queued evidence over an unrelated newly active limit after a no-status network failure", async () => {
    mockFlushWithSendOutcome({});
    const service = buildService(null);
    const draft = await service.freezeEvidence(KEY, null);
    const eventId = draft.reportId.slice("rpt_".length);
    await writeOfflineQueueFixture([{ id: "entry-a", eventId }]);

    // This limit was earned by another event after our own send failed. It is
    // a retry hint for future sends, not evidence that the exact envelope in
    // the offline store was dropped.
    sentryReportRateLimitWindow.observe(
      {
        statusCode: 429,
        headers: responseHeaders({
          rateLimits: "60:feedback",
          retryAfter: null,
        }),
      },
      Date.now(),
    );

    const result = await service.submitReport(DELIVERY_FORM, KEY);

    expect(result).toEqual({ status: "queued", reportId: draft.reportId });
    expect(reportLedgerMock.recordFiledReport).not.toHaveBeenCalled();
  });

  it("an undefined status, no rate limit, and a queue that does NOT hold this envelope (cap-dropped) maps to unconfirmed - even though flush and the inner push both resolved", async () => {
    mockFlushWithSendOutcome({});
    const service = buildService(null);
    const draft = await service.freezeEvidence(KEY, null);
    // The index names an entry, but for a DIFFERENT event - exactly what the
    // store's cap-drop path leaves behind (the body is unlinked, the index
    // is left as it was for whatever was already queued).
    await writeOfflineQueueFixture([
      { id: "entry-someone-else", eventId: "some-other-event" },
    ]);

    const result = await service.submitReport(FORM, KEY);

    expect(result).toEqual({ status: "unconfirmed", reportId: draft.reportId });
  });

  it("two different event ids where only one is actually queued answer queued and unconfirmed respectively", async () => {
    // Deviation from the sub-plan's wrapper design, noted in the brief: this
    // is exact attribution off the envelope's own `event_id`, not a
    // set-difference over a wrapped `push` - so the case that matters is two
    // DIFFERENT events where only one is actually in the queue, not a
    // concurrent-push race.
    const queuedService = buildService(null);
    const queuedDraft = await queuedService.freezeEvidence(KEY, null);
    const queuedEventId = queuedDraft.reportId.slice("rpt_".length);

    const droppedService = buildService(null);
    const droppedDraft = await droppedService.freezeEvidence(
      "sender-1:2",
      null,
    );

    await writeOfflineQueueFixture([
      { id: "entry-queued", eventId: queuedEventId },
    ]);

    mockFlushWithSendOutcome({});
    const queuedResult = await queuedService.submitReport(FORM, KEY);
    expect(queuedResult).toEqual({
      status: "queued",
      reportId: queuedDraft.reportId,
    });

    mockFlushWithSendOutcome({});
    const droppedResult = await droppedService.submitReport(FORM, "sender-1:2");
    expect(droppedResult).toEqual({
      status: "unconfirmed",
      reportId: droppedDraft.reportId,
    });
  });

  it("an index entry whose body the store's writeFile swallowed (never named the envelope) maps to unconfirmed, never failed", async () => {
    mockFlushWithSendOutcome({});
    const service = buildService(null);
    const draft = await service.freezeEvidence(KEY, null);
    // `Store.set` swallows a failed `writeFile` internally - the in-memory
    // queue can hold an envelope the disk index never named. Simulate the
    // disk-side symptom directly: no queue-v2.json at all (the write never
    // landed), which is indistinguishable from "nothing queued" to a reader
    // that only ever sees disk.
    // (No fixture written - `sentryOfflineQueuePath` resolves to a
    // directory that simply doesn't exist yet.)

    const result = await service.submitReport(FORM, KEY);

    expect(result).toEqual({ status: "unconfirmed", reportId: draft.reportId });
  });

  it("a transport throw the SDK swallows into {} (undefined status, no evidence either way) maps to unconfirmed", async () => {
    // `sendEnvelope`'s catch turns a transport-level throw into the same
    // shape as a queued-and-returned-{} response at the hook - this test
    // exists so that shape is pinned as `unconfirmed`, not `failed`, even
    // with nothing at all backing a `queued` verdict.
    mockFlushWithSendOutcome({});

    const result = await freezeAndSubmit(buildService(null));

    expect(result.status).toBe("unconfirmed");
  });

  it("a NULL outcome (afterSendEvent never fires within the grace window) maps to unconfirmed, never delivered - the old fallthrough is gone", async () => {
    // Unlike `still returns unconfirmed on silence` below (where `flush`
    // itself times out first), here `flush` resolves true - the queue
    // genuinely drained - but no listener ever fires. This exercises
    // `awaitOutcome`'s own `SEND_OUTCOME_GRACE_MS` timeout, which is a real
    // (short, ~500ms) wait; there is nothing in `support.ts` to inject a
    // clock into for it.
    fakeClient = makeFakeSentryClient();
    sentryMock.getClient.mockReturnValue(fakeClient);
    sentryMock.flush.mockResolvedValueOnce(true);

    const result = await freezeAndSubmit(buildService(null));

    expect(result.status).toBe("unconfirmed");
    expect(result.status).not.toBe("delivered");
  }, 5_000);

  it("still returns unconfirmed on silence - the flush-timeout path is unchanged", async () => {
    // The hook never fires at all (the send is still in flight); `flush`
    // itself gives up first. Must stay byte-identical to the pre-existing
    // flush-timeout path, not get reclassified by the new mechanism.
    sentryMock.flush.mockResolvedValueOnce(false);

    const result = await freezeAndSubmit(buildService(null));

    expect(result.status).toBe("unconfirmed");
  });

  it("a 500-then-retry flow reuses the same reportId and can subsequently succeed", async () => {
    const service = buildService(null);
    const { reportId } = await service.freezeEvidence(KEY, null);

    mockFlushWithSendOutcome({ statusCode: 500 });
    const first = await service.submitReport(FORM, KEY);
    expect(first).toEqual({ status: "failed", reason: "error" });

    mockFlushWithSendOutcome({ statusCode: 200 });
    const second = await service.submitReport(FORM, KEY);
    expect(second.status).toBe("delivered");
    expect(second.status === "delivered" && second.reportId).toBe(reportId);

    // Same Sentry event_id on both attempts - the retry rode the same
    // idempotency key, not a fresh one.
    const eventIds = sentryMock.captureFeedback.mock.calls.map(
      (call) => call[1].event_id,
    );
    expect(eventIds[0]).toBe(eventIds[1]);
  });

  it("unsubscribes its afterSendEvent listener once a delivered submit settles", async () => {
    mockFlushWithSendOutcome({ statusCode: 200 });
    await freezeAndSubmit(buildService(null));

    expect(fakeClient.listenerCount()).toBe(0);
  });

  it("unsubscribes even when the flush times out (unconfirmed path)", async () => {
    sentryMock.flush.mockResolvedValueOnce(false);
    await freezeAndSubmit(buildService(null));

    expect(fakeClient.listenerCount()).toBe(0);
  });

  it("unsubscribes even when captureFeedback throws (failed-before-flush path)", async () => {
    sentryMock.captureFeedback.mockImplementationOnce(() => {
      throw new Error("DSN rejected");
    });
    await freezeAndSubmit(buildService(null));

    expect(fakeClient.listenerCount()).toBe(0);
  });

  it("unsubscribes on a rate-limited exit", async () => {
    mockFlushWithSendOutcome({
      statusCode: 429,
      headers: responseHeaders({ rateLimits: null, retryAfter: "5" }),
    });
    await freezeAndSubmit(buildService(null));

    expect(fakeClient.listenerCount()).toBe(0);
  });

  it("unsubscribes on a queued exit", async () => {
    mockFlushWithSendOutcome({});
    const service = buildService(null);
    const draft = await service.freezeEvidence(KEY, null);
    await writeOfflineQueueFixture([
      { id: "entry-a", eventId: draft.reportId.slice("rpt_".length) },
    ]);

    const result = await service.submitReport(FORM, KEY);
    expect(result.status).toBe("queued");
    expect(fakeClient.listenerCount()).toBe(0);
  });
});

describe("DesktopSupportService.submitReport - failed", () => {
  it("returns failed, with no reportId field, when captureFeedback throws", async () => {
    sentryMock.captureFeedback.mockImplementation(() => {
      throw new Error("DSN rejected");
    });

    const result = await freezeAndSubmit(buildService(null));

    expect(result).toEqual({ status: "failed", reason: "error" });
    expect(sentryMock.flush).not.toHaveBeenCalled();
  });

  it("returns failed when submit is called with no frozen evidence for the key", async () => {
    const service = buildService(null);

    // No freezeEvidence call first - the dialog always freezes at report-open,
    // so reaching this means that call was skipped or the draft already
    // expired. Minting a fresh id here would break the idempotency invariant.
    const result = await service.submitReport(FORM, KEY);

    expect(result).toEqual({ status: "failed", reason: "error" });
    expect(sentryMock.captureFeedback).not.toHaveBeenCalled();
  });
});

describe("DesktopSupportService - fingerprint sightings on freeze", () => {
  it("records a sighting on first freeze admission when fingerprint is present", async () => {
    await buildService(null).freezeEvidence(KEY, "fp:v1:sight");
    expect(reportLedgerMock.recordFingerprintSighting).toHaveBeenCalledWith(
      "fp:v1:sight",
    );
  });

  it("skips the sighting when fingerprint is null", async () => {
    await buildService(null).freezeEvidence(KEY, null);
    expect(reportLedgerMock.recordFingerprintSighting).not.toHaveBeenCalled();
  });

  it("records ONE sighting across StrictMode freeze → discard → freeze of the same key", async () => {
    // Real renderer mounts under <StrictMode> (renderer-shell/renderer-app.tsx):
    // setup freezes, cleanup discards, setup freezes again with the SAME
    // draftId/key. The live freeze-map alone is not enough - discard clears
    // it between the two setups. A short-TTL recentSightingKeys set must
    // suppress the second claim so first open never reads as "2nd time".
    const service = buildService(null);
    await service.freezeEvidence(KEY, "fp:v1:sight");
    service.discardFrozenEvidence(KEY);
    await service.freezeEvidence(KEY, "fp:v1:sight");
    expect(reportLedgerMock.recordFingerprintSighting).toHaveBeenCalledTimes(1);
  });
});

describe("DesktopSupportService - evidence freeze semantics", () => {
  it("ships the tails captured at freeze time even after further log writes", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    // The crash-looping host that keeps writing while the dialog is open is
    // exactly the scenario the freeze exists for - the failing line must
    // still be in the shipped tail even though the file has moved on.
    await writeFile(hostLogPath, "line written after freeze\n", "utf8");

    await service.submitReport(FORM, KEY);

    const hostAttachment = lastHint().attachments.find(
      (a) => a.filename === "local-host.log",
    );
    expect(hostAttachment?.data).toContain("host log line");
    expect(hostAttachment?.data).not.toContain("line written after freeze");
  });

  it("leaves DEBUG entries, and their continuation lines, out of the shipped tail", async () => {
    await writeFile(
      hostLogPath,
      [
        `${LOG_HEADER} kept before`,
        "[2026-11-03 10:00:01.000] [DEBUG] account acct_123 resolved",
        "  continuation of the debug entry",
        `${LOG_HEADER} kept after`,
      ].join("\n"),
      "utf8",
    );
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    await service.submitReport(FORM, KEY);

    const hostAttachment = lastHint().attachments.find(
      (a) => a.filename === "local-host.log",
    );
    expect(hostAttachment?.data).toBe(
      `${LOG_HEADER} kept before\n${LOG_HEADER} kept after`,
    );
  });

  it("drops the frozen evidence on discard, so a later submit fails honestly", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    service.discardFrozenEvidence(KEY);

    const result = await service.submitReport(FORM, KEY);

    expect(result).toEqual({ status: "failed", reason: "error" });
    expect(sentryMock.captureFeedback).not.toHaveBeenCalled();
  });

  it("never lands evidence discarded while its file reads are still in flight", async () => {
    const service = buildService(null);

    // Not awaited: the synchronous prefix of `freezeEvidence` (up through
    // inserting the pending map entry) runs before this call returns, so the
    // discard below reliably lands before the file reads resolve - the exact
    // race a cancel-during-freeze produces in the real dialog.
    const freezePromise = service.freezeEvidence(KEY, null);
    service.discardFrozenEvidence(KEY);
    await freezePromise;

    const result = await service.submitReport(FORM, KEY);
    expect(result).toEqual({ status: "failed", reason: "error" });
    expect(sentryMock.captureFeedback).not.toHaveBeenCalled();
  });

  it("serves readFrozenLogTail from the frozen copy, not a live read", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await writeFile(hostLogPath, "line written after freeze\n", "utf8");

    const tail = await service.readFrozenLogTail(KEY, "host");

    expect(tail.lines).toEqual([`${LOG_HEADER} host log line`]);
  });

  it("returns an empty tail from readFrozenLogTail once discarded", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    service.discardFrozenEvidence(KEY);

    const tail = await service.readFrozenLogTail(KEY, "host");

    expect(tail).toEqual({
      target: "host",
      path: hostLogPath,
      lines: [],
      truncated: false,
    });
  });

  it("bounds each frozen attachment by bytes, not just line count, and flags it truncated", async () => {
    // 500 lines is not a size bound: one host log line can carry a multi-KB
    // payload, and an oversized envelope is dropped by Sentry after the event
    // is otherwise accepted.
    const fatLog = Array.from(
      { length: 100 },
      (_, i) => `${LOG_HEADER} line-${i}-${"x".repeat(20_000)}`,
    ).join("\n");
    await writeFile(hostLogPath, fatLog, "utf8");

    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    const tail = await service.readFrozenLogTail(KEY, "host");
    // Fewer than 500 lines were written, so the line-count cap never fires -
    // only the byte cap did, and that alone must still flag `truncated`.
    expect(tail.truncated).toBe(true);

    await service.submitReport(FORM, KEY);
    const hostAttachment = lastHint().attachments.find(
      (a) => a.filename === "local-host.log",
    );
    expect(hostAttachment).toBeDefined();
    const data = hostAttachment?.data ?? "";
    expect(Buffer.byteLength(data, "utf8")).toBeLessThanOrEqual(
      LOG_ATTACHMENT_MAX_BYTES,
    );
    // Truncation keeps the tail - the failure being reported lives there.
    expect(data).toContain("line-99-");
    expect(data).not.toContain("line-0-");
  });
});

describe("DesktopSupportService - other connected computers' host logs", () => {
  const HOST_ID = "other-mac";
  const UNREAD_HOST_ID = "other-idle";

  async function freezeOtherComputer(
    service: DesktopSupportService,
    logs: ReadonlyArray<{
      readonly hostId: string;
      readonly version: string | null;
      readonly lines: readonly string[] | null;
    }>,
  ): Promise<{
    readonly reportId: string;
    readonly linesByHostId: ReadonlyMap<string, readonly string[] | null>;
  }> {
    const { reportId } = await service.freezeEvidence(KEY, null);
    const frozen = await service.freezeOtherHostLogs(KEY, reportId, logs);
    return {
      reportId,
      linesByHostId: new Map(
        frozen.logs.map((entry) => [entry.hostId, entry.lines]),
      ),
    };
  }

  it("scrubs and caps a frozen tail, and submit attaches exactly those lines", async () => {
    const kept = `${LOG_HEADER} kept Bearer othersecret at /Users/anurag/other-leak.ts`;
    // One line longer than the byte cap, with the marker at its start. The
    // cap keeps the trailing bytes and then drops that partial first line, so
    // the marker cannot survive while the short line after it does.
    const dropped = `${LOG_HEADER} dropped-head-${"y".repeat(REPORT_OTHER_HOST_LOG_MAX_BYTES)}`;
    const debug = "[2026-11-03 10:00:01.000] [DEBUG] account acct_999 resolved";
    const service = buildService(null);
    const frozen = await freezeOtherComputer(service, [
      {
        hostId: HOST_ID,
        version: "1.2.3",
        lines: [dropped, debug, kept],
      },
    ]);
    const lines = frozen.linesByHostId.get(HOST_ID);
    if (lines === undefined || lines === null) {
      throw new Error("expected a frozen tail");
    }
    const text = lines.join("\n");
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(
      REPORT_OTHER_HOST_LOG_MAX_BYTES,
    );
    expect(text).toContain("Bearer <redacted>");
    expect(text).not.toContain("othersecret");
    expect(text).not.toContain("/Users/anurag");
    expect(text).not.toContain("acct_999");
    expect(text).not.toContain("dropped-head");

    await service.submitReport(
      { ...FORM, includeOtherHostLogs: true, includeDiagnostics: true },
      KEY,
    );
    const attachment = lastHint().attachments.find(
      (entry) => entry.filename === `other-host-${HOST_ID}.log`,
    );
    expect(attachment?.data).toBe(text);
    expect(lastHint().captureContext.contexts).toEqual(
      expect.objectContaining({
        otherHosts: {
          [HOST_ID]: { version: "1.2.3", log: "attached" },
        },
      }),
    );
  });

  it("attaches nothing and sends no otherHosts context when the switch is off", async () => {
    const service = buildService(null);
    await freezeOtherComputer(service, [
      {
        hostId: HOST_ID,
        version: "1.2.3",
        lines: [`${LOG_HEADER} other computer line`],
      },
    ]);

    await service.submitReport({ ...FORM, includeOtherHostLogs: false }, KEY);

    expect(
      lastHint().attachments.some((entry) =>
        entry.filename.startsWith("other-host-"),
      ),
    ).toBe(false);
    expect(lastHint().captureContext.contexts?.otherHosts).toBeUndefined();
  });

  it("ships no file for a computer that did not answer, and records log unread", async () => {
    const service = buildService(null);
    await freezeOtherComputer(service, [
      { hostId: UNREAD_HOST_ID, version: "9.9.9", lines: null },
    ]);

    await service.submitReport(
      { ...FORM, includeOtherHostLogs: true, includeDiagnostics: true },
      KEY,
    );

    expect(
      lastHint().attachments.some((entry) =>
        entry.filename.startsWith("other-host-"),
      ),
    ).toBe(false);
    expect(lastHint().captureContext.contexts).toEqual(
      expect.objectContaining({
        otherHosts: {
          [UNREAD_HOST_ID]: { version: "9.9.9", log: "unread" },
        },
      }),
    );
  });

  it("attaches the tail but omits otherHosts context when diagnostics are off", async () => {
    const service = buildService(null);
    const frozen = await freezeOtherComputer(service, [
      {
        hostId: HOST_ID,
        version: "1.2.3",
        lines: [`${LOG_HEADER} other computer line`],
      },
    ]);
    const lines = frozen.linesByHostId.get(HOST_ID);
    if (lines === undefined || lines === null) {
      throw new Error("expected a frozen tail");
    }

    await service.submitReport(
      { ...FORM, includeDiagnostics: false, includeOtherHostLogs: true },
      KEY,
    );

    const attachment = lastHint().attachments.find(
      (entry) => entry.filename === `other-host-${HOST_ID}.log`,
    );
    expect(attachment?.data).toBe(lines.join("\n"));
    expect(lastHint().captureContext.contexts?.otherHosts).toBeUndefined();
  });

  it("returns the first freeze's lines when asked again, and submit attaches those", async () => {
    const service = buildService(null);
    const first = await freezeOtherComputer(service, [
      {
        hostId: HOST_ID,
        version: "1.2.3",
        lines: [`${LOG_HEADER} first-tail-marker`],
      },
    ]);
    const firstLines = first.linesByHostId.get(HOST_ID);
    if (firstLines === undefined || firstLines === null) {
      throw new Error("expected a frozen tail");
    }
    const second = await service.freezeOtherHostLogs(KEY, first.reportId, [
      {
        hostId: HOST_ID,
        version: "9.9.9",
        lines: [`${LOG_HEADER} second-tail-marker`],
      },
    ]);

    expect(second.logs).toEqual([{ hostId: HOST_ID, lines: firstLines }]);

    await service.submitReport(
      { ...FORM, includeOtherHostLogs: true, includeDiagnostics: true },
      KEY,
    );
    const attachment = lastHint().attachments.find(
      (entry) => entry.filename === `other-host-${HOST_ID}.log`,
    );
    expect(attachment?.data).toBe(firstLines.join("\n"));
  });

  it("resolves two overlapping freezes of one report with the first one's lines, and submit attaches those", async () => {
    const service = buildService(null);
    const { reportId } = await service.freezeEvidence(KEY, null);
    const [first, second] = await Promise.all([
      service.freezeOtherHostLogs(KEY, reportId, [
        {
          hostId: HOST_ID,
          version: "1.2.3",
          lines: [`${LOG_HEADER} first-overlap-marker`],
        },
      ]),
      service.freezeOtherHostLogs(KEY, reportId, [
        {
          hostId: HOST_ID,
          version: "9.9.9",
          lines: [`${LOG_HEADER} second-overlap-marker`],
        },
      ]),
    ]);
    const lines = first.logs[0]?.lines;
    if (lines === undefined || lines === null) {
      throw new Error("expected a frozen tail");
    }
    const text = lines.join("\n");
    expect(text).toContain("first-overlap-marker");
    expect(text).not.toContain("second-overlap-marker");
    expect(second.logs).toEqual(first.logs);

    await service.submitReport(
      { ...FORM, includeOtherHostLogs: true, includeDiagnostics: true },
      KEY,
    );
    const attachment = lastHint().attachments.find(
      (entry) => entry.filename === `other-host-${HOST_ID}.log`,
    );
    expect(attachment?.data).toBe(text);
  });

  it("attaches a tail whose last line is blank as the frozen lines joined", async () => {
    const service = buildService(null);
    const frozen = await freezeOtherComputer(service, [
      {
        hostId: HOST_ID,
        version: "1.2.3",
        lines: [`${LOG_HEADER} kept line`, ""],
      },
    ]);
    const lines = frozen.linesByHostId.get(HOST_ID);
    if (lines === undefined || lines === null) {
      throw new Error("expected a frozen tail");
    }

    await service.submitReport(
      { ...FORM, includeOtherHostLogs: true, includeDiagnostics: true },
      KEY,
    );
    const attachment = lastHint().attachments.find(
      (entry) => entry.filename === `other-host-${HOST_ID}.log`,
    );
    expect(attachment?.data).toBe(lines.join("\n"));
  });

  it("caps one long line of multi-byte characters inside the byte budget", async () => {
    const service = buildService(null);
    await freezeOtherComputer(service, [
      {
        hostId: HOST_ID,
        version: "1.2.3",
        lines: [`${LOG_HEADER}${"€".repeat(REPORT_OTHER_HOST_LOG_MAX_BYTES)}`],
      },
    ]);

    await service.submitReport(
      { ...FORM, includeOtherHostLogs: true, includeDiagnostics: true },
      KEY,
    );
    const attachment = lastHint().attachments.find(
      (entry) => entry.filename === `other-host-${HOST_ID}.log`,
    );
    const data = attachment?.data;
    if (typeof data !== "string") {
      throw new Error("expected an other-host attachment");
    }
    expect(Buffer.byteLength(data, "utf8")).toBeLessThanOrEqual(
      REPORT_OTHER_HOST_LOG_MAX_BYTES,
    );
    expect(data).not.toContain("\uFFFD");
  });

  it("rejects a freeze for a report id that is not the draft's", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    await expect(
      service.freezeOtherHostLogs(KEY, "rpt_not-this-draft", []),
    ).rejects.toThrow("No frozen evidence for this report");
  });

  it("rejects a freeze after the draft's evidence is discarded", async () => {
    const service = buildService(null);
    const { reportId } = await service.freezeEvidence(KEY, null);
    service.discardFrozenEvidence(KEY);

    await expect(
      service.freezeOtherHostLogs(KEY, reportId, []),
    ).rejects.toThrow("No frozen evidence for this report");
  });
});

describe("DesktopSupportService - freeze idempotency per key", () => {
  it("reuses the original email for repeated freezes and captures a new draft's email", async () => {
    let email: string | null = "first@traycer.ai";
    const service = buildService(() => email);
    const first = await service.freezeEvidence(KEY, null);
    email = "second@traycer.ai";

    const repeated = await service.freezeEvidence(KEY, null);
    const next = await service.freezeEvidence("sender-1:2", null);

    expect(repeated.contactEmail).toBe(first.contactEmail);
    expect(repeated.contactEmail).toBe("first@traycer.ai");
    expect(next.contactEmail).toBe("second@traycer.ai");
  });

  it("mints one reportId per draft and reuses it across every submit call", async () => {
    const service = buildService(null);
    const { reportId } = await service.freezeEvidence(KEY, null);

    const first = await service.submitReport(FORM, KEY);
    const second = await service.submitReport(FORM, KEY);

    expect(first.status === "delivered" && first.reportId).toBe(reportId);
    expect(second.status === "delivered" && second.reportId).toBe(reportId);
    expect(sentryMock.captureFeedback).toHaveBeenCalledTimes(2);
    const eventIds = sentryMock.captureFeedback.mock.calls.map(
      (call) => call[1].event_id,
    );
    // Same Sentry event_id both times - that is the idempotency mechanism
    // itself, not just an incidental match.
    expect(eventIds[0]).toBe(eventIds[1]);
  });
  it("resolves concurrent in-flight freezes of the same key to one shared reportId", async () => {
    const service = buildService(null);

    const [a, b] = await Promise.all([
      service.freezeEvidence(KEY, null),
      service.freezeEvidence(KEY, null),
    ]);

    expect(a.reportId).toBe(b.reportId);
  });

  it("mints a fresh reportId when freezing again after a discard - a genuinely new draft", async () => {
    const service = buildService(null);
    const { reportId: first } = await service.freezeEvidence(KEY, null);
    service.discardFrozenEvidence(KEY);
    const { reportId: second } = await service.freezeEvidence(KEY, null);

    expect(second).not.toBe(first);
  });
});

describe("DesktopSupportService.buildPublicDraft", () => {
  it("omits the signed-in email from public GitHub drafts", async () => {
    const service = buildService("anurag@traycer.ai");
    await service.freezeEvidence(KEY, null);

    const draft = await service.buildPublicDraft(FORM, KEY);

    expect(JSON.stringify(draft)).not.toContain("anurag@traycer.ai");
  });

  it("returns a reportId-aware draft after freeze, independent of Sentry", async () => {
    const service = buildService(null);
    const { reportId } = await service.freezeEvidence(KEY, null);
    expect(reportId).toMatch(/^rpt_[0-9a-f]{32}$/);

    const draft = await service.buildPublicDraft(FORM, KEY);

    expect(draft.template).toBe("bug_report.yml");
    if (draft.template !== "bug_report.yml") return;
    expect(draft.truncated).toBe(false);
    expect(draft.title).toBe(FORM.intent);
    expect(draft.fields["what-happened"]).toContain(FORM.intent);
    expect(draft.fields["what-happened"]).toContain(
      `Support report: ${reportId}`,
    );
    expect(draft.fields.version).toBe("1.1.9");
    expect(draft.fields.component).toBe("Desktop app");
    // No steps-to-reproduce field exists anymore - repro is always the
    // reportId-pointing placeholder, never user-typed text.
    expect(draft.fields.repro).toBe(
      `Not captured step-by-step - see the private support report ${reportId}.`,
    );
  });

  it("routes idea reports to feature_request.yml with a problem field and a proposal placeholder", async () => {
    const service = buildService(null);
    const { reportId } = await service.freezeEvidence(KEY, null);
    const draft = await service.buildPublicDraft(
      { ...FORM, type: "idea" },
      KEY,
    );
    expect(draft.template).toBe("feature_request.yml");
    if (draft.template !== "feature_request.yml") return;
    expect(draft.fields.problem).toContain(FORM.intent);
    expect(draft.fields.proposal).toBe(
      `Not captured separately - see the private support report ${reportId}.`,
    );
    expect(draft.fields.component).toBe("Desktop app");
  });

  it("routes 'other' reports to general.yml with a details field", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    const draft = await service.buildPublicDraft(
      { ...FORM, type: "other" },
      KEY,
    );
    expect(draft.template).toBe("general.yml");
    if (draft.template !== "general.yml") return;
    expect(draft.fields.details).toContain(FORM.intent);
  });

  it("uses the report-id-free repro placeholder when frozen evidence never resolved", async () => {
    const service = buildService(null);
    // No freezeEvidence call: `buildPublicDraft` resolves its own frozen
    // evidence and must still be callable (Flow 4 Case B's no-DSN route).
    const draft = await service.buildPublicDraft(FORM, KEY);
    if (draft.template !== "bug_report.yml") return;
    expect(draft.fields.repro).toBe("Filed from the in-app reporter.");
  });

  it("is callable and correct when Sentry has no DSN - honestly points at no report", async () => {
    sentryMock.isInitialized.mockReturnValue(false);
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    // No-DSN builds never upload anything - the dialog sends "none" here,
    // matching the real route (Flow 4 Case B). A `reportId` being resolvable
    // from frozen evidence must not, on its own, make the draft claim a
    // private report exists to see.
    const draft = await service.buildPublicDraft(
      { ...FORM, privateOutcome: "none" },
      KEY,
    );

    expect(draft.title).toBe(FORM.intent);
    if (draft.template !== "bug_report.yml") return;
    expect(draft.fields.repro).toBe("Filed from the in-app reporter.");
    expect(draft.fields["what-happened"]).not.toContain("Support report:");
    // buildPublicDraft must not consult Sentry at all (unlike submitReport).
    expect(sentryMock.captureFeedback).not.toHaveBeenCalled();
  });

  it("is callable and correct after a submitReport that returned failed - honestly points at no report", async () => {
    sentryMock.captureFeedback.mockImplementation(() => {
      throw new Error("DSN rejected");
    });
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    const submitResult = await service.submitReport(FORM, KEY);
    expect(submitResult).toEqual({ status: "failed", reason: "error" });

    // A definite `failed` submit leaves nothing on the Sentry side either -
    // the dialog sends "none" for this route too.
    const draft = await service.buildPublicDraft(
      { ...FORM, privateOutcome: "none" },
      KEY,
    );

    expect(draft.title).toBe(FORM.intent);
    if (draft.template !== "bug_report.yml") return;
    expect(draft.fields.repro).toBe("Filed from the in-app reporter.");
    expect(draft.fields["what-happened"]).not.toContain("Support report:");
    expect(draft.fields.component).toBe("Desktop app");
  });

  it("scrubs every emitted field (paths and tokens never leave raw)", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    const sensitiveForm: SupportSubmitReportRequest = {
      ...FORM,
      intent:
        "It broke, see /Users/anurag/project/log.txt for the Bearer abc123token",
    };

    const draft = await service.buildPublicDraft(sensitiveForm, KEY);

    if (draft.template !== "bug_report.yml") return;
    expect(draft.fields["what-happened"]).not.toContain("/Users/anurag");
    expect(draft.fields["what-happened"]).not.toContain("abc123token");
    expect(draft.fields["what-happened"]).toContain("Bearer <redacted>");
    expect(draft.title).not.toContain("/Users/anurag");
  });
});

function pngArrayBuffer(length: number): ArrayBuffer {
  const bytes = new Uint8Array(length);
  bytes[0] = 0x89;
  bytes[1] = 0x50;
  bytes[2] = 0x4e;
  bytes[3] = 0x47;
  return bytes.buffer;
}

function smallPngArrayBuffer(): ArrayBuffer {
  return pngArrayBuffer(32);
}

describe("DesktopSupportService.submitReport - image attachments (ticket 08)", () => {
  it("appends image attachments to captureFeedback alongside log tails", async () => {
    const pngBytes = smallPngArrayBuffer();
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      {
        ...FORM,
        images: [
          {
            fileName: "ui-shot.png",
            mimeType: "image/png",
            bytes: pngBytes,
          },
        ],
      },
      KEY,
    );

    const filenames = lastHint().attachments.map((a) => a.filename);
    expect(filenames).toEqual(["desktop.log", "local-host.log", "ui-shot.png"]);
    const image = lastHint().attachments.find(
      (a) => a.filename === "ui-shot.png",
    );
    expect(image?.contentType).toBe("image/png");
    expect(image?.data).toBeInstanceOf(Uint8Array);
    expect(image?.data).toEqual(new Uint8Array(pngBytes));
  });

  it("never folds images into captureContext.contexts", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      {
        ...FORM,
        images: [
          {
            fileName: "ui-shot.png",
            mimeType: "image/png",
            bytes: smallPngArrayBuffer(),
          },
        ],
      },
      KEY,
    );

    const contexts = lastHint().captureContext.contexts;
    if (contexts !== undefined) {
      expect(contexts).not.toHaveProperty("images");
      for (const value of Object.values(contexts)) {
        expect(JSON.stringify(value)).not.toContain("ui-shot.png");
      }
    }
  });

  it("ships only log tails when images is empty", async () => {
    await freezeAndSubmit(buildService(null));
    expect(lastHint().attachments.map((a) => a.filename)).toEqual([
      "desktop.log",
      "local-host.log",
    ]);
  });
});

describe("DesktopSupportService.saveDiagnosticBundle", () => {
  it("never writes the environment section into the bundle", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    const { path } = await service.saveDiagnosticBundle(
      formWithEnvironment(
        { status: "known", value: ENVIRONMENT_SECTION },
        true,
      ),
      KEY,
    );

    const raw = await readFile(path, "utf8");
    expect(raw).not.toContain(ENV_ITEM_KEY);
    expect(raw).not.toContain(ENV_SECRET_NAME);
    expect(raw).not.toContain("host-env-1");
  });

  it("omits the signed-in email from diagnostic bundles", async () => {
    const service = buildService("anurag@traycer.ai");
    await service.freezeEvidence(KEY, null);

    const { path } = await service.saveDiagnosticBundle(FORM, KEY);

    expect(await readFile(path, "utf8")).not.toContain("anurag@traycer.ai");
  });

  it("writes scrubbed form fields and frozen log tails under logs.desktop/host", async () => {
    // Seed real log content with a path/token so freeze captures scrubbed tails.
    await writeFile(
      loggerMock.desktopLogPath,
      `${LOG_HEADER} desktop saw Bearer desktopsecret at /Users/anurag/desktop-leak.ts\n`,
      "utf8",
    );
    await writeFile(
      hostLogPath,
      `${LOG_HEADER} host saw password: hostsecret near /Users/anurag/host-leak.ts\n`,
      "utf8",
    );

    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    const sensitiveForm: SupportSubmitReportRequest = {
      ...FORM,
      intent: "Bundle body Bearer formtoken near /Users/anurag/title-leak.ts",
      location: "Epic canvas /Users/anurag/steps.ts",
    };

    const { path } = await service.saveDiagnosticBundle(sensitiveForm, KEY);
    const raw = await readFile(path, "utf8");
    const bundle: unknown = JSON.parse(raw);
    expect(bundle).toEqual(
      expect.objectContaining({
        logs: expect.objectContaining({
          desktop: expect.any(String),
          host: expect.any(String),
        }),
      }),
    );

    const typed = bundle as {
      intent: string;
      location: string | null;
      logs: { desktop: string; host: string };
    };

    // Frozen log tails are present and were scrubbed at freeze time.
    expect(typed.logs.desktop).toContain("desktop saw");
    expect(typed.logs.desktop).toContain("Bearer <redacted>");
    expect(typed.logs.desktop).not.toContain("desktopsecret");
    expect(typed.logs.desktop).not.toContain("/Users/anurag");
    expect(typed.logs.host).toContain("host saw");
    expect(typed.logs.host).toContain("password: <redacted>");
    expect(typed.logs.host).not.toContain("hostsecret");
    expect(typed.logs.host).not.toContain("/Users/anurag");

    // Form fields written into the bundle are scrubbed.
    expect(typed.intent).not.toContain("formtoken");
    expect(typed.intent).toContain("Bearer <redacted>");
    expect(typed.intent).not.toContain("/Users/anurag");
    expect(typed.location).not.toContain("/Users/anurag");
    expect(raw).not.toContain("/Users/anurag");
    expect(raw).not.toContain("formtoken");
    expect(raw).not.toContain("desktopsecret");
    expect(raw).not.toContain("hostsecret");
  });

  it("withholds a log from the bundle when its consent toggle is off", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    const { path } = await service.saveDiagnosticBundle(
      { ...FORM, includeDesktopLog: false, includeHostLog: true },
      KEY,
    );
    const bundle = JSON.parse(await readFile(path, "utf8")) as {
      logs: { desktop: string; host: string };
    };
    expect(bundle.logs.desktop).toBe("");
    expect(bundle.logs.host).not.toBe("");
  });

  it("includes both browser log tails when present and the toggle is on, blank when toggled off (ticket 03)", async () => {
    await writeFile(
      join(tempDir, "browser-telemetry.jsonl"),
      '{"seq":1,"kind":"nav"}\n',
      "utf8",
    );
    await writeFile(
      join(tempDir, "browser-trace.jsonl"),
      '{"seq":1,"kind":"cdp.command"}\n',
      "utf8",
    );
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    const { path: onPath } = await service.saveDiagnosticBundle(
      { ...FORM, includeBrowserDiagnostics: true },
      KEY,
    );
    const onBundle = JSON.parse(await readFile(onPath, "utf8")) as {
      logs: { browserTelemetry: string; browserTrace: string };
    };
    expect(onBundle.logs.browserTelemetry).toContain('"kind":"nav"');
    expect(onBundle.logs.browserTrace).toContain('"kind":"cdp.command"');

    const { path: offPath } = await service.saveDiagnosticBundle(
      { ...FORM, includeBrowserDiagnostics: false },
      KEY,
    );
    const offBundle = JSON.parse(await readFile(offPath, "utf8")) as {
      logs: { browserTelemetry: string; browserTrace: string };
    };
    expect(offBundle.logs.browserTelemetry).toBe("");
    expect(offBundle.logs.browserTrace).toBe("");
  });

  it("omits appVersion/platform/arch/versions/host from the bundle when includeDiagnostics is off", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    const { path } = await service.saveDiagnosticBundle(
      { ...FORM, includeDiagnostics: false },
      KEY,
    );
    const bundle = JSON.parse(await readFile(path, "utf8")) as Record<
      string,
      unknown
    >;
    expect(bundle).not.toHaveProperty("appVersion");
    expect(bundle).not.toHaveProperty("platform");
    expect(bundle).not.toHaveProperty("arch");
    expect(bundle).not.toHaveProperty("versions");
    expect(bundle).not.toHaveProperty("host");
    // The report's own identity is not "diagnostics" - it still writes.
    expect(bundle.reportId).toMatch(/^rpt_[0-9a-f]{32}$/);
    expect(bundle.type).toBe(FORM.type);
    expect(bundle.intent).toBe(FORM.intent);
  });

  it("includes appVersion/platform/arch/versions/host in the bundle when includeDiagnostics is on", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    const { path } = await service.saveDiagnosticBundle(
      { ...FORM, includeDiagnostics: true },
      KEY,
    );
    const bundle = JSON.parse(await readFile(path, "utf8")) as Record<
      string,
      unknown
    >;
    expect(bundle.appVersion).toBeDefined();
    expect(bundle.platform).toBeDefined();
    expect(bundle.arch).toBeDefined();
    expect(bundle.versions).toBeDefined();
    expect(bundle.host).toBeDefined();
  });

  it("deliberately omits form.images from the diagnostic bundle JSON", async () => {
    // Screenshots are reviewed in-dialog and are not base64-inlined into the
    // local JSON bundle (ticket 08 design). Assert absence, not presence.
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    const { path } = await service.saveDiagnosticBundle(
      {
        ...FORM,
        images: [
          {
            fileName: "secret-screen.png",
            mimeType: "image/png",
            bytes: smallPngArrayBuffer(),
          },
        ],
      },
      KEY,
    );
    const raw = await readFile(path, "utf8");
    const bundle = JSON.parse(raw) as Record<string, unknown>;
    expect(bundle).not.toHaveProperty("images");
    expect(raw).not.toContain("secret-screen.png");
    expect(raw).not.toContain("image/png");
  });
  it("writes the bundle owner-only and keeps a bundle saved moments ago", async () => {
    // The bundle lands in a shared `/tmp` holding the desktop and host log
    // tails and the browser trace, and every save used to leave its own
    // directory behind for the lifetime of the machine's `/tmp`.
    //
    // The sweep is age-bounded, though: a bundle is REVEALED to the user so
    // they can attach it to a ticket, so saving a second one must not pull the
    // first out from under an open file manager window.
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);

    const first = await service.saveDiagnosticBundle(FORM, KEY);
    expect(statSync(first.path).mode & 0o777).toBe(0o600);

    const second = await service.saveDiagnosticBundle(FORM, KEY);
    expect(second.path).not.toBe(first.path);
    expect(existsSync(first.path)).toBe(true);
    expect(existsSync(second.path)).toBe(true);
  });

  it("erases a bundle a previous run left behind, not just this run's", async () => {
    // The bound has to survive a relaunch: an in-memory "last directory"
    // field only ever cleans up within one process lifetime, so every restart
    // orphaned another bundle in `/tmp` forever.
    const orphan = await mkdtemp(join(tmpdir(), "traycer-diagnostic-bundle-"));
    await writeFile(join(orphan, "report.json"), "{}", "utf8");
    // Aged past the retention window, which is what makes it an ORPHAN rather
    // than a bundle the user is still holding on to.
    const stale = new Date(Date.now() - 25 * 60 * 60_000);
    utimesSync(orphan, stale, stale);

    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    const saved = await service.saveDiagnosticBundle(FORM, KEY);

    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(saved.path)).toBe(true);
  });

  it("writes logs.otherHosts keyed by computer, null when that computer did not answer", async () => {
    const service = buildService(null);
    const { reportId } = await service.freezeEvidence(KEY, null);
    await service.freezeOtherHostLogs(KEY, reportId, [
      {
        hostId: "other-mac",
        version: "1.0.0",
        lines: [`${LOG_HEADER} other computer line`],
      },
      { hostId: "other-idle", version: null, lines: null },
    ]);

    const { path } = await service.saveDiagnosticBundle(
      { ...FORM, includeOtherHostLogs: true },
      KEY,
    );
    const bundle = JSON.parse(await readFile(path, "utf8")) as {
      logs: { otherHosts: Record<string, string | null> };
    };
    expect(bundle.logs.otherHosts["other-mac"]).toContain(
      "other computer line",
    );
    expect(bundle.logs.otherHosts["other-idle"]).toBeNull();
  });

  it("writes an empty logs.otherHosts object when the switch is off", async () => {
    const service = buildService(null);
    const { reportId } = await service.freezeEvidence(KEY, null);
    await service.freezeOtherHostLogs(KEY, reportId, [
      {
        hostId: "other-mac",
        version: "1.0.0",
        lines: [`${LOG_HEADER} other computer line`],
      },
    ]);

    const { path } = await service.saveDiagnosticBundle(
      { ...FORM, includeOtherHostLogs: false },
      KEY,
    );
    const bundle = JSON.parse(await readFile(path, "utf8")) as {
      logs: { otherHosts: Record<string, string | null> };
    };
    expect(bundle.logs.otherHosts).toEqual({});
  });
});

// The environment context is scrubbed LEAF BY LEAF, so each text leaf is proved
// on its own. A host answers with whatever it likes inside a field's length
// bound, so a closed code, an id or a name can carry a path or a token; the
// context is the only road such a leaf has to the report, and nothing
// downstream scrubs it again. The table plants one local path in one leaf at a
// time and asserts it is gone from the whole delivered context.
describe("DesktopSupportService.submitReport - the environment context's leaves", () => {
  const LEAK = "/Users/anurag/leak.ts";

  const ITEM: SupportEnvironmentItem = {
    kind: "env_var",
    key: "DATABASE_URL",
    os: "all",
    status: "applied",
    code: "ok",
    args: { exitStatus: 2, stage: "install", durationMs: 10, kind: "script" },
  };
  const ATTEMPT: SupportEnvironmentSetupAttempt = {
    attemptId: "attempt-1",
    scriptHash: "hash-1",
    trigger: "manual",
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_004_100,
    exitStatus: 2,
    stageReached: "install",
    result: "failed",
  };
  const WORKER: SupportEnvironmentRotationProducer = {
    producer: "worker",
    workerClass: "sandbox",
    hostId: null,
    hostName: null,
    status: "pending",
    evidence: [{ kind: "sessions", count: 2 }],
  };
  const HOST: SupportEnvironmentRotationProducer = {
    producer: "host",
    workerClass: null,
    hostId: "host-2",
    hostName: null,
    status: "done",
    evidence: null,
  };
  const BASE: SupportEnvironmentSection = {
    hostId: "host-env-1",
    principal: "team",
    reachability: "reachable",
    bindingGeneration: 3,
    desiredRevision: 7,
    receivedRevision: 7,
    appliedRevision: 6,
    receiptAgeMs: 1200,
    items: [ITEM],
    setupAttempts: [ATTEMPT],
    policy: {
      source: "account",
      readState: "ready",
      teamState: null,
      teamPolicyVersion: null,
    },
    rotations: [
      {
        secretName: "STRIPE_KEY",
        state: "rotating",
        producers: [WORKER, HOST],
      },
    ],
    reachDenials: null,
    servedTask: null,
  };

  function rotationWith(
    producers: readonly SupportEnvironmentRotationProducer[],
  ): SupportEnvironmentSection["rotations"] {
    return [{ secretName: "STRIPE_KEY", state: "rotating", producers }];
  }

  const LEAVES: readonly {
    readonly leaf: string;
    readonly section: SupportEnvironmentSection;
  }[] = [
    { leaf: "hostId", section: { ...BASE, hostId: LEAK } },
    { leaf: "reachability", section: { ...BASE, reachability: LEAK } },
    {
      leaf: "item.kind",
      section: { ...BASE, items: [{ ...ITEM, kind: LEAK }] },
    },
    { leaf: "item.key", section: { ...BASE, items: [{ ...ITEM, key: LEAK }] } },
    { leaf: "item.os", section: { ...BASE, items: [{ ...ITEM, os: LEAK }] } },
    {
      leaf: "item.status",
      section: { ...BASE, items: [{ ...ITEM, status: LEAK }] },
    },
    {
      leaf: "item.code",
      section: { ...BASE, items: [{ ...ITEM, code: LEAK }] },
    },
    {
      leaf: "item.args.stage",
      section: {
        ...BASE,
        items: [{ ...ITEM, args: { ...ITEM.args, stage: LEAK } }],
      },
    },
    {
      leaf: "item.args.kind",
      section: {
        ...BASE,
        items: [{ ...ITEM, args: { ...ITEM.args, kind: LEAK } }],
      },
    },
    {
      leaf: "attempt.attemptId",
      section: { ...BASE, setupAttempts: [{ ...ATTEMPT, attemptId: LEAK }] },
    },
    {
      leaf: "attempt.scriptHash",
      section: { ...BASE, setupAttempts: [{ ...ATTEMPT, scriptHash: LEAK }] },
    },
    {
      leaf: "attempt.trigger",
      section: { ...BASE, setupAttempts: [{ ...ATTEMPT, trigger: LEAK }] },
    },
    {
      leaf: "attempt.stageReached",
      section: { ...BASE, setupAttempts: [{ ...ATTEMPT, stageReached: LEAK }] },
    },
    {
      leaf: "attempt.result",
      section: { ...BASE, setupAttempts: [{ ...ATTEMPT, result: LEAK }] },
    },
    {
      leaf: "policy.source",
      section: {
        ...BASE,
        policy: {
          source: LEAK,
          readState: "ready",
          teamState: null,
          teamPolicyVersion: null,
        },
      },
    },
    {
      leaf: "policy.readState",
      section: {
        ...BASE,
        policy: {
          source: "account",
          readState: LEAK,
          teamState: null,
          teamPolicyVersion: null,
        },
      },
    },
    {
      leaf: "policy.teamState",
      section: {
        ...BASE,
        policy: {
          source: "account",
          readState: "ready",
          teamState: LEAK,
          teamPolicyVersion: null,
        },
      },
    },
    {
      leaf: "policy.teamPolicyVersion",
      section: {
        ...BASE,
        policy: {
          source: "account",
          readState: "ready",
          teamState: "applied",
          teamPolicyVersion: LEAK,
        },
      },
    },
    {
      leaf: "rotation.secretName",
      section: {
        ...BASE,
        rotations: [{ secretName: LEAK, state: "rotating", producers: [] }],
      },
    },
    {
      leaf: "rotation.state",
      section: {
        ...BASE,
        rotations: [{ secretName: "STRIPE_KEY", state: LEAK, producers: [] }],
      },
    },
    {
      leaf: "producer.producer",
      section: {
        ...BASE,
        rotations: rotationWith([{ ...WORKER, producer: LEAK }]),
      },
    },
    {
      leaf: "producer.workerClass",
      section: {
        ...BASE,
        rotations: rotationWith([{ ...WORKER, workerClass: LEAK }]),
      },
    },
    {
      leaf: "producer.hostId",
      section: {
        ...BASE,
        rotations: rotationWith([{ ...HOST, hostId: LEAK }]),
      },
    },
    {
      leaf: "producer.status",
      section: {
        ...BASE,
        rotations: rotationWith([{ ...WORKER, status: LEAK }]),
      },
    },
    {
      leaf: "evidence.kind",
      section: {
        ...BASE,
        rotations: rotationWith([
          { ...WORKER, evidence: [{ kind: LEAK, count: 1 }] },
        ]),
      },
    },
  ];

  it("starts from a section carrying no path, so a hit below is the planted leaf", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      formWithEnvironment({ status: "known", value: BASE }, true),
      KEY,
    );
    expect(JSON.stringify(lastEnvironmentContext())).not.toContain("anurag");
    expect(JSON.stringify(lastEnvironmentContext())).toContain("STRIPE_KEY");
  });

  it.each(LEAVES)("scrubs a local path out of $leaf", async (row) => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      formWithEnvironment({ status: "known", value: row.section }, true),
      KEY,
    );
    expect(JSON.stringify(lastEnvironmentContext())).not.toContain("anurag");
  });

  it("labels a stale section stale in the context, with its fields", async () => {
    const service = buildService(null);
    await service.freezeEvidence(KEY, null);
    await service.submitReport(
      formWithEnvironment({ status: "stale", value: BASE }, true),
      KEY,
    );
    const environment = lastEnvironmentContext();
    expect(environment.status).toBe("stale");
    expect(environment.hostId).toBe("host-env-1");
  });
});
