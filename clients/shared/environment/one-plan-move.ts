// The one-plan move routes on a computer (`/api/v3/hosts/:hostId/move-*`): authn
// computes the plan the review shows, records the person's acceptance of exactly
// that plan, and commits only the operations it stored. No body here carries
// operations. Nothing here logs.
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  MODEL_KEY_ROW_PREFIX,
  moveCredentialHandoffSchema,
  moveDirectionSchema,
  moveDisclosureSchema,
  moveOperationSchema,
  movePlanSummarySchema,
  moveRowSchema,
  moveRowSettingKindSchema,
  type MoveDirection,
} from "@traycer/protocol/environment/move-plan";
import type { HostEffectiveSettingsSnapshot } from "@traycer/protocol/host/environment/effective-settings-contracts";
import {
  environmentMoveExecuteProfileModeSchema,
  MOVE_PLAN_STALE_ERROR_CODE,
  type EnvironmentMoveExecuteProfileMode,
} from "@traycer/protocol/host/environment/move-contracts";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  EnvironmentCloudError,
  EnvironmentTransportError,
  SETTINGS_REFUSED_MESSAGE,
  errorBodyCode,
  isSuccess,
  sendSettings,
  settingsRefusal,
  type EnvironmentCloud,
} from "./environment-cloud";

const moveHashSchema = lazySchema(() => z.string().regex(/^[a-f0-9]{64}$/u));
const revisionSchema = lazySchema(() =>
  z.string().regex(/^(0|[1-9]\d{0,18})$/u),
);

const rowKindSchema = lazySchema(() => z.object({ settingKind: z.string() }));

/** A row of a kind this app doesn't know: a store of another version names it. */
function isUnknownRow(row: unknown): boolean {
  const named = rowKindSchema.safeParse(row);
  return (
    named.success &&
    !moveRowSettingKindSchema.safeParse(named.data.settingKind).success
  );
}

export const onePlanMovePlanSchema = lazySchema(() =>
  z.object({
    planId: z.uuid(),
    planHash: moveHashSchema,
    direction: moveDirectionSchema,
    targetEnvironmentId: z.string().min(1).nullable(),
    targetTeamId: z.uuid().nullable(),
    firstMoveToPersonal: z.boolean(),
    rows: z.preprocess(
      (rows) =>
        Array.isArray(rows) ? rows.filter((row) => !isUnknownRow(row)) : rows,
      z.array(moveRowSchema),
    ),
    choosableRowIds: z.array(z.string().min(1)).optional(),
    summary: movePlanSummarySchema,
    disclosure: moveDisclosureSchema.optional(),
    destRevision: revisionSchema.nullable(),
    overrideRevision: revisionSchema,
    sharingGeneration: z.number().int().nonnegative(),
    sourceSnapshotHash: moveHashSchema.nullable(),
  }),
);
/** authn's `move-plan` answer: the rows the review draws and what Confirm sends back. */
export type OnePlanMovePlan = z.infer<typeof onePlanMovePlanSchema>;

const onePlanMoveCommitSchema = lazySchema(() =>
  z.object({
    acceptanceId: z.uuid(),
    direction: moveDirectionSchema,
    environmentId: z.string().min(1).nullable(),
    targetEnvironmentId: z.string().min(1).nullable(),
    teamId: z.uuid().nullable(),
    sharingGeneration: z.number().int().nonnegative(),
    destRevision: revisionSchema.nullable(),
    overrideRevision: revisionSchema,
    credentialHandoff: moveCredentialHandoffSchema.nullable(),
    profileMode: environmentMoveExecuteProfileModeSchema.nullable(),
    hostOperations: z.array(moveOperationSchema),
  }),
);
export type OnePlanMoveCommit = z.infer<typeof onePlanMoveCommitSchema>;

const onePlanMoveAcceptanceSchema = lazySchema(() =>
  z.object({
    acceptanceId: z.uuid(),
    expiresAt: z.iso.datetime(),
    planHash: moveHashSchema,
    requiresExecutableWrite: z.boolean(),
    commit: onePlanMoveCommitSchema.nullable(),
  }),
);
export type OnePlanMoveAcceptance = z.infer<typeof onePlanMoveAcceptanceSchema>;

/** Where the move goes, as `move-plan` and `move-acceptances` both name it. */
export interface OnePlanMoveTarget {
  readonly direction: MoveDirection;
  readonly targetEnvironmentId: string | null;
  readonly targetTeamId: string | null;
  /** The computer's own snapshot; null only for a team computer that cannot answer. */
  readonly sourceSnapshot: HostEffectiveSettingsSnapshot | null;
  /** The subject computer's report. Omit when the count is unknown. */
  readonly activeTurns?: number;
  /** The computer the app runs on; part of the plan, so the same on both calls. */
  readonly isThisHost: boolean;
}

/** The plan the review showed, as `move-acceptances` checks it. */
export interface OnePlanMoveAcceptanceRequest {
  readonly target: OnePlanMoveTarget;
  readonly plan: OnePlanMovePlan;
  readonly keptRowIds?: readonly string[];
  /** One per Confirm press: authn's idempotency key with the plan hash. */
  readonly attemptId: string;
  readonly hostVersion: string;
  readonly profileMode: EnvironmentMoveExecuteProfileMode | null;
  /** Commits a team computer's claim in the same request (`team_to_local` only). */
  readonly commitNow: boolean;
}

/**
 * The plan or its acceptance is no longer the one under review: nothing was
 * applied, and the review reads the plan again before anything is confirmed.
 */
export class OnePlanMovePlanStaleError extends EnvironmentCloudError {
  constructor() {
    super("refused", MOVE_PLAN_STALE_ERROR_CODE);
    this.name = "OnePlanMovePlanStaleError";
  }
}

/**
 * The computer is no longer where this review started. The dialog reads where
 * it is now and loads that plan. This message is the existing refusal, shown
 * only when that read cannot move the review.
 */
export class OnePlanMovePlacedElsewhereError extends EnvironmentCloudError {
  /** The environment the refused request was planned from. Null is Local. */
  readonly sourceEnvironmentId: string | null;

  constructor(sourceEnvironmentId: string | null) {
    super("refused", SETTINGS_REFUSED_MESSAGE);
    this.name = "OnePlanMovePlacedElsewhereError";
    this.sourceEnvironmentId = sourceEnvironmentId;
  }
}

/**
 * A `commitNow` response was lost, a gateway could not relay it, or the
 * successful answer had no valid commit matching the accepted plan.
 * Authn may have committed the claim, so callers must refresh placement (and
 * check the exact verdict when `acceptanceId` was independently valid) before
 * reporting failure.
 */
export class OnePlanMoveAcceptanceAmbiguousError extends EnvironmentCloudError {
  readonly acceptanceId: string | null;

  constructor(acceptanceId: string | null) {
    super("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
    this.name = "OnePlanMoveAcceptanceAmbiguousError";
    this.acceptanceId = acceptanceId;
  }
}

const ACCEPTANCE_EXPIRED_CODE = "move_acceptance_expired";
const HOST_PLATFORM_UNKNOWN_CODE = "host_platform_unknown";
/**
 * The computer's platform is null or not macOS, Linux, or Windows.
 * Authn wrote nothing, and the review does not open.
 */
const HOST_PLATFORM_UNKNOWN_MESSAGE =
  "Traycer cannot move this computer because its platform is not macOS, Linux, or Windows.";
const PLACED_ELSEWHERE_CODES: ReadonlySet<string> = new Set([
  "move_direction_mismatch",
  "move_target_is_source",
]);

function hostMovePath(hostId: string, route: string): string {
  return `api/v3/hosts/${encodeURIComponent(hostId)}/${route}`;
}

function targetBody(target: OnePlanMoveTarget): Record<string, unknown> {
  return {
    direction: target.direction,
    targetEnvironmentId: target.targetEnvironmentId,
    targetTeamId: target.targetTeamId,
    sourceSnapshot: target.sourceSnapshot,
    ...(target.activeTurns === undefined
      ? {}
      : { activeTurns: target.activeTurns }),
    isThisHost: target.isThisHost,
  };
}

function parseMoveAnswer<T>(
  answer: { readonly status: number; readonly body: unknown },
  schema: z.ZodType<T>,
  sourceEnvironmentId: string | null,
): T {
  if (isSuccess(answer)) {
    const parsed = schema.safeParse(answer.body);
    if (!parsed.success)
      throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
    return parsed.data;
  }
  if (answer.status === 409) {
    const code = errorBodyCode(answer.body);
    if (code === HOST_PLATFORM_UNKNOWN_CODE) {
      throw new EnvironmentCloudError("refused", HOST_PLATFORM_UNKNOWN_MESSAGE);
    }
    if (code === MOVE_PLAN_STALE_ERROR_CODE || code === ACCEPTANCE_EXPIRED_CODE)
      throw new OnePlanMovePlanStaleError();
    if (code !== null && PLACED_ELSEWHERE_CODES.has(code))
      throw new OnePlanMovePlacedElsewhereError(sourceEnvironmentId);
  }
  throw settingsRefusal(answer);
}

export async function readOnePlanMovePlan(
  cloud: EnvironmentCloud,
  hostId: string,
  target: OnePlanMoveTarget,
): Promise<OnePlanMovePlan> {
  const answer = await sendSettings(
    cloud,
    "POST",
    hostMovePath(hostId, "move-plan"),
    targetBody(target),
  );
  return parseMoveAnswer(
    answer,
    onePlanMovePlanSchema,
    target.sourceSnapshot?.environmentId ?? null,
  );
}

const acceptanceIdSchema = lazySchema(() => z.uuid());

function extractValidAcceptanceId(body: unknown): string | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  if (!Object.hasOwn(body, "acceptanceId")) return null;
  const raw: unknown = Reflect.get(body, "acceptanceId");
  const parsed = acceptanceIdSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function commitMatchesAcceptanceRequest(
  acceptance: OnePlanMoveAcceptance,
  request: OnePlanMoveAcceptanceRequest,
): boolean {
  const { commit } = acceptance;
  if (commit === null) return false;
  const { plan, target } = request;
  if (acceptance.planHash !== plan.planHash) return false;
  if (commit.acceptanceId !== acceptance.acceptanceId) return false;
  if (commit.direction !== target.direction) return false;
  if (commit.targetEnvironmentId !== plan.targetEnvironmentId) return false;
  if (commit.sharingGeneration !== plan.sharingGeneration + 1) return false;
  if (target.direction.endsWith("_to_local")) {
    return commit.environmentId === null && commit.teamId === null;
  }
  return (
    commit.environmentId !== null &&
    commit.environmentId === plan.targetEnvironmentId &&
    commit.teamId === plan.targetTeamId
  );
}

export async function recordOnePlanMoveAcceptance(
  cloud: EnvironmentCloud,
  hostId: string,
  request: OnePlanMoveAcceptanceRequest,
): Promise<OnePlanMoveAcceptance> {
  const { plan } = request;
  const keys = (request.keptRowIds ?? []).map((id) => "keep:" + id);
  for (const id of plan.choosableRowIds ?? []) {
    if (
      id.startsWith(MODEL_KEY_ROW_PREFIX) &&
      !request.keptRowIds?.includes(id)
    )
      keys.push("keep:shared:" + id);
  }
  const answer = await sendSettings(
    cloud,
    "POST",
    hostMovePath(hostId, "move-acceptances"),
    {
      ...targetBody(request.target),
      ...(keys.length
        ? {
            keyChoices: keys.map((key) => ({ key, choice: "stays" })),
          }
        : {}),
      expectedPlanHash: plan.planHash,
      expectedDestRevision: plan.destRevision,
      expectedOverrideRevision: plan.overrideRevision,
      expectedSharingGeneration: plan.sharingGeneration,
      attemptId: request.attemptId,
      hostVersion: request.hostVersion,
      profileMode: request.profileMode,
      ...(request.commitNow ? { commitNow: true } : {}),
    },
  ).catch((error: unknown) => {
    // A missing sign-in fails before transport. Only a dispatched claim
    // can have committed without returning an acceptance ID.
    if (request.commitNow && error instanceof EnvironmentTransportError) {
      throw new OnePlanMoveAcceptanceAmbiguousError(null);
    }
    throw error;
  });
  // A gateway failure can hide a completed claim. Its body is not a receipt.
  if (request.commitNow && (answer.status === 502 || answer.status === 504)) {
    throw new OnePlanMoveAcceptanceAmbiguousError(null);
  }
  if (request.commitNow && isSuccess(answer)) {
    const parsed = onePlanMoveAcceptanceSchema.safeParse(answer.body);
    if (!parsed.success) {
      throw new OnePlanMoveAcceptanceAmbiguousError(
        extractValidAcceptanceId(answer.body),
      );
    }
    if (!commitMatchesAcceptanceRequest(parsed.data, request)) {
      throw new OnePlanMoveAcceptanceAmbiguousError(parsed.data.acceptanceId);
    }
    return parsed.data;
  }
  return parseMoveAnswer(
    answer,
    onePlanMoveAcceptanceSchema,
    request.target.sourceSnapshot?.environmentId ?? null,
  );
}

/** The identity of a submitted execute, never its operations or sign-ins. */
export interface OnePlanMoveIntent {
  readonly hostId: string;
  readonly acceptanceId: string;
  readonly direction: MoveDirection;
  readonly sourceEnvironmentId: string | null;
  readonly targetEnvironmentId: string | null;
  readonly commitGeneration: number;
}

export type OnePlanMoveVerdict =
  | { readonly kind: "waiting" }
  | { readonly kind: "closed" }
  | { readonly kind: "committed"; readonly environmentId: string | null };

const moveVerdictSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.strictObject({ state: z.literal("closed"), acceptanceId: z.uuid() }),
    z.object({
      state: z.literal("consumed"),
      acceptanceId: z.uuid(),
      result: z.object({
        targetKind: z.literal("one_plan"),
        commit: z.object({
          acceptanceId: z.uuid(),
          direction: moveDirectionSchema,
          sharingGeneration: z.number().int().nonnegative(),
          environmentId: z.string().min(1).nullable(),
          targetEnvironmentId: z.string().min(1).nullable(),
        }),
      }),
    }),
  ]),
);

/**
 * Actor-scoped read only. Legacy ended, a missing row and an unreadable
 * answer cannot close a move. Project a matching receipt to its verdict
 * before it can enter a renderer cache.
 */
export async function readOnePlanMoveVerdict(
  cloud: EnvironmentCloud,
  move: OnePlanMoveIntent,
): Promise<OnePlanMoveVerdict> {
  const waiting = { kind: "waiting" } as const;
  const params = new URLSearchParams({
    expectedSharingGeneration: String(move.commitGeneration - 1),
    sourceEnvironmentId: move.sourceEnvironmentId ?? "",
    direction: move.direction,
  });
  const path = hostMovePath(
    move.hostId,
    `move-acceptances/${encodeURIComponent(move.acceptanceId)}?${params.toString()}`,
  );
  const answer = await sendSettings(cloud, "GET", path, null);
  if (answer.status !== 200) return waiting;
  const parsed = moveVerdictSchema.safeParse(answer.body);
  if (!parsed.success || parsed.data.acceptanceId !== move.acceptanceId)
    return waiting;
  if (parsed.data.state === "closed") return { kind: "closed" };
  const { commit } = parsed.data.result;
  if (
    commit.acceptanceId !== move.acceptanceId ||
    commit.direction !== move.direction ||
    commit.sharingGeneration !== move.commitGeneration ||
    commit.targetEnvironmentId !== move.targetEnvironmentId ||
    (move.direction.endsWith("_to_local")
      ? commit.environmentId !== null
      : commit.environmentId === null ||
        commit.environmentId !== move.targetEnvironmentId)
  )
    return waiting;
  return { kind: "committed", environmentId: commit.environmentId };
}
