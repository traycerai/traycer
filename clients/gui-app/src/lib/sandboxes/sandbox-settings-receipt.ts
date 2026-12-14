import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import {
  sandboxSettingsFailed,
  sandboxSettingsReady,
} from "@traycer/protocol/host/sandbox-settings";

/** A previous revision's successes cannot release a message for the current binding. */
export function sandboxSettingsApplied(
  status: EnvironmentStatusResponseV11,
): boolean {
  return (
    status.principal !== null &&
    status.bindingGeneration !== null &&
    status.receivedRevision !== null &&
    status.receivedRevision === status.desiredRevision &&
    status.appliedRevision === status.receivedRevision &&
    typeof status.sandboxSettingsOperationId === "string" &&
    (status.setup?.stage !== "applying" || status.setup.state === "done") &&
    sandboxSettingsReady(status.items)
  );
}

export function sandboxApplyFailed(
  status: EnvironmentStatusResponseV11 | undefined,
): boolean {
  return (
    (status?.setup?.stage === "applying" && status.setup.state === "failed") ||
    sandboxSettingsFailed(status?.items ?? [])
  );
}

export function sandboxApplyingSettings(
  status: EnvironmentStatusResponseV11 | undefined,
): boolean {
  return (
    status?.setup?.stage === "applying" && status.setup.state === "running"
  );
}
