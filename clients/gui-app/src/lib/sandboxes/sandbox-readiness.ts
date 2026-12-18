import type {
  SandboxCatalogue,
  SandboxCatalogueReadinessRequest,
} from "@traycer/protocol/host/sandbox-control";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import {
  sandboxSettingsEvidence,
  sandboxSettingsFailed,
  sandboxSettingsReady,
  sandboxSettingsSteps,
  type SandboxSettingsSteps,
} from "@traycer/protocol/host/sandbox-settings";
import {
  stageProviderForShape,
  stageQuotedSize,
  type StageSize,
} from "@/lib/sandboxes/sandbox-stage-model";

/**
 * A sandbox that stopped sharing applies nothing of an environment, so it has no settings to wait for,
 * except while a Move back to Personal runs: its records stay stopped until Personal has applied. A
 * Move that stalled or failed has applied nothing of Personal, so the sandbox is still Local.
 */
function staysLocal(status: EnvironmentStatusResponseV11): boolean {
  if (status.planes.records !== "stopped") return false;
  const stage = status.setup?.stage;
  return (
    (stage !== "moving_settings" && stage !== "applying") ||
    status.setup?.state !== "running"
  );
}

/** Item successes can outlive the revision that produced them. Older hosts omit the operation. */
export function sandboxSettingsReadiness(
  status: EnvironmentStatusResponseV11,
): {
  readonly ready: boolean;
  readonly failure: SandboxSettingsSteps | null;
} {
  if (staysLocal(status)) return { ready: true, failure: null };
  if (sandboxSettingsFailed(status.items))
    return { ready: false, failure: sandboxSettingsSteps(status.items) };
  if (status.sandboxSettingsOperationId !== undefined) {
    const applyState =
      status.setup?.stage === "applying" ? status.setup.state : null;
    if (applyState === "failed")
      return {
        ready: false,
        failure: sandboxSettingsEvidence([], false),
      };
    if (
      status.sandboxSettingsOperationId === null ||
      status.bindingGeneration === null ||
      status.desiredRevision !== status.receivedRevision ||
      status.appliedRevision !== status.receivedRevision ||
      (applyState !== null && applyState !== "done")
    )
      return { ready: false, failure: null };
  }
  return {
    ready:
      status.principal !== null &&
      status.receivedRevision !== null &&
      sandboxSettingsReady(status.items),
    failure: null,
  };
}

/** Cache and transport identity include only the dimensions the catalogue reads. */
export function sandboxReadinessContext(
  environmentId: string | null,
  shape: StageSize,
): SandboxCatalogueReadinessRequest {
  return {
    environmentId,
    os: shape.os,
    cpus: shape.cpus,
    memoryMb: shape.memoryMb,
    diskMb: shape.diskMb,
    region: shape.region,
  };
}

/** A count is a current observation, never a reservation for this create. */
export function sandboxReadinessLine(
  catalogue: SandboxCatalogue,
  shape: StageSize | null,
): string | null {
  if (shape === null) return null;
  const provider = stageProviderForShape(catalogue, shape);
  if (provider === null) return null;
  const readiness = provider.readiness;
  if (readiness === undefined) return null;
  const quoted = stageQuotedSize(provider, shape);
  if (quoted === null || !quoted.exact) return null;
  const request = readiness.request;
  if (
    request.os !== shape.os ||
    request.region !== shape.region ||
    request.shape.cpus !== quoted.shape.cpus ||
    request.shape.memoryMb !== quoted.shape.memoryMb ||
    request.shape.diskMb !== quoted.shape.diskMb
  )
    return null;
  const warm = readiness.result.warm;
  if (warm !== null && warm >= 1) return "Ready to start.";
  const measuredMs = provider.coldCreateMeasuredMs ?? null;
  if (measuredMs === null) return null;
  const minutes = Math.max(1, Math.round(measuredMs / 60_000));
  return `This create takes about ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}
