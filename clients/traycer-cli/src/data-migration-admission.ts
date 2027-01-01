import { admitClientProcess } from "@traycer-clients/shared/host-lock/data-migration-admission";
import { MigrationAdmissionError } from "@traycer/protocol/config/data-migration-admission";
import { homedir } from "node:os";
import {
  currentDataRootResolution,
  DataRootError,
  dataRootPlatformOf,
} from "@traycer/protocol/config/data-root";
import {
  describeDefaultDataRootFinding,
  inspectDefaultDataRoot,
} from "@traycer/protocol/config/data-root-default-check";
import { LOCAL_CLI_VERSION } from "./cli-version";

export type CliAdmission =
  | { readonly kind: "admitted" }
  | { readonly kind: "refused"; readonly message: string };

/**
 * The startup warning for a populated default data folder beside the
 * configured one that is NOT a migration's retained backup (most likely an
 * older Traycer version booted it). Bounded identity check only
 * (`inspectDefaultDataRoot`); `traycer data status` has the full detail.
 * Never blocks and never changes either folder. Null when there is nothing
 * to say or the check cannot run.
 */
export function unexpectedDefaultDataRootWarning(): string | null {
  try {
    const finding = inspectDefaultDataRoot({
      homeDir: homedir(),
      platform: dataRootPlatformOf(process.platform),
      resolution: currentDataRootResolution(),
    });
    return finding.kind === "unexpected"
      ? describeDefaultDataRootFinding(finding)
      : null;
  } catch {
    return null;
  }
}

/**
 * Admit even informational commands before slot refresh, logs or other writes
 * can race migration. Registration completes process identity in the background
 * to avoid waiting for PowerShell on Windows. Orderly exit removes the entry.
 */
export async function admitCliInvocation(): Promise<CliAdmission> {
  try {
    const result = await admitClientProcess({
      component: "cli",
      build: LOCAL_CLI_VERSION,
      identityWaitMs: 0,
    });
    return result.kind === "admitted"
      ? { kind: "admitted" }
      : { kind: "refused", message: result.decision.message };
  } catch (error) {
    // An unusable location record refuses exactly as path derivation would,
    // with its own path-free message, and before anything is written.
    // A busy or unusable bootstrap folder refuses the same way: running
    // unadmitted would be the unchecked gap admission exists to close.
    if (error instanceof DataRootError) {
      return {
        kind: "refused",
        message: `${error.message} Run \`traycer data status\` for details.`,
      };
    }
    if (error instanceof MigrationAdmissionError) {
      return { kind: "refused", message: error.message };
    }
    throw error;
  }
}
