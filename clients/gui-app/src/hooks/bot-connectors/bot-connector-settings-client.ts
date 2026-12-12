import { createContext, useContext } from "react";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";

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

/**
 * Replaces the signed-in session's client below it. Tests and the dialog
 * integrator inject one instance here. Null keeps production closed on this
 * branch: AuthService has no `botConnectorSettings`, so this hook does not
 * construct a client. Channels' file owns the session client; that file wins
 * on merge, and every section must keep reading the client from this hook so
 * the shared bindings key matches.
 */
export const BotConnectorSettingsClientContext =
  createContext<BotConnectorSettingsClient | null>(null);

/** The client this surface reaches the server with; null while none is injected. */
export function useBotConnectorSettingsClient(): BotConnectorSettingsClient | null {
  return useContext(BotConnectorSettingsClientContext);
}
