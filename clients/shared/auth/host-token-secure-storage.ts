import { readAccessTokenFamilyId } from "./jwt-exp";
import type {
  ISecureStorage,
  StoredCredentials,
} from "../platform/runner-host";
import type { HostTokenPersistence } from "./host-token-source";
import {
  parseHostTokenFile,
  serializeHostTokenFile,
  type HostTokenTable,
} from "./host-token-store";

function readTable(raw: string | null): HostTokenTable {
  if (raw === null) return new Map();
  try {
    return parseHostTokenFile(JSON.parse(raw));
  } catch {
    return new Map();
  }
}

// One runtime writes it, so updates are ordered, not locked.
export function createSecureStorageHostTokenPersistence(
  storage: ISecureStorage,
  key: string,
  withCredentials: <T>(
    run: (credentials: StoredCredentials | null) => Promise<T>,
  ) => Promise<T>,
): HostTokenPersistence {
  let queue: Promise<unknown> = Promise.resolve();
  const update: HostTokenPersistence["update"] = (change) => {
    const run = queue.then(async () => {
      const latest = readTable(await storage.get(key));
      const next = change(latest);
      if (next !== latest)
        await storage.set(key, JSON.stringify(serializeHostTokenFile(next)));
      return next;
    });
    queue = run.catch(() => undefined);
    return run;
  };
  return {
    load: async () => readTable(await storage.get(key)),
    update,
    writeSession: (userId, familyId, change) =>
      withCredentials(async (stored) => {
        const current =
          stored?.user.id === userId &&
          readAccessTokenFamilyId(stored.token) === familyId;
        // A cache error normally permits a live-only pass. A known sign-out
        // must still reach the source as a refusal.
        const table = current
          ? await update(change)
          : await update((latest) => latest).catch(
              (): HostTokenTable => new Map(),
            );
        return { table, current };
      }),
  };
}
