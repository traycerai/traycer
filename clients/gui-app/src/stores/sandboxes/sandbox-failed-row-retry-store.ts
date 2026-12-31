import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
import { create } from "zustand";
import { z } from "zod";
import {
  accountContextSchema,
  type AccountContext,
} from "@traycer/protocol/common/schemas";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { readSandboxCreateAccount } from "@/lib/sandboxes/sandbox-create-account";

const STORAGE_PREFIX = `${persistKey(STORE_KEYS.sandboxFailedRowRetry)}:`;
const MAX_ATTEMPTS = 200;
const attemptSchema = z.object({
  attempt: z.number().int().nonnegative(),
  writtenAt: z.number(),
  /** The account the attempt's create names; absent until it is first sent. */
  account: accountContextSchema.optional().catch(undefined),
});

function parseAttempt(raw: string): z.infer<typeof attemptSchema> | null {
  try {
    const parsed = attemptSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

interface StoredAttempt {
  readonly attempt: number;
  readonly account: AccountContext | undefined;
}

/** `null` where storage cannot be read. */
function readAttempt(key: string): StoredAttempt | null {
  try {
    const raw = localStorage.getItem(key);
    const stored = raw === null ? null : parseAttempt(raw);
    return { attempt: stored?.attempt ?? 0, account: stored?.account };
  } catch {
    return null;
  }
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
    entries.push({ key, writtenAt: parseAttempt(raw)?.writtenAt ?? 0 });
  }
  entries.sort((a, b) => a.writtenAt - b.writtenAt);
  const excess = Math.max(0, entries.length - MAX_ATTEMPTS);
  for (const entry of entries.slice(0, excess)) {
    localStorage.removeItem(entry.key);
  }
}

function writeAttempt(key: string, written: StoredAttempt): void {
  try {
    localStorage.setItem(
      key,
      JSON.stringify({ ...written, writtenAt: Date.now() }),
    );
    trimAttempts();
  } catch {
    // The known attempt and its account remain available in this window.
  }
}

interface SandboxFailedRowRetry {
  readonly key: string;
  readonly inFlight: boolean;
  readonly attempt: number;
}

/** What one press of Retry sends. */
interface SandboxFailedRowClaim {
  readonly key: string;
  /** Who pays, the same on every press that sends `key`. */
  readonly account: AccountContext;
}

interface SandboxFailedRowRetryState {
  readonly byAccountAndRow: Readonly<
    Partial<Record<string, SandboxFailedRowRetry>>
  >;
  readonly fallbackAttempts: Readonly<Partial<Record<string, number>>>;
  /** Each request key's account, for storage that cannot hold it. */
  readonly fallbackAccounts: Readonly<Partial<Record<string, AccountContext>>>;
  readonly claim: (
    accountAndRow: string | null,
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
    fallbackAttempts: {},
    fallbackAccounts: {},
    claim: (accountAndRow) => {
      if (accountAndRow === null)
        return { key: uuidv4(), account: readSandboxCreateAccount() };
      const existing = get().byAccountAndRow[accountAndRow];
      if (existing?.inFlight === true) return null;
      const id = rowKey(accountAndRow);
      const stored = readAttempt(id);
      const attempt = Math.max(
        stored?.attempt ?? 0,
        get().fallbackAttempts[accountAndRow] ?? 0,
      );
      const requestKey = uuidv5(
        `sandbox-failed-row-retry:${id}:${attempt}`,
        uuidv5.URL,
      );
      const named = stored?.attempt === attempt ? stored.account : undefined;
      const account =
        named ??
        get().fallbackAccounts[requestKey] ??
        readSandboxCreateAccount();
      if (stored !== null && named === undefined)
        writeAttempt(id, { attempt, account });
      set((state) => ({
        byAccountAndRow: {
          ...state.byAccountAndRow,
          [accountAndRow]: { key: requestKey, inFlight: true, attempt },
        },
        fallbackAccounts: { ...state.fallbackAccounts, [requestKey]: account },
        ...(attempt > 0
          ? {
              fallbackAttempts: {
                ...state.fallbackAttempts,
                [accountAndRow]: attempt,
              },
            }
          : {}),
      }));
      return { key: requestKey, account };
    },
    settle: (accountAndRow, requestKey, clearKey) => {
      if (accountAndRow === null) return;
      set((state) => {
        const current = state.byAccountAndRow[accountAndRow];
        if (current?.key !== requestKey) return state;
        const fallbackAttempts = { ...state.fallbackAttempts };
        if (clearKey) {
          const id = rowKey(accountAndRow);
          const previous = readAttempt(id);
          const attempt = Math.max(
            previous?.attempt ?? 0,
            current.attempt + 1,
            fallbackAttempts[accountAndRow] ?? 0,
          );
          if (previous !== null)
            writeAttempt(id, {
              attempt,
              account:
                previous.attempt === attempt ? previous.account : undefined,
            });
          fallbackAttempts[accountAndRow] = attempt;
        }
        const next = { ...state.byAccountAndRow };
        delete next[accountAndRow];
        return { byAccountAndRow: next, fallbackAttempts };
      });
    },
  }));
