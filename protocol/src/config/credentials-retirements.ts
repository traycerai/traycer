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
  CREDENTIALS_FILE_ATTEMPTS,
  credentialsWrite,
  errorCode,
  renameWithWindowsRetry,
  waitForCredentialsFileRetry,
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

interface RetirementIntent extends CredentialAccountRetirement {
  readonly unavailable?: true;
}

export interface RetirementJournal extends CredentialRetirementHistory {
  readonly pending: RetirementIntent | null;
}

export function completedRetirementHistory(
  journal: RetirementJournal,
): CredentialRetirementHistory | undefined {
  return journal.pending === null
    ? { receipts: journal.receipts, evictedThrough: journal.evictedThrough }
    : undefined;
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

function parseAccountRetirement(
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

export class RetirementJournalReadError extends Error {
  constructor(
    cause: unknown,
    readonly invalidBytes: boolean,
  ) {
    super("Credential retirement journal is unreadable", { cause });
    this.name = "RetirementJournalReadError";
  }
}

async function retryRetirementIo<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const code = errorCode(error);
      if (
        code === null ||
        code === "EEXIST" ||
        attempt >= CREDENTIALS_FILE_ATTEMPTS
      )
        throw error;
      await waitForCredentialsFileRetry();
    }
  }
}

async function readJournal(path: string): Promise<RetirementJournal | null> {
  const raw = await retryRetirementIo(() =>
    readFile(path, "utf8").catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }),
  ).catch((error: unknown) => {
    if (errorCode(error) === null) throw error;
    throw new RetirementJournalReadError(error, false);
  });
  if (raw === null) return null;
  try {
    return parseJournal(raw);
  } catch (error) {
    throw new RetirementJournalReadError(error, true);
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
  await retryRetirementIo(() => writeJsonFileAtomic(path, journal, OWNER_ONLY));
  await syncDirectory(path);
}

async function syncFile(path: string): Promise<void> {
  const handle = await retryRetirementIo(() => open(path, "r"));
  try {
    await retryRetirementIo(() => credentialsWrite(() => handle.sync()));
  } finally {
    await retryRetirementIo(() => handle.close());
  }
}

async function syncDirectory(path: string): Promise<void> {
  // Windows uses the flushed-file atomic replace contract for process crashes.
  if (process.platform === "win32") return;
  await syncFile(dirname(path));
}

async function hasStage(path: string): Promise<boolean> {
  return retryRetirementIo(async () => {
    try {
      const entry = await lstat(path);
      if (!entry.isFile()) throw new Error("Invalid retirement prepare stage");
      return true;
    } catch (error) {
      if (errorCode(error) === "ENOENT") return false;
      throw error;
    }
  });
}

async function removeStage(path: string): Promise<void> {
  await retryRetirementIo(() =>
    credentialsWrite(() => unlink(path)).catch((error: unknown) => {
      if (errorCode(error) !== "ENOENT") throw error;
    }),
  );
}

async function abandon(
  paths: CommitPaths,
  journal: RetirementJournal,
  stage: string,
): Promise<RetirementJournal> {
  const next = { ...journal, pending: null };
  await writeJournal(paths, next);
  try {
    await removeStage(stage);
    await syncDirectory(stage);
  } catch (error) {
    if (errorCode(error) === null) throw error;
    // The journal is already clear. Any surviving stage is now an orphan.
  }
  return next;
}

async function removeOrphanStages(
  paths: CommitPaths,
  pending: RetirementIntent | null,
): Promise<void> {
  const directory = dirname(paths.metaPath);
  const prefix = basename(paths.metaPath) + ".retirement-";
  const entries = await retryRetirementIo(() =>
    readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }),
  );
  const orphans = entries.filter(
    (entry) =>
      entry.isFile() &&
      entry.name.startsWith(prefix) &&
      RETIREMENT_ID_PATTERN.test(entry.name.slice(prefix.length)) &&
      entry.name !== prefix + pending?.id,
  );
  for (const { name } of orphans) await removeStage(join(directory, name));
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
    if (await hasStage(stagePath(paths, intent.id)).catch(() => false)) return;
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

/** Called with credentials.lock held. */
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
  // A current sign-out jumps to the next 2^24 epoch range. A released writer
  // recovering that prepare commits its epoch. Ordinary sign-ins add one, so
  // progress from a restored core away from the boundary stays below it.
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
  return (
    !committedRemoval(state, intent.epoch) &&
    (state.pending?.op !== "signOut" ||
      state.pending.nextEpoch !== intent.epoch ||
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
  return journal === null
    ? { ...EMPTY_RETIREMENT_HISTORY, pending: null }
    : reconcilePending(paths, core, journal);
}

/** A new removal may replace invalid bytes after a successful read. */
export async function retirementsForPrepare(
  paths: CommitPaths,
  core: SidecarReadResult,
): Promise<RetirementJournal | null> {
  try {
    return await reconcileRetirements(paths, core);
  } catch (error) {
    if (error instanceof RetirementJournalReadError)
      return error.invalidBytes
        ? { ...EMPTY_RETIREMENT_HISTORY, pending: null }
        : null;
    if (errorCode(error) !== null) return null;
    throw error;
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
  const contents = await retryRetirementIo(() =>
    inspectCredentialsFile(paths.credentialsPath),
  );
  if (contents.kind === "malformed") return journal;
  if (!committedRemoval(state, intent.epoch)) {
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

/** The rename is the sole operation permitted to consume a live prepare stage. */
export async function publishRetirementPrepare(
  paths: CommitPaths,
  journal: RetirementJournal,
  receipt: CredentialAccountRetirement,
  prepare: SidecarState,
): Promise<boolean> {
  if (journal.pending !== null && !journal.pending.unavailable) return false;
  const stage = stagePath(paths, receipt.id);
  try {
    const handle = await retryRetirementIo(() =>
      credentialsWrite(() => open(stage, "wx", OWNER_ONLY)),
    );
    await retryRetirementIo(() => handle.close());
    // Reopen at offset zero on retries after a partial write.
    const bytes = JSON.stringify(prepare, null, 2) + "\n";
    await retryRetirementIo(() =>
      credentialsWrite(() =>
        writeFile(stage, bytes, { flag: "r+", flush: true }),
      ),
    );
    await syncDirectory(stage);
    await writeJournal(paths, { ...journal, pending: receipt });
    await retryRetirementIo(() =>
      renameWithWindowsRetry(stage, paths.metaPath, 0),
    );
    await syncDirectory(paths.metaPath);
    return true;
  } catch (error) {
    // A stage may still be the witness that the core prepare never published.
    // Leave it for the next locked reconciliation.
    if (errorCode(error) !== null) return false;
    throw error;
  }
}
