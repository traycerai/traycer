import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
import { create } from "zustand";
import { z } from "zod";
import {
  accountContextSchema,
  type AccountContext,
} from "@traycer/protocol/common/schemas";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { sameCreatePayer } from "@/lib/sandboxes/returned-sandbox";
import { readSandboxCreateAccount } from "@/lib/sandboxes/sandbox-create-account";

const STORAGE_PREFIX = `${persistKey(STORE_KEYS.sandboxFailedRowRetry)}:`;
const MAX_ATTEMPTS = 200;
const attemptSchema = z.object({
  attempt: z.number().int().nonnegative(),
  writtenAt: z.number(),
  account: z.unknown().optional(),
});

/** One create per attempt. Who pays is settled by the press that first sends it. */
interface RetryAttempt {
  readonly attempt: number;
  /** `null` until it is first sent. */
  readonly account: AccountContext | null;
}

const FIRST_ATTEMPT: RetryAttempt = { attempt: 0, account: null };

function parseRecord(raw: string): z.infer<typeof attemptSchema> | null {
  try {
    const parsed = attemptSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * A record with no account is from a version whose every attempt was the
 * person's own to pay. One whose account cannot be read is given up for the
 * next attempt: nothing says whom its create named.
 */
function parseAttempt(raw: string): RetryAttempt {
  const record = parseRecord(raw);
  if (record === null) return FIRST_ATTEMPT;
  const { attempt, account } = record;
  if (account === null) return { attempt, account };
  if (account === undefined) return { attempt, account: { type: "PERSONAL" } };
  const named = accountContextSchema.safeParse(account);
  return named.success
    ? { attempt, account: named.data }
    : { attempt: attempt + 1, account: null };
}

/** `null` where storage cannot be read. */
function readAttempt(key: string): RetryAttempt | null {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? FIRST_ATTEMPT : parseAttempt(raw);
  } catch {
    return null;
  }
}

/** The further of two attempts; of two at the same one, that which was sent. */
function laterAttempt(
  stored: RetryAttempt | null,
  known: RetryAttempt | undefined,
): RetryAttempt {
  if (stored === null) return known ?? FIRST_ATTEMPT;
  if (known === undefined || stored.attempt > known.attempt) return stored;
  return known.attempt > stored.attempt || stored.account === null
    ? known
    : stored;
}

/**
 * The key names a team that pays, so no two payers share one even where the
 * attempt could not be saved. The person's own reads as it did before that.
 */
function requestKeyOf(
  id: string,
  attempt: number,
  account: AccountContext,
): string {
  const payer = account.type === "TEAM" ? `:${account.teamId}` : "";
  return uuidv5(
    `sandbox-failed-row-retry:${id}:${attempt}${payer}`,
    uuidv5.URL,
  );
}

function rowKey(accountAndRow: string): string {
  return `${STORAGE_PREFIX}${uuidv5(`sandbox-failed-row:${accountAndRow}`, uuidv5.URL)}`;
}

function trimAttempts(): void {
  const entries: Array<{ key: string; writtenAt: number }> = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key === null || !key.startsWith(STORAGE_PREFIX)) continue;
    const raw = localStorage.getItem(key);
    if (raw === null) continue;
    entries.push({ key, writtenAt: parseRecord(raw)?.writtenAt ?? 0 });
  }
  entries.sort((a, b) => a.writtenAt - b.writtenAt);
  const excess = Math.max(0, entries.length - MAX_ATTEMPTS);
  for (const entry of entries.slice(0, excess)) {
    localStorage.removeItem(entry.key);
  }
}

function writeAttempt(key: string, written: RetryAttempt): void {
  try {
    localStorage.setItem(
      key,
      JSON.stringify({ ...written, writtenAt: Date.now() }),
    );
    trimAttempts();
  } catch {
    // This window still knows the attempt and its account.
  }
}

interface SandboxFailedRowRetry {
  readonly key: string;
  readonly inFlight: boolean;
  readonly attempt: number;
}

/** What one press of Retry sends; `null` where it sends nothing. */
interface SandboxFailedRowClaim {
  readonly key: string;
  /** Who pays, the same on every press that sends `key`. */
  readonly account: AccountContext;
}

interface SandboxFailedRowRetryState {
  readonly byAccountAndRow: Readonly<
    Partial<Record<string, SandboxFailedRowRetry>>
  >;
  /** Each row's last attempt in this window, for storage that cannot hold it. */
  readonly knownAttempts: Readonly<Partial<Record<string, RetryAttempt>>>;
  /**
   * `shown` is who the row said will pay, `null` where a Retry names no
   * account. Another window can have sent this attempt for somebody else since
   * the row was drawn: the row then shows that attempt's account, and only
   * another press sends it.
   */
  readonly claim: (
    accountAndRow: string | null,
    shown: AccountContext | null,
  ) => SandboxFailedRowClaim | null;
  readonly settle: (
    accountAndRow: string | null,
    requestKey: string,
    clearKey: boolean,
  ) => void;
}

/**
 * The in-flight guard is local to a window; the attempt is read from shared
 * storage at each press so the same failed row names the same create, and the
 * same account to pay for it.
 */
export const useSandboxFailedRowRetryStore =
  create<SandboxFailedRowRetryState>()((set, get) => ({
    byAccountAndRow: {},
    knownAttempts: {},
    claim: (accountAndRow, shown) => {
      const asShown = (account: AccountContext): boolean =>
        shown === null ||
        sameCreatePayer({ createAccount: account }, { createAccount: shown });
      if (accountAndRow === null) {
        const account = readSandboxCreateAccount();
        return asShown(account) ? { key: uuidv4(), account } : null;
      }
      const existing = get().byAccountAndRow[accountAndRow];
      if (existing?.inFlight === true) return null;
      const id = rowKey(accountAndRow);
      const stored = readAttempt(id);
      const next = laterAttempt(stored, get().knownAttempts[accountAndRow]);
      const { attempt } = next;
      const account = next.account ?? readSandboxCreateAccount();
      if (!asShown(account)) {
        set((state) => ({
          knownAttempts: { ...state.knownAttempts, [accountAndRow]: next },
        }));
        return null;
      }
      const claimed = { attempt, account };
      if (
        stored !== null &&
        (stored.attempt !== attempt || stored.account === null)
      )
        writeAttempt(id, claimed);
      const requestKey = requestKeyOf(id, attempt, account);
      set((state) => ({
        byAccountAndRow: {
          ...state.byAccountAndRow,
          [accountAndRow]: { key: requestKey, inFlight: true, attempt },
        },
        knownAttempts: { ...state.knownAttempts, [accountAndRow]: claimed },
      }));
      return { key: requestKey, account };
    },
    settle: (accountAndRow, requestKey, clearKey) => {
      if (accountAndRow === null) return;
      set((state) => {
        const current = state.byAccountAndRow[accountAndRow];
        if (current?.key !== requestKey) return state;
        const byAccountAndRow = { ...state.byAccountAndRow };
        delete byAccountAndRow[accountAndRow];
        if (!clearKey) return { byAccountAndRow };
        const id = rowKey(accountAndRow);
        const stored = readAttempt(id);
        const next = laterAttempt(stored, {
          attempt: current.attempt + 1,
          account: null,
        });
        if (stored !== null && stored.attempt !== next.attempt)
          writeAttempt(id, next);
        return {
          byAccountAndRow,
          knownAttempts: { ...state.knownAttempts, [accountAndRow]: next },
        };
      });
    },
  }));

/**
 * The account a failed row's next Retry names; `null` when it takes the one
 * Settings shows.
 */
export function useFailedRowRetryAccount(
  accountAndRow: string | null,
): AccountContext | null {
  const known = useSandboxFailedRowRetryStore((state) =>
    accountAndRow === null ? undefined : state.knownAttempts[accountAndRow],
  );
  if (accountAndRow === null) return null;
  return laterAttempt(readAttempt(rowKey(accountAndRow)), known).account;
}
