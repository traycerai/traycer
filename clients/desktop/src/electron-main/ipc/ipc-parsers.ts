import { displacedDraftRecoverySchema } from "@traycer-clients/shared/landing-send-operations";

import { taskAddressPath } from "@traycer-clients/shared/task-address";
import { landingDraftLineageEditSchema } from "@traycer-clients/shared/landing-draft-lineage";
import {
  ARTIFACT_OBJECT_SPAN_BYTES,
  isSandboxArtifactRepresentationId,
  type SandboxArtifactReply,
} from "../../ipc-contracts/sandbox-artifact-types";
import { log } from "../app/logger";
import type { DraftImagePrepareReply } from "../../ipc-contracts/draft-image-types";
import type {
  DesktopTrayEpic,
  DesktopTrayIndicatorState,
} from "../../ipc-contracts/host-types";
import type {
  QuitDecision,
  QuitDecisionResponse,
  UnsyncedEditsSnapshot,
  UnsyncedEditsSnapshotEntry,
} from "../../ipc-contracts/app-lifecycle-types";
import type {
  DesktopAuthSessionSnapshot,
  MenuCommandId,
  PerWindowSnapshot,
  PerWindowStatePatch,
  SupportLogTarget,
} from "../../ipc-contracts/window-types";
import {
  parseJsonRecord,
  parseJsonValue,
  parseLandingDraft,
  parseLandingDrafts,
} from "../../ipc-contracts/window-state-parsers";
import type {
  StoredAuthTokens,
  StoredCredentialsIdentity,
} from "../../ipc-contracts/auth-types";
import type { MintHostCredentialRequest } from "@traycer/protocol/auth/devices-sessions";
import type { StepUpPurpose } from "@traycer-clients/shared/auth/step-up-holder";
import type { UserEmailChange } from "@traycer-clients/shared/auth/update-user-email";

export {
  parseJsonRecord,
  parseJsonValue,
  parseLandingDraft,
  parseLandingDrafts,
} from "../../ipc-contracts/window-state-parsers";
import { normalizeDesktopAuthSession } from "../auth/desktop-auth-session";
import {
  accountContextSchema,
  type AccountContext,
} from "@traycer/protocol/common/schemas";
import type { UpdateHostVersionPolicyInput } from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import {
  SANDBOX_VERB_GESTURES,
  sandboxPatchRequestSchema,
  type SandboxAutomationOpenTarget,
  type SandboxCreateRequest,
  type SandboxLifecycleVerb,
  type SandboxPatchRequest,
  type SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";

export function assertString(
  value: unknown,
  context: string,
): asserts value is string {
  if (typeof value !== "string") {
    throw new Error(`${context} requires a string argument`);
  }
}

export function assertNullableString(
  value: unknown,
  context: string,
): asserts value is string | null {
  if (value !== null && typeof value !== "string") {
    throw new Error(`${context} requires a string or null argument`);
  }
}

export function assertNumber(
  value: unknown,
  context: string,
): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${context} requires a finite number argument`);
  }
}

export function assertInteger(
  value: unknown,
  context: string,
): asserts value is number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${context} requires an integer argument`);
  }
}

/**
 * Parses the `{ token, refreshToken }` pair the renderer hands to
 * `tokenStore.signIn` over IPC. Fail-closed: a non-string field throws so a
 * malformed payload never lands as credentials.
 */
export function parseStoredAuthTokens(value: unknown): StoredAuthTokens {
  if (value === null || typeof value !== "object") {
    throw new Error(
      "tokenStore.signIn requires a { token, refreshToken } object",
    );
  }
  const record = value as Record<string, unknown>;
  assertString(record.token, "tokenStore.signIn.token");
  assertString(record.refreshToken, "tokenStore.signIn.refreshToken");
  return { token: record.token, refreshToken: record.refreshToken };
}

/**
 * Parses the delegated host-credential mint request. `hostId` is required (the
 * mint is meaningless without it and the server rejects a bad one anyway);
 * `hostLabel` and `platform` are display metadata, so anything that is not a
 * string collapses to `null` rather than throwing - a missing label must not
 * cost the user a credential.
 */
export function parseMintHostCredentialRequest(
  value: unknown,
): MintHostCredentialRequest {
  if (value === null || typeof value !== "object") {
    throw new Error("mintHostCredential requires a request object");
  }
  const record = value as Record<string, unknown>;
  assertString(record.hostId, "mintHostCredential.hostId");
  return {
    hostId: record.hostId,
    hostLabel: typeof record.hostLabel === "string" ? record.hostLabel : null,
    platform: typeof record.platform === "string" ? record.platform : null,
  };
}

/** Never says what it refused: the address must not reach a log. */
export function parseStepUpPurpose(value: unknown): StepUpPurpose {
  if (value !== null && typeof value === "object" && "kind" in value) {
    if (value.kind === "session-sign-out") return { kind: "session-sign-out" };
    if (
      value.kind === "email-change" &&
      "email" in value &&
      typeof value.email === "string"
    ) {
      return { kind: "email-change", email: value.email };
    }
  }
  throw new Error("requestStepUpChallenge requires a known purpose");
}

export function parseUserEmailChange(value: unknown): UserEmailChange {
  if (value === null || typeof value !== "object") {
    throw new Error("updateUserEmail requires a change object");
  }
  const record = value as Record<string, unknown>;
  assertString(record.email, "updateUserEmail.email");
  assertString(record.code, "updateUserEmail.code");
  return { email: record.email, code: record.code };
}

/**
 * Parses the `{ id, email, name }` identity block the renderer hands to
 * `tokenStore.signIn`. The main store stamps `savedAt`, so only the user
 * identity crosses here. Fail-closed on any non-string field.
 */
export function parseStoredCredentialsIdentity(
  value: unknown,
): StoredCredentialsIdentity {
  if (value === null || typeof value !== "object") {
    throw new Error(
      "tokenStore.signIn requires an { id, email, name } identity",
    );
  }
  const record = value as Record<string, unknown>;
  assertString(record.id, "tokenStore.signIn.identity.id");
  assertString(record.email, "tokenStore.signIn.identity.email");
  assertString(record.name, "tokenStore.signIn.identity.name");
  return { id: record.id, email: record.email, name: record.name };
}

/**
 * Parses the `{ userId, token }` CAS guard the renderer hands to
 * `tokenStore.rotate`. Fail-closed on any non-string field.
 */
export function parseTokenRotateExpected(value: unknown): {
  readonly userId: string;
  readonly token: string;
} {
  if (value === null || typeof value !== "object") {
    throw new Error("tokenStore.rotate requires a { userId, token } object");
  }
  const record = value as Record<string, unknown>;
  assertString(record.userId, "tokenStore.rotate.userId");
  assertString(record.token, "tokenStore.rotate.token");
  return { userId: record.userId, token: record.token };
}

export function parseEpics(value: unknown): readonly DesktopTrayEpic[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: DesktopTrayEpic[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") {
      continue;
    }
    const epic = entry as Record<string, unknown>;
    if (typeof epic.epicId !== "string" || typeof epic.title !== "string") {
      continue;
    }
    out.push({
      epicId: epic.epicId,
      title: epic.title,
      subtitle: typeof epic.subtitle === "string" ? epic.subtitle : "",
    });
  }
  return out;
}

export function parseIndicator(value: unknown): DesktopTrayIndicatorState {
  if (value === "active" || value === "attention" || value === "idle") {
    return value;
  }
  return "idle";
}

export function parseUnsyncedSnapshot(value: unknown): UnsyncedEditsSnapshot {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: UnsyncedEditsSnapshotEntry[] = [];
  for (const raw of value) {
    if (raw === null || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    if (
      typeof entry.epicId !== "string" ||
      typeof entry.title !== "string" ||
      typeof entry.queueSize !== "number" ||
      Number.isNaN(entry.queueSize) ||
      typeof entry.isDirty !== "boolean" ||
      typeof entry.unsyncable !== "boolean"
    ) {
      continue;
    }
    out.push({
      epicId: entry.epicId,
      title: entry.title,
      queueSize: entry.queueSize,
      isDirty: entry.isDirty,
      // Carried, not defaulted. A `?? false` here would read as tolerance and
      // behave as a silent claim that another window's retained buffer is
      // safe to destroy - the exact direction this field must never fail in.
      // Renderer, preload and main ship in one binary, so a row without it is
      // malformed rather than old, and the guard above drops it.
      unsyncable: entry.unsyncable,
    });
  }
  return out;
}

interface ParsedFreshSnapshotResponse {
  readonly requestId: string;
  readonly snapshot: UnsyncedEditsSnapshot;
}

export function parseFreshSnapshotResponse(
  value: unknown,
): ParsedFreshSnapshotResponse | null {
  if (value === null || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (typeof obj.requestId !== "string" || obj.requestId.length === 0) {
    return null;
  }
  const snapshot = parseUnsyncedSnapshot(obj.snapshot);
  return {
    requestId: obj.requestId,
    snapshot,
  };
}

/**
 * Every member of {@link QuitDecision}, as a TOTAL record.
 *
 * A record keyed by the union cannot omit
 * a member without failing the build, so the next member has to be decided
 * here before it can exist. But the record only makes ADDING a member a
 * compile error - it says nothing about what an unparseable payload means,
 * same as `parseUnsyncedSnapshot` above: an unrecognized `decision` is not
 * evidence the user asked to quit, so the fallback must be the one outcome
 * that can't destroy anything - `userCancelled`, which keeps the app open.
 * `stayOpen` exists on both consumers of this result for exactly that reason.
 */
const QUIT_DECISION_MEMBERS: Readonly<Record<QuitDecision, true>> = {
  proceed: true,
  userConfirmedDiscard: true,
  userCancelled: true,
};

function isQuitDecision(value: unknown): value is QuitDecision {
  return (
    typeof value === "string" && Object.hasOwn(QUIT_DECISION_MEMBERS, value)
  );
}

export function parseQuitDecision(value: unknown): QuitDecision {
  if (isQuitDecision(value)) {
    return value;
  }
  log.warn(
    "[runner-ipc] invalid quit decision from renderer; defaulting to userCancelled",
    { value },
  );
  return "userCancelled";
}

export function parseQuitDecisionResponse(
  value: unknown,
): QuitDecisionResponse | null {
  if (!isPlainRecord(value)) return null;
  const requestId = parseRequestId(value.requestId);
  if (requestId === null) return null;
  const rawRevision = value.snapshotRevision;
  const snapshotRevision =
    typeof rawRevision === "number" &&
    Number.isInteger(rawRevision) &&
    rawRevision >= 0
      ? rawRevision
      : undefined;
  return {
    requestId,
    decision: parseQuitDecision(value.decision),
    ...(snapshotRevision === undefined ? {} : { snapshotRevision }),
  };
}

export function parseRequestId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function parseInitialRoute(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !value.startsWith("/")) return null;
  return value;
}

export function parseOptionalTitle(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function buildEpicInitialRoute(
  epicId: string,
  tabId: string | null,
): string {
  return taskAddressPath(epicId, tabId ?? epicId);
}

/** Mirrors the renderer's `draftPathname` (`/draft/{draftId}`). */
export function buildDraftInitialRoute(draftId: string): string {
  return `/draft/${encodeURIComponent(draftId)}`;
}

export function parsePerWindowStatePatch(value: unknown): PerWindowStatePatch {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const obj = value as Record<string, unknown>;
  const patch: PerWindowStatePatch = {};
  if (
    typeof obj.landingAdmissionId === "number" &&
    Number.isSafeInteger(obj.landingAdmissionId)
  )
    Object.assign(patch, { landingAdmissionId: obj.landingAdmissionId });
  if ("epicTabs" in obj) {
    Object.assign(patch, {
      epicTabs: parsePerWindowEpicTabs(obj.epicTabs),
    });
  }
  if ("activeTabId" in obj) {
    Object.assign(patch, {
      activeTabId: typeof obj.activeTabId === "string" ? obj.activeTabId : null,
    });
  }
  if ("canvasByTabId" in obj) {
    Object.assign(patch, {
      canvasByTabId: parseJsonRecord(obj.canvasByTabId),
    });
  }
  if (Array.isArray(obj.landingDraftEdits)) {
    Object.assign(patch, {
      landingDraftEdits: parseLandingDraftEdits(obj.landingDraftEdits),
    });
  }
  if (Array.isArray(obj.landingLineageEdits)) {
    Object.assign(patch, {
      landingLineageEdits: obj.landingLineageEdits.flatMap((item) => {
        const parsed = landingDraftLineageEditSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      }),
    });
  }
  if ("landingDrafts" in obj) {
    Object.assign(patch, {
      landingDrafts: parseLandingDrafts(obj.landingDrafts),
    });
  }
  if ("activeLandingDraftId" in obj) {
    Object.assign(patch, {
      activeLandingDraftId:
        typeof obj.activeLandingDraftId === "string"
          ? obj.activeLandingDraftId
          : null,
    });
  }
  if ("tabStripLayout" in obj) {
    Object.assign(patch, {
      tabStripLayout: parseJsonValue(obj.tabStripLayout) ?? null,
    });
  }
  if ("activeRoute" in obj) {
    Object.assign(patch, {
      activeRoute: typeof obj.activeRoute === "string" ? obj.activeRoute : null,
    });
  }
  return patch;
}

function parseLandingDraftEdits(
  values: readonly unknown[],
): NonNullable<PerWindowStatePatch["landingDraftEdits"]> {
  return values.flatMap<
    NonNullable<PerWindowStatePatch["landingDraftEdits"]>[number]
  >((value) => {
    if (value === null || typeof value !== "object") return [];
    // An edit that names no clear is from before any: a clear refuses it.
    const clearRevision =
      "clearRevision" in value && typeof value.clearRevision === "number"
        ? value.clearRevision
        : 0;
    if ("kind" in value && value.kind === "create" && "draft" in value) {
      const draft = parseLandingDraft(value.draft);
      if (draft === null) return [];
      if (!("recovery" in value))
        return [{ kind: "create", draft, clearRevision }];
      const recovery = displacedDraftRecoverySchema.safeParse(value.recovery);
      return recovery.success
        ? [{ kind: "create", draft, clearRevision, recovery: recovery.data }]
        : [];
    }
    if ("kind" in value && value.kind === "confirm-recovery") {
      return "draftId" in value &&
        typeof value.draftId === "string" &&
        "token" in value &&
        typeof value.token === "string"
        ? [
            {
              kind: "confirm-recovery",
              draftId: value.draftId,
              token: value.token,
              clearRevision,
            },
          ]
        : [];
    }
    if (
      !("kind" in value) ||
      !("draftId" in value) ||
      typeof value.draftId !== "string" ||
      !("ownershipEpoch" in value) ||
      (value.ownershipEpoch !== null &&
        typeof value.ownershipEpoch !== "string")
    )
      return [];
    const { draftId, ownershipEpoch } = value;
    if (value.kind === "remove")
      return [{ kind: "remove", draftId, ownershipEpoch }];
    if (value.kind !== "set" || !("fields" in value)) return [];
    const fields = parseJsonRecord(value.fields);
    const siblingSequence =
      "siblingSequence" in value ? value.siblingSequence : undefined;
    const siblingDraft =
      "siblingDraft" in value ? parseLandingDraft(value.siblingDraft) : null;
    return [
      {
        kind: "set",
        draftId,
        ownershipEpoch,
        fields,
        clearRevision,
        ...(typeof siblingSequence === "number" &&
        Number.isSafeInteger(siblingSequence) &&
        siblingSequence > 0 &&
        siblingDraft?.id === draftId
          ? { siblingSequence, siblingDraft }
          : {}),
      },
    ];
  });
}

export function parsePerWindowEpicTabs(
  value: unknown,
): PerWindowSnapshot["epicTabs"] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  return value.flatMap((entry) => {
    if (entry === null || typeof entry !== "object") {
      return [];
    }
    const obj = entry as Record<string, unknown>;
    if (
      typeof obj.id !== "string" ||
      typeof obj.epicId !== "string" ||
      typeof obj.name !== "string"
    ) {
      return [];
    }
    // The tab's identity is id + epicId; an empty name is a legitimate
    // untitled tab (the renderer derives the shown title). Only drop entries
    // missing structural identity, not empty-named ones.
    if (obj.id.length === 0 || obj.epicId.length === 0) {
      return [];
    }
    if (seen.has(obj.id)) {
      return [];
    }
    seen.add(obj.id);
    const surfaceMode = parsePerWindowEpicSurfaceMode(obj.surfaceMode);
    return [
      surfaceMode === null
        ? { id: obj.id, epicId: obj.epicId, name: obj.name }
        : { id: obj.id, epicId: obj.epicId, name: obj.name, surfaceMode },
    ];
  });
}

function parsePerWindowEpicSurfaceMode(
  value: unknown,
): { readonly kind: "phase-migration"; readonly phaseId: string } | null {
  if (!isPlainRecord(value)) return null;
  if (
    value.kind === "phase-migration" &&
    typeof value.phaseId === "string" &&
    value.phaseId.length > 0
  ) {
    return { kind: "phase-migration", phaseId: value.phaseId };
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseDesktopAuthSession(
  value: unknown,
): DesktopAuthSessionSnapshot {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return normalizeDesktopAuthSession({
      status: "signed-out",
      token: null,
      profile: null,
      credentialVersion: 0,
    });
  }
  const obj = value as Record<string, unknown>;
  const profile =
    obj.profile !== null &&
    typeof obj.profile === "object" &&
    !Array.isArray(obj.profile)
      ? (obj.profile as Record<string, unknown>)
      : null;
  return normalizeDesktopAuthSession({
    status:
      obj.status === "signed-in" || obj.status === "signing-in"
        ? obj.status
        : "signed-out",
    token: typeof obj.token === "string" ? obj.token : null,
    profile:
      profile !== null &&
      typeof profile.userId === "string" &&
      typeof profile.userName === "string" &&
      typeof profile.email === "string"
        ? {
            userId: profile.userId,
            userName: profile.userName,
            email: profile.email,
          }
        : null,
    credentialVersion:
      typeof obj.credentialVersion === "number" &&
      Number.isInteger(obj.credentialVersion) &&
      obj.credentialVersion > 0
        ? obj.credentialVersion
        : 0,
  });
}

export function parseSupportLogTarget(value: unknown): SupportLogTarget {
  if (
    value === "host" ||
    value === "desktop" ||
    value === "browserTelemetry" ||
    value === "browserTrace"
  ) {
    return value;
  }
  throw new Error(
    'supportLogTarget must be "desktop", "host", "browserTelemetry", or "browserTrace"',
  );
}

/**
 * Parses the renderer-supplied `PATCH /api/v3/hosts/:hostId` body (Remote
 * Host Support §13, T16). Every field is tri-state (`undefined` = leave
 * untouched); an unrecognized/mistyped value degrades to `undefined` rather
 * than throwing, so a stale renderer build can never crash main — the server
 * still 400s an empty-effective body.
 */
export function parseUpdateHostVersionPolicyInput(
  value: unknown,
): UpdateHostVersionPolicyInput {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {
      updatePolicy: undefined,
      desiredVersion: undefined,
      force: undefined,
    };
  }
  const obj = value as Record<string, unknown>;
  const updatePolicy =
    obj.updatePolicy === "manual" || obj.updatePolicy === "auto"
      ? obj.updatePolicy
      : undefined;
  const desiredVersion =
    obj.desiredVersion === null
      ? null
      : typeof obj.desiredVersion === "string"
        ? obj.desiredVersion
        : undefined;
  const force = typeof obj.force === "boolean" ? obj.force : undefined;
  return { updatePolicy, desiredVersion, force };
}

function programPeriodField(
  value: unknown,
): Pick<SandboxCreateRequest, "keepProgramsMinutes"> {
  if (value === undefined) return {};
  const minutes = requirePositiveInteger(value, "keepProgramsMinutes");
  if (minutes < 720 || minutes > 2147483647)
    throw new Error("Invalid program retention period");
  return { keepProgramsMinutes: minutes };
}

/**
 * Parses the renderer-supplied `POST /api/sandboxes` body. Unlike the version
 * policy above there is no safe degrade for a malformed create - a guessed
 * shape would provision a machine nobody asked for - so a bad value throws,
 * which the invoke surfaces to the renderer as a rejected call.
 */
export function parseSandboxCreateRequest(
  value: unknown,
): SandboxCreateRequest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("createSandbox.request must be an object");
  }
  const obj = value as Record<string, unknown>;
  const os = obj.os;
  if (os !== "linux" && os !== "windows") {
    throw new Error('createSandbox.request.os must be "linux" or "windows"');
  }
  const burst = obj.burst;
  if (typeof burst !== "boolean") {
    throw new Error("createSandbox.request.burst must be a boolean");
  }
  const cpus = obj.cpus;
  if (typeof cpus !== "number" || !(cpus > 0)) {
    throw new Error("createSandbox.request.cpus must be a positive number");
  }
  return {
    os,
    cpus,
    memoryMb: requirePositiveInteger(
      obj.memoryMb,
      "createSandbox.request.memoryMb",
    ),
    diskMb: nullOr(obj.diskMb, (v) =>
      requirePositiveInteger(v, "createSandbox.request.diskMb"),
    ),
    region: nullOr(obj.region, (v) =>
      requireNonEmptyString(v, "createSandbox.request.region"),
    ),
    displayName: requireNonEmptyString(
      obj.displayName,
      "createSandbox.request.displayName",
    ),
    ...programPeriodField(obj.keepProgramsMinutes),
    idleMinutes: nullOr(obj.idleMinutes, (v) =>
      requirePositiveInteger(v, "createSandbox.request.idleMinutes"),
    ),
    burst,
    createdByHostId: nullOr(obj.createdByHostId, (v) =>
      requireNonEmptyString(v, "createSandbox.request.createdByHostId"),
    ),
    createdByAgentId: nullOr(obj.createdByAgentId, (v) =>
      requireNonEmptyString(v, "createSandbox.request.createdByAgentId"),
    ),
    environmentId: nullOr(obj.environmentId, (v) =>
      requireNonEmptyString(v, "createSandbox.request.environmentId"),
    ),
    // `0` is never, as on a patch; `null` is the configuration's default.
    destroyAfterRestingMinutes: nullOr(obj.destroyAfterRestingMinutes, (v) =>
      requireNonNegativeInteger(
        v,
        "createSandbox.request.destroyAfterRestingMinutes",
      ),
    ),
    createdByTaskId: nullOr(obj.createdByTaskId, (v) =>
      requireNonEmptyString(v, "createSandbox.request.createdByTaskId"),
    ),
    clientRequestId: nullOr(obj.clientRequestId, (v) =>
      requireNonEmptyString(v, "createSandbox.request.clientRequestId"),
    ),
    ...accountContextField(
      obj.accountContext,
      "createSandbox.request.accountContext",
    ),
  };
}

/**
 * The account a sandbox request names. Left out where the renderer named none,
 * and refused where it is malformed: dropping it would charge another account.
 */
function accountContextField(
  value: unknown,
  name: string,
): { readonly accountContext?: AccountContext } {
  if (value === undefined) return {};
  const parsed = accountContextSchema.safeParse(value);
  if (!parsed.success) throw new Error(`${name} must be an account`);
  return { accountContext: parsed.data };
}

/**
 * Parses the renderer-supplied `PATCH /api/sandboxes/:id` body. Each key must
 * be present: `null` leaves that setting unchanged, so a missing key is a
 * renderer bug, not a default. `destroyAfterRestingMinutes` takes `0` for
 * never.
 */
export function parseSandboxPatchRequest(value: unknown): SandboxPatchRequest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("patchSandbox.request must be an object");
  }
  const obj = value as Record<string, unknown>;
  const request: SandboxPatchRequest = {
    ...(obj.renewRestingMinutes === undefined
      ? {}
      : {
          renewRestingMinutes: requireNonNegativeInteger(
            obj.renewRestingMinutes,
            "patchSandbox.request.renewRestingMinutes",
          ),
        }),
    ...(obj.hideDiskWarningForStopId === undefined
      ? {}
      : {
          hideDiskWarningForStopId: requireNonEmptyString(
            obj.hideDiskWarningForStopId,
            "patchSandbox.request.hideDiskWarningForStopId",
          ),
        }),
    displayName: nullOr(obj.displayName, (v) =>
      requireNonEmptyString(v, "patchSandbox.request.displayName"),
    ),
    ...programPeriodField(obj.keepProgramsMinutes),
    idleMinutes: nullOr(obj.idleMinutes, (v) =>
      requirePositiveInteger(v, "patchSandbox.request.idleMinutes"),
    ),
    destroyAfterRestingMinutes: nullOr(obj.destroyAfterRestingMinutes, (v) =>
      requireNonNegativeInteger(
        v,
        "patchSandbox.request.destroyAfterRestingMinutes",
      ),
    ),
    ...accountContextField(
      obj.accountContext,
      "patchSandbox.request.accountContext",
    ),
  };
  // The protocol's bounds too (an idle floor, the name's length), so this
  // guard cannot drift from the contract it forwards.
  const checked = sandboxPatchRequestSchema.safeParse(request);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    throw new Error(
      `patchSandbox.request.${issue.path.join(".")}: ${issue.message}`,
    );
  }
  return request;
}

/**
 * A required id argument (a team id, an environment id): a non-empty
 * string, or the call is refused.
 */
export function parseRequiredId(value: unknown, name: string): string {
  return requireNonEmptyString(value, name);
}

/**
 * The environment a `getSandboxAutomation` reads: `null` for the person's own
 * Automations host, otherwise a non-empty id (an empty one would send
 * `?environmentId=` and read no environment at all).
 */
export function parseSandboxAutomationEnvironmentId(
  value: unknown,
): string | null {
  return nullOr(value, (v) =>
    requireNonEmptyString(v, "getSandboxAutomation.environmentId"),
  );
}

/**
 * Parses the renderer-supplied Automations open target: `null` (the
 * caller's own host, naming no target) or a team environment and the pod's slot. A
 * malformed target throws, like a malformed create: a guessed one would open
 * another pod than the one picked.
 */
export function parseSandboxAutomationOpenTarget(
  value: unknown,
): SandboxAutomationOpenTarget | null {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("openSandboxAutomation.target must be an object or null");
  }
  const obj = value as Record<string, unknown>;
  return {
    environmentId: requireNonEmptyString(
      obj.environmentId,
      "openSandboxAutomation.target.environmentId",
    ),
    ordinal: nullOr(obj.ordinal, (v) => {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
        throw new Error(
          "openSandboxAutomation.target.ordinal must be a non-negative integer",
        );
      }
      return v;
    }),
  };
}

/** `null` stays `null` (the server's default); anything else must parse. */
function nullOr<T>(value: unknown, parse: (value: unknown) => T): T | null {
  return value === null ? null : parse(value);
}

function requireNonEmptyString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${name} must be a non-empty string`);
  }
  return value;
}

function requirePositiveInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function requireNonNegativeInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return value;
}

export function parseSandboxLifecycleVerb(
  value: unknown,
): SandboxLifecycleVerb {
  if (
    value === "suspend" ||
    value === "resume" ||
    value === "stop" ||
    value === "start"
  ) {
    return value;
  }
  throw new Error(
    'runSandboxVerb.verb must be "suspend", "resume", "stop" or "start"',
  );
}

export function parseSandboxVerbGesture(
  value: unknown,
): SandboxVerbGesture | null {
  if (value === null) return null;
  const gesture = SANDBOX_VERB_GESTURES.find((g) => g === value);
  if (gesture !== undefined) return gesture;
  throw new Error(
    'runSandboxVerb.gesture must be null, "open-terminal", "send" or "open-files"',
  );
}

export function readSenderWebContentsId(event: {
  readonly sender?: { readonly id?: unknown };
}): number | null {
  const { sender } = event;
  if (sender === undefined || typeof sender.id !== "number") {
    return null;
  }
  return sender.id;
}

/**
 * App-scoped commands that may fire with no focused renderer - tray-menu and
 * Windows jump-list clicks happen while another app is foregrounded. The
 * dispatcher falls back to the MRU window (focusing it) for these, so they
 * never silently no-op. Window-scoped commands (close tab, find in page, ...)
 * deliberately stay focused-window-only: delivering them to an arbitrary
 * window would act on the wrong target.
 */
export function isMruFallbackMenuCommand(command: MenuCommandId): boolean {
  return (
    command === "epic.openInNewWindow" ||
    command === "app.aboutDetails" ||
    command === "app.openLogs" ||
    command === "app.openSettings" ||
    command === "app.signIn" ||
    command === "app.signOut" ||
    // The renderer owns the CLI mutation behind host update/restart; main
    // only needs to make sure *some* renderer receives the command and is
    // focused/visible to the user (restart is renderer-confirmed).
    command === "host.installUpdate" ||
    command === "host.restart"
  );
}

export function parseSandboxArtifactMountId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z0-9]+$/.test(value)) {
    throw new Error("Invalid artifact mount id");
  }
  return value;
}

export function parseSandboxArtifactReply(
  value: unknown,
): SandboxArtifactReply | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.requestId !== "string" ||
    record.requestId.length === 0 ||
    record.requestId.length > 128
  )
    return null;
  if (record.kind === "unavailable") {
    if (
      (record.status !== 404 && record.status !== 503) ||
      typeof record.reason !== "string" ||
      record.reason.length > 256
    )
      return null;
    return {
      requestId: record.requestId,
      kind: "unavailable",
      status: record.status,
      reason: record.reason,
    };
  }
  if (record.kind !== "bytes") return null;
  if (
    !(record.bytes instanceof Uint8Array) ||
    record.bytes.byteLength > ARTIFACT_OBJECT_SPAN_BYTES + 1024 ||
    typeof record.offset !== "number" ||
    !Number.isSafeInteger(record.offset) ||
    record.offset < 0 ||
    typeof record.totalBytes !== "number" ||
    !Number.isSafeInteger(record.totalBytes) ||
    record.totalBytes < 0 ||
    typeof record.mediaType !== "string" ||
    record.mediaType.length === 0 ||
    record.mediaType.length > 256 ||
    /[^\x20-\x7e]/.test(record.mediaType) ||
    !isSandboxArtifactRepresentationId(record.representationId)
  ) {
    // The request ID still lets the owner settle this malformed span immediately.
    return {
      requestId: record.requestId,
      kind: "unavailable",
      status: 503,
      reason: "Invalid artifact span",
    };
  }
  return {
    requestId: record.requestId,
    kind: "bytes",
    bytes: record.bytes,
    offset: record.offset,
    totalBytes: record.totalBytes,
    mediaType: record.mediaType,
    representationId: record.representationId,
  };
}

/** A renderer's draft image bytes; the store checks their size and hash. */
export function parseDraftImageBytes(value: unknown): Uint8Array {
  if (
    !ArrayBuffer.isView(value) ||
    Object.prototype.toString.call(value) !== "[object Uint8Array]"
  ) {
    throw new Error("draft image bytes must be a Uint8Array");
  }
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

/** A window's answer to a collection poll. Anything unreadable is "unknown". */
export function parseDraftImagePrepareReply(
  value: unknown,
): DraftImagePrepareReply {
  if (value === null || typeof value !== "object") {
    throw new Error("draft image answer must be an object");
  }
  const id: unknown = Reflect.get(value, "id");
  const rooted: unknown = Reflect.get(value, "rooted");
  if (typeof id !== "number" || !Number.isSafeInteger(id)) {
    throw new Error("draft image answer has no poll id");
  }
  if (
    Array.isArray(rooted) &&
    rooted.every((hash): hash is string => typeof hash === "string")
  ) {
    return { id, rooted };
  }
  return { id, rooted: null };
}
