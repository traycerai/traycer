import {
  createReportIssueContext,
  type ReportIssueContext,
} from "@/lib/report-issue-context";
import type { ReportIssueErrorCapture } from "@/lib/report-issue-error-capture";
import {
  getSupportContextSnapshot,
  getSupportEnvironmentSection,
  getSupportReportedEnvironment,
  getSupportReportedRotations,
  type CapturedField,
  type SupportContextSnapshot,
} from "@/lib/support-context-registry";
import type { SupportEnvironmentSection } from "@/lib/support-environment-section";

/**
 * Structured private cause for an error-triggered report. Real error text
 * lives ONLY here, never in {@link ReportIssueContext} (the public prefill) -
 * see `ReportIssueDraftContext`.
 *
 * This is the single nullable field the redesign adds for
 * surfaces that DO have a cause. It is not a new function parameter, so the
 * ~160 existing `createReportIssueContext`/`reportableErrorToast` call sites
 * that only ever pass a plain {@link ReportIssueContext} are untouched; only
 * the migrated surfaces (block-error-boundary, app-error-screen) construct
 * one of these.
 *
 * Built by `captureReportIssueError` (`report-issue-error-capture.ts`) at
 * catch time, never re-derived here.
 */
export interface PrivateErrorCause {
  /** e.g. `error.name`, or a boundary-declared discriminant. */
  readonly type: string;
  readonly message: string;
  readonly stack: string | null;
  readonly componentStack: string | null;
  /** App-defined error code, never raw text. */
  readonly errorCode: string | null;
  /** The action/operation in flight when the error occurred. */
  readonly sourceAction: string | null;
  /**
   * When this cause was captured, in this renderer's clock: the catch for a
   * caught error, the toast for a dictation failure, the report click for a
   * persisted agent error row. For that last one it is NOT when the failure
   * happened - see {@link hostTimestamp}.
   */
  readonly timestamp: number;
  /**
   * When the failure happened, in the Host's clock, as the Host stamped it on
   * the persisted error row. This is the time to look for in the Host log; a
   * report is often filed long after the turn failed. `null` for a cause not
   * built from a Host row.
   */
  readonly hostTimestamp: number | null;
  /**
   * The Host turn the failed row belongs to (`turn:<uuid>`, the id the Host
   * logs as `turn=`). `null` where the cause did not come from a turn's row,
   * or the row carries none.
   */
  readonly turnId: string | null;
}

export interface ReportIssuePrivateDiagnostics {
  readonly cause: PrivateErrorCause | null;
  readonly registry: SupportContextSnapshot;
  readonly fingerprint: string | null;
  /**
   * Normalized stack frame family (see `normalizeStackFamily`), for
   * maintainer-side sub-clustering ONLY - deliberately NOT part of
   * `fingerprint`'s identity (C8): a one-frame refactor must not
   * re-identify a defect.
   */
  readonly stackFamily: string | null;
  readonly correlationId: string;
  /**
   * The selected host's environment section, `unavailable` when that host
   * serves no `environment.status`.
   */
  readonly environment: CapturedField<SupportEnvironmentSection>;
}

/**
 * Draft context assembled once at report-open: `publicPrefill` is the
 * existing caller-declared public-safe contract (unchanged);
 * `privateDiagnostics` is the new private branch. The IPC wire shape that
 * carries `privateDiagnostics` to Electron main lives elsewhere; this module
 * exports {@link serializeReportIssuePrivateDiagnostics} as the plain-JSON
 * shape for that wire to plug into.
 */
export interface ReportIssueDraftContext {
  readonly publicPrefill: ReportIssueContext;
  readonly privateDiagnostics: ReportIssuePrivateDiagnostics;
}

export function isReportIssueDraftContext(
  value: ReportIssueContext | ReportIssueDraftContext,
): value is ReportIssueDraftContext {
  return "publicPrefill" in value;
}

/**
 * Environment id captured beside each draft's private diagnostics. Kept off
 * the object itself because {@link ReportIssuePrivateDiagnostics} is a closed
 * IPC key set.
 */
const draftEnvironmentIds = new WeakMap<
  ReportIssuePrivateDiagnostics,
  string
>();

export function getReportIssueDraftEnvironmentId(
  diagnostics: ReportIssuePrivateDiagnostics,
): string | null {
  return draftEnvironmentIds.get(diagnostics) ?? null;
}

/**
 * Locks a draft opened before its computer's environment resolved to the first
 * environment named for that captured section. Never overwrites a captured id.
 */
export function bindReportIssueDraftEnvironmentId(
  diagnostics: ReportIssuePrivateDiagnostics,
  environmentId: string,
): void {
  if (!draftEnvironmentIds.has(diagnostics)) {
    draftEnvironmentIds.set(diagnostics, environmentId);
  }
}

/**
 * Assembles the full draft context from an already-normalized public prefill
 * plus an optional error capture: pulls the current support-context registry
 * snapshot for session state, and reuses the correlation id / fingerprint
 * / stack family already minted by `captureReportIssueError` at catch time -
 * it does NOT recompute them, so the private report stays joined to the
 * actual Sentry event even if the registry has since drifted (user navigated
 * away before opening the dialog).
 */
export function buildReportIssueDraftContext(
  publicPrefill: ReportIssueContext,
  capture: ReportIssueErrorCapture | null,
): ReportIssueDraftContext {
  const registry = getSupportContextSnapshot();
  const environment = getSupportEnvironmentSection();
  const reported = getSupportReportedEnvironment();
  const privateDiagnostics: ReportIssuePrivateDiagnostics =
    capture === null
      ? {
          cause: null,
          registry,
          fingerprint: null,
          stackFamily: null,
          correlationId: crypto.randomUUID(),
          environment,
        }
      : {
          cause: capture.cause,
          registry,
          fingerprint: capture.fingerprint,
          stackFamily: capture.stackFamily,
          correlationId: capture.correlationId,
          environment,
        };
  if (
    environment.status !== "unavailable" &&
    reported !== null &&
    reported.hostId === environment.value.hostId
  ) {
    draftEnvironmentIds.set(privateDiagnostics, reported.environmentId);
  }
  return {
    publicPrefill,
    privateDiagnostics,
  };
}

/**
 * Convenience factory for the migrated error surfaces: takes the same input
 * shape as `createReportIssueContext` plus a `capture` (see
 * `captureReportIssueError`), and returns the fully assembled draft.
 * `capture.cause`'s real message/stack reaches only `privateDiagnostics` -
 * `publicPrefill` goes through the unchanged `createReportIssueContext`
 * normalization exactly as before.
 */
export function createReportIssueDraftContext(input: {
  readonly title: string;
  readonly message: string | null | undefined;
  readonly code: string | null | undefined;
  readonly source: string | null | undefined;
  readonly capture: ReportIssueErrorCapture | null;
}): ReportIssueDraftContext {
  return buildReportIssueDraftContext(
    createReportIssueContext(input),
    input.capture,
  );
}

/**
 * Plain-JSON shape of {@link ReportIssuePrivateDiagnostics}. Exported
 * separately (rather than trusting callers to serialize the interface ad
 * hoc) so the exact field list is a single, testable contract for the
 * IPC wire shape to match: `cause` (type/message/stack/componentStack/
 * errorCode/sourceAction/timestamp/hostTimestamp/turnId), `registry`, `fingerprint`, `stackFamily`,
 * `correlationId`, `environment`. Taken as the report is sent, so the
 * environment carries the rotations read while it was open.
 */
export type SerializedReportIssuePrivateDiagnostics =
  ReportIssuePrivateDiagnostics;

export function serializeReportIssuePrivateDiagnostics(
  diagnostics: ReportIssuePrivateDiagnostics,
): SerializedReportIssuePrivateDiagnostics {
  return {
    cause: diagnostics.cause === null ? null : { ...diagnostics.cause },
    registry: { ...diagnostics.registry },
    fingerprint: diagnostics.fingerprint,
    stackFamily: diagnostics.stackFamily,
    correlationId: diagnostics.correlationId,
    environment: withReportedRotations(diagnostics),
  };
}

function withReportedRotations(
  diagnostics: ReportIssuePrivateDiagnostics,
): CapturedField<SupportEnvironmentSection> {
  const { environment } = diagnostics;
  const read = getSupportReportedRotations();
  const environmentId = getReportIssueDraftEnvironmentId(diagnostics);
  if (
    read === null ||
    environment.status === "unavailable" ||
    environment.value.hostId !== read.hostId ||
    environmentId === null ||
    environmentId !== read.environmentId
  )
    return environment;
  return {
    ...environment,
    value: { ...environment.value, rotations: read.rotations },
  };
}
