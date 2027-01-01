import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
import { create } from "zustand";
import { z } from "zod";
import {
  accountContextSchema,
  type AccountContext,
} from "@traycer/protocol/common/schemas";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { sameCreatePayer } from "@/lib/sandboxes/returned-sandbox";
import { readDefaultTraycerAccount } from "@/lib/traycer-accounts/traycer-accounts";

const STORAGE_PREFIX = `${persistKey(STORE_KEYS.sandboxFailedRowRetry)}:`;
const MAX_ATTEMPTS = 200;
const attemptSchema = z.object({
  attempt: z.number().int().nonnegative(),
  writtenAt: z.number(),
  account: z.unknown().optional(),
  series: z.string().min(1).nullish(),
});

/** One create per attempt. Who pays is settled by the press that first sends it. */
interface RetryAttempt {
  readonly attempt: number;
  /** `null` until it is first sent. */
  readonly account: AccountContext | null;
  /**
   * Names the row's creates apart from those of a record that could not be
   * read, whose attempt and account nobody knows. `null` for the row's first.
   */
  readonly series: string | null;
}

const FIRST_ATTEMPT: RetryAttempt = { attempt: 0, account: null, series: null };

type StoredAttempt =
  | { readonly kind: "attempt"; readonly attempt: RetryAttempt }
  | { readonly kind: "none" }
  /** A record is there, and says nothing. */
  | { readonly kind: "unreadable" }
  /** Storage itself cannot be read. */
  | { readonly kind: "closed" };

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
function parseAttempt(raw: string): RetryAttempt | null {
  const record = parseRecord(raw);
  if (record === null) return null;
  const { attempt, account } = record;
  const series = record.series ?? null;
  if (account === null) return { attempt, account, series };
  if (account === undefined)
    return { attempt, account: { type: "PERSONAL" }, series };
  const named = accountContextSchema.safeParse(account);
  return named.success
    ? { attempt, account: named.data, series }
    : { attempt: attempt + 1, account: null, series };
}

function readAttempt(key: string): StoredAttempt {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return { kind: "none" };
    const attempt = parseAttempt(raw);
    return attempt === null
      ? { kind: "unreadable" }
      : { kind: "attempt", attempt };
  } catch {
    return { kind: "closed" };
  }
}

/**
 * The further of the stored attempt and this window's; of two at the same one,
 * that which was sent. Another window's series replaces this one's. `null`
 * where neither can be read: the row's next create starts a series of its own.
 */
function laterAttempt(
  read: StoredAttempt,
  known: RetryAttempt | undefined,
): RetryAttempt | null {
  if (read.kind === "none") return known ?? FIRST_ATTEMPT;
  if (read.kind !== "attempt") return known ?? null;
  const stored = read.attempt;
  if (
    known === undefined ||
    stored.series !== known.series ||
    stored.attempt > known.attempt
  )
    return stored;
  return known.attempt > stored.attempt || stored.account === null
    ? known
    : stored;
}

function holdsAttempt(
  stored: StoredAttempt,
  { attempt, account, series }: RetryAttempt,
): boolean {
  return (
    stored.kind === "attempt" &&
    stored.attempt.attempt === attempt &&
    stored.attempt.series === series &&
    (stored.attempt.account === null) === (account === null)
  );
}

/**
 * The key names a team that pays, so no two payers share one even where the
 * attempt could not be saved. The person's own reads as it did before that.
 */
function requestKeyOf(
  id: string,
  { attempt, series }: RetryAttempt,
  account: AccountContext,
): string {
  const row = series === null ? id : `${id}:${series}`;
  const payer = account.type === "TEAM" ? `:${account.teamId}` : "";
  return uuidv5(
    `sandbox-failed-row-retry:${row}:${attempt}${payer}`,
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

/**
 * Runs `claim` while no other window makes one for the same row: of two
 * pressed at once, the second reads what the first saved.
 */
async function oneWindowAtATime(
  key: string,
  claim: () => SandboxFailedRowClaim | null,
): Promise<SandboxFailedRowClaim | null> {
  if (!("locks" in navigator)) return claim();
  try {
    return await navigator.locks.request(key, claim);
  } catch {
    // No lock to be had. The saved attempt still answers a later press.
    return claim();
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
  readonly sent: RetryAttempt;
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
  ) => Promise<SandboxFailedRowClaim | null>;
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
    claim: async (accountAndRow, shown) => {
      const asShown = (account: AccountContext): boolean =>
        shown === null ||
        sameCreatePayer({ createAccount: account }, { createAccount: shown });
      if (accountAndRow === null) {
        const account = readDefaultTraycerAccount();
        return asShown(account) ? { key: uuidv4(), account } : null;
      }
      const id = rowKey(accountAndRow);
      return oneWindowAtATime(id, () => {
        const existing = get().byAccountAndRow[accountAndRow];
        if (existing?.inFlight === true) return null;
        const stored = readAttempt(id);
        const next = laterAttempt(
          stored,
          get().knownAttempts[accountAndRow],
        ) ?? {
          ...FIRST_ATTEMPT,
          series: uuidv4(),
        };
        const account = next.account ?? readDefaultTraycerAccount();
        if (!asShown(account)) {
          set((state) => ({
            knownAttempts: { ...state.knownAttempts, [accountAndRow]: next },
          }));
          return null;
        }
        const claimed = { ...next, account };
        if (stored.kind !== "closed" && !holdsAttempt(stored, claimed))
          writeAttempt(id, claimed);
        const requestKey = requestKeyOf(id, next, account);
        set((state) => ({
          byAccountAndRow: {
            ...state.byAccountAndRow,
            [accountAndRow]: { key: requestKey, inFlight: true, sent: claimed },
          },
          knownAttempts: { ...state.knownAttempts, [accountAndRow]: claimed },
        }));
        return { key: requestKey, account };
      });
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
        const following = {
          attempt: current.sent.attempt + 1,
          account: null,
          series: current.sent.series,
        };
        const next = laterAttempt(stored, following) ?? following;
        if (stored.kind !== "closed" && !holdsAttempt(stored, next))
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
  return (
    laterAttempt(readAttempt(rowKey(accountAndRow)), known)?.account ?? null
  );
}
