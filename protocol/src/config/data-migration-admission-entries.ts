import { lstat, opendir, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  formatLinuxProcessStartIdentity,
  isProcessStartIdentity,
  processStartIdentityBootId,
} from "@traycer/protocol/host/lifecycle/process-start-identity";
import {
  admissionEntrySchema,
  type ProcessIncarnationProbe,
} from "./data-migration-admission";
import type { DataRootPlatform } from "./data-root";
import {
  createWindowsDataRootCommands,
  runWindowsPowerShell,
} from "./data-root-target";
import { readBoundedRegularFileBytesNoFollow } from "./host-update-attempt-fs";

// Match only names produced by admitProcess and writeFileAtomic. Other
// bootstrap temps can hold the only remaining copy of a migration record.
const UUID =
  "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const CANDIDATE = new RegExp(
  `^admission-(${UUID})\\.json(\\.${UUID}\\.tmp)?$`,
  "u",
);
const TEMP_MIN_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_NAMES = 1024;
const MAX_SCAN_MS = 5_000;

interface Sweep {
  readonly bootstrapDir: string;
  readonly ownEntryId: string;
  readonly ownStartIdentity: string | null;
  readonly platform: DataRootPlatform;
  readonly probe: ProcessIncarnationProbe;
}

async function owned(
  path: string,
  uid: bigint,
  platform: DataRootPlatform,
): Promise<boolean> {
  if (platform === "posix") {
    const user = process.getuid?.();
    return user !== undefined && uid === BigInt(user);
  }
  // Windows always reports uid 0. Read the actual owner without changing the ACL.
  const acl =
    await createWindowsDataRootCommands(runWindowsPowerShell).readAcl(path);
  return acl.ownerSid.length > 0 && acl.ownerSid === acl.currentUserSid;
}

/**
 * Best effort only. The coordinator still does its own exhaustive survey.
 * Stream one bounded pass, with one file and one process probe at a time.
 * Slow OS probes (notably on Windows) may finish beyond the deadline.
 */
export async function reapStaleAdmissions(input: Sweep): Promise<void> {
  const { bootstrapDir, platform } = input;
  const deadline = performance.now() + MAX_SCAN_MS;
  const dir = await lstat(bootstrapDir, { bigint: true });
  if (!dir.isDirectory()) return;
  if (platform === "posix" && (dir.mode & 0o022n) !== 0n) return;
  let checkedOwner = false;
  let count = 0;
  for await (const file of await opendir(bootstrapDir)) {
    if (++count > MAX_NAMES || performance.now() >= deadline) break;
    const match = CANDIDATE.exec(file.name);
    if (!file.isFile() || !match || match[1] === input.ownEntryId) continue;
    if (!checkedOwner) {
      if (!(await owned(bootstrapDir, dir.uid, platform))) return;
      checkedOwner = true;
    }
    try {
      await reapEntry(
        input,
        join(bootstrapDir, file.name),
        match[1],
        match[2] !== undefined,
      );
    } catch {
      // A racing release, another cleaner or failed read/probe affects only this entry.
    }
  }
}

// Match the host's earlier-boot proof. A malformed stamp cannot establish
// that every child of a dead host exited in an earlier boot.
function linuxBoot(identity: string | null): string | null {
  if (identity === null) return null;
  const boot = processStartIdentityBootId(identity);
  if (boot === null) return null;
  const ticks = Number(identity.slice(identity.lastIndexOf(" ") + 1));
  return formatLinuxProcessStartIdentity(boot, ticks) === identity
    ? boot
    : null;
}

async function reapEntry(
  input: Sweep,
  path: string,
  entryId: string,
  temporary: boolean,
): Promise<void> {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.ino === 0n) return;
  if (temporary && Date.now() - Number(before.mtimeMs) < TEMP_MIN_AGE_MS)
    return;
  if (
    input.platform === "posix" &&
    ((before.mode & 0o400n) === 0n || (before.mode & 0o022n) !== 0n)
  )
    return;
  if (!(await owned(path, before.uid, input.platform))) return;
  const read = await readBoundedRegularFileBytesNoFollow(path, 16 * 1024);
  if (read.kind !== "bytes") return;
  const parsed = admissionEntrySchema.safeParse(
    JSON.parse(read.bytes.toString("utf8")),
  );
  if (!parsed.success) return;
  const { pid, startIdentity, entryId: recordedId } = parsed.data;
  if (recordedId !== entryId || pid === process.pid || pid > 0x7fffffff) return;
  if (startIdentity !== null && !isProcessStartIdentity(startIdentity)) return;
  // Linux recovery uses another host admission from this boot (or an
  // unknown boot) to withhold a restart when a child may have survived.
  if (
    !temporary &&
    parsed.data.handshake.component === "host" &&
    input.platform === "posix" &&
    process.platform === "linux"
  ) {
    const current = linuxBoot(input.ownStartIdentity);
    const previous = linuxBoot(startIdentity);
    if (current === null || previous === null || current === previous) return;
  }
  const verdict = await input.probe.verdict(pid, startIdentity);
  if (
    verdict !== "dead" &&
    !(verdict === "alive-different" && startIdentity !== null)
  )
    return;

  // Registration never reuses an entry ID. Its only replacement, the
  // identity completion, uses atomic rename. Discard proof about an older
  // file if the name changed while we were reading or probing.
  const now = await lstat(path, { bigint: true });
  if (
    now.dev !== before.dev ||
    now.ino !== before.ino ||
    now.ctimeNs !== before.ctimeNs ||
    now.mtimeNs !== before.mtimeNs ||
    now.size !== before.size ||
    now.uid !== before.uid
  )
    return;
  await unlink(path);
}
