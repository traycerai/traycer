import { z } from "zod";

export const moveRowSettingKindSchema = z.enum([
  "remote_access",
  "provider_account",
  "provider_enabled",
  "cli",
  "provider_auto_judge",
  "provider_options",
  "variable",
  "shell",
  "provider_env",
  "connector",
  "skill",
  "model_provider",
  "machine_connector",
  "machine_model_provider",
]);
export type MoveRowSettingKind = z.infer<typeof moveRowSettingKindSchema>;

const rowSchema = z.object({
  id: z.string().min(1),
  category: z.enum([
    "remote_access",
    "replaced",
    "gain",
    "stay",
    "move",
    "keep",
    "depart",
    "same",
  ]),
  settingKind: moveRowSettingKindSchema,
  key: z.string().min(1),
  keys: z.array(z.string().min(1)).min(1),
  harnessId: z.string().min(1).nullable(),
  os: z.enum(["any", "linux", "macos", "windows"]).nullable(),
  label: z.string().min(1),
  before: z.string().nullable(),
  after: z.string().nullable(),
  beforeDetail: z.string().nullable(),
  afterDetail: z.string().nullable(),
});
export type MoveRow = z.infer<typeof rowSchema>;

const moveHashSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const revisionSchema = z.string().regex(/^(0|[1-9]\d{0,18})$/u);
const directionSchema = z.enum([
  "local_to_personal",
  "personal_to_local",
  "local_to_team",
  "personal_to_team",
  "team_to_local",
  "team_to_team",
  "team_to_personal",
]);
const summarySchema = z.object({
  replacedCount: z.number().int().nonnegative(),
  gainCount: z.number().int().nonnegative(),
  stayCount: z.number().int().nonnegative(),
  moveCount: z.number().int().nonnegative(),
  keepCount: z.number().int().nonnegative(),
  departCount: z.number().int().nonnegative(),
  sameCount: z.number().int().nonnegative(),
  hasRemoteAccessChange: z.boolean(),
  offlineWipePending: z.boolean(),
  requiresExecutableWrite: z.boolean(),
  footerNote: z.string().min(1),
});
const rowKindSchema = z.object({ settingKind: z.string() });

function isUnknownRow(row: unknown): boolean {
  const named = rowKindSchema.safeParse(row);
  return (
    named.success &&
    !moveRowSettingKindSchema.safeParse(named.data.settingKind).success
  );
}

/** Extracted from the desktop-v2.0.0 shared one-plan response schema. */
export const frozenOnePlanMovePlanSchema = z.object({
  planId: z.uuid(),
  planHash: moveHashSchema,
  direction: directionSchema,
  targetEnvironmentId: z.string().min(1).nullable(),
  targetTeamId: z.uuid().nullable(),
  firstMoveToPersonal: z.boolean(),
  rows: z.preprocess(
    (rows) =>
      Array.isArray(rows) ? rows.filter((row) => !isUnknownRow(row)) : rows,
    z.array(rowSchema),
  ),
  summary: summarySchema,
  destRevision: revisionSchema.nullable(),
  overrideRevision: revisionSchema,
  sharingGeneration: z.number().int().nonnegative(),
  sourceSnapshotHash: moveHashSchema.nullable(),
});
export type OnePlanMovePlan = z.infer<typeof frozenOnePlanMovePlanSchema>;

/** desktop-v2.0.0 telemetry accepted by the released snapshot schema. */
export const frozenV2TelemetrySchema = z.object({
  detectedVersions: z.record(
    z.string().min(1).max(64),
    z.string().max(128).nullable(),
  ),
  detectedPathVersions: z
    .record(z.string().min(1).max(4096), z.string().max(128).nullable())
    .optional(),
  accountLabels: z.record(
    z.string().min(1).max(64),
    z.string().max(320).nullable(),
  ),
  probedAt: z.number().int().nonnegative().nullable(),
  probeTimestamps: z
    .record(
      z.string().min(1).max(64),
      z.number().int().nonnegative().nullable(),
    )
    .optional(),
});
