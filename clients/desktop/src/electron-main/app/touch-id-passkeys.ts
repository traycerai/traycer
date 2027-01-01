import { app } from "electron";

const APPLE_TEAM_ID = "7YVZ56DZ74";

/**
 * Lets pages in browser tabs create and use passkeys with Touch ID. They live
 * in this Mac's keychain, in a group the release entitlements
 * (`resources/signing/`) grant; a build signed without it reports no Touch ID
 * and behaves as if this was never called. Passkeys the person already has in
 * iCloud Keychain or a password manager are not reachable this way.
 */
export function configureTouchIdPasskeys(
  platform: NodeJS.Platform,
  appId: string,
): void {
  if (platform !== "darwin") return;
  app.configureWebAuthn({
    touchID: { keychainAccessGroup: `${APPLE_TEAM_ID}.${appId}.webauthn` },
  });
}
