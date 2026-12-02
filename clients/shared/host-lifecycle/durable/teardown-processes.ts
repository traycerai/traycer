import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@traycer/protocol/config/data-bootstrap-records";
import {
  classifyPath,
  readBoundedRegularFileBytesNoFollow,
} from "@traycer/protocol/config/host-update-attempt-fs";
import { isProcessStartIdentity } from "@traycer/protocol/host/lifecycle";

const RECEIPT_FILENAME = "teardown-processes.json";
const MAX_RECEIPT_BYTES = 16_384;
const MAX_PROCESSES = 64;

export interface HostTeardownProcess {
  readonly pid: number;
  readonly startIdentity: string;
}

export class HostTeardownProcessEvidenceError extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = "HostTeardownProcessEvidenceError";
  }
}

function isExactProcess(value: unknown): value is HostTeardownProcess {
  return (
    typeof value === "object" &&
    value !== null &&
    "pid" in value &&
    typeof value.pid === "number" &&
    Number.isSafeInteger(value.pid) &&
    value.pid > 0 &&
    "startIdentity" in value &&
    isProcessStartIdentity(value.startIdentity)
  );
}

function processKey(process: HostTeardownProcess): string {
  return `${process.pid}:${process.startIdentity}`;
}

async function writeReceipt(
  hostHomeDir: string,
  processes: readonly HostTeardownProcess[],
  verify: () => Promise<void>,
): Promise<void> {
  const bytes = `${JSON.stringify({ v: 1, processes })}\n`;
  if (
    processes.length > MAX_PROCESSES ||
    Buffer.byteLength(bytes) > MAX_RECEIPT_BYTES
  ) {
    throw new HostTeardownProcessEvidenceError(
      "The host teardown process receipt exceeded its size limit",
      null,
    );
  }
  await verify();
  try {
    await writeFileAtomic(join(hostHomeDir, RECEIPT_FILENAME), bytes);
  } catch (cause) {
    throw new HostTeardownProcessEvidenceError(
      "Could not write the host teardown process receipt",
      cause,
    );
  }
}

/** An absent receipt is empty. Only a newly proved slot holder may replace unreadable bytes. */
export async function readHostTeardownProcesses(
  hostHomeDir: string,
): Promise<readonly HostTeardownProcess[]> {
  try {
    const file = await readBoundedRegularFileBytesNoFollow(
      join(hostHomeDir, RECEIPT_FILENAME),
      MAX_RECEIPT_BYTES,
    );
    if (file.kind === "absent") return [];
    if (file.kind !== "bytes") throw new Error("Receipt is not a regular file");
    const record: unknown = JSON.parse(file.bytes.toString("utf8"));
    if (
      typeof record !== "object" ||
      record === null ||
      !("v" in record) ||
      record.v !== 1 ||
      !("processes" in record) ||
      !Array.isArray(record.processes) ||
      record.processes.length === 0 ||
      record.processes.length > MAX_PROCESSES ||
      !record.processes.every(isExactProcess) ||
      new Set(record.processes.map(processKey)).size !== record.processes.length
    ) {
      throw new Error("Invalid teardown process receipt");
    }
    return record.processes;
  } catch (cause) {
    throw new HostTeardownProcessEvidenceError(
      "Could not read the host teardown process receipt",
      cause,
    );
  }
}

/** Keep prior evidence alongside newly addressed processes before teardown. */
export async function rememberHostTeardownProcesses(
  hostHomeDir: string,
  processes: readonly HostTeardownProcess[],
  verify: () => Promise<void>,
): Promise<readonly HostTeardownProcess[]> {
  const prior = await readHostTeardownProcesses(hostHomeDir);
  const retained = new Map(
    prior.map((process) => [processKey(process), process]),
  );
  for (const process of processes) {
    if (!isExactProcess(process)) {
      throw new HostTeardownProcessEvidenceError(
        "Could not identify the host teardown process",
        null,
      );
    }
    retained.set(processKey(process), process);
  }
  if (retained.size === prior.length) return prior;
  const next = [...retained.values()];
  await writeReceipt(hostHomeDir, next, verify);
  return next;
}

/** Retire only the exact receipt whose identities the caller has proved gone. */
export async function clearHostTeardownProcesses(
  hostHomeDir: string,
  expected: readonly HostTeardownProcess[],
  verify: () => Promise<void>,
): Promise<void> {
  return retireHostTeardownProcesses(hostHomeDir, expected, [], verify);
}

/** Retire a positively resolved subset, keeping every other exact identity. */
export async function retireHostTeardownProcesses(
  hostHomeDir: string,
  expected: readonly HostTeardownProcess[],
  remaining: readonly HostTeardownProcess[],
  verify: () => Promise<void>,
): Promise<void> {
  const retained = await readHostTeardownProcesses(hostHomeDir);
  const expectedKeys = new Set(expected.map(processKey));
  if (
    expectedKeys.size !== retained.length ||
    retained.some((process) => !expectedKeys.has(processKey(process))) ||
    new Set(remaining.map(processKey)).size !== remaining.length ||
    remaining.some((process) => !expectedKeys.has(processKey(process)))
  ) {
    throw new HostTeardownProcessEvidenceError(
      "The host teardown process receipt changed",
      null,
    );
  }
  if (remaining.length === retained.length) return;
  if (remaining.length > 0) {
    await writeReceipt(hostHomeDir, remaining, verify);
    return;
  }
  await verify();
  try {
    await unlink(join(hostHomeDir, RECEIPT_FILENAME));
  } catch (cause) {
    throw new HostTeardownProcessEvidenceError(
      "Could not retire the host teardown process receipt",
      cause,
    );
  }
}

/** Replace unreadable bytes only after the caller proves a newly started slot lock holder. */
export async function replaceUnreadableHostTeardownProcesses(
  hostHomeDir: string,
  process: HostTeardownProcess,
  verifyNewSlotHolder: () => Promise<void>,
): Promise<void> {
  if (!isExactProcess(process)) return;
  try {
    await readHostTeardownProcesses(hostHomeDir);
    return;
  } catch (cause) {
    if (!(cause instanceof HostTeardownProcessEvidenceError)) throw cause;
  }
  // A positively checked regular file can be atomically replaced. A link,
  // directory, failing stat or concurrent disappearance gives no such proof.
  if (
    (await classifyPath(join(hostHomeDir, RECEIPT_FILENAME))).kind !==
    "regular-file"
  ) {
    return;
  }
  await writeReceipt(hostHomeDir, [process], verifyNewSlotHolder);
}
