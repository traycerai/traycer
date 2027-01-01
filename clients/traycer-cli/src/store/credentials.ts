import {
  readCredentialsFile,
  type StoredCredentials,
} from "@traycer/protocol/config/credentials";
import { config } from "../config";
import { createCliLogger } from "../logger";
import { cliCredentialsPath } from "./paths";

// The file carries only the session (token pair + cached identity). The authn
// endpoint every auth call targets is `config.authnBaseUrl` - baked at build
// time, with the dev-slot env override applied at module init (config.ts). It
// is never read off disk: a stored URL is whichever stack happened to write
// last (a sibling dev slot's dead port, after that slot stops), not the
// authority this process is configured against.
export type { StoredCredentials };

export async function readCredentials(): Promise<StoredCredentials | null> {
  const logger = createCliLogger(config.environment);
  const stored = await readCredentialsFile(
    cliCredentialsPath(config.environment),
  );
  logger.debug("Credentials read completed", {
    environment: config.environment,
    hasCredentials: stored !== null,
    hasToken: stored !== null && stored.token.length > 0,
    hasRefreshToken: stored !== null && stored.refreshToken.length > 0,
  });
  return stored;
}

// A fresh process can read a snapshot without a lock. Route writes and
// deletes through createCliCredentialsStore so they respect the lock,
// write-ahead log and store floor.
