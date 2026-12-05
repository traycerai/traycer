import {
  lstat,
  open,
  readdir,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { inspectCredentialsFile } from "./credentials";
import {
  credentialsWrite,
  errorCode,
  renameWithWindowsRetry,
  writeJsonFileAtomic,
} from "./credentials-fs";
import { nextSignOutEpoch } from "./credentials-sign-out";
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

interface JournalReceipt extends CredentialAccountRetirement {
  /** The original WAL epoch of an imported prepare. */
  readonly legacyCoreEpoch?: number;
}

export interface CredentialRetirementHistory {
  readonly receipts: readonly CredentialAccountRetirement[];
  readonly evictedThrough: number;
}

export const EMPTY_RETIREMENT_HISTORY: CredentialRetirementHistory = {
  receipts: [],
  evictedThrough: 0,
};

interface RetirementIntent extends JournalReceipt {
  readonly unavailable?: true;
}

export interface RetirementJournal extends CredentialRetirementHistory {
  readonly receipts: readonly JournalReceipt[];
  readonly pending: RetirementIntent | null;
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
): JournalReceipt | undefined {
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
      ...("legacyCoreEpoch" in value &&
      isEpoch(value.legacyCoreEpoch) &&
      value.legacyCoreEpoch < value.epoch
        ? { legacyCoreEpoch: value.legacyCoreEpoch }
        : {}),
    };
  }
  return undefined;
}

export function retirementHistoryOf(
  journal: RetirementJournal,
): CredentialRetirementHistory {
  return {
    receipts: journal.receipts.map(
      ({ legacyCoreEpoch, ...receipt }) => receipt,
    ),
    evictedThrough: journal.evictedThrough,
  };
}

export class RetirementJournalReadError extends Error {
  constructor(cause: unknown) {
    super("Credential retirement journal is unreadable", { cause });
    this.name = "RetirementJournalReadError";
  }
}

async function readJournal(path: string): Promise<RetirementJournal | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw new RetirementJournalReadError(error);
  }
  try {
    return parseJournal(raw);
  } catch (error) {
    throw new RetirementJournalReadError(error);
  }
}

function parseJournal(raw: string): RetirementJournal {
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
  const unavailable =
    typeof value.pending === "object" &&
    value.pending !== null &&
    "unavailable" in value.pending &&
    value.pending.unavailable === true;
  return {
    receipts,
    evictedThrough: value.evictedThrough,
    pending:
      pending !== null && unavailable
        ? { ...pending, unavailable: true }
        : pending,
  };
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

async function removeOrphanStages(
  paths: CommitPaths,
  pending: RetirementIntent | null,
): Promise<void> {
  const directory = dirname(paths.metaPath);
  const prefix = basename(paths.metaPath) + ".retirement-";
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    (error: unknown) => {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    },
  );
  const orphans = entries.filter(
    (entry) =>
      entry.isFile() &&
      entry.name.startsWith(prefix) &&
      RETIREMENT_ID_PATTERN.test(entry.name.slice(prefix.length)) &&
      entry.name !== prefix + pending?.id,
  );
  for (const { name } of orphans) await unlink(join(directory, name));
  if (orphans.length > 0) await syncDirectory(paths.metaPath);
}

/** Remember that this intent had already lost its proof before unrelated core progress. */
export async function preserveUnprovedRetirement(
  paths: CommitPaths,
  journal: RetirementJournal,
): Promise<void> {
  const intent = journal.pending;
  if (intent === null) return;
  try {
    // An intact stage already prevents a later core advance from proving this intent.
    if (await hasStage(stagePath(paths, intent.id))) return;
    if (intent.unavailable) {
      // A previous invalidation may have renamed the journal but failed to sync it.
      await syncDirectory(paths.metaPath);
    } else {
      await writeJournal(paths, {
        ...journal,
        pending: { ...intent, unavailable: true },
      });
    }
  } catch (cause) {
    throw new Error("credentials sidecar is unavailable", { cause });
  }
}

/** Called under credentials.lock, before an old-format core can be rewritten. */
export async function reconcileRetirements(
  paths: CommitPaths,
  core: SidecarReadResult,
): Promise<RetirementJournal> {
  const journal = await readJournal(
    credentialsRetirementsPath(paths.credentialsPath),
  );
  return reconcileLoadedJournal(paths, core, journal);
}

/** Core auth can use its own evidence while the journal cannot be published. */
export async function reconcileRetirementsForCore(
  paths: CommitPaths,
  core: SidecarReadResult,
): Promise<RetirementJournal | null> {
  const journal = await readJournal(
    credentialsRetirementsPath(paths.credentialsPath),
  ).catch(() => undefined);
  if (journal === undefined) return null;
  return reconcileLoadedJournal(paths, core, journal).catch(() => journal);
}

function committedRemoval(state: SidecarState, epoch: number): boolean {
  return (
    state.epoch > epoch ||
    (state.epoch === epoch &&
      state.lastMutation === "signOut" &&
      state.undoTokenDigest === undefined)
  );
}

export function coreLostRetirementProof(
  core: SidecarReadResult,
  intent: RetirementIntent,
): boolean {
  if (core.kind !== "present") return true;
  const { state } = core;
  const preparedEpoch = intent.legacyCoreEpoch ?? intent.epoch;
  return (
    !committedRemoval(state, preparedEpoch) &&
    (state.pending?.op !== "signOut" ||
      state.pending.nextEpoch !== preparedEpoch ||
      state.pending.undoTokenDigest !== undefined)
  );
}

async function reconcileLoadedJournal(
  paths: CommitPaths,
  core: SidecarReadResult,
  journal: RetirementJournal | null,
): Promise<RetirementJournal> {
  // Establish the visible journal's durability before removing any witness
  // its previous version could still reference.
  if (journal !== null) await syncDirectory(paths.metaPath);
  await removeOrphanStages(paths, journal?.pending ?? null);
  if (journal === null) {
    const legacy = core.kind === "present" ? core.state : null;
    const imported = legacy?.pending?.accountRetirement;
    const epoch =
      legacy !== null && imported !== undefined
        ? Math.max(imported.epoch, nextSignOutEpoch(legacy.epoch))
        : undefined;
    const seed = {
      receipts: legacy?.accountRetirements ?? [],
      evictedThrough: legacy?.retirementsEvictedThrough ?? 0,
      // The old pending sign-out was already published in the core.
      pending:
        imported === undefined
          ? null
          : epoch !== undefined && epoch !== imported.epoch && isEpoch(epoch)
            ? { ...imported, epoch, legacyCoreEpoch: imported.epoch }
            : imported,
    };
    if (
      seed.receipts.length > 0 ||
      seed.evictedThrough > 0 ||
      seed.pending !== null
    )
      await writeJournal(paths, seed);
    return reconcilePending(paths, core, seed);
  }
  return reconcilePending(paths, core, journal);
}

/** An authorized new removal can replace a journal whose contents cannot be read. */
export async function retirementsForPrepare(
  paths: CommitPaths,
  core: SidecarReadResult,
): Promise<RetirementJournal | null> {
  try {
    return await reconcileRetirements(paths, core);
  } catch (error) {
    if (!(error instanceof RetirementJournalReadError)) throw error;
    return null;
  }
}

async function reconcilePending(
  paths: CommitPaths,
  core: SidecarReadResult,
  journal: RetirementJournal,
): Promise<RetirementJournal> {
  const intent = journal.pending;
  if (intent === null || intent.unavailable) return journal;
  const stage = stagePath(paths, intent.id);
  if (await hasStage(stage)) return abandon(paths, journal, stage);
  if (core.kind !== "present") return journal;
  const state = core.state;
  const contents = await inspectCredentialsFile(paths.credentialsPath);
  if (contents.kind === "malformed") return journal;
  const preparedEpoch = intent.legacyCoreEpoch ?? intent.epoch;
  if (!committedRemoval(state, preparedEpoch)) {
    if (
      state.pending?.op !== "signOut" ||
      state.pending.nextEpoch !== preparedEpoch ||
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

/** Preserve the receipt's association across a legacy core's range advance. */
export async function normalizeCompletedRetirement(
  paths: CommitPaths,
  journal: RetirementJournal | null,
  previousEpoch: number,
  epoch: number,
): Promise<void> {
  if (journal === null || previousEpoch === epoch) return;
  const receipt = journal.receipts.find(
    (entry) => entry.epoch === previousEpoch,
  );
  if (receipt === undefined) return;
  await writeJournal(paths, {
    ...journal,
    receipts: journal.receipts.map((entry) =>
      entry === receipt
        ? { ...entry, epoch, legacyCoreEpoch: previousEpoch }
        : entry,
    ),
  });
}

/** The rename is the sole operation permitted to consume a live prepare stage. */
export async function publishRetirementPrepare(
  paths: CommitPaths,
  journal: RetirementJournal | null,
  receipt: CredentialAccountRetirement,
  prepare: SidecarState,
): Promise<boolean> {
  if (journal?.pending && !journal.pending.unavailable)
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
  const prepared = {
    ...(journal ?? EMPTY_RETIREMENT_HISTORY),
    pending: receipt,
  };
  try {
    await writeJournal(paths, prepared);
  } catch (error) {
    // The core can still sign out when an unreadable journal cannot be replaced.
    // Keep the stage in case the failed write made the unpublished intent visible.
    if (journal === null) return false;
    throw error;
  }
  try {
    await renameWithWindowsRetry(stage, paths.metaPath, 0);
  } catch (error) {
    if (await hasStage(stage)) await abandon(paths, prepared, stage);
    throw error;
  }
  await syncDirectory(paths.metaPath);
  return true;
}
