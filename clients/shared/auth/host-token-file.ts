import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readCredentialsFile } from "@traycer/protocol/config/credentials";
import {
  errorCode,
  fileMtimeMsOrZero,
  writeJsonFileAtomic,
} from "@traycer/protocol/config/credentials-fs";
import { withCredentialsLock } from "@traycer/protocol/config/credentials-lock";
import {
  readSidecar,
  recoverPending,
  type CommitPaths,
  type SidecarState,
} from "@traycer/protocol/config/credentials-wal";
import {
  cliCredentialsPath,
  type Environment,
} from "@traycer/protocol/config/paths";
import {
  hostSignInKey,
  type HostTokenCredentialSession,
  type HostTokenPersistence,
} from "./host-token-source";
import {
  parseHostTokenFile,
  serializeHostTokenFile,
  type HostTokenTable,
  type StoredHostToken,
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

async function readSession(
  credentialsPath: string,
  state: SidecarState | null,
): Promise<HostTokenCredentialSession | null> {
  const credentials = await readCredentialsFile(credentialsPath);
  if (credentials === null) return null;
  const { token: bearer, user } = credentials;
  // A committed write records the observed mtime. A replacement left by an
  // older writer need not have been recorded in the WAL.
  const epoch =
    state !== null &&
    state.lastMutation !== null &&
    state.lastMutation !== "signOut" &&
    (await fileMtimeMsOrZero(credentialsPath)) === state.mtimeFloorMs
      ? state.epoch
      : null;
  return { userId: user.id, epoch, signIn: hostSignInKey(bearer) };
}

async function readWithCommittedSession<T>(
  paths: CommitPaths,
  read: (session: HostTokenCredentialSession) => T | Promise<T>,
): Promise<T | null> {
  const before = await readSidecar(paths.metaPath);
  if (before.kind !== "present" || before.state.pending !== null) return null;
  const session = await readSession(paths.credentialsPath, before.state);
  if (session === null || session.epoch === null) return null;
  // A refresh may hold the lock while authn is unreachable. A stable WAL
  // proves the read's session. A prepared mutation defers to locked recovery.
  const result = await read(session);
  const after = await readSidecar(paths.metaPath);
  if (
    after.kind !== "present" ||
    after.state.pending !== null ||
    after.state.epoch !== before.state.epoch ||
    after.state.lastMutation !== before.state.lastMutation ||
    after.state.mtimeFloorMs !== before.state.mtimeFloorMs
  )
    return null;
  return result;
}

function currentGrants(
  table: HostTokenTable,
  session: HostTokenCredentialSession | null,
): HostTokenTable {
  const current: HostTokenTable = new Map();
  if (session === null || session.epoch === null) return current;
  const hosts = table.get(session.userId);
  if (hosts === undefined) return current;
  const matches = new Map(
    Array.from(hosts).filter(
      ([, entry]) => entry.credentialEpoch === session.epoch,
    ),
  );
  return new Map([[session.userId, matches]]);
}

export function createHostTokenFilePersistence(options: {
  readonly environment: Environment;
  readonly lockWaitMs: number;
  readonly lockPollIntervalMs: number;
  /** Run under the lock before each change, for a check of the file it guards. */
  readonly beforeChange?: () => Promise<void>;
  readonly scopeToCredentialSession?: boolean;
}): HostTokenPersistence {
  const path = hostTokensPath(options.environment);
  const credentialsPath = cliCredentialsPath(options.environment);
  const paths = { credentialsPath, metaPath: `${credentialsPath}.meta.json` };
  const withLock = async <T>(work: () => Promise<T>): Promise<T> => {
    const result = await withCredentialsLock(
      {
        lockPath: `${credentialsPath}.lock`,
        reason: "host-tokens",
        waitMs: options.lockWaitMs,
        pollIntervalMs: options.lockPollIntervalMs,
        signal: null,
      },
      work,
    );
    if (!result.acquired)
      throw new Error("The credentials lock stayed busy; nothing was saved");
    return result.value;
  };
  const scoped = options.scopeToCredentialSession === true;
  const readLockedSession = async () => {
    const sidecar = await readSidecar(paths.metaPath);
    const state =
      sidecar.kind === "present"
        ? await recoverPending({ paths, state: sidecar.state })
        : null;
    return readSession(paths.credentialsPath, state);
  };
  const writeTable = (table: HostTokenTable) =>
    writeJsonFileAtomic(path, serializeHostTokenFile(table), 0o600);
  const removeUnprovedGrants = (
    table: HostTokenTable,
    session: HostTokenCredentialSession | null,
  ): HostTokenTable => {
    if (session?.epoch !== null || !table.has(session.userId)) return table;
    // A recorded rotation must not revive grants we observed under a replaced
    // credentials file whose original epoch could not be established.
    const next = new Map(table);
    next.delete(session.userId);
    return next;
  };
  const transact = (
    change: (
      table: HostTokenTable,
      session: HostTokenCredentialSession | null,
    ) => HostTokenTable,
    allowUnavailableCredentials: boolean,
  ): Promise<HostTokenTable> =>
    withLock(async () => {
      if (options.beforeChange !== undefined) await options.beforeChange();
      let session: HostTokenCredentialSession | null = null;
      if (scoped) {
        const read = readLockedSession();
        session = allowUnavailableCredentials
          ? await read.catch(() => null)
          : await read;
      }
      const previous = await readTable(path);
      const next = change(removeUnprovedGrants(previous, session), session);
      if (next !== previous) await writeTable(next);
      return scoped ? currentGrants(next, session) : next;
    });
  return {
    load: async () => {
      if (!scoped) return readTable(path);
      const committed = await readWithCommittedSession(paths, async (session) =>
        currentGrants(await readTable(path), session),
      ).catch(() => null);
      return committed ?? transact((latest) => latest, false);
    },
    update: (change) => transact(change, false),
    ...(scoped
      ? {
          sessionAuthority: {
            readCurrentGrant: async (
              userId: string,
              hostId: string,
              expectedSignIn: string,
              cached: StoredHostToken | null,
            ) => {
              const select = async (
                session: HostTokenCredentialSession | null,
              ): Promise<{
                readonly epoch: number | null;
                readonly grant: StoredHostToken | null;
              }> => {
                if (
                  session?.userId !== userId ||
                  session.signIn !== expectedSignIn ||
                  session.epoch === null
                )
                  return { epoch: null, grant: null };
                if (cached?.credentialEpoch === session.epoch)
                  return { epoch: session.epoch, grant: cached };
                const row = (await readTable(path)).get(userId)?.get(hostId);
                return {
                  epoch: session.epoch,
                  grant: row?.credentialEpoch === session.epoch ? row : null,
                };
              };
              const committed = await readWithCommittedSession(
                paths,
                select,
              ).catch(() => null);
              if (committed !== null) return committed;
              // Recovery can settle a prepared credential write. Select from
              // that result before sending a mint.
              return withLock(async () => {
                const session = await readLockedSession().catch(() => null);
                return select(session);
              });
            },
            capture: async (userId: string, expectedSignIn: string) => {
              const identify = (
                session: HostTokenCredentialSession | null,
              ) => ({
                currentUserId: session?.userId ?? null,
                session:
                  session?.userId === userId &&
                  session.signIn === expectedSignIn
                    ? session
                    : null,
              });
              const committed = await readWithCommittedSession(
                paths,
                identify,
              ).catch(() => null);
              if (committed !== null) return committed;
              return withLock(async () => {
                const session = await readLockedSession().catch(() => null);
                if (session?.epoch === null) {
                  const table = await readTable(path);
                  const next = removeUnprovedGrants(table, session);
                  if (next !== table) await writeTable(next);
                }
                return identify(session);
              });
            },
            update: (change) => transact(change, true),
          },
          updateForCurrentUser: (
            change: (
              table: HostTokenTable,
              userId: string | null,
            ) => HostTokenTable,
          ) =>
            transact(
              (latest, session) => change(latest, session?.userId ?? null),
              false,
            ),
        }
      : {}),
  };
}
