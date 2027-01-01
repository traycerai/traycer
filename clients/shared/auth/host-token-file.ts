import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  errorCode,
  writeJsonFileAtomic,
} from "@traycer/protocol/config/credentials-fs";
import { readCredentialsFile } from "@traycer/protocol/config/credentials";
import { withCredentialsLock } from "@traycer/protocol/config/credentials-lock";
import {
  cliCredentialsPath,
  type Environment,
} from "@traycer/protocol/config/paths";
import { readAccessTokenFamilyId } from "./jwt-exp";
import type { HostTokenPersistence } from "./host-token-source";
import {
  parseHostTokenFile,
  serializeHostTokenFile,
  type HostTokenTable,
} from "./host-token-store";

// Mode 0600, replaced atomically, written only under the credentials file's lock;
// shared by desktop main and the CLI, never a renderer.
export function hostTokensPath(environment: Environment): string {
  return join(dirname(cliCredentialsPath(environment)), "host-tokens");
}

async function readTable(path: string): Promise<HostTokenTable> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return new Map();
    throw error;
  }
  try {
    return parseHostTokenFile(JSON.parse(raw));
  } catch {
    return new Map();
  }
}

export function createHostTokenFilePersistence(options: {
  readonly environment: Environment;
  readonly lockWaitMs: number;
  readonly lockPollIntervalMs: number;
}): HostTokenPersistence {
  const path = hostTokensPath(options.environment);
  const lockPath = `${cliCredentialsPath(options.environment)}.lock`;
  const update = async (
    change: (table: HostTokenTable) => HostTokenTable | Promise<HostTokenTable>,
    signal: AbortSignal | null,
  ): Promise<HostTokenTable> => {
    const cancelled = (): boolean => signal?.aborted === true;
    const result = await withCredentialsLock(
      {
        lockPath,
        reason: "host-tokens",
        waitMs: options.lockWaitMs,
        pollIntervalMs: options.lockPollIntervalMs,
        signal,
      },
      async () => {
        const latest = await readTable(path);
        if (cancelled()) return latest;
        const replacement = change(latest);
        const next =
          replacement instanceof Promise ? await replacement : replacement;
        if (cancelled()) return latest;
        if (next !== latest)
          await writeJsonFileAtomic(path, serializeHostTokenFile(next), 0o600);
        return next;
      },
    );
    if (!result.acquired)
      throw new Error("The credentials lock stayed busy; nothing was saved");
    return result.value;
  };
  const writeSession = async (
    userId: string,
    familyId: string,
    change: (table: HostTokenTable) => HostTokenTable,
    signal: AbortSignal | null,
  ) => {
    let current: boolean | null = null;
    const next = await update(async (latest) => {
      const credentials = await readCredentialsFile(
        cliCredentialsPath(options.environment),
      );
      current =
        credentials?.user.id === userId &&
        readAccessTokenFamilyId(credentials.token) === familyId;
      return current ? change(latest) : latest;
    }, signal);
    return { table: next, current };
  };
  return {
    load: () => readTable(path),
    update: (change) => update(change, null),
    updateWithSignal: (change, signal) => update(change, signal),
    writeSession: (userId, familyId, change) =>
      writeSession(userId, familyId, change, null),
    writeSessionWithSignal: (userId, familyId, change, signal) =>
      writeSession(userId, familyId, change, signal),
  };
}
