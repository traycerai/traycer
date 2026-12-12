import { createContext, useContext } from "react";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { AuthService } from "@/lib/auth/auth-service";
import { useHostBinding } from "@/lib/host";

/**
 * The sign-in a call goes out under. `session` counts the client's sign-ins,
 * so the same person signing out and in again is another session;
 * `credential` also moves when the same sign-in's token is replaced.
 */
export interface BotConnectorSignIn {
  readonly identity: string;
  readonly session: number;
  readonly credential: number;
}

/**
 * A bot's connector settings on traycer-server, under the person's session.
 * Every call names the bot by its full key; the server decides the bot's
 * environment and the person's authority on each call.
 */
export interface BotConnectorSettingsClient {
  /** The sign-in a call would go out under now; null while signed out. */
  signIn(): BotConnectorSignIn | null;
  /**
   * Sends `request`. With an `origin`, answers `unauthorized` without sending
   * unless the sign-in is still exactly that one when the call goes out.
   */
  send(
    request: BotConnectorSettingsRequest,
    origin: BotConnectorSignIn | null,
  ): Promise<BotConnectorSettingsResult>;
}

export function sameSignIn(
  live: BotConnectorSignIn | null,
  origin: BotConnectorSignIn,
): boolean {
  return (
    live !== null &&
    live.identity === origin.identity &&
    live.session === origin.session &&
    live.credential === origin.credential
  );
}

/**
 * The sign-in a write starts under: the client's live one, while it is the
 * same person's same session the edit was made in (`drawn`); null otherwise.
 * A refreshed token is the same session; another sign-in is not.
 */
export function writeSignIn(
  client: BotConnectorSettingsClient,
  drawn: BotConnectorSignIn | null,
): BotConnectorSignIn | null {
  const live = client.signIn();
  if (live === null || drawn === null) return null;
  return live.identity === drawn.identity && live.session === drawn.session
    ? live
    : null;
}

/** Replaces the signed-in session's client below it; null keeps that one. */
export const BotConnectorSettingsClientContext =
  createContext<BotConnectorSettingsClient | null>(null);

/**
 * The session's client. A class instance, one per auth service, so a query
 * key that carries it names that session (`hashAppQueryKey` hashes an
 * instance by identity) and every section of one session shares its reads.
 */
class SessionBotConnectorSettingsClient implements BotConnectorSettingsClient {
  readonly #auth: AuthService;
  #identity: string | null;
  #session = 0;

  constructor(auth: AuthService) {
    this.#auth = auth;
    this.#identity = auth.currentAuthEra().identity;
    // Lives as long as the auth service, which holds the only reference.
    auth.getRequestContextProvider().onChange((_context, era) => {
      if (era.identity === this.#identity) return;
      this.#identity = era.identity;
      this.#session += 1;
    });
  }

  signIn(): BotConnectorSignIn | null {
    const era = this.#auth.currentAuthEra();
    if (era.identity === null) return null;
    // An identity the listener has not heard yet is a session it cannot
    // name; the count moves when it does, so this one never matches later.
    const session =
      era.identity === this.#identity ? this.#session : this.#session + 1;
    return {
      identity: era.identity,
      session,
      credential: era.credentialGeneration,
    };
  }

  send(
    request: BotConnectorSettingsRequest,
    origin: BotConnectorSignIn | null,
  ): Promise<BotConnectorSettingsResult> {
    // The bearer is read synchronously below, so this check and the call's
    // credential belong to the same sign-in.
    if (origin !== null && !sameSignIn(this.signIn(), origin)) {
      return Promise.resolve({ kind: "unauthorized" });
    }
    return this.#auth.botConnectorSettings(request);
  }
}

const sessionClients = new WeakMap<
  AuthService,
  SessionBotConnectorSettingsClient
>();

function sessionClientOf(auth: AuthService): BotConnectorSettingsClient {
  const existing = sessionClients.get(auth);
  if (existing !== undefined) return existing;
  const client = new SessionBotConnectorSettingsClient(auth);
  sessionClients.set(auth, client);
  return client;
}

/** The client this surface reaches the server with; null while nothing is signed in. */
export function useBotConnectorSettingsClient(): BotConnectorSettingsClient | null {
  const injected = useContext(BotConnectorSettingsClientContext);
  const binding = useHostBinding();
  if (injected !== null) return injected;
  return binding === null ? null : sessionClientOf(binding.auth);
}
