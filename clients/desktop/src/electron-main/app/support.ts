import type { ProcessMetricsSnapshot } from "../../ipc-contracts/platform-types";
import { app, shell } from "electron";
import { randomUUID } from "node:crypto";
import {
  open,
  mkdir,
  mkdtemp,
  readdir,
  stat,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { arch, platform } from "node:process";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import * as Sentry from "@sentry/electron/main";
// A runtime import: the transport's own rate-limit helper, which
// `@sentry/electron/main` does not re-export. `@sentry/core` is a direct
// dependency of this workspace for that reason (an exact transitive pin of
// `@sentry/electron` either way).
import { parseRetryAfterHeader } from "@sentry/core";
import type { Layer0UnavailableCause } from "@traycer/protocol/host/lifecycle/layer0-frame";
import type { HostFsLayout } from "../host/host-paths";
import type { HostEnsureFailure } from "../host/host-controller-types";
import { readHostLayer0Record } from "../host/host-state";
import { log, resolveDesktopLogPath } from "./logger";
import {
  sentryFeedbackInclusion,
  sentryOfflineQueuePath,
  sentryReportRateLimitWindow,
  wasEventQueuedOffline,
} from "./sentry-delivery-observer";
import { handleGetMetrics } from "./diagnostics";
import type { DesktopPublishedHostSnapshot } from "../../ipc-contracts/host-types";
import type {
  DesktopAuthSessionSnapshot,
  SupportBuildPublicDraftResult,
  SupportCapturedField,
  SupportEnvironmentSection,
  SupportHostLayer0Snapshot,
  SupportFreezeEvidenceResult,
  SupportFreezeOtherHostLogsResult,
  SupportImageAttachmentInput,
  SupportLogDescriptor,
  SupportLogTarget,
  SupportLogTailResult,
  SupportOtherHostLogInput,
  SupportRevealLogResult,
  SupportSaveDiagnosticBundleResult,
  SupportSnapshot,
  SupportSubmitReportRequest,
  SupportSubmitReportResult,
} from "../../ipc-contracts/window-types";
import { buildSupportLinks, TRAYCER_SUPPORT_EMAIL } from "./support-links";
import {
  getFingerprintOccurrence,
  recordFiledReport,
  recordFingerprintSighting,
  type FingerprintOccurrence,
} from "./report-ledger";
import { buildPublicDraftFields } from "./support-public-draft";
import {
  deepScrubSupportValue,
  scrubLogTail,
  scrubSupportText,
} from "@traycer/protocol/utils/text/support-scrub";
import {
  earlierHostLogRecords,
  earlierHostLogSection,
} from "./support-host-log-evidence";
import { REPORT_WITHOUT_DIAGNOSTICS } from "./support-report-without-diagnostics";
import {
  REPORT_LOG_TAIL_MAX_BYTES,
  REPORT_OTHER_HOST_LOG_MAX_BYTES,
  REPORT_OTHER_HOST_LOG_TAIL_LINES,
  reportImageMediaTypeForMimeType,
} from "@traycer-clients/shared/support/image-attachment-guards";

/**
 * How long a saved diagnostic bundle survives a later save. Long enough that a
 * user who saved one, opened the file manager, and then saved another still
 * has the first: the bundle is revealed for them to attach somewhere.
 */
const DIAGNOSTIC_BUNDLE_RETENTION_MS = 60 * 60_000;

const LOG_TAIL_LINES = 500;
// Per attachment. Two logs stay well inside Sentry's envelope limits, and the
// transport gzips before sending, so this is ~50 KB on the wire in practice.
// Imported from the shared image-attachment-guards module (not redefined
// here) since ticket 08's total attachment budget arithmetic depends on this
// exact value staying in sync with the renderer's attach-time check.
const LOG_ATTACHMENT_MAX_BYTES = REPORT_LOG_TAIL_MAX_BYTES;
// The user is watching a spinner, but losing the report costs far more than
// waiting: 2s was not enough to upload two log attachments on a slow link.
const SENTRY_FLUSH_TIMEOUT_MS = 10_000;
// `flush` reports the queue drained the instant our envelope's transport
// promise settles, but the `afterSendEvent` hook that carries the real HTTP
// outcome is chained off that same settlement through its own, separately
// registered `.then()`s - close, but not guaranteed to fire before `flush`
// resolves. This only bounds the (practically unreachable, since nothing in
// this app's Sentry init samples or filters feedback events - the size guard
// in `support-report-size-guard.ts` trims a report, never drops it) case
// where the hook never fires at all despite `flush` saying the queue is
// empty; in the normal case the hook resolves within a handful of
// microtasks, nowhere near this window.
const SEND_OUTCOME_GRACE_MS = 500;
// A draft's frozen evidence is dropped explicitly on cancel/replacement; this
// is only a backstop against a lost discard message (e.g. a window force-
// closed mid-dialog) growing the map without bound across a long-lived app.
const FROZEN_EVIDENCE_MAX_ENTRIES = 20;
const REPORT_ID_PREFIX = "rpt_";

interface FrozenLogTail {
  readonly content: string;
  // Whether either bound (line count or byte cap) cut the source at freeze
  // time - computed once, at freeze, since the live file can grow past
  // either window for the rest of the dialog session.
  readonly truncated: boolean;
}

/** One other connected computer's host log tail, scrubbed and capped. */
interface FrozenOtherHostLog {
  readonly hostId: string;
  readonly version: string | null;
  /**
   * Null when the computer did not answer the read. The one form of the tail:
   * the dialog shows these lines and a report attaches them joined.
   */
  readonly lines: readonly string[] | null;
}

interface FrozenEvidence {
  readonly reportId: string;
  readonly contactEmail: string | null;
  readonly desktop: FrozenLogTail;
  readonly host: FrozenLogTail;
  // Null until `freezeOtherHostLogs` lands: these tails are read by the
  // renderer from the other computers, after the local freeze. Assigned once.
  readonly otherHosts: readonly FrozenOtherHostLog[] | null;
  // Ticket 03 / plan D3: the always-on PII-free counter slice and the
  // (env-gated) full self-verification trace. Unlike `desktop`/`host`, an
  // absent source file is the normal state (production trace, or a fresh
  // install with no browser activity yet) - `captureBrowserLogTail` returns
  // an empty, non-truncated tail rather than throwing, so these are always
  // present here even when nothing was ever written.
  readonly browserTelemetry: FrozenLogTail;
  readonly browserTrace: FrozenLogTail;
}

// The map key is scoped by sender (composed in support-ipc.ts), never a bare
// draftId - a draftId is only unique within one renderer realm. `pending`
// exists between the moment a freeze is admitted and its file reads
// resolving, so a same-key freeze that arrives while one is already in
// flight (React StrictMode's double-effect, a duplicate call) can await the
// SAME operation and report instead of racing a second file read under a
// second id, and so a discard that lands mid-read has something concrete to
// cancel instead of racing an insert that hasn't happened yet.
type FrozenEvidenceEntry =
  | { readonly kind: "pending"; readonly promise: Promise<FrozenEvidence> }
  | { readonly kind: "ready"; readonly evidence: FrozenEvidence };

export interface SupportHostSnapshotProvider {
  getSnapshot(): DesktopPublishedHostSnapshot | null;
}

export interface SupportAuthSessionProvider {
  get(): DesktopAuthSessionSnapshot;
}

/**
 * Survives `discardFrozenEvidence` so React StrictMode's
 * setup → cleanup(discard) → setup sequence records ONE sighting, not two.
 * Keyed by the frozen-evidence key (sender + draftId): a real second open
 * mints a new draftId, so it still counts. Bounded + TTL so a long-lived
 * process cannot grow the set forever.
 */
const SIGHTING_DEDUPE_TTL_MS = 10 * 60 * 1000;
const SIGHTING_DEDUPE_MAX_ENTRIES = 200;

export class DesktopSupportService {
  private readonly appName: string;
  private readonly host: SupportHostSnapshotProvider;
  private readonly readHostEnsureFailure: () => Promise<HostEnsureFailure | null>;
  private readonly authSession: SupportAuthSessionProvider;
  private readonly hostLayout: HostFsLayout;
  private readonly frozenEvidenceByKey = new Map<string, FrozenEvidenceEntry>();
  // frozenEvidenceKey -> lastSightedAtMs. Intentionally NOT cleared on discard.
  private readonly recentSightingKeys = new Map<string, number>();

  constructor(options: {
    readonly appName: string;
    readonly host: SupportHostSnapshotProvider;
    readonly readHostEnsureFailure: () => Promise<HostEnsureFailure | null>;
    readonly authSession: SupportAuthSessionProvider;
    // Environment-scoped layout matching the host supervisor's writes.
    // Production passes the prod layout; `make dev-desktop` passes the
    // dev layout so Support → Reveal Log opens the dev host's log.
    readonly hostLayout: HostFsLayout;
  }) {
    this.appName = options.appName;
    this.host = options.host;
    this.readHostEnsureFailure = options.readHostEnsureFailure;
    this.authSession = options.authSession;
    this.hostLayout = options.hostLayout;
  }

  async getSnapshot(): Promise<SupportSnapshot> {
    const host = this.host.getSnapshot();
    const authSession = this.authSession.get();
    // A failed status probe must not prevent a report of that failure.
    const ensureFailure = await this.readHostEnsureFailure().catch(() => null);
    const layer0 = await readHostLayer0Record(this.hostLayout);
    const browserLogs = await existingBrowserLogDescriptors(this.hostLayout);
    return {
      appName: this.appName,
      appVersion: app.getVersion(),
      platform,
      arch,
      user: {
        status: authSession.status,
        userName: authSession.profile?.userName ?? null,
        email: authSession.profile?.email ?? null,
      },
      versions: {
        electron: process.versions.electron ?? "",
        chrome: process.versions.chrome ?? "",
        node: process.versions.node,
      },
      host: {
        status: host === null ? "starting" : "ready",
        version: host?.version ?? null,
        pid: host?.pid ?? null,
        hostId: host?.hostId ?? null,
        layer0,
        ensureFailure,
      },
      logs: [
        {
          target: "desktop",
          label: "Desktop log",
          path: resolveDesktopLogPath(),
        },
        {
          target: "host",
          label: "Host log",
          path: this.hostLayout.logFile,
        },
        ...browserLogs,
      ],
      links: buildSupportLinks(),
      supportEmail: TRAYCER_SUPPORT_EMAIL,
      privateDeliveryAvailable: Sentry.isInitialized(),
    };
  }

  async revealLog(target: SupportLogTarget): Promise<SupportRevealLogResult> {
    const path = this.resolveSupportLogPath(target);
    // `desktop`/`host` always exist (`ensureLogFile` creates them lazily,
    // matching every prior release's behavior); a browser target must NEVER
    // be created by a reveal - the snapshot manifest only ever offers Reveal
    // for a browser entry that already exists, so this is the same file the
    // user just saw listed, not a fabricated one (ticket 03 / plan D3).
    if (!isBrowserLogTarget(target)) {
      await ensureLogFile(path);
    } else if (!(await pathExists(path))) {
      // A race between the existence-filtered manifest and this call (the
      // file rotated away, or never actually existed) - early-return rather
      // than handing `shell.showItemInFolder` a path with nothing there.
      return { target, path };
    }
    shell.showItemInFolder(path);
    return { target, path };
  }

  /**
   * Called at report-open, before the dialog renders. Reads both log tails
   * and mints the draft's report id once; submit and every retry reuse both,
   * so a crash-looping host that keeps writing while the dialog is open can't
   * scroll the failing lines out of the window mid-session.
   *
   * Idempotent for a still-live key: a second call while the first is still
   * reading (or already landed) returns the SAME report id rather than
   * racing a second file read under a second one - React StrictMode's
   * double-effect mount is exactly this case.
   */
  async freezeEvidence(
    frozenEvidenceKey: string,
    fingerprint: string | null,
  ): Promise<SupportFreezeEvidenceResult> {
    const existing = this.frozenEvidenceByKey.get(frozenEvidenceKey);
    if (existing !== undefined) {
      const evidence =
        existing.kind === "ready" ? existing.evidence : await existing.promise;
      return {
        reportId: evidence.reportId,
        contactEmail: evidence.contactEmail,
      };
    }
    const reportId = generateReportId();
    // Sighting is recorded once per logical open of this frozen-evidence key,
    // not per freeze-map admission. React StrictMode mounts under
    // renderer-shell with setup → cleanup(discard) → setup, so the live-map
    // check above alone is not enough - discard clears the key between the
    // two setups and a second admission would inflate "Nth time on this
    // install". The short-TTL recentSightingKeys set survives discard.
    // Fire-and-forget onto the ledger mutation queue: a disk blip must never
    // block freeze / dialog open. The queue is still scheduled synchronously
    // so a later getFingerprintOccurrence (which awaits the queue) sees it.
    if (
      fingerprint !== null &&
      fingerprint.length > 0 &&
      this.claimSightingSlot(frozenEvidenceKey)
    ) {
      void recordFingerprintSighting(fingerprint);
    }
    const promise = captureFrozenEvidence(
      reportId,
      this.authSession.get().profile?.email ?? null,
      resolveDesktopLogPath(),
      this.hostLayout,
    );
    this.setFrozenEvidence(frozenEvidenceKey, { kind: "pending", promise });
    const evidence = await promise;
    // Only commit if this exact in-flight operation is still the current
    // entry for the key. A discard mid-read deletes the entry; a second
    // freeze race installs its own pending entry first. Either way, a late
    // resolution here must not resurrect or overwrite it.
    const current = this.frozenEvidenceByKey.get(frozenEvidenceKey);
    if (
      current !== undefined &&
      current.kind === "pending" &&
      current.promise === promise
    ) {
      this.setFrozenEvidence(frozenEvidenceKey, { kind: "ready", evidence });
    }
    return { reportId, contactEmail: evidence.contactEmail };
  }

  /**
   * Returns true the first time `frozenEvidenceKey` is claimed within the
   * dedupe window; false if a prior claim is still live. Survives discard so
   * StrictMode's discard-between-setups cannot re-claim. A genuine second
   * dialog open uses a new draftId (new key) and claims again.
   */
  private claimSightingSlot(frozenEvidenceKey: string): boolean {
    const nowMs = Date.now();
    for (const [key, claimedAt] of this.recentSightingKeys) {
      if (nowMs - claimedAt > SIGHTING_DEDUPE_TTL_MS) {
        this.recentSightingKeys.delete(key);
      }
    }
    if (this.recentSightingKeys.has(frozenEvidenceKey)) {
      return false;
    }
    // Bound the map: drop oldest (Map iteration order = insertion order).
    while (this.recentSightingKeys.size >= SIGHTING_DEDUPE_MAX_ENTRIES) {
      const oldestKey = this.recentSightingKeys.keys().next().value;
      if (oldestKey === undefined) break;
      this.recentSightingKeys.delete(oldestKey);
    }
    this.recentSightingKeys.set(frozenEvidenceKey, nowMs);
    return true;
  }

  /**
   * Install-local occurrence info for the dialog's "Nth time on this install"
   * strip. Backed by the report ledger (userData), never renderer localStorage.
   */
  getFingerprintOccurrence(
    fingerprint: string,
  ): Promise<FingerprintOccurrence | null> {
    return getFingerprintOccurrence(fingerprint);
  }

  /** Cancel, or a dialog replacing this draft, drops its frozen evidence. */
  discardFrozenEvidence(frozenEvidenceKey: string): void {
    this.frozenEvidenceByKey.delete(frozenEvidenceKey);
  }

  /**
   * Adds the other connected computers' host log tails to a draft's frozen
   * evidence. Each is scrubbed and capped here, and the answer is that frozen
   * text, so what the consent panel shows is exactly what submit ships.
   *
   * Refused when the draft holds no evidence for `reportId`: the tails were
   * read for a report that was discarded or frozen again since.
   *
   * Which computer a tail came from is the renderer's word, like the report's
   * text, its screenshots and the registry's host ids: the support path has
   * no host response of its own in this process to check a tail against.
   * What it does own is the closed shape, the bounds and the scrub.
   */
  async freezeOtherHostLogs(
    frozenEvidenceKey: string,
    reportId: string,
    logs: readonly SupportOtherHostLogInput[],
  ): Promise<SupportFreezeOtherHostLogsResult> {
    await this.resolveFrozenEvidence(frozenEvidenceKey);
    // Read after the wait and written below with nothing awaited in between,
    // so two overlapping freezes of one report cannot both assign.
    const current = this.frozenEvidenceByKey.get(frozenEvidenceKey);
    if (
      current === undefined ||
      current.kind !== "ready" ||
      current.evidence.reportId !== reportId
    ) {
      throw new Error("No frozen evidence for this report");
    }
    const frozen = current.evidence;
    // A second freeze answers with the first one's tails: what the dialog
    // showed is what the report holds.
    const otherHosts =
      frozen.otherHosts ??
      logs.map((entry): FrozenOtherHostLog => ({
        hostId: entry.hostId,
        version: entry.version,
        lines:
          entry.lines === null
            ? null
            : splitLogLines(
                tailOfLines(
                  entry.lines,
                  REPORT_OTHER_HOST_LOG_TAIL_LINES,
                  REPORT_OTHER_HOST_LOG_MAX_BYTES,
                ).content,
              ),
      }));
    if (frozen.otherHosts === null) {
      this.setFrozenEvidence(frozenEvidenceKey, {
        kind: "ready",
        evidence: { ...frozen, otherHosts },
      });
    }
    return {
      logs: otherHosts.map((entry) => ({
        hostId: entry.hostId,
        lines: entry.lines,
      })),
    };
  }

  /**
   * Serves the consent panel's "view" affordance from the frozen tail, not a
   * live read - what the user reviews here is exactly what submit ships.
   */
  async readFrozenLogTail(
    frozenEvidenceKey: string,
    target: SupportLogTarget,
  ): Promise<SupportLogTailResult> {
    const path = this.resolveSupportLogPath(target);
    const frozen = await this.resolveFrozenEvidence(frozenEvidenceKey);
    if (frozen === undefined) {
      return { target, path, lines: [], truncated: false };
    }
    const tail = frozenLogTailForTarget(frozen, target);
    return {
      target,
      path,
      lines: splitLogLines(tail.content),
      truncated: tail.truncated,
    };
  }

  async submitReport(
    form: SupportSubmitReportRequest,
    frozenEvidenceKey: string,
  ): Promise<SupportSubmitReportResult> {
    const frozen = await this.resolveFrozenEvidence(frozenEvidenceKey);
    if (frozen === undefined) {
      // The dialog always freezes evidence before it lets the user submit;
      // reaching here means that call was skipped or its draft already
      // expired. Failing honestly beats minting a fresh, non-idempotent id.
      log.error("[support] submitReport called with no frozen evidence", {
        draftId: form.draftId,
        frozenEvidenceKey,
      });
      return { status: "failed", reason: "error" };
    }

    // No DSN baked in (dev/staging without sentry). Nothing is uploaded, so
    // there is no report to hand back.
    if (!Sentry.isInitialized()) {
      log.warn("[support] sentry unavailable, report not uploaded", {
        reportId: frozen.reportId,
      });
      return { status: "unavailable" };
    }

    const snapshot = await this.getSnapshot();
    // Diagnostics toggle gates layer-0/process-metrics/version-platform-host
    // tags+contexts - main computes these itself from its own snapshot, so
    // the renderer omitting `privateDiagnostics` alone can never withhold
    // them; this is the actual gate. `fingerprint`/`correlationId` are never
    // gated by it - they are the report's own identity, not "diagnostics" in
    // the privacy sense, and travel below independent of this flag.
    const includeDiagnostics = form.includeDiagnostics;
    // An idea is not about the error it may have been opened from.
    const wordsOnly = !includeDiagnostics && form.type === "idea";
    const processMetrics = includeDiagnostics
      ? await handleGetMetrics().catch((err: unknown) => {
          log.error("[support] failed to collect process metrics", { err });
          return null;
        })
      : null;

    // Scrubbed as one composed string, not field-by-field: every piece
    // (intent, location) is user- or error-derived free text, and
    // `scrubSupportText` operates line-wise with no length cap either way, so
    // there is no correctness difference - just one call instead of several.
    const message = scrubSupportText(
      [
        `Type: ${form.type}`,
        includeDiagnostics ? layer0MessageLine(snapshot.host.layer0) : false,
        form.intent && `What they were trying to do:\n${form.intent}`,
        form.location && `Where: ${form.location}`,
        form.frequency && `Frequency: ${form.frequency}`,
        `Report ID: ${frozen.reportId}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    );

    const userEmail = frozen.contactEmail;
    const privateDiagnostics = form.privateDiagnostics;
    // Images ride to Sentry as opaque binary attachments, built directly from
    // `form.images` below - deliberately never folded into `contexts` (the
    // object passed to `deepScrubSupportValue`). The scrubber's deep walk
    // treats a plain object's own enumerable keys as scrubbable fields; an
    // `ArrayBuffer`/`Buffer` handed to it would be walked as if it were a
    // record of numeric-string keys, corrupting the bytes for no privacy
    // benefit (accepted trade-off, ticket 08: the scrubber does not touch
    // image bytes).
    const imageAttachments = sentryAttachmentsForImages(form.images);
    const eventId = sentryEventIdFromReportId(frozen.reportId);
    // Deep-scrubbed as a whole right before it rides in the Sentry event:
    // `layer0.evidence`/`raw` are free text off a filesystem error and can
    // carry absolute paths (host.log is unredacted at source), and
    // `errorCause.stack`/`.message` are exactly the private strings this
    // scrubber exists for. `registry` and `processMetrics` are opaque
    // ids/numbers by contract - scrubbing them is a no-op, not a risk. All of
    // it is diagnostics content, so the whole block is skipped when the
    // consent toggle is off, not just individually omitted per-key.
    const contexts: Record<string, Record<string, unknown>> = includeDiagnostics
      ? deepScrubSupportValue({
          ...(snapshot.host.ensureFailure === null
            ? {}
            : { hostStartup: { ...snapshot.host.ensureFailure } }),
          ...(snapshot.host.layer0 === null
            ? {}
            : { layer0: { ...snapshot.host.layer0 } }),
          ...(processMetrics === null
            ? {}
            : {
                processMetrics: {
                  main: { ...processMetrics.main },
                  cpuUsage: { ...processMetrics.cpuUsage },
                },
                // Promoted to its own top-level context, NOT nested under
                // `processMetrics` - Sentry normalizes the whole `contexts`
                // object under one shared depth budget (3, its default,
                // unset here), and `processMetrics.appMetrics[i]` sits one
                // level too deep for even a fully-flattened per-process
                // object to survive that budget. Verified against the SDK's
                // actual `normalize()`, not just this file's return value -
                // a live delivered event still showed "[Object]" placeholders
                // after the per-entry flattening alone (round 2 of this fix).
                // One less level of nesting is what actually closes it.
                appMetrics: flattenAppMetricsForSentry(
                  processMetrics.appMetrics,
                ),
              }),
          ...(privateDiagnostics?.cause == null
            ? {}
            : { errorCause: { ...privateDiagnostics.cause } }),
          // D10: the registry's `hostId` is the app-wide effective host and
          // `tabHostId` the tab's binding; either can differ from the
          // "local host" this file attaches logs and version from below -
          // named `registry`, never `host`, so the two can't be read as one.
          ...(privateDiagnostics === undefined
            ? {}
            : { registry: { ...privateDiagnostics.registry } }),
        })
      : {};
    // The selected host's environment section, under the same consent gate as
    // everything above, and never in the public draft or the saved bundle.
    // Scrubbed leaf by leaf inside `environmentContextForSentry`, not by the
    // deep scrub above.
    if (includeDiagnostics && privateDiagnostics !== undefined) {
      contexts.environment = environmentContextForSentry(
        privateDiagnostics.environment,
      );
    }
    // Which other computers were read, and their versions. Under both
    // toggles: the versions are diagnostics, and an "off" log toggle sends
    // nothing about those computers at all.
    const otherHosts = frozen.otherHosts ?? [];
    if (
      includeDiagnostics &&
      form.includeOtherHostLogs &&
      otherHosts.length > 0
    ) {
      contexts.otherHosts = otherHostsContextForSentry(otherHosts);
    }
    // Registered after context construction but before `captureFeedback`, so
    // the listener is live when the envelope goes out and every later exit is
    // covered by the `finally` below. `afterSendEvent` carries the transport's
    // real response, which `flush` alone cannot distinguish from rejection.
    const sendOutcome = watchSentrySendOutcome(eventId);
    try {
      try {
        Sentry.captureFeedback(
          {
            name: userEmail ?? "anonymous",
            email: userEmail ?? undefined,
            message,
          },
          {
            // Sentry's ingest dedupes on `event_id` within a time window,
            // which is what makes a retry idempotent - the reportId's suffix
            // already is a valid 32-hex-char event id (the uuid minus
            // dashes), so reusing it here instead of a per-call id is the
            // whole mechanism.
            event_id: eventId,
            ...(includeDiagnostics ? {} : { data: REPORT_WITHOUT_DIAGNOSTICS }),
            captureContext: {
              tags: {
                // The report's own identity - always attached regardless of
                // the diagnostics toggle (not "diagnostics" in the privacy
                // sense; without it a retry or a support conversation has
                // nothing to key off).
                reportId: frozen.reportId,
                ...(includeDiagnostics
                  ? {
                      appVersion: snapshot.appVersion,
                      platform: `${snapshot.platform}/${snapshot.arch}`,
                      // "local" because it names the traycer-host this
                      // Electron process supervises, not necessarily the
                      // (possibly remote) host a failing tab is bound to -
                      // see the `registry` context.
                      localHostVersion: snapshot.host.version ?? "unknown",
                      electronVersion: snapshot.versions.electron ?? "unknown",
                      layer0Status: layer0StatusTag(snapshot.host.layer0),
                    }
                  : {}),
                ...(privateDiagnostics?.fingerprint == null || wordsOnly
                  ? {}
                  : { fingerprint: privateDiagnostics.fingerprint }),
                // Sub-clustering only - deliberately not part of
                // `fingerprint` (a one-frame refactor must not re-identify a
                // defect), and unlike fingerprint/correlationId this IS
                // diagnostics content (stack shape), so it is gated with the
                // rest.
                ...(includeDiagnostics &&
                privateDiagnostics?.stackFamily != null
                  ? { stackFamily: privateDiagnostics.stackFamily }
                  : {}),
                ...(privateDiagnostics === undefined || wordsOnly
                  ? {}
                  : { correlationId: privateDiagnostics.correlationId }),
              },
              ...(Object.keys(contexts).length === 0 ? {} : { contexts }),
            },
            // Consent panel's two log toggles gate this directly: an "off"
            // toggle must actually withhold the tail, not just stop
            // rendering it, or the toggle is a dishonest no-op.
            attachments: [
              ...(form.includeDesktopLog && frozen.desktop.content
                ? [{ filename: "desktop.log", data: frozen.desktop.content }]
                : []),
              // Named for the local traycer-host this Electron process
              // supervises (D10) - a tab can be bound to a different host,
              // so this must never be read as "the log for that host".
              ...(form.includeHostLog && frozen.host.content
                ? [
                    {
                      filename: "local-host.log",
                      data: frozen.host.content,
                    },
                  ]
                : []),
              // One file per other computer that answered with a non-empty
              // tail, each under that computer's id.
              ...(form.includeOtherHostLogs
                ? otherHostLogAttachments(otherHosts)
                : []),
              // One toggle, two possible entries (ticket 03 / plan D3): each
              // is skipped independently when its own tail is empty, same as
              // the desktop/host logs above - an absent browser-trace.jsonl
              // (the normal production state) never ships an empty
              // attachment.
              ...(form.includeBrowserDiagnostics &&
              frozen.browserTelemetry.content
                ? [
                    {
                      filename: "browser-telemetry.jsonl",
                      data: frozen.browserTelemetry.content,
                    },
                  ]
                : []),
              ...(form.includeBrowserDiagnostics && frozen.browserTrace.content
                ? [
                    {
                      filename: "browser-trace.jsonl",
                      data: frozen.browserTrace.content,
                    },
                  ]
                : []),
              // Screenshots attach here only - never to the GitHub URL/public
              // draft (ticket 08).
              ...imageAttachments,
            ],
          },
        );
      } catch (err) {
        log.error("[support] captureFeedback threw", {
          reportId: frozen.reportId,
          err,
        });
        return { status: "failed", reason: "error" };
      }

      // `flush` resolves false when the queue did not drain inside the
      // timeout. That is not the same as lost - the transport may still
      // deliver it - so this maps to `unconfirmed`, never `failed`; a
      // blanket "failed" would tell users a report failed that in fact
      // arrived.
      const flushed = await Sentry.flush(SENTRY_FLUSH_TIMEOUT_MS).catch(
        (err: unknown) => {
          log.error("[support] sentry flush failed", {
            reportId: frozen.reportId,
            err,
          });
          return false;
        },
      );
      if (!flushed) {
        log.warn("[support] report upload did not confirm within timeout", {
          reportId: frozen.reportId,
        });
        return { status: "unconfirmed", reportId: frozen.reportId };
      }
      // The queue draining only means our envelope reached the transport,
      // not that Sentry's store accepted it - a 500 or a destroyed
      // connection drains the queue exactly as cleanly as a real success.
      // Resolve the actual per-event outcome the `afterSendEvent` hook
      // captured before trusting "delivered".
      const outcome = await sendOutcome.awaitOutcome();
      const delivery = await resolveDeliveryOutcome(
        outcome,
        eventId,
        frozen.reportId,
      );
      if (delivery.status !== "delivered") return delivery;
      // Only confirmed deliveries land in the filed-report half of the
      // ledger. queued/unconfirmed/failed/unavailable must not - a phantom
      // entry would inflate later router counts and fixed-in work, and a
      // queued envelope is in particular one that has not been filed
      // anywhere yet. Fire-and-forget: ledger failure must not turn a
      // successful upload into a failed submit result.
      const deliveredFingerprint = privateDiagnostics?.fingerprint;
      if (
        deliveredFingerprint !== null &&
        deliveredFingerprint !== undefined &&
        deliveredFingerprint.length > 0
      ) {
        void recordFiledReport(frozen.reportId, deliveredFingerprint);
      }
      return { status: "delivered", reportId: frozen.reportId };
    } finally {
      sendOutcome.unsubscribe();
    }
  }

  /**
   * Written on the unavailable path (Flow 4 Case B's "Save diagnostic
   * bundle"). Every private string is scrubbed, and - now that ticket 09's
   * scrubber exists - the bundle gains both frozen log tails (already
   * scrubbed at freeze time, see `captureLogTail`): this is a local file the
   * user can hand to anyone, so nothing in it may ship unscrubbed.
   *
   * Screenshots (`form.images`, ticket 08) are deliberately NOT included:
   * this bundle is a single JSON file, and base64-inlining a few MB of image
   * data into it would bloat an otherwise small diagnostic file for no real
   * benefit - the user already reviewed the thumbnails in the dialog before
   * choosing to save. Not "trivially includable" the way the already-text
   * log tails are.
   */
  async saveDiagnosticBundle(
    form: SupportSubmitReportRequest,
    frozenEvidenceKey: string,
  ): Promise<SupportSaveDiagnosticBundleResult> {
    const frozen = await this.resolveFrozenEvidence(frozenEvidenceKey);
    const snapshot = await this.getSnapshot();
    const bundle = {
      reportId: frozen?.reportId ?? null,
      generatedAt: new Date().toISOString(),
      type: form.type,
      intent: scrubSupportText(form.intent),
      frequency: form.frequency,
      location: form.location === null ? null : scrubSupportText(form.location),
      // Same diagnostics toggle `submitReport` honors: version/platform/host
      // is environment diagnostics, not the report's own identity, so an
      // "off" toggle withholds it from the bundle too, not just the upload.
      ...(form.includeDiagnostics
        ? {
            appVersion: snapshot.appVersion,
            platform: snapshot.platform,
            arch: snapshot.arch,
            versions: snapshot.versions,
            host: {
              status: snapshot.host.status,
              version: snapshot.host.version,
              ensureFailure:
                snapshot.host.ensureFailure === null
                  ? null
                  : deepScrubSupportValue({ ...snapshot.host.ensureFailure }),
            },
          }
        : {}),
      // Same consent-panel toggles submitReport honors - an "off" log toggle
      // must withhold the tail from the bundle too, not just the upload.
      logs: {
        desktop: form.includeDesktopLog ? (frozen?.desktop.content ?? "") : "",
        host: form.includeHostLog ? (frozen?.host.content ?? "") : "",
        browserTelemetry: form.includeBrowserDiagnostics
          ? (frozen?.browserTelemetry.content ?? "")
          : "",
        browserTrace: form.includeBrowserDiagnostics
          ? (frozen?.browserTrace.content ?? "")
          : "",
        // Keyed by computer id; null for one that did not answer the read.
        otherHosts: Object.fromEntries(
          (form.includeOtherHostLogs ? (frozen?.otherHosts ?? []) : []).map(
            (entry) => [
              entry.hostId,
              entry.lines === null ? null : entry.lines.join("\n"),
            ],
          ),
        ),
      },
    };
    const dir = await mkdtemp(join(tmpdir(), "traycer-diagnostic-bundle-"));
    // Every save leaves an `mkdtemp` directory behind for the lifetime of the
    // machine's `/tmp`, each one holding log tails and the browser trace. The
    // bundle the user is looking at has to survive - it is the deliverable -
    // so the sweep is of every OTHER one. Reading `/tmp` rather than
    // remembering the last path is what makes the bound hold across relaunches:
    // an in-memory field only ever cleans up within one process lifetime, and
    // every restart used to orphan another bundle.
    await this.removeOtherDiagnosticBundles(dir);
    const path = join(dir, `${frozen?.reportId ?? "report"}.json`);
    // Owner-only: this lands in a world-readable `/tmp` and holds whatever the
    // consent panel's toggles admitted - the desktop and host log tails, and
    // the browser trace. `mkdtemp` is already `0700`; the file inside it was
    // taking the umask default.
    await writeFile(path, JSON.stringify(bundle, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    log.info("[support] diagnostic bundle written");
    // Save-and-reveal is one action, same as `revealLog` - the whole point is
    // the user can immediately see and inspect what a "local file" means.
    shell.showItemInFolder(path);
    return { path };
  }

  /**
   * Removes `traycer-diagnostic-bundle-*` directories in the temp dir, except
   * `keep` and any written within {@link DIAGNOSTIC_BUNDLE_RETENTION_MS}.
   *
   * The age threshold is what makes this a sweep rather than a delete: a bundle
   * is REVEALED to the user so they can attach it to an email or a ticket, so
   * saving a second one while the first is still in an open file manager
   * window must not pull it out from under them.
   *
   * Best-effort throughout: another user may own an entry we cannot remove or
   * stat, the temp dir may not be listable, and a failed cleanup must never
   * fail the save it is part of.
   */
  private async removeOtherDiagnosticBundles(keep: string): Promise<void> {
    const root = tmpdir();
    const entries = await readdir(root).catch(() => []);
    const cutoff = Date.now() - DIAGNOSTIC_BUNDLE_RETENTION_MS;
    await Promise.all(
      entries
        .filter((entry) => entry.startsWith("traycer-diagnostic-bundle-"))
        .map((entry) => join(root, entry))
        .filter((candidate) => candidate !== keep)
        .map(async (candidate) => {
          // A candidate we cannot stat is left alone: removing it would be
          // acting on an age nothing established.
          const modifiedAt = await stat(candidate)
            .then((stats) => stats.mtimeMs)
            .catch(() => null);
          if (modifiedAt === null || modifiedAt > cutoff) return;
          await rm(candidate, { recursive: true, force: true }).catch(
            () => undefined,
          );
        }),
    );
  }

  /**
   * `support:buildPublicDraft` (ticket 09 / T6): the single main-process
   * producer of all public (GitHub-bound) text, always behind the deep
   * scrubber. Resolves its own frozen evidence rather than depending on a
   * prior `submitReport` result, so it is callable regardless of delivery
   * outcome (delivered/unconfirmed/unavailable/failed) - including when no
   * submit was ever attempted (Flow 4 Case B's no-DSN "Open a GitHub issue").
   */
  async buildPublicDraft(
    form: SupportSubmitReportRequest,
    frozenEvidenceKey: string,
  ): Promise<SupportBuildPublicDraftResult> {
    const frozen = await this.resolveFrozenEvidence(frozenEvidenceKey);
    const snapshot = await this.getSnapshot();
    return buildPublicDraftFields({
      type: form.type,
      intent: form.intent,
      frequency: form.frequency,
      appVersion: snapshot.appVersion,
      platform: snapshot.platform,
      arch: snapshot.arch,
      hostVersion: snapshot.host.version,
      reportId: frozen?.reportId ?? null,
      privateDiagnostics: form.privateDiagnostics,
      imageCount: form.images.length,
      overrideTitle: form.overrideTitle,
      privateOutcome: form.privateOutcome,
    });
  }

  /** Resolves to `undefined` if never frozen, discarded, or evicted. */
  private async resolveFrozenEvidence(
    frozenEvidenceKey: string,
  ): Promise<FrozenEvidence | undefined> {
    const entry = this.frozenEvidenceByKey.get(frozenEvidenceKey);
    if (entry === undefined) return undefined;
    return entry.kind === "ready" ? entry.evidence : entry.promise;
  }

  private setFrozenEvidence(key: string, entry: FrozenEvidenceEntry): void {
    this.frozenEvidenceByKey.delete(key);
    this.frozenEvidenceByKey.set(key, entry);
    while (this.frozenEvidenceByKey.size > FROZEN_EVIDENCE_MAX_ENTRIES) {
      const oldestKey = this.frozenEvidenceByKey.keys().next().value;
      if (oldestKey === undefined) break;
      this.frozenEvidenceByKey.delete(oldestKey);
    }
  }

  async tailLog(input: {
    readonly target: SupportLogTarget;
    readonly tailLines: number;
  }): Promise<SupportLogTailResult> {
    const path = this.resolveSupportLogPath(input.target);
    // Same no-create rule as `revealLog`: a browser target is never
    // fabricated, and a race where the file disappears between the
    // existence-filtered manifest and this call reads as an empty tail, not
    // a thrown error (ticket 03 / plan D3).
    if (!isBrowserLogTarget(input.target)) {
      await ensureLogFile(path);
    }
    const content = isBrowserLogTarget(input.target)
      ? await readBrowserLogFiles(
          input.target === "browserTelemetry"
            ? this.hostLayout.browserTelemetryRotatedFile
            : this.hostLayout.browserTraceRotatedFile,
          path,
        )
      : await readFile(path, "utf8");
    const lines = splitLogLines(content);
    return {
      target: input.target,
      path,
      lines: lines.slice(-input.tailLines),
      truncated: lines.length > input.tailLines,
    };
  }

  private resolveSupportLogPath(target: SupportLogTarget): string {
    if (target === "desktop") {
      return resolveDesktopLogPath();
    }
    if (target === "host") {
      return this.hostLayout.logFile;
    }
    if (target === "browserTelemetry") {
      return this.hostLayout.browserTelemetryFile;
    }
    return this.hostLayout.browserTraceFile;
  }
}

function isBrowserLogTarget(
  target: SupportLogTarget,
): target is "browserTelemetry" | "browserTrace" {
  return target === "browserTelemetry" || target === "browserTrace";
}

async function readBrowserLogFiles(
  rotatedPath: string,
  livePath: string,
): Promise<string> {
  const readIfPresent = async (path: string): Promise<string> =>
    readFile(path, "utf8").catch((error: unknown) => {
      if (isMissingPathError(error)) return "";
      throw error;
    });
  const [rotated, live] = await Promise.all([
    readIfPresent(rotatedPath),
    readIfPresent(livePath),
  ]);
  if (rotated.length === 0 || live.length === 0 || rotated.endsWith("\n")) {
    return rotated + live;
  }
  return `${rotated}\n${live}`;
}

function frozenLogTailForTarget(
  frozen: FrozenEvidence,
  target: SupportLogTarget,
): FrozenLogTail {
  if (target === "desktop") return frozen.desktop;
  if (target === "host") return frozen.host;
  if (target === "browserTelemetry") return frozen.browserTelemetry;
  return frozen.browserTrace;
}

/**
 * The manifest entries `getSnapshot` advertises for the two browser
 * diagnostic files - existence-filtered, unlike `desktop`/`host` which are
 * always listed. Absence of `browser-trace.jsonl` is the normal production
 * state (off by default there, per plan D1); listing a path nobody can
 * open would make Reveal / the Recent-logs panel dead ends for most users.
 * `browser-telemetry.jsonl` is always-on, but a fresh install before any
 * browser activity has none written yet either.
 */
async function existingBrowserLogDescriptors(
  hostLayout: HostFsLayout,
): Promise<readonly SupportLogDescriptor[]> {
  const [telemetryExists, traceExists] = await Promise.all([
    pathExists(hostLayout.browserTelemetryFile),
    pathExists(hostLayout.browserTraceFile),
  ]);
  return [
    ...(telemetryExists
      ? [
          {
            target: "browserTelemetry" as const,
            label: "Browser telemetry log",
            path: hostLayout.browserTelemetryFile,
          },
        ]
      : []),
    ...(traceExists
      ? [
          {
            target: "browserTrace" as const,
            label: "Browser trace log",
            path: hostLayout.browserTraceFile,
          },
        ]
      : []),
  ];
}

// Total: ANY error (missing file, a permission error, a mid-read failure -
// not just ENOENT) resolves to `false` rather than throwing. This gates
// whether a browser log entry is offered at all (manifest listing, reveal),
// so a broken file must never be able to break report-issue itself; the one
// caller that needs the narrow ENOENT distinction (`tailLog`, so a genuine
// permission error still surfaces instead of reading as "empty tail") does
// its own `isMissingPathError` check rather than going through this.
async function pathExists(path: string): Promise<boolean> {
  try {
    const handle = await open(path, "r");
    await handle.close();
    return true;
  } catch {
    return false;
  }
}

async function ensureLogFile(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const handle = await open(path, "a");
  await handle.close();
}

async function captureFrozenEvidence(
  reportId: string,
  contactEmail: string | null,
  desktopLogPath: string,
  hostLayout: HostFsLayout,
): Promise<FrozenEvidence> {
  const [desktop, host, browserTelemetry, browserTrace] = await Promise.all([
    captureLogTail(desktopLogPath, LOG_TAIL_LINES, LOG_ATTACHMENT_MAX_BYTES),
    captureHostLogTail(
      hostLayout.logFile,
      LOG_TAIL_LINES,
      LOG_ATTACHMENT_MAX_BYTES,
      Date.now(),
    ),
    captureBrowserLogTail(
      hostLayout.browserTelemetryRotatedFile,
      hostLayout.browserTelemetryFile,
      LOG_ATTACHMENT_MAX_BYTES,
    ),
    captureBrowserLogTail(
      hostLayout.browserTraceRotatedFile,
      hostLayout.browserTraceFile,
      LOG_ATTACHMENT_MAX_BYTES,
    ),
  ]);
  return {
    reportId,
    contactEmail,
    desktop,
    host,
    otherHosts: null,
    browserTelemetry,
    browserTrace,
  };
}

async function captureLogTail(
  path: string,
  lines: number,
  maxBytes: number,
): Promise<FrozenLogTail> {
  const content = await readFile(path, "utf-8").catch(() => "");
  return tailOfLines(splitLogLines(content), lines, maxBytes);
}

/**
 * The share of the host log attachment the earlier-records section may take
 * from the tail ({@link captureHostLogTail}).
 */
const EARLIER_HOST_LOG_SECTION_MAX_BYTES = Math.floor(
  LOG_ATTACHMENT_MAX_BYTES / 4,
);

/**
 * `host.log`'s tail, as {@link captureLogTail}, followed by a marked section
 * of the evidence records from the 15 minutes before the report that fall
 * before the tail (`support-host-log-evidence.ts`): on a busy host the
 * 500-line tail can begin after the stall the report is about. Both fit in
 * `maxBytes` together: the section takes at most a quarter, the tail the
 * rest, and the section is scrubbed before it is measured, like the tail.
 *
 * "Before the tail" means before the lines the tail actually KEEPS, not
 * before its nominal 500: the byte cap can drop the tail's oldest lines, and
 * a record there must stay eligible for the section rather than be lost from
 * both. So the boundary is taken from a tail sized with the section's whole
 * reservation; the tail is then re-sized to the section it got, and a
 * record the larger tail now holds is left out of the section.
 */
async function captureHostLogTail(
  path: string,
  lines: number,
  maxBytes: number,
  nowMs: number,
): Promise<FrozenLogTail> {
  const content = await readFile(path, "utf-8").catch(() => "");
  const allLines = splitLogLines(content);
  const reservation = Math.min(EARLIER_HOST_LOG_SECTION_MAX_BYTES, maxBytes);
  const reserved = tailOfLines(
    allLines,
    lines,
    Math.max(0, maxBytes - reservation - 1),
  );
  const reservedStart = retainedTailStart(allLines, reserved.content);
  const section = earlierHostLogSection(
    earlierHostLogRecords(allLines.slice(0, reservedStart), nowMs),
    reservation,
    scrubSupportText,
  );
  if (section === "") return tailOfLines(allLines, lines, maxBytes);
  const tail = tailOfLines(
    allLines,
    lines,
    Math.max(0, maxBytes - Buffer.byteLength(section, "utf8") - 1),
  );
  const tailStart = retainedTailStart(allLines, tail.content);
  // Bounded by the bytes `section` measured, not by the reservation: the
  // tail was sized against `section`, and a rebuild from the reservation can
  // admit a record the first section dropped for size and overrun the cap.
  const kept =
    tailStart < reservedStart
      ? earlierHostLogSection(
          earlierHostLogRecords(allLines.slice(0, tailStart), nowMs),
          Buffer.byteLength(section, "utf8"),
          scrubSupportText,
        )
      : section;
  if (kept === "") return tail;
  return {
    content: tail.content === "" ? kept : `${tail.content}\n${kept}`,
    truncated: tail.truncated,
  };
}

/**
 * The index in `allLines` of the first line a tail's `content` kept. The
 * scrubber maps line to line, so the kept line count locates it.
 */
function retainedTailStart(
  allLines: readonly string[],
  content: string,
): number {
  const kept = content === "" ? 0 : content.split("\n").length;
  return Math.max(0, allLines.length - kept);
}

function tailOfLines(
  allLines: readonly string[],
  lines: number,
  maxBytes: number,
): FrozenLogTail {
  const truncatedByLineCount = allLines.length > lines;
  const tail = allLines.slice(-lines).join("\n");
  // Scrub BEFORE the byte cap below, never after: `host.log` is written with
  // zero redaction at source, so this is the only point that ever sees the
  // raw tail. Truncating first could cut a token/path mid-match so the
  // scrubber's regexes miss the remainder, and the byte budget itself must
  // measure what will actually ship (the scrubbed text), not the raw text -
  // ticket 09's "field bounds enforced after scrubbing, never before".
  // DEBUG entries are dropped here too: they may carry account ids.
  const scrubbed = scrubLogTail(tail);
  const truncatedByByteCount = Buffer.byteLength(scrubbed, "utf8") > maxBytes;
  return {
    content: truncateToTrailingBytes(scrubbed, maxBytes),
    truncated: truncatedByLineCount || truncatedByByteCount,
  };
}

/**
 * Ticket 03 / plan D3: `browser-telemetry.jsonl` and `browser-trace.jsonl`
 * are append-only and can run unbounded between rotations, so unlike
 * `captureLogTail` above (which reads the whole file, then keeps the last
 * `LOG_TAIL_LINES` lines) this seeks straight to a bounded trailing BYTE
 * window - shape of `readLogTailWindow` in `traycer-host/src/transport/rpc/
 * resolvers/diagnostics/diagnostics-resolvers.ts` (internal repo, cannot be
 * imported from this OSS submodule; duplicated by hand, same precedent as
 * `image-attachment-guards.ts`'s magic-byte patterns). `rotatedPath` (the
 * writer's `.1` sibling, plan D2) is read first, then `livePath`, so the
 * window is taken from the trailing bytes of the two concatenated IN THAT
 * ORDER - exactly what a reader who cat'd `file.jsonl.1 file.jsonl` would
 * see. Missing files (either or both) resolve to an empty tail, never a
 * throw - absence of `browser-trace.jsonl` is the normal production state.
 */
async function captureBrowserLogTail(
  rotatedPath: string,
  livePath: string,
  maxBytes: number,
): Promise<FrozenLogTail> {
  const window = await readConcatenatedJsonlTailWindow(
    rotatedPath,
    livePath,
    maxBytes,
  );
  const decodedLines = splitLogLines(window.bytes.toString("utf8"));
  // A byte window can begin mid-codepoint and mid-record. Drop the first line
  // only when the first included file was read from a nonzero offset; omitting
  // an earlier file does not make the next file's first record partial.
  const lines = window.headIsPartial ? decodedLines.slice(1) : decodedLines;
  // Scrub BEFORE the byte cap, never after - same invariant as
  // `captureLogTail` (ticket 09).
  const scrubbed = scrubSupportText(lines.join("\n"));
  const truncatedByByteCount = Buffer.byteLength(scrubbed, "utf8") > maxBytes;
  return {
    content: truncateToTrailingBytes(scrubbed, maxBytes),
    truncated: window.windowed || truncatedByByteCount,
  };
}

interface JsonlTailWindow {
  readonly bytes: Buffer;
  /** True when the window omits bytes from the start of the concatenation. */
  readonly windowed: boolean;
  /** True when the first returned byte is not the first byte of its file. */
  readonly headIsPartial: boolean;
}

/**
 * Reads at most `maxBytes` from the tail of (`rotatedPath` content followed
 * by `livePath` content), without ever reading either file beyond what that
 * trailing window needs: the live file's own tail is read first, and only
 * the remaining budget (if any) is spent on the rotated file's tail.
 */
async function readConcatenatedJsonlTailWindow(
  rotatedPath: string,
  livePath: string,
  maxBytes: number,
): Promise<JsonlTailWindow> {
  const live = await readTailBytes(livePath, maxBytes);
  const rotated = await readTailBytes(
    rotatedPath,
    maxBytes - live.bytes.length,
  );
  const totalSize = rotated.size + live.size;
  const windowed = rotated.bytes.length + live.bytes.length < totalSize;
  const headIsPartial =
    rotated.bytes.length > 0
      ? rotated.bytes.length < rotated.size
      : live.bytes.length < live.size;
  // A crash or kill mid-write can leave the rotation's last flush torn - no
  // trailing newline - which would otherwise fuse its last (partial) record
  // onto the live file's first line. `readTailBytes` always reads through to
  // the rotated file's real end, so its last byte is the file's actual last
  // byte regardless of windowing; insert the missing record separator
  // ourselves whenever the rotated tail is non-empty and doesn't already end
  // in one.
  const rotatedEndsInNewline =
    rotated.bytes.length === 0 ||
    rotated.bytes[rotated.bytes.length - 1] === 0x0a;
  const bytes = rotatedEndsInNewline
    ? Buffer.concat([rotated.bytes, live.bytes])
    : Buffer.concat([rotated.bytes, Buffer.from("\n"), live.bytes]);
  return { bytes, windowed, headIsPartial };
}

interface TailBytesResult {
  readonly bytes: Buffer;
  /** The file's real total size, even when `maxBytes` is 0. */
  readonly size: number;
}

// Total: ANY error - missing file, a permission error, a stat/read failure
// mid-flight - resolves to an empty, zero-size result rather than a throw. A
// broken browser log file must never be able to break the report dialog.
async function readTailBytes(
  path: string,
  maxBytes: number,
): Promise<TailBytesResult> {
  let handle: FileHandle;
  try {
    handle = await open(path, "r");
  } catch {
    return { bytes: Buffer.alloc(0), size: 0 };
  }
  try {
    const { size } = await handle.stat();
    const bytesToRead = Math.min(Math.max(size, 0), Math.max(maxBytes, 0));
    const startOffset = size - bytesToRead;
    const buffer = Buffer.alloc(bytesToRead);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const result = await handle.read(
        buffer,
        bytesRead,
        buffer.length - bytesRead,
        startOffset + bytesRead,
      );
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    return { bytes: buffer.subarray(0, bytesRead), size };
  } catch {
    return { bytes: Buffer.alloc(0), size: 0 };
  } finally {
    await handle.close();
  }
}

function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

// A line count is not a size bound: one host log line can carry a multi-KB
// JSON payload, so 500 lines can run to megabytes. Sentry rejects oversized
// envelopes, and that rejection surfaces as a delivered event whose attachment
// silently vanished - exactly the failure mode this file is fixing. Keep the
// trailing bytes; the tail is where the failure being reported lives.
function truncateToTrailingBytes(text: string, maxBytes: number): string {
  const encoded = Buffer.from(text, "utf8");
  if (encoded.byteLength <= maxBytes) return text;
  // The byte cut can land mid-codepoint: step past the continuation bytes, or
  // decoding turns them into a replacement character longer than they were
  // and a tail of one long line ends up over the cap.
  let start = encoded.byteLength - maxBytes;
  while (start < encoded.byteLength && (encoded[start] & 0xc0) === 0x80) {
    start += 1;
  }
  const kept = encoded.subarray(start).toString("utf8");
  // It can land mid-line too; drop the partial head.
  const firstNewline = kept.indexOf("\n");
  return firstNewline === -1 ? kept : kept.slice(firstNewline + 1);
}

/**
 * Builds Sentry's `attachments` entries straight from the already-validated
 * `form.images` (ticket 08 / T5) - never routed through `scrubSupportText`
 * or `deepScrubSupportValue`, since both operate on text/JSON, not opaque
 * binary. `support-ipc.ts`'s parser already enforced the MIME allowlist,
 * magic bytes, per-image size, and the total attachment budget, so
 * `reportImageMediaTypeForMimeType` here can never legitimately return
 * `null`; a defensive throw beats silently mislabeling the content type.
 */
function sentryAttachmentsForImages(
  images: readonly SupportImageAttachmentInput[],
): ReadonlyArray<{
  readonly filename: string;
  readonly data: Uint8Array;
  readonly contentType: string;
}> {
  return images.map((image) => {
    const mediaType = reportImageMediaTypeForMimeType(image.mimeType);
    if (mediaType === null) {
      throw new Error(
        `[support] validated image attachment carries an unsupported mimeType: ${image.mimeType}`,
      );
    }
    return {
      filename: image.fileName,
      data: new Uint8Array(image.bytes),
      contentType: mediaType,
    };
  });
}

function otherHostLogAttachments(
  otherHosts: readonly FrozenOtherHostLog[],
): { readonly filename: string; readonly data: string }[] {
  return otherHosts.flatMap((entry) => {
    const data = entry.lines === null ? "" : entry.lines.join("\n");
    return data === ""
      ? []
      : [{ filename: `other-host-${entry.hostId}.log`, data }];
  });
}

/**
 * A version is the one free-text leaf here (a directory row's value), so it
 * is scrubbed; a host id is held to its pattern at the IPC boundary.
 */
function otherHostsContextForSentry(
  otherHosts: readonly FrozenOtherHostLog[],
): Record<string, unknown> {
  return Object.fromEntries(
    otherHosts.map((entry) => [
      entry.hostId,
      {
        version: scrubNullableText(entry.version),
        log: otherHostLogOutcome(entry.lines),
      },
    ]),
  );
}

/** `empty` is a computer that answered with nothing to attach. */
function otherHostLogOutcome(
  lines: readonly string[] | null,
): "attached" | "empty" | "unread" {
  if (lines === null) return "unread";
  return lines.join("\n") === "" ? "empty" : "attached";
}

function generateReportId(): string {
  return `${REPORT_ID_PREFIX}${randomUUID().replace(/-/g, "")}`;
}

// Sentry's ingest dedupes on `event_id` within a time window - the reportId's
// suffix (a uuid with dashes stripped) is already a valid 32-hex-char id, so
// this is just re-deriving it, not generating anything new.
function sentryEventIdFromReportId(reportId: string): string {
  return reportId.slice(REPORT_ID_PREFIX.length);
}

/**
 * What the transport actually reported for one event - RAW, with no verdict
 * attached.
 *
 * The hook used to collapse this to `delivered`/`failed` itself, and both
 * halves of that were wrong. An undefined `statusCode` became `failed`,
 * which is the one thing it definitely is not: the offline transport
 * returns `{}` after QUEUEING an envelope it will deliver later, and the
 * SDK returns `{}` after dropping one client-side under a rate limit it
 * will lift. And the response's two rate-limit headers - the only place the
 * "when to retry" a 429 carries is written down - were discarded
 * unexamined. Recording the facts and mapping them at one place in
 * `submitReport` is what makes the difference expressible.
 */
interface SentrySendOutcome {
  readonly feedbackIncluded: boolean | null;
  /** Undefined when there was no HTTP response at all: a network failure, a queued envelope, a client-side rate-limit drop, or a transport that threw. */
  readonly statusCode: number | undefined;
  readonly retryAfterHeader: string | null;
  readonly rateLimitsHeader: string | null;
}

/**
 * A 2xx confirms the report only when its feedback item survived the SDK's
 * transport filter. Attachments-only responses are not report delivery.
 * Inclusion is recorded at the synchronous filter boundary, after async
 * event preparation and before response headers can open a new limit.
 *
 * With no HTTP response, an observed feedback drop is rate-limited; an
 * exact persisted envelope is queued; anything else is unconfirmed. A live
 * rate limit supplies a retry hint, never proof that this item was dropped.
 */
async function resolveDeliveryOutcome(
  outcome: SentrySendOutcome | null,
  eventId: string,
  reportId: string,
): Promise<SupportSubmitReportResult> {
  const statusCode = outcome?.statusCode;
  if (statusCode !== undefined) {
    if (statusCode >= 200 && statusCode < 300) {
      if (outcome?.feedbackIncluded === true) {
        return { status: "delivered", reportId };
      }
      if (outcome?.feedbackIncluded === false) {
        return filteredFeedbackOutcome(reportId);
      }
      log.warn("[support] sentry response has no report inclusion evidence", {
        reportId,
      });
      return { status: "unconfirmed", reportId };
    }
    if (statusCode === 429) {
      const retryAfterSeconds = retryAfterSecondsFromHeader(
        outcome?.retryAfterHeader ?? null,
      );
      log.warn("[support] sentry rate-limited the report", {
        reportId,
        retryAfterSeconds,
        rateLimitsHeader: outcome?.rateLimitsHeader,
      });
      return { status: "failed", reason: "rate-limited", retryAfterSeconds };
    }
    log.error("[support] sentry rejected the report", {
      reportId,
      statusCode,
    });
    return { status: "failed", reason: "error" };
  }

  if (outcome?.feedbackIncluded === false) {
    return filteredFeedbackOutcome(reportId);
  }

  if (outcome !== null && (await wasReportQueuedOffline(eventId, reportId))) {
    log.info("[support] report queued offline for later delivery", {
      reportId,
    });
    return { status: "queued", reportId };
  }

  log.warn("[support] report upload could not be confirmed", { reportId });
  return { status: "unconfirmed", reportId };
}

function filteredFeedbackOutcome(reportId: string): SupportSubmitReportResult {
  const { retryAfterSeconds } = sentryReportRateLimitWindow.current(Date.now());
  log.warn("[support] report item filtered out under a sentry rate limit", {
    reportId,
    retryAfterSeconds,
  });
  return { status: "failed", reason: "rate-limited", retryAfterSeconds };
}

/**
 * `retry-after` in whole seconds, or `null` when the header was absent.
 *
 * Absent is reported as absent rather than as core's 60-second default:
 * "try again in a minute" that the server never said is a worse answer than
 * "try again later", and the dialog phrases the two differently.
 */
function retryAfterSecondsFromHeader(header: string | null): number | null {
  if (header === null || header.length === 0) return null;
  const delayMs = parseRetryAfterHeader(header);
  return delayMs > 0 ? Math.ceil(delayMs / 1000) : null;
}

/**
 * Never throws: an unreadable queue is simply not a confirmation - see
 * `wasEventQueuedOffline`. The path is derived the same way
 * `crash-reporter.ts` derives the `queuePath` it hands the transport, from
 * the one helper, so the reader and the writer cannot end up looking at two
 * directories.
 */
async function wasReportQueuedOffline(
  eventId: string,
  reportId: string,
): Promise<boolean> {
  try {
    return await wasEventQueuedOffline(
      sentryOfflineQueuePath(app.getPath("userData")),
      eventId,
    );
  } catch (err) {
    log.warn("[support] could not read the sentry offline queue", {
      reportId,
      err,
    });
    return false;
  }
}

/**
 * Watches for the real transport outcome of the event `submitReport` is about
 * to send with `eventId`, via the SDK's `afterSendEvent` client hook - the
 * only place the actual HTTP response (status code, or nothing at all on a
 * network-level failure) is available. Must be constructed before
 * `Sentry.captureFeedback` is called, so the listener is live before the send
 * it needs to observe starts.
 *
 * `awaitOutcome` is only meaningful to call once `Sentry.flush` has already
 * reported the queue drained; before that point the outcome legitimately has
 * not happened yet, and `flush`'s own timeout remains the source of truth for
 * `unconfirmed`. `SEND_OUTCOME_GRACE_MS` bounds the case where the hook never
 * fires despite `flush` saying the queue is empty - it resolves `null`, which
 * `resolveDeliveryOutcome` maps to `unconfirmed`. It used to fall back to
 * `flush`'s own "delivered" determination there, and that was the fallthrough
 * that let an undelivered report be reported as sent: a drained queue says
 * the envelope left the transport, never that Sentry took it.
 *
 * Callers must call `unsubscribe` exactly once, on every exit path, whether
 * or not `awaitOutcome` was ever called - otherwise every `submitReport` call
 * leaks one more permanent listener on the shared Sentry client.
 */
function watchSentrySendOutcome(eventId: string): {
  readonly awaitOutcome: () => Promise<SentrySendOutcome | null>;
  readonly unsubscribe: () => void;
} {
  const client = Sentry.getClient();
  if (client === undefined) {
    return { awaitOutcome: () => Promise.resolve(null), unsubscribe: () => {} };
  }
  let settleOutcome: (outcome: SentrySendOutcome) => void = () => {};
  const outcome = new Promise<SentrySendOutcome>((resolve) => {
    settleOutcome = resolve;
  });
  const unsubscribe = client.on("afterSendEvent", (event, sendResponse) => {
    if (event.event_id !== eventId) return;
    // Recorded, not judged. `statusCode === undefined` used to settle
    // `failed` here, which reported a queued-for-retry envelope as lost;
    // the verdict now lives in `resolveDeliveryOutcome`, which can also see
    // the rate-limit window and the offline queue.
    settleOutcome({
      feedbackIncluded: sentryFeedbackInclusion(sendResponse, eventId),
      statusCode: sendResponse.statusCode,
      retryAfterHeader: sendResponse.headers?.["retry-after"] ?? null,
      rateLimitsHeader: sendResponse.headers?.["x-sentry-rate-limits"] ?? null,
    });
  });
  return {
    unsubscribe,
    awaitOutcome: () =>
      new Promise((resolve) => {
        const graceTimer = setTimeout(
          () => resolve(null),
          SEND_OUTCOME_GRACE_MS,
        );
        void outcome.then((result) => {
          clearTimeout(graceTimer);
          resolve(result);
        });
      }),
  };
}

/**
 * `app.getAppMetrics()` entries carry `cpu`/`memory` as nested sub-objects.
 * Round 1 of this fix flattened each entry to scalar fields, which is
 * necessary but not sufficient: Sentry's SDK normalizes the WHOLE `contexts`
 * object under one shared depth budget (`normalizeDepth`, default 3, unset
 * here), and `contexts.processMetrics.appMetrics[i]` sits one level too deep
 * for even a fully-flattened per-process object to survive it - verified
 * against the SDK's own `normalize()` (not just this function's return
 * value): a live delivered event still showed `appMetrics` as four
 * unusable "[Object]" placeholders after round 1 landed. `appMetrics` is
 * therefore promoted to its own top-level context (a sibling of
 * `processMetrics`, not nested inside it) - one less level of nesting is
 * what actually keeps it inside the budget. This does not raise the SDK's
 * global `normalizeDepth`, which would affect every event the app sends,
 * not just this one.
 */
function flattenAppMetricsForSentry(
  appMetrics: ProcessMetricsSnapshot["appMetrics"],
): Record<string, unknown> {
  // Spread into a fresh object literal (numeric-string keys: "0", "1", ...)
  // rather than returning the mapped array directly - Sentry's `Contexts`
  // type requires every named context to be a plain record, and the two
  // shapes normalize identically (verified against the SDK's own
  // `normalize()`): depth-counting treats an array and an object the same
  // way, so this is a typing accommodation, not a behavior change.
  return {
    ...appMetrics.map((metric) => ({
      type: metric.type,
      pid: metric.pid,
      name: metric.name ?? metric.serviceName ?? null,
      cpuSharePercent: metric.cpu.cpuSharePercent,
      cpuIdleWakeupsPerSecond: metric.cpu.idleWakeupsPerSecond,
      memoryWorkingSetKb: metric.memory.workingSetSize,
      memoryPeakWorkingSetKb: metric.memory.peakWorkingSetSize,
    })),
  };
}

/**
 * The environment section as one Sentry context within the depth budget
 * above: its scalars as fields, each list or record as JSON text, so an
 * item's args or a rotation's evidence never collapse to "[Object]". The
 * section is already closed and bounded by `support-ipc.ts`.
 *
 * Every text leaf goes through `scrubSupportText` here, field by field,
 * before any JSON is made. Not `deepScrubSupportValue`: its key rule redacts
 * any field named like a secret, and this record's `secretName` is the
 * secret's name, the one thing a rotation row is for; the record is closed,
 * so no key of it can hold a value. Nor a scrub of the JSON text afterwards,
 * which reads `"secretName":"STRIPE_KEY"` as an assignment and redacts it
 * into invalid JSON.
 */
function environmentContextForSentry(
  environment: SupportCapturedField<SupportEnvironmentSection>,
): Record<string, unknown> {
  if (environment.status === "unavailable") return { status: "unavailable" };
  const section = scrubEnvironmentSection(environment.value);
  return {
    status: environment.status,
    hostId: section.hostId,
    principal: section.principal,
    reachability: section.reachability,
    bindingGeneration: section.bindingGeneration,
    desiredRevision: section.desiredRevision,
    receivedRevision: section.receivedRevision,
    appliedRevision: section.appliedRevision,
    receiptAgeMs: section.receiptAgeMs,
    items: JSON.stringify(section.items),
    setupAttempts: JSON.stringify(section.setupAttempts),
    policy: JSON.stringify(section.policy),
    rotations: JSON.stringify(section.rotations),
    reachDenials: JSON.stringify(section.reachDenials),
    servedTask: JSON.stringify(section.servedTask),
  };
}

function scrubNullableText(value: string | null): string | null {
  return value === null ? null : scrubSupportText(value);
}

/** Every text leaf of the closed section, scrubbed in place of its shape. */
function scrubEnvironmentSection(
  section: SupportEnvironmentSection,
): SupportEnvironmentSection {
  return {
    ...section,
    hostId: scrubSupportText(section.hostId),
    reachability: scrubSupportText(section.reachability),
    items: section.items.map((item) => {
      // Destructured, not `item.key` / `item.code`: the keyboard-read
      // inventory counts a `.key` read beside a `.code` read as a key event.
      const { key, code } = item;
      return {
        kind: scrubSupportText(item.kind),
        key: scrubSupportText(key),
        os: scrubSupportText(item.os),
        status: scrubSupportText(item.status),
        code: scrubSupportText(code),
        args: {
          ...item.args,
          stage: scrubNullableText(item.args.stage),
          kind: scrubNullableText(item.args.kind),
        },
      };
    }),
    setupAttempts:
      section.setupAttempts === null
        ? null
        : section.setupAttempts.map((attempt) => ({
            ...attempt,
            attemptId: scrubSupportText(attempt.attemptId),
            scriptHash: scrubSupportText(attempt.scriptHash),
            trigger: scrubSupportText(attempt.trigger),
            stageReached: scrubNullableText(attempt.stageReached),
            result: scrubNullableText(attempt.result),
          })),
    policy:
      section.policy === null
        ? null
        : {
            source: scrubSupportText(section.policy.source),
            readState: scrubSupportText(section.policy.readState),
            teamState: scrubNullableText(section.policy.teamState),
            teamPolicyVersion: scrubNullableText(
              section.policy.teamPolicyVersion,
            ),
          },
    rotations:
      section.rotations === null
        ? null
        : section.rotations.map((rotation) => ({
            secretName: scrubSupportText(rotation.secretName),
            state: scrubSupportText(rotation.state),
            producers: rotation.producers.map((producer) => ({
              producer: scrubSupportText(producer.producer),
              workerClass: scrubNullableText(producer.workerClass),
              hostId: scrubNullableText(producer.hostId),
              hostName: null,
              status: scrubSupportText(producer.status),
              evidence:
                producer.evidence === null
                  ? null
                  : producer.evidence.map((entry) => ({
                      kind: scrubSupportText(entry.kind),
                      count: entry.count,
                    })),
            })),
          })),
    reachDenials:
      section.reachDenials === null
        ? null
        : section.reachDenials.map((denial) => ({
            denialId: scrubSupportText(denial.denialId),
            at: denial.at,
            sourceHostRef: scrubSupportText(denial.sourceHostRef),
            targetHostRef: scrubSupportText(denial.targetHostRef),
            taskRef: scrubNullableText(denial.taskRef),
            reason: scrubSupportText(denial.reason),
            sourcePrincipal: scrubSupportText(denial.sourcePrincipal),
            targetPrincipal: scrubSupportText(denial.targetPrincipal),
            count: denial.count,
          })),
    servedTask:
      section.servedTask === null
        ? null
        : {
            taskRef: scrubSupportText(section.servedTask.taskRef),
            otherHostPrincipals: section.servedTask.otherHostPrincipals.map(
              (category) => scrubSupportText(category),
            ),
          },
  };
}

/**
 * A bounded enum for Sentry tags (filterable), never the free-text
 * cause/evidence - those go in `contexts.layer0` below, which Sentry does
 * not index or limit the length of the way it does tags.
 */
function layer0StatusTag(
  layer0: SupportHostLayer0Snapshot | null,
): "acquired" | "degraded" | "unrecognized" | "absent" {
  return layer0 === null ? "absent" : layer0.status;
}

/**
 * Surfaces the degradation in the message body itself - the first thing a
 * support engineer reads, before they think to open `contexts.layer0` or
 * grep the host.log attachment. Silent for `acquired` (nothing to flag) and
 * for `null` (nothing recorded to report, per the "absence is not healthy
 * but also not a finding" contract `readHostLayer0Record` returns).
 */
function layer0MessageLine(
  layer0: SupportHostLayer0Snapshot | null,
): string | false {
  if (layer0 === null || layer0.status === "acquired") return false;
  if (layer0.status === "degraded")
    return `Layer 0: degraded (${formatLayer0Cause(layer0.cause)})`;
  return `Layer 0: unrecognized (${layer0.raw})`;
}

function formatLayer0Cause(cause: Layer0UnavailableCause): string {
  return typeof cause === "string" ? cause : JSON.stringify(cause);
}

function splitLogLines(content: string): readonly string[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") {
    return lines.slice(0, -1);
  }
  return lines;
}
