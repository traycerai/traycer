import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostFsLayout } from "../host-paths";

/**
 * Build a fresh, hermetic `HostFsLayout` rooted under a brand-new temp
 * directory, and record that directory on the caller's `roots` accumulator
 * so its own `afterEach` can remove it.
 */
export async function freshHostFsLayout(
  roots: string[],
  tmpPrefix: string,
): Promise<HostFsLayout> {
  const root = await mkdtemp(join(tmpdir(), tmpPrefix));
  roots.push(root);
  const rootDir = join(root, "host-home");
  await mkdir(rootDir, { recursive: true });
  return {
    rootDir,
    pidMetadataFile: join(rootDir, "pid.json"),
    identityEnrollmentFile: join(rootDir, "identity", "enrollment.json"),
    logFile: join(rootDir, "host.log"),
    installDir: join(rootDir, "install"),
    installRecordFile: join(rootDir, "install", "install.json"),
    stagedDir: join(rootDir, "staged"),
    stagedRecordFile: join(rootDir, "staged", "staged.json"),
    pendingLoginItemRevisionFile: join(
      rootDir,
      "pending-login-item-revision.json",
    ),
    substrateFile: join(rootDir, "substrate.json"),
    transitionJournalFile: join(rootDir, "transition.json"),
    browserTelemetryFile: join(rootDir, "browser-telemetry.jsonl"),
    browserTelemetryRotatedFile: join(rootDir, "browser-telemetry.jsonl.1"),
    browserTraceFile: join(rootDir, "browser-trace.jsonl"),
    browserTraceRotatedFile: join(rootDir, "browser-trace.jsonl.1"),
    environment: "production",
  };
}
