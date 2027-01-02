import { environmentKeySchema } from "@traycer/protocol/environment/directory";
import {
  accountContextSchema,
  type AccountContext,
} from "@traycer/protocol/common/schemas";
import { isRecord } from "@/lib/editor/prosemirror-json";
import type {
  StageConfiguration,
  StageShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";

/**
 * What a create was first sent with, kept beside its key for as long as the
 * key is, so that a repeat of the key asks for the same sandbox.
 */
export interface StagedCreateOrigin {
  /** Omitted on legacy keys. Null is the original pre-task create. */
  readonly createTaskId?: string | null;
  /**
   * The account asked to pay for a sandbox of the person's own. Omitted for a
   * team's sandbox, and on a key from before the field, whose create named none.
   */
  readonly createAccount?: AccountContext;
}

/** The origin fields `source` holds, for a copy of it that takes its key. */
export function stagedCreateOrigin(
  source: StagedCreateOrigin,
): StagedCreateOrigin {
  return {
    ...(source.createTaskId === undefined
      ? {}
      : { createTaskId: source.createTaskId }),
    ...(source.createAccount === undefined
      ? {}
      : { createAccount: source.createAccount }),
  };
}

/** The persisted origin of a new sandbox's create key; `null` when malformed. */
export function parseStagedCreateOrigin(
  value: Readonly<Record<string, unknown>>,
): StagedCreateOrigin | null {
  const { createTaskId, createAccount } = value;
  if (
    createTaskId !== undefined &&
    createTaskId !== null &&
    (typeof createTaskId !== "string" || createTaskId.trim() === "")
  )
    return null;
  const account = accountContextSchema.optional().safeParse(createAccount);
  if (!account.success) return null;
  return stagedCreateOrigin({ createTaskId, createAccount: account.data });
}

/** Rebuilds a persisted target field by field: storage is untrusted. */
export function parseStagedTarget(value: unknown): StagedSandboxTarget | null {
  if (!isRecord(value) || typeof value.name !== "string") return null;
  const configuration = parseConfiguration(value.configuration);
  if (configuration === null) return null;
  if (value.kind === "existing") {
    if (
      typeof value.hostId !== "string" ||
      typeof value.sandboxId !== "string" ||
      (value.verb !== "resume" && value.verb !== "start")
    )
      return null;
    return {
      kind: "existing",
      hostId: value.hostId,
      sandboxId: value.sandboxId,
      name: value.name,
      configuration,
      verb: value.verb,
    };
  }
  if (value.kind !== "new") return null;
  const id = environmentKeySchema.optional().safeParse(value.environmentId);
  if (!id.success) return null;
  const shape = parseShape(value.shape);
  if (shape === null) return null;
  const account = accountContextSchema.optional().safeParse(value.account);
  if (!account.success) return null;
  return {
    kind: "new",
    ...(id.data === undefined ? {} : { environmentId: id.data }),
    configuration,
    shape,
    name: value.name,
    wakeString: typeof value.wakeString === "string" ? value.wakeString : null,
    ...(account.data === undefined ? {} : { account: account.data }),
  };
}

function parseConfiguration(value: unknown): StageConfiguration | null {
  if (!isRecord(value)) return null;
  if (value.kind === "personal") return { kind: "personal" };
  if (
    value.kind === "team" &&
    typeof value.teamId === "string" &&
    typeof value.teamName === "string"
  )
    return { kind: "team", teamId: value.teamId, teamName: value.teamName };
  return null;
}

function isProgramPeriod(minutes: unknown): minutes is number {
  return (
    typeof minutes === "number" &&
    Number.isInteger(minutes) &&
    minutes >= 720 &&
    minutes <= 2_147_483_647
  );
}

function parseShape(value: unknown): StageShape | null {
  if (
    !isRecord(value) ||
    (value.os !== "linux" && value.os !== "windows") ||
    typeof value.cpus !== "number" ||
    typeof value.memoryMb !== "number" ||
    typeof value.region !== "string" ||
    typeof value.idleMinutes !== "number"
  )
    return null;
  const { keepProgramsMinutes } = value;
  if (
    keepProgramsMinutes !== undefined &&
    (value.os !== "linux" || !isProgramPeriod(keepProgramsMinutes))
  )
    return null;
  return {
    os: value.os,
    ...(keepProgramsMinutes === undefined ? {} : { keepProgramsMinutes }),
    cpus: value.cpus,
    memoryMb: value.memoryMb,
    diskMb: typeof value.diskMb === "number" ? value.diskMb : null,
    region: value.region,
    idleMinutes: value.idleMinutes,
    destroyAfterRestingMinutes:
      typeof value.destroyAfterRestingMinutes === "number"
        ? value.destroyAfterRestingMinutes
        : null,
  };
}
