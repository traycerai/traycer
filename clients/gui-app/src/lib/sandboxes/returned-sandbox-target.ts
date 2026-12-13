import type { StageConfiguration, StageShape } from "@/lib/sandboxes/sandbox-stage-model";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";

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
  const shape = parseShape(value.shape);
  if (shape === null) return null;
  return {
    kind: "new",
    configuration,
    shape,
    name: value.name,
    wakeString: typeof value.wakeString === "string" ? value.wakeString : null,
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
  return {
    os: value.os,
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
