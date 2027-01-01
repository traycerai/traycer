import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const configureWebAuthn = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ app: { configureWebAuthn } }));

import { configureTouchIdPasskeys } from "../touch-id-passkeys";

function resource(...path: string[]): string {
  return readFileSync(join(process.cwd(), "resources", ...path), "latin1");
}

function keys(plist: string): string[] {
  return [...plist.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]);
}

describe("configureTouchIdPasskeys", () => {
  beforeEach(() => configureWebAuthn.mockReset());

  it.each([
    ["production", "ai.traycer.desktop"],
    ["staging", "ai.traycer.desktop.staging"],
  ])(
    "asks for the keychain group the %s release is signed for",
    (target, appId) => {
      configureTouchIdPasskeys("darwin", appId);

      const group = `7YVZ56DZ74.${appId}.webauthn`;
      expect(configureWebAuthn).toHaveBeenCalledExactlyOnceWith({
        touchID: { keychainAccessGroup: group },
      });
      const entitlements = resource("signing", `${target}.entitlements.plist`);
      expect(entitlements).toContain(`<string>${group}</string>`);
      expect(entitlements).toContain(`<string>7YVZ56DZ74.${appId}</string>`);
      expect(keys(entitlements)).toEqual(
        expect.arrayContaining(
          keys(resource("bundle", "entitlements.mac.plist")),
        ),
      );
      expect(resource("signing", `${target}.provisionprofile`)).toContain(
        `<string>7YVZ56DZ74.${appId}</string>`,
      );
    },
  );

  it("does nothing where Electron has no such call", () => {
    configureTouchIdPasskeys("linux", "ai.traycer.desktop");
    expect(configureWebAuthn).not.toHaveBeenCalled();
  });
});
