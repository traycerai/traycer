import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
import { create } from "zustand";
import { z } from "zod";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";

const STORAGE_PREFIX = `${persistKey(STORE_KEYS.sandboxFailedRowRetry)}:`;
const MAX_ATTEMPTS = 200;
const attemptSchema = z.object({
  attempt: z.number().int().nonnegative(),
  writtenAt: z.number(),
});

function parseAttempt(
  raw: string,
): { attempt: number; writtenAt: number } | null {
  try {
    const parsed = attemptSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function readAttempt(key: string): number | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return 0;
    return parseAttempt(raw)?.attempt ?? null;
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

interface SandboxFailedRowRetry {
  readonly key: string;
  readonly inFlight: boolean;
  readonly attempt: number;
}

interface SandboxFailedRowRetryState {
  readonly byAccountAndRow: Readonly<
    Partial<Record<string, SandboxFailedRowRetry>>
  >;
  readonly fallbackAttempts: Readonly<Partial<Record<string, number>>>;
  readonly claim: (accountAndRow: string | null) => string | null;
  readonly settle: (
    accountAndRow: string | null,
    requestKey: string,
    clearKey: boolean,
  ) => void;
}

/**
 * The in-flight guard is local to a window; the attempt is read from shared
 * storage at each press so the same failed row names the same create.
 */
export const useSandboxFailedRowRetryStore =
  create<SandboxFailedRowRetryState>()((set, get) => ({
    byAccountAndRow: {},
    fallbackAttempts: {},
    claim: (accountAndRow) => {
      if (accountAndRow === null) return uuidv4();
      const existing = get().byAccountAndRow[accountAndRow];
      if (existing?.inFlight === true) return null;
      const id = rowKey(accountAndRow);
      const stored = readAttempt(id);
      const attempt = Math.max(
        stored ?? 0,
        get().fallbackAttempts[accountAndRow] ?? 0,
      );
      const requestKey = uuidv5(
        `sandbox-failed-row-retry:${id}:${attempt}`,
        uuidv5.URL,
      );
      set((state) => ({
        byAccountAndRow: {
          ...state.byAccountAndRow,
          [accountAndRow]: { key: requestKey, inFlight: true, attempt },
        },
        ...(stored === null
          ? {
              fallbackAttempts: {
                ...state.fallbackAttempts,
                [accountAndRow]: attempt,
              },
            }
          : {}),
      }));
      return requestKey;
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
            previous ?? 0,
            current.attempt + 1,
            fallbackAttempts[accountAndRow] ?? 0,
          );
          if (previous !== null) {
            try {
              localStorage.setItem(
                id,
                JSON.stringify({
                  attempt,
                  writtenAt: Date.now(),
                }),
              );
              trimAttempts();
              delete fallbackAttempts[accountAndRow];
            } catch {
              fallbackAttempts[accountAndRow] = attempt;
            }
          } else fallbackAttempts[accountAndRow] = attempt;
        }
        const next = { ...state.byAccountAndRow };
        delete next[accountAndRow];
        return { byAccountAndRow: next, fallbackAttempts };
      });
    },
  }));
