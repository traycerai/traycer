import { createContext, useContext } from "react";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { AuthService } from "@/lib/auth/auth-service";
import { useHostBinding } from "@/lib/host";

/**
 * A bot's connector settings on traycer-server, under the person's session.
 * Every call names the bot by its full key; the server decides the bot's
 * environment and the person's authority on each call.
 */
export interface BotConnectorSettingsClient {
  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult>;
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

  constructor(auth: AuthService) {
    this.#auth = auth;
  }

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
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
