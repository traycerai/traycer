import { lstat, open, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { inspectCredentialsFile } from "./credentials";
import {
  credentialsWrite,
  errorCode,
  renameWithWindowsRetry,
  writeJsonFileAtomic,
} from "./credentials-fs";
import type {
  CommitPaths,
  SidecarReadResult,
  SidecarState,
} from "./credentials-wal";

const OWNER_ONLY = 0o600;
export const MAX_ACCOUNT_RETIREMENTS = 64;
export const ACCOUNT_HASH_PATTERN = /^[a-f0-9]{16}$/;
const RETIREMENT_ID_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export interface CredentialAccountRetirement {
  readonly accountHash: string;
  readonly emailHash?: string;
  readonly id: string;
  readonly epoch: number;
}

export interface CredentialRetirementHistory {
  readonly receipts: readonly CredentialAccountRetirement[];
  readonly evictedThrough: number;
}

export const EMPTY_RETIREMENT_HISTORY: CredentialRetirementHistory = {
  receipts: [],
  evictedThrough: 0,
};

export interface RetirementJournal extends CredentialRetirementHistory {
  readonly pending: CredentialAccountRetirement | null;
}

export function credentialsRetirementsPath(credentialsPath: string): string {
  return `${credentialsPath}.retirements.json`;
}

function stagePath(paths: CommitPaths, id: string): string {
  return `${paths.metaPath}.retirement-${id}`;
}

export function isEpoch(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function parseAccountRetirement(
  value: unknown,
): CredentialAccountRetirement | undefined {
  if (value === null || typeof value !== "object") return undefined;
  if (
    "accountHash" in value &&
    typeof value.accountHash === "string" &&
    ACCOUNT_HASH_PATTERN.test(value.accountHash) &&
    "id" in value &&
    typeof value.id === "string" &&
    RETIREMENT_ID_PATTERN.test(value.id) &&
    "epoch" in value &&
    isEpoch(value.epoch)
  ) {
    return {
      accountHash: value.accountHash,
      id: value.id,
      epoch: value.epoch,
      ...("emailHash" in value &&
      typeof value.emailHash === "string" &&
      ACCOUNT_HASH_PATTERN.test(value.emailHash)
        ? { emailHash: value.emailHash }
        : {}),
    };
  }
  return undefined;
}

async function readJournal(path: string): Promise<RetirementJournal | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  const value: unknown = JSON.parse(raw);
  if (
    typeof value !== "object" ||
    value === null ||
    !("receipts" in value) ||
    !Array.isArray(value.receipts) ||
    value.receipts.length > MAX_ACCOUNT_RETIREMENTS ||
    !("evictedThrough" in value) ||
    !isEpoch(value.evictedThrough) ||
    !("pending" in value)
  )
    throw new Error("Invalid credential retirement journal");
  const pending =
    value.pending === null ? null : parseAccountRetirement(value.pending);
  if (pending === undefined) throw new Error("Invalid pending retirement");
  const receipts = value.receipts.map((entry: unknown) => {
    const receipt = parseAccountRetirement(entry);
    if (receipt === undefined) throw new Error("Invalid retirement receipt");
    return receipt;
  });
  return { receipts, evictedThrough: value.evictedThrough, pending };
}

async function writeJournal(
  paths: CommitPaths,
  journal: RetirementJournal,
): Promise<void> {
  const path = credentialsRetirementsPath(paths.credentialsPath);
  await writeJsonFileAtomic(path, journal, OWNER_ONLY);
  await syncDirectory(path);
}

async function syncFile(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await credentialsWrite(() => handle.sync());
  } finally {
    await handle.close();
  }
}

async function syncDirectory(path: string): Promise<void> {
  // Windows uses the flushed-file atomic replace contract for process crashes.
  if (process.platform === "win32") return;
  await syncFile(dirname(path));
}

async function hasStage(path: string): Promise<boolean> {
  try {
    const entry = await lstat(path);
    if (!entry.isFile()) throw new Error("Invalid retirement prepare stage");
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function abandon(
  paths: CommitPaths,
  journal: RetirementJournal,
  stage: string,
): Promise<RetirementJournal> {
  const next = { ...journal, pending: null };
  await writeJournal(paths, next);
  await credentialsWrite(() => unlink(stage));
  await syncDirectory(stage);
  return next;
}

/** Called under credentials.lock, before an old-format core can be rewritten. */
export async function reconcileRetirements(
  paths: CommitPaths,
  core: SidecarReadResult,
): Promise<RetirementJournal> {
  const journal = await readJournal(
    credentialsRetirementsPath(paths.credentialsPath),
  );
  if (journal === null) {
    const legacy = core.kind === "present" ? core.state : null;
    const seed = {
      receipts: legacy?.accountRetirements ?? [],
      evictedThrough: legacy?.retirementsEvictedThrough ?? 0,
      // The old pending sign-out was already published in the core.
      pending: legacy?.pending?.accountRetirement ?? null,
    };
    if (
      seed.receipts.length > 0 ||
      seed.evictedThrough > 0 ||
      seed.pending !== null
    )
      await writeJournal(paths, seed);
    return reconcilePending(paths, core, seed);
  }
  // The previous writer may have renamed the journal and failed its directory
  // sync. A visible replacement alone cannot publish account retirement.
  await syncDirectory(paths.metaPath);
  return reconcilePending(paths, core, journal);
}

async function reconcilePending(
  paths: CommitPaths,
  core: SidecarReadResult,
  journal: RetirementJournal,
): Promise<RetirementJournal> {
  const intent = journal.pending;
  if (intent === null) return journal;
  const stage = stagePath(paths, intent.id);
  if (await hasStage(stage)) return abandon(paths, journal, stage);
  if (core.kind !== "present") return journal;
  const state = core.state;
  const contents = await inspectCredentialsFile(paths.credentialsPath);
  if (contents.kind === "malformed") return journal;
  const committed =
    state.epoch > intent.epoch ||
    (state.epoch === intent.epoch && state.lastMutation === "signOut");
  if (!committed) {
    if (
      state.pending?.op !== "signOut" ||
      state.pending.nextEpoch !== intent.epoch ||
      state.pending.undoTokenDigest !== undefined ||
      contents.kind !== "absent"
    )
      return journal;
  }
  if (process.platform !== "win32") {
    await syncFile(paths.metaPath);
    await syncDirectory(paths.metaPath);
  }
  const receipts = [
    ...journal.receipts.filter(
      ({ accountHash }) => accountHash !== intent.accountHash,
    ),
    intent,
  ];
  const dropped =
    receipts.length > MAX_ACCOUNT_RETIREMENTS ? receipts.shift() : undefined;
  const next = {
    receipts,
    evictedThrough: Math.max(journal.evictedThrough, dropped?.epoch ?? 0),
    pending: null,
  };
  await writeJournal(paths, next);
  return next;
}

/** Keep an imported receipt attached when core recovery normalizes its epoch. */
export async function rebaseRecoveredRetirement(
  paths: CommitPaths,
  journal: RetirementJournal,
  previousEpoch: number,
  epoch: number,
): Promise<void> {
  if (epoch === previousEpoch) return;
  const receipt = journal.receipts.find(
    (entry) => entry.epoch === previousEpoch,
  );
  if (receipt === undefined) return;
  await writeJournal(paths, {
    ...journal,
    receipts: journal.receipts.map((entry) =>
      entry === receipt ? { ...entry, epoch } : entry,
    ),
  });
}

/** The rename is the sole operation permitted to consume a live prepare stage. */
export async function publishRetirementPrepare(
  paths: CommitPaths,
  journal: RetirementJournal,
  receipt: CredentialAccountRetirement,
  prepare: SidecarState,
): Promise<void> {
  if (journal.pending !== null)
    throw new Error("Unresolved credential retirement");
  const stage = stagePath(paths, receipt.id);
  const handle = await credentialsWrite(() => open(stage, "wx", OWNER_ONLY));
  await handle.close();
  // A fresh r+ open restarts at offset zero after a partial write. Only this
  // lock holder can write the exclusively created stage.
  await credentialsWrite(() =>
    writeFile(stage, JSON.stringify(prepare, null, 2) + "\n", {
      flag: "r+",
      flush: true,
    }),
  );
  await syncDirectory(stage);
  const prepared = { ...journal, pending: receipt };
  await writeJournal(paths, prepared);
  try {
    await renameWithWindowsRetry(stage, paths.metaPath, 0);
  } catch (error) {
    if (await hasStage(stage)) await abandon(paths, prepared, stage);
    throw error;
  }
  await syncDirectory(paths.metaPath);
}
