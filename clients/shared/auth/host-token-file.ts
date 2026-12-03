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
  committedCredentialEpoch,
  hasTombstone,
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
  if (credentials === null) {
    if ((await fileMtimeMsOrZero(credentialsPath)) !== 0)
      throw new Error("Credentials file could not be read");
    return null;
  }
  const { token: bearer, user } = credentials;
  const epoch = committedCredentialEpoch(
    state,
    await fileMtimeMsOrZero(credentialsPath),
  );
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

function grantsAtEpoch(
  hosts: ReadonlyMap<string, StoredHostToken>,
  epoch: number | null,
): Map<string, StoredHostToken> {
  return new Map(
    Array.from(hosts).filter(([, grant]) => grant.credentialEpoch === epoch),
  );
}

function currentGrants(
  table: HostTokenTable,
  session: HostTokenCredentialSession | null,
): HostTokenTable {
  const current: HostTokenTable = new Map();
  if (session === null || session.epoch === null) return current;
  const hosts = table.get(session.userId);
  if (hosts === undefined) return current;
  return new Map([[session.userId, grantsAtEpoch(hosts, session.epoch)]]);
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
  const readLockedSession = async (permitUncommitted: boolean) => {
    const sidecar = await readSidecar(paths.metaPath);
    if (sidecar.kind !== "present")
      return readSession(paths.credentialsPath, null);
    let state: SidecarState;
    try {
      state = await recoverPending({ paths, state: sidecar.state });
    } catch (cause) {
      // An accepted refresh can still hold the base file if recovery cannot
      // clear a prepared write. Pending sign-out cannot authorize that fallback.
      if (!permitUncommitted) throw cause;
      if (hasTombstone(sidecar.state)) return null;
      return readSession(paths.credentialsPath, null);
    }
    return readSession(paths.credentialsPath, state);
  };
  const writeTable = (table: HostTokenTable) =>
    writeJsonFileAtomic(path, serializeHostTokenFile(table), 0o600);
  const removeUnprovedGrants = (
    table: HostTokenTable,
    session: HostTokenCredentialSession | null,
  ): HostTokenTable => {
    if (session === null) return table;
    const hosts = table.get(session.userId);
    if (hosts === undefined) return table;
    const current = grantsAtEpoch(hosts, session.epoch);
    if (current.size === hosts.size) return table;
    const next = new Map(table);
    if (current.size === 0) next.delete(session.userId);
    else next.set(session.userId, current);
    return next;
  };
  const readForGrant = async (permitUncommitted: boolean) => {
    const session = await readLockedSession(permitUncommitted);
    if (session?.epoch === null) {
      // A released writer may record the old epoch after a visible replacement.
      const table = await readTable(path).catch(() => null);
      if (table !== null) {
        const next = removeUnprovedGrants(table, session);
        if (next !== table) await writeTable(next).catch(() => undefined);
      }
    }
    return session;
  };
  const rethrow = (cause: unknown): never => {
    throw cause;
  };
  const transact = <T>(
    change: (
      table: HostTokenTable,
      session: HostTokenCredentialSession | null,
    ) => HostTokenTable,
    permitUncommitted: boolean,
    onUnreadable: (cause: unknown) => T,
  ): Promise<HostTokenTable | T> =>
    withLock(async () => {
      if (options.beforeChange !== undefined) await options.beforeChange();
      let session: HostTokenCredentialSession | null = null;
      if (scoped) {
        try {
          session = await readLockedSession(permitUncommitted);
        } catch (cause) {
          return onUnreadable(cause);
        }
      }
      const previous = await readTable(path);
      const updated = change(previous, session);
      const next =
        updated === previous
          ? previous
          : permitUncommitted && session !== null && session.epoch !== null
            ? currentGrants(updated, session)
            : removeUnprovedGrants(updated, session);
      if (next !== previous) await writeTable(next);
      return scoped ? currentGrants(next, session) : next;
    });
  return {
    load: async () => {
      if (!scoped) return readTable(path);
      const committed = await readWithCommittedSession(paths, async (session) =>
        currentGrants(await readTable(path), session),
      ).catch(() => null);
      return (
        committed ??
        withLock(async () => {
          const session = await readForGrant(false);
          return currentGrants(await readTable(path), session);
        })
      );
    },
    update: (change) => transact(change, false, rethrow),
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
                const session = await readLockedSession(false).catch(
                  () => null,
                );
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
                ...(session?.userId === userId &&
                session.signIn !== expectedSignIn
                  ? { otherSession: session }
                  : {}),
              });
              const committed = await readWithCommittedSession(
                paths,
                identify,
              ).catch(() => null);
              if (committed !== null) return committed;
              return withLock(async () => {
                try {
                  return identify(await readForGrant(true));
                } catch {
                  return {
                    currentUserId: null,
                    session: null,
                    unreadable: true,
                  };
                }
              });
            },
            update: (change) => transact(change, true, () => null),
          },
          updateForCurrentUser: (
            change: (
              table: HostTokenTable,
              userId: string | null,
            ) => HostTokenTable,
            onUnreadable: "defer" | "throw",
          ) =>
            transact(
              (latest, session) => change(latest, session?.userId ?? null),
              false,
              onUnreadable === "defer" ? () => new Map() : rethrow,
            ),
        }
      : {}),
  };
}
