import { describe, expect, it } from "vitest";
import type { ProviderLoginCapability } from "@traycer/protocol/host/provider-schemas";
import { providerLoginAcceptsCode } from "@/components/providers/provider-login-code-paste";

const PASTE_CAPABILITY: ProviderLoginCapability = {
  oauthArgs: null,
  token: null,
  codePaste: {},
  terminalLogin: null,
  remoteSafe: null,
  selfOpensBrowser: null,
};
const NO_PASTE_CAPABILITY: ProviderLoginCapability = {
  ...PASTE_CAPABILITY,
  codePaste: null,
};

describe("providerLoginAcceptsCode", () => {
  describe("old lines (providers.startLogin below 1.7)", () => {
    const old = { major: 1, minor: 4 } as const;

    it("follows the provider's codePaste capability for Antigravity, as today", () => {
      expect(
        providerLoginAcceptsCode(
          "antigravity",
          PASTE_CAPABILITY,
          undefined,
          old,
        ),
      ).toBe(true);
      expect(
        providerLoginAcceptsCode(
          "antigravity",
          NO_PASTE_CAPABILITY,
          undefined,
          old,
        ),
      ).toBe(false);
    });

    it("shows no field for a provider without the capability and none to read", () => {
      expect(providerLoginAcceptsCode("antigravity", null, null, old)).toBe(
        false,
      );
    });
  });

  describe("new lines (providers.startLogin 1.7 and above)", () => {
    const current = { major: 1, minor: 8 } as const;

    it("reads the start answer's marker for Antigravity, whatever the row says", () => {
      expect(
        providerLoginAcceptsCode(
          "antigravity",
          NO_PASTE_CAPABILITY,
          true,
          current,
        ),
      ).toBe(true);
      expect(
        providerLoginAcceptsCode(
          "antigravity",
          PASTE_CAPABILITY,
          false,
          current,
        ),
      ).toBe(false);
    });

    it("shows no field when the answer carries no marker", () => {
      expect(
        providerLoginAcceptsCode(
          "antigravity",
          PASTE_CAPABILITY,
          null,
          current,
        ),
      ).toBe(false);
    });
  });

  it("leaves every other provider on its capability, whatever the line", () => {
    for (const version of [
      { major: 1, minor: 4 },
      { major: 1, minor: 8 },
    ]) {
      expect(
        providerLoginAcceptsCode(
          "claude-code",
          PASTE_CAPABILITY,
          false,
          version,
        ),
      ).toBe(true);
      expect(
        providerLoginAcceptsCode(
          "claude-code",
          NO_PASTE_CAPABILITY,
          true,
          version,
        ),
      ).toBe(false);
    }
  });
});
