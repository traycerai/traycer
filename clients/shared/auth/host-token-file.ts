import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  errorCode,
  writeJsonFileAtomic,
} from "@traycer/protocol/config/credentials-fs";
import { withCredentialsLock } from "@traycer/protocol/config/credentials-lock";
import { readSidecar } from "@traycer/protocol/config/credentials-wal";
import { readCredentialsFile } from "@traycer/protocol/config/credentials";
import {
  cliCredentialsPath,
  type Environment,
} from "@traycer/protocol/config/paths";
import type {
  HostTokenCredentialSnapshot,
  HostTokenMintAuthority,
  HostTokenPersistence,
} from "./host-token-source";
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

interface FileSnapshot {
  readonly table: HostTokenTable;
  readonly users: unknown;
}

function ownValue(record: unknown, key: string): unknown {
  return record !== null &&
    typeof record === "object" &&
    Object.hasOwn(record, key)
    ? Reflect.get(record, key)
    : undefined;
}

function writtenEpochOf(
  users: unknown,
  userId: string,
  hostId: string,
): number | null {
  const entry = ownValue(ownValue(users, userId), hostId);
  const epoch = ownValue(entry, "credentialEpoch");
  return typeof epoch === "number" && Number.isSafeInteger(epoch) && epoch >= 0
    ? epoch
    : null;
}

async function readFileSnapshot(path: string): Promise<FileSnapshot> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT")
      return { table: new Map(), users: undefined };
    throw error;
  }
  try {
    const document: unknown = JSON.parse(raw);
    return {
      table: parseHostTokenFile(document),
      users: ownValue(document, "users"),
    };
  } catch {
    return { table: new Map(), users: undefined };
  }
}

interface TokenFileEntry {
  readonly token: string;
  readonly expiresAt: number;
  readonly credentialEpoch?: number;
}

function stampTokenWrites(
  next: HostTokenTable,
  previous: FileSnapshot,
  currentEpoch: number | null,
): {
  readonly version: 1;
  readonly users: Readonly<
    Record<string, Readonly<Record<string, TokenFileEntry>>>
  >;
} {
  const document = serializeHostTokenFile(next);
  const users: [string, Readonly<Record<string, TokenFileEntry>>][] = [];
  for (const [userId, hosts] of Object.entries(document.users)) {
    const before = previous.table.get(userId);
    const forUser: [string, TokenFileEntry][] = [];
    for (const [hostId, token] of Object.entries(hosts)) {
      // Rewriting the table never moves an unchanged token to a new sign-in.
      const credentialEpoch =
        before?.get(hostId)?.token === token.token
          ? writtenEpochOf(previous.users, userId, hostId)
          : currentEpoch;
      forUser.push([
        hostId,
        credentialEpoch === null ? token : { ...token, credentialEpoch },
      ]);
    }
    users.push([userId, Object.fromEntries(forUser)]);
  }
  return { version: 1, users: Object.fromEntries(users) };
}

export function createHostTokenFilePersistence(options: {
  readonly environment: Environment;
  readonly lockWaitMs: number;
  readonly lockPollIntervalMs: number;
  /** Run under the lock before each change, for a check of the file it guards. */
  readonly beforeChange?: () => Promise<void>;
  /** A fresh credentials read under the lock, used for bulk retirement. */
  readonly readCurrentUserId?: () => Promise<string | null>;
}): HostTokenPersistence {
  const path = hostTokensPath(options.environment);
  const credentialsPath = cliCredentialsPath(options.environment);
  const lockPath = `${credentialsPath}.lock`;
  const readCurrentUserId = options.readCurrentUserId;
  const tracksCredentials =
    readCurrentUserId !== undefined || options.beforeChange !== undefined;
  const authorities = new WeakMap<
    HostTokenTable,
    HostTokenCredentialSnapshot
  >();
  const readCommittedEpoch = async (): Promise<number | null> => {
    const sidecar = await readSidecar(`${credentialsPath}.meta.json`).catch(
      () => null,
    );
    return sidecar?.kind === "present" && sidecar.state.pending === null
      ? sidecar.state.epoch
      : null;
  };
  const update = async (
    change: (table: HostTokenTable) => HostTokenTable | Promise<HostTokenTable>,
  ): Promise<HostTokenTable> => {
    const result = await withCredentialsLock(
      {
        lockPath,
        reason: "host-tokens",
        waitMs: options.lockWaitMs,
        pollIntervalMs: options.lockPollIntervalMs,
        signal: null,
      },
      async () => {
        if (options.beforeChange !== undefined) await options.beforeChange();
        const latest = await readFileSnapshot(path);
        const currentEpoch = tracksCredentials
          ? await readCommittedEpoch()
          : null;
        let users = latest.users;
        let stampWrites = true;
        const snapshot: HostTokenCredentialSnapshot = {
          currentEpoch,
          writtenEpoch: (userId, hostId) =>
            writtenEpochOf(users, userId, hostId),
          omitWriteStamp: () => {
            stampWrites = false;
          },
        };
        if (tracksCredentials) authorities.set(latest.table, snapshot);
        const replacement = change(latest.table);
        const next =
          replacement instanceof Promise ? await replacement : replacement;
        if (next !== latest.table) {
          const writeEpoch = tracksCredentials
            ? currentEpoch
            : await readCommittedEpoch();
          const document = stampTokenWrites(
            next,
            latest,
            stampWrites ? writeEpoch : null,
          );
          await writeJsonFileAtomic(path, document, 0o600);
          users = document.users;
        }
        if (tracksCredentials) authorities.set(next, snapshot);
        return next;
      },
    );
    if (!result.acquired)
      throw new Error("The credentials lock stayed busy; nothing was saved");
    return result.value;
  };
  return {
    load: async () => (await readFileSnapshot(path)).table,
    update,
    ...(!tracksCredentials
      ? {}
      : {
          credentialSnapshotOf: (table: HostTokenTable) =>
            authorities.get(table),
          mintAuthorityFor: async (
            signInToken: string,
          ): Promise<HostTokenMintAuthority | null> => {
            const credentialEpoch = await readCommittedEpoch();
            if (credentialEpoch === null) return { credentialEpoch };
            const credentials = await readCredentialsFile(credentialsPath);
            return credentials?.token === signInToken &&
              credentialEpoch === (await readCommittedEpoch())
              ? { credentialEpoch }
              : null;
          },
        }),
    ...(readCurrentUserId === undefined
      ? {}
      : {
          updateForCurrentUser: (
            change: (
              table: HostTokenTable,
              userId: string | null,
            ) => HostTokenTable,
          ) =>
            update(async (latest) => change(latest, await readCurrentUserId())),
        }),
  };
}
