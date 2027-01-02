import { readAccessTokenExpiryMs } from "@traycer-clients/shared/auth/jwt-exp";
import { installBrowserProof } from "@traycer-clients/shared/auth/web-session/browser-proof";
import { readWebSessionRecord } from "@traycer-clients/shared/auth/web-session/slot";
import { readLastComputer } from "@traycer-clients/shared/host-client/last-computer";
import { startEarlyConnection } from "@traycer-clients/shared/host-transport/early-connection";

/** A sign-in about to end is renewed first, and only the app can do that. */
const LEAST_LIFE_LEFT_MS = 60_000;

/**
 * Starts towards the person's computer while the app's files load. Says
 * nothing when it cannot: the app asks for the same itself and explains.
 */
export function connectEarly(config: typeof __TRAYCER_WEB_CONFIG__): void {
  try {
    const { session } = readWebSessionRecord();
    if (session === null) return;
    const expiresAt = readAccessTokenExpiryMs(session.token);
    if (expiresAt === null || expiresAt - Date.now() < LEAST_LIFE_LEFT_MS)
      return;
    startEarlyConnection({
      authnBaseUrl: config.authnBaseUrl,
      relayAttachUrl: config.relayBaseUrl,
      send: installBrowserProof({
        authnBaseUrl: config.authnBaseUrl,
        serverBaseUrl: config.serverBaseUrl,
        unboundSignIn:
          location.origin === config.webAppOrigin ? "refuse" : "allow",
      }),
      bearer: session.token,
      hostId: readLastComputer(session.user.id),
    });
  } catch {
    // Storage is blocked, or a newer build wrote the sign-in.
  }
}
