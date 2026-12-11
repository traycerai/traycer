import { v5 as uuidv5 } from "uuid";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";

export const SANDBOX_FAILED_ROW_RETRY_STORAGE_PREFIX = `${persistKey(
  STORE_KEYS.sandboxFailedRowRetry,
)}:`;

export function sandboxFailedRowRetryStorageKey(accountAndRow: string): string {
  const scope = uuidv5(`sandbox-failed-row:${accountAndRow}`, uuidv5.URL);
  return `${SANDBOX_FAILED_ROW_RETRY_STORAGE_PREFIX}${scope}`;
}

export function clearSandboxFailedRowRetryStorage(): void {
  for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
    const key = window.localStorage.key(index);
    if (key?.startsWith(SANDBOX_FAILED_ROW_RETRY_STORAGE_PREFIX) === true)
      window.localStorage.removeItem(key);
  }
}
