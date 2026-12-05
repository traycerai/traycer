import {
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { traycerDataRoot } from "@traycer/protocol/config/data-root";
import { config } from "../../config";
import type {
  PreferredHostSaveResult,
  PreferredHostStore,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { environmentSubdir } from "../host/host-paths";

const PREFERRED_HOST_STATE_VERSION = 1;

/**
 * Names the file in the refusal, not just the fact that one exists: the
 * reason surfaces all the way up to a user deciding whether to fix
 * permissions on it, and a fixed string with no path told them a file
 * existed somewhere without saying where to look.
 */
function unreadableStateReason(filePath: string): string {
  return `preferred-host state file exists but could not be read: ${filePath}`;
}

/**
 * A NEWER writer's file is a different refusal from an unreadable one, and
 * the reason says which: the user's fix is not "check permissions" but "you
 * rolled back; the newer Traycer's host preferences are in this file".
 */
function newerVersionStateReason(filePath: string, version: number): string {
  return `preferred-host state file was written by a newer Traycer (format v${version}, this build reads v${PREFERRED_HOST_STATE_VERSION}) and is left untouched: ${filePath}`;
}

interface PreferredHostStoreLogger {
  info?(message: string, meta: unknown): void;
  warn(message: string, meta: unknown): void;
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

/**
 * Environment-scoped, mirroring `resolveDesktopStateFilePath`: a staging
 * window must not inherit the host a production window was activated on -
 * the ids name registry rows in different clouds.
 */
export function resolvePreferredHostFilePath(): string {
  const base = environmentSubdir(traycerDataRoot(), config.environment);
  return join(base, "desktop-preferred-host.json");
}

/**
 * Durable, IDENTITY-SCOPED home of `preferredHostId` (G1).
 *
 * SYNCHRONOUS on purpose. The engine loads the preference inside the identity
 * transaction that establishes the identity, and an async load would land
 * after the first derivation - the user would watch the app pick a host and
 * then move. The file holds one short string per account and is written only
 * on Activate or a deregister-clear, so the main thread pays a rare small
 * write, never a hot path.
 *
 * The desktop preferences ledger makes entries from older retirement cutoffs
 * ineligible, and `pruneRetired` deletes them from the file once the cutoff
 * is known. Switching accounts keeps both buckets eligible.
 */
export class DesktopPreferredHostStore implements PreferredHostStore {
  private readonly filePath: string;
  private readonly logger: PreferredHostStoreLogger;
  private retirementCutoff: (identityKey: string) => number | null = () => 0;
  private retirementCutoffs = new Map<string, number>();
  private readonly failures = { read: 0, write: 0 };

  /** Lazily read once, then authoritative: this process is the only writer. */
  private byIdentity: Map<string, string> | null = null;
  /**
   * Identity keys whose sign-out wipe could not be written. `load` refuses to
   * serve them and every call re-attempts, so a bucket promised wiped is never
   * handed back even while the disk lags behind the promise.
   */
  private readonly pendingWipes = new Map<string, number>();
  /**
   * Why the last `read()` answered `null`, for the refusal `save` returns.
   * Two different files produce that answer - one this build cannot READ and
   * one a NEWER build wrote - and the user's remedy differs, so the reason
   * must too. Overwritten on every `null` read; meaningless otherwise.
   */
  private refusalReason: string;

  constructor(filePath: string, logger: PreferredHostStoreLogger) {
    this.filePath = filePath;
    this.logger = logger;
    this.refusalReason = unreadableStateReason(filePath);
  }

  fenceByRetirement(cutoff: (identityKey: string) => number | null): void {
    this.retirementCutoff = cutoff;
  }

  load(identityKey: string | null): string | null {
    if (identityKey === null) return null;
    const cutoff = this.retirementCutoff(identityKey);
    if (cutoff === null) return null;
    const current = this.read();
    if (current === null || this.retirementCutoff(identityKey) !== cutoff)
      return null;
    this.drainPendingWipe(identityKey, cutoff);
    if (
      this.pendingWipes.has(identityKey) ||
      (this.retirementCutoffs.get(identityKey) ?? 0) !== cutoff
    )
      return null;
    return this.byIdentity?.get(identityKey) ?? null;
  }

  /**
   * COPY, PERSIST, SWAP - in that order, and the order is the fix.
   *
   * `read()` hands back the LIVE cache (this process is the only writer, so it
   * is authoritative), so mutating it before writing published the new
   * preference to the authority whether or not the disk agreed. Worse, the
   * no-op fast paths then read that mutated cache: an identical retry after a
   * failed write short-circuited on memory that already "had" the value, so
   * the user's second attempt wrote nothing and the failure latched until
   * restart. Building a copy leaves the cache at the last DURABLE state, which
   * is what makes the retry a real retry.
   */
  save(
    identityKey: string | null,
    hostId: string | null,
  ): PreferredHostSaveResult {
    if (identityKey === null) {
      // Signed out: there is no account whose choice could be remembered, so
      // there is nothing to fail at.
      return { ok: true };
    }
    const cutoff = this.retirementCutoff(identityKey);
    if (cutoff === null) return this.lifetimeChanged();
    this.drainPendingWipe(identityKey, cutoff);
    const current = this.read();
    if (current === null) {
      if (hostId === null) this.pendingWipes.set(identityKey, cutoff);
      return { ok: false, reason: this.refusalReason };
    }
    if (this.retirementCutoff(identityKey) !== cutoff)
      return this.lifetimeChanged();
    const next = new Map(current);
    const cutoffs = new Map(this.retirementCutoffs);
    if (hostId === null) {
      if (!next.delete(identityKey)) return { ok: true };
      cutoffs.delete(identityKey);
    } else {
      if (
        next.get(identityKey) === hostId &&
        (cutoffs.get(identityKey) ?? 0) === cutoff
      )
        return { ok: true };
      next.set(identityKey, hostId);
      if (cutoff > 0) cutoffs.set(identityKey, cutoff);
    }
    const written = this.write(next, cutoffs, () =>
      this.sameLifetime(identityKey, cutoff),
    );
    if (!written.ok) {
      if (hostId === null) this.pendingWipes.set(identityKey, cutoff);
      return written;
    }
    this.pendingWipes.delete(identityKey);
    return written;
  }

  /**
   * Delete every entry saved under an account lifetime a sign-out has since
   * ended. Reads the live record, so a choice saved under the current
   * lifetime stays; an account whose cutoff is not known yet is left alone.
   * Answers `false` when the file could not be read or written, so the
   * caller tries again.
   */
  pruneRetired(cutoff: (identityKey: string) => number | null): boolean {
    const current = this.read();
    if (current === null) return false;
    const retired = new Map<string, number>();
    for (const identityKey of current.keys()) {
      const known = cutoff(identityKey);
      if (
        known !== null &&
        (this.retirementCutoffs.get(identityKey) ?? 0) !== known
      )
        retired.set(identityKey, known);
    }
    if (retired.size === 0) return true;
    const next = new Map(current);
    const cutoffs = new Map(this.retirementCutoffs);
    for (const identityKey of retired.keys()) {
      next.delete(identityKey);
      cutoffs.delete(identityKey);
    }
    return this.write(next, cutoffs, () =>
      [...retired].every(
        ([identityKey, known]) => cutoff(identityKey) === known,
      ),
    ).ok;
  }

  /** A queued automatic clear can only finish for its originating account lifetime. */
  private drainPendingWipe(identityKey: string, cutoff: number): void {
    const pendingCutoff = this.pendingWipes.get(identityKey);
    if (pendingCutoff === undefined) return;
    if (pendingCutoff !== cutoff) {
      this.pendingWipes.delete(identityKey);
      return;
    }
    const current = this.read();
    if (current === null) return;
    const next = new Map(current);
    const cutoffs = new Map(this.retirementCutoffs);
    cutoffs.delete(identityKey);
    if (
      next.delete(identityKey) &&
      !this.write(next, cutoffs, () => this.sameLifetime(identityKey, cutoff))
        .ok
    )
      return;
    this.pendingWipes.delete(identityKey);
  }

  private sameLifetime(identityKey: string, cutoff: number): boolean {
    return this.retirementCutoff(identityKey) === cutoff;
  }

  private lifetimeChanged(): PreferredHostSaveResult {
    return {
      ok: false,
      reason: "preferred host account lifetime is unavailable or changed",
    };
  }

  /**
   * The durable set, or `null` when the file EXISTS but could not be read -
   * or was written by a NEWER build (see the version check below), which is
   * refused the same way for the same reason.
   *
   * Absent and unreadable are different answers and used to be one. An absent
   * file is a legitimate state (first run; derivation defaults to local) and
   * is cached as the empty set. An unreadable one is NOT cached: caching it as
   * empty made a transient `EACCES` authoritative for the rest of the process,
   * so a later sign-out found the identity "already absent", reported the wipe
   * done without writing, and the preference came back at the next launch -
   * and a later Activate would have written that false-empty set over every
   * other identity's preference. Callers treat `null` as "do not trust, do not
   * write"; the next call re-reads. Unreadable is refused, not repaired - a
   * repair would be exactly the clobber this prevents, so the reason names
   * the file (`unreadableStateReason`) instead, letting a user fix permissions
   * on the one path that actually needs it.
   */
  private read(): Map<string, string> | null {
    const cached = this.byIdentity;
    if (cached !== null) return cached;
    const entries = new Map<string, string>();
    let raw: string;
    try {
      raw = readFileSync(this.filePath, "utf8");
    } catch (error: unknown) {
      if (isMissingFile(error)) {
        this.byIdentity = entries;
        this.noteRecovery("read");
        return entries;
      }
      this.noteFailure(
        "read",
        "[selection-preferred] state file unreadable",
        error,
      );
      this.refusalReason = unreadableStateReason(this.filePath);
      return null;
    }
    // Cached only AFTER the format check below has passed or failed as
    // corrupt: a file this build must not overwrite (a newer version's) must
    // not be cached either, for the same reason an unreadable one is not.
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed === null || typeof parsed !== "object") {
        this.byIdentity = entries;
        this.noteRecovery("read");
        return entries;
      }
      const record: Record<string, unknown> = { ...parsed };
      const version = record["version"];
      if (
        typeof version === "number" &&
        version > PREFERRED_HOST_STATE_VERSION
      ) {
        // Written by a NEWER Traycer, then rolled back to this one. The file
        // is valid - it is just in a shape this build does not read - and it
        // holds every identity's preference for the newer build. Reading it
        // as empty and caching that would make a sign-out here report its
        // wipe honoured without touching the file, and an Activate here
        // REPLACE the file with one in THIS build's format holding a single
        // identity, deleting every other preference the newer build kept.
        // So it is refused exactly like an unreadable file: not cached, no
        // write built on it, derivation falls back to its local default, and
        // the reason names the file and both versions.
        this.noteFailure(
          "read",
          "[selection-preferred] state file written by a newer version",
          null,
        );
        this.refusalReason = newerVersionStateReason(this.filePath, version);
        return null;
      }
      this.byIdentity = entries;
      this.noteRecovery("read");
      // An OLDER or MISSING `version` degrades to empty, cached and
      // overwritable, silently: only this build has ever written the file, so
      // anything below v1 is malformed, not a format to preserve - and
      // refusing it would strand the user with no way to set a preference.
      if (version !== PREFERRED_HOST_STATE_VERSION) return entries;
      const byIdentity = record["byIdentity"];
      if (byIdentity === null || typeof byIdentity !== "object") return entries;
      const rawCutoffs = record["retirementCutoffs"];
      if (rawCutoffs !== null && typeof rawCutoffs === "object") {
        for (const [identity, cutoff] of Object.entries({ ...rawCutoffs })) {
          if (
            typeof cutoff === "number" &&
            Number.isSafeInteger(cutoff) &&
            cutoff >= 0
          )
            this.retirementCutoffs.set(identity, cutoff);
        }
      }
      for (const [key, value] of Object.entries({ ...byIdentity })) {
        if (typeof value === "string" && value.length > 0) {
          entries.set(key, value);
        }
      }
    } catch (error: unknown) {
      // A corrupt file degrades to "no preference", never to a crash: the
      // whole point of this value is that losing it is survivable. Unlike an
      // UNREADABLE file this IS cached and IS overwritten by the next save -
      // there is nothing left in it to protect.
      this.byIdentity = entries;
      this.logger.warn("[selection-preferred] corrupt state file", {
        error: loggableError(error),
      });
      this.noteRecovery("read");
    }
    return entries;
  }

  /**
   * Write-then-rename, and the failure is REPORTED rather than swallowed. No
   * `fsync`: the fault this defends against is a write that could not happen
   * at all (a full or read-only disk, a permissions change) being reported as
   * success - not power loss, whose window the rename already narrows.
   */
  private write(
    entries: Map<string, string>,
    cutoffs: Map<string, number>,
    stillCurrent: () => boolean,
  ): PreferredHostSaveResult {
    const payload = JSON.stringify({
      version: PREFERRED_HOST_STATE_VERSION,
      byIdentity: Object.fromEntries(entries),
      ...(cutoffs.size === 0
        ? {}
        : { retirementCutoffs: Object.fromEntries(cutoffs) }),
    });
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      // A crash mid-write must not leave a truncated file that reads as "no
      // preference" on the next launch.
      const temporaryPath = `${this.filePath}.tmp`;
      writeFileSync(temporaryPath, payload, "utf8");
      if (!stillCurrent()) return this.lifetimeChanged();
      renameSync(temporaryPath, this.filePath);
      this.byIdentity = entries;
      this.retirementCutoffs = cutoffs;
      this.noteRecovery("write");
      return { ok: true };
    } catch (error: unknown) {
      this.noteFailure(
        "write",
        "[selection-preferred] state write failed",
        error,
      );
      return { ok: false, reason: "preferred host choice could not be saved" };
    }
  }

  private noteFailure(
    operation: "read" | "write",
    message: string,
    error: unknown,
  ): void {
    const retries = this.failures[operation];
    this.failures[operation] += 1;
    if (retries === 0)
      this.logger.warn(message, { error: loggableError(error) });
    else if (retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
      this.logger.warn("[selection-preferred] state file still held", {
        operation,
        retries,
        error: loggableError(error),
      });
  }

  private noteRecovery(operation: "read" | "write"): void {
    if (this.failures[operation] === 0) return;
    this.failures[operation] = 0;
    this.logger.info?.("[selection-preferred] state file available again", {
      operation,
    });
  }
}
