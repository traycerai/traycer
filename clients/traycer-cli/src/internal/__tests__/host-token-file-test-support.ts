import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import type {
  HostTokenTable,
  StoredHostToken,
} from "../../../../shared/auth/host-token-store";
import {
  hostSignInKey,
  type HostTokenPersistence,
} from "../../../../shared/auth/host-token-source";
import { config } from "../../config";

// These suites use an in-memory token file and a simulated credential session.
// A seeded grant without metadata belongs to the fixture's current epoch.
interface HostTokenFileTestSession {
  readonly userId: string;
  readonly signInToken: string;
  readonly epoch: number;
}

type HostTokenFileAuthoritySession = {
  readonly userId: string;
  readonly epoch: number;
  readonly signIn: string;
};

type ReadHostTokenFileTestSession = (
  expectedSignIn: string | null,
) => Promise<HostTokenFileAuthoritySession | null>;

let readTestCredentialUserId: (() => Promise<string | null>) | null = null;

type HostTokenFileFactory = {
  createHostTokenFilePersistence: (options: {
    readonly beforeChange: (() => Promise<void>) | undefined;
    readonly scopeToCredentialSession?: boolean;
  }) => HostTokenPersistence;
};

function currentGrants(
  table: HostTokenTable,
  session: HostTokenFileAuthoritySession | null,
): HostTokenTable {
  if (session === null) return new Map();
  const rows = table.get(session.userId);
  const current = new Map<string, StoredHostToken>();
  for (const [hostId, grant] of rows ?? []) {
    if (
      grant.credentialEpoch !== undefined &&
      grant.credentialEpoch !== session.epoch
    )
      continue;
    current.set(
      hostId,
      grant.credentialEpoch === session.epoch
        ? grant
        : { ...grant, credentialEpoch: session.epoch },
    );
  }
  return new Map([[session.userId, current]]);
}

function hostTokenFileOverForSession(
  memory: HostTokenPersistence,
  readTestSession: ReadHostTokenFileTestSession,
): HostTokenFileFactory {
  return {
    createHostTokenFilePersistence: (options) => {
      const beforeChange = async (): Promise<void> => {
        if (options.beforeChange !== undefined) await options.beforeChange();
      };
      if (options.scopeToCredentialSession !== true)
        return {
          load: () => memory.load(),
          update: async (change) => {
            await beforeChange();
            return memory.update(change);
          },
        };
      const session = readTestSession;
      return {
        load: async () =>
          currentGrants(await memory.load(), await session(null)),
        update: async (change) => {
          await beforeChange();
          const current = await session(null);
          const updated = await memory.update(change);
          return currentGrants(updated, current);
        },
        sessionAuthority: {
          readCurrentGrant: async (userId, hostId, expectedSignIn, cached) => {
            const current = await session(expectedSignIn);
            if (
              current === null ||
              current.userId !== userId ||
              current.signIn !== expectedSignIn
            )
              return { epoch: null, grant: null };
            if (cached?.credentialEpoch === current.epoch)
              return { epoch: current.epoch, grant: cached };
            const row = currentGrants(await memory.load(), current)
              .get(userId)
              ?.get(hostId);
            return {
              epoch: current.epoch,
              grant: row?.credentialEpoch === current.epoch ? row : null,
            };
          },
          capture: async (userId, expectedSignIn) => {
            const current = await session(expectedSignIn);
            return {
              currentUserId: current?.userId ?? null,
              session:
                current?.userId === userId && current.signIn === expectedSignIn
                  ? current
                  : null,
              ...(current?.userId === userId &&
              current.signIn !== expectedSignIn
                ? { otherSession: current }
                : {}),
            };
          },
          update: async (change) => {
            await beforeChange();
            const current = await session(null);
            const updated = await memory.update((table) =>
              change(table, current),
            );
            return currentGrants(updated, current);
          },
        },
        updateForCurrentUser: async (change) => {
          await beforeChange();
          const current = await session(null);
          if (current?.epoch === null)
            return currentGrants(await memory.load(), current);
          const updated = await memory.update((table) =>
            change(table, current?.userId ?? null),
          );
          return currentGrants(updated, current);
        },
      };
    },
  };
}

/** `host-token-file`, over memory with a lazy owner and a fixed simulated epoch. */
export function hostTokenFileOver(
  memory: HostTokenPersistence,
): HostTokenFileFactory {
  return hostTokenFileOverForSession(memory, async (expectedSignIn) => {
    const readOwner = readTestCredentialUserId;
    if (readOwner === null) return null;
    const userId = await readOwner();
    if (userId === null) return null;
    // These suites keep bearer changes in the source lease; they exercise
    // owner and epoch scope, while file-backed tests cover credential binding.
    return {
      userId,
      epoch: 1,
      signIn: expectedSignIn ?? hostSignInKey("made-up-sign-in"),
    };
  });
}

/** `host-token-file`, over memory with the case's current credential authority. */
export function hostTokenFileOverScoped(
  memory: HostTokenPersistence,
  readTestSession: () => HostTokenFileTestSession | null,
): HostTokenFileFactory {
  return hostTokenFileOverForSession(memory, async () => {
    const current = readTestSession();
    return current === null
      ? null
      : {
          userId: current.userId,
          epoch: current.epoch,
          signIn: hostSignInKey(current.signInToken),
        };
  });
}

type CredentialsModule = typeof import("@traycer/protocol/config/credentials");

/**
 * `config/credentials`: the read of this build's own credentials path, which
 * answers the case's current credentials and reads no file. Every other path
 * is read as it is.
 */
function credentialsHoldingForSignIn(
  actual: CredentialsModule,
  person: () => string,
  currentSignInToken: () => string,
): CredentialsModule {
  const credentialPath = cliCredentialsPath(config.environment);
  const readCredentialsFile: CredentialsModule["readCredentialsFile"] = async (
    path,
  ) =>
    path === credentialPath
      ? {
          token: currentSignInToken(),
          refreshToken: "made-up-refresh-token",
          savedAt: "2026-01-01T00:00:00.000Z",
          user: { id: person(), email: "user@example.test", name: "User" },
        }
      : actual.readCredentialsFile(path);
  readTestCredentialUserId = async () => {
    const credentials = await readCredentialsFile(credentialPath);
    return credentials?.user.id ?? null;
  };
  return {
    ...actual,
    readCredentialsFile,
  };
}

export function credentialsHolding(
  actual: CredentialsModule,
  person: () => string,
): CredentialsModule {
  return credentialsHoldingForSignIn(actual, person, () => "made-up-sign-in");
}

export function credentialsHoldingForSession(
  actual: CredentialsModule,
  person: () => string,
  currentSignInToken: () => string,
): CredentialsModule {
  return credentialsHoldingForSignIn(actual, person, currentSignInToken);
}
