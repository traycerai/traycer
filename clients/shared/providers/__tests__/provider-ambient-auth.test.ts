import { describe, expect, it } from "vitest";
import type {
  ProviderAuthStatus,
  ProviderId,
  ProviderProfileKind,
} from "@traycer/protocol/host/provider-schemas";
import {
  defaultProfileForSignedOutTerminal,
  soleSignedInProfileFromRows,
} from "../provider-ambient-auth";

interface ManagedRow {
  readonly profileId: string;
  readonly status: ProviderAuthStatus;
  readonly enabled: boolean;
  readonly aliases?: readonly string[];
}

interface ProviderFixture {
  readonly providerId: ProviderId;
  readonly auth: { readonly status: ProviderAuthStatus };
  readonly profiles: readonly {
    readonly profileId: string;
    readonly kind: ProviderProfileKind;
    readonly enabled: boolean;
    readonly aliases?: readonly string[];
    readonly auth: { readonly status: ProviderAuthStatus };
  }[];
}

function provider(input: {
  readonly providerId: ProviderId;
  readonly ambient: ProviderAuthStatus;
  readonly managed: readonly ManagedRow[];
}): ProviderFixture {
  return {
    providerId: input.providerId,
    auth: { status: input.ambient },
    profiles: [
      {
        profileId: "ambient",
        kind: "ambient",
        enabled: true,
        auth: { status: input.ambient },
      },
      ...input.managed.map((row) => ({
        profileId: row.profileId,
        kind: "managed" as const,
        enabled: row.enabled,
        aliases: row.aliases,
        auth: { status: row.status },
      })),
    ],
  };
}

function signedIn(profileId: string): ManagedRow {
  return { profileId, status: "authenticated", enabled: true };
}

const DISABLED: ManagedRow = {
  profileId: "profile-off",
  status: "authenticated",
  enabled: false,
};

const SIGNED_OUT: ManagedRow = {
  profileId: "profile-out",
  status: "unauthenticated",
  enabled: true,
};

const TWO_SIGNED_IN = [signedIn("profile-work"), signedIn("profile-home")];

function signedOutTerminal(managed: readonly ManagedRow[]): ProviderFixture {
  return provider({
    providerId: "claude-code",
    ambient: "unauthenticated",
    managed,
  });
}

describe("defaultProfileForSignedOutTerminal", () => {
  it.each(["claude-code", "codex", "antigravity", "grok"] as const)(
    "names the signed-in profile when %s's Terminal login is signed out",
    (providerId) => {
      expect(
        defaultProfileForSignedOutTerminal(
          provider({
            providerId,
            ambient: "unauthenticated",
            managed: [signedIn("profile-work")],
          }),
          [],
        ),
      ).toBe("profile-work");
    },
  );

  it("names the first enabled signed-in profile in row order when none is remembered", () => {
    expect(
      defaultProfileForSignedOutTerminal(
        signedOutTerminal([DISABLED, SIGNED_OUT, ...TWO_SIGNED_IN]),
        [],
      ),
    ).toBe("profile-work");
  });

  it("names the first preference over a later one and over an earlier eligible row", () => {
    expect(
      defaultProfileForSignedOutTerminal(signedOutTerminal(TWO_SIGNED_IN), [
        "profile-home",
        "profile-work",
      ]),
    ).toBe("profile-home");
  });

  it("names the row's own id when the remembered id is one of its aliases", () => {
    expect(
      defaultProfileForSignedOutTerminal(
        signedOutTerminal([
          signedIn("profile-work"),
          { ...signedIn("profile-home"), aliases: ["home-elsewhere"] },
        ]),
        ["home-elsewhere"],
      ),
    ).toBe("profile-home");
  });

  it.each([
    ["not on this target", "profile-gone"],
    ["disabled", DISABLED.profileId],
    ["signed out", SIGNED_OUT.profileId],
    ["the Terminal login", "ambient"],
  ])(
    "falls back to the first eligible row when the remembered profile is %s",
    (_case, remembered) => {
      expect(
        defaultProfileForSignedOutTerminal(
          signedOutTerminal([DISABLED, SIGNED_OUT, ...TWO_SIGNED_IN]),
          [remembered],
        ),
      ).toBe("profile-work");
    },
  );

  it.each([
    {
      first: "unavailable",
      preferences: ["profile-gone", "profile-home"],
      named: "profile-home",
    },
    {
      first: "absent",
      preferences: [null, "profile-home"],
      named: "profile-home",
    },
    {
      first: "unavailable, like the second,",
      preferences: ["profile-gone", DISABLED.profileId],
      named: "profile-work",
    },
  ])(
    "names $named when the first preference is $first",
    ({ preferences, named }) => {
      expect(
        defaultProfileForSignedOutTerminal(
          signedOutTerminal([DISABLED, ...TWO_SIGNED_IN]),
          preferences,
        ),
      ).toBe(named);
    },
  );

  it.each(["authenticated", "unknown", "unavailable"] as const)(
    "stays on the Terminal login over a remembered profile when its verdict is %s",
    (ambient) => {
      expect(
        defaultProfileForSignedOutTerminal(
          provider({
            providerId: "claude-code",
            ambient,
            managed: TWO_SIGNED_IN,
          }),
          ["profile-home"],
        ),
      ).toBeNull();
    },
  );

  it("stays on the Terminal login when no enabled profile is signed in", () => {
    expect(
      defaultProfileForSignedOutTerminal(
        signedOutTerminal([DISABLED, SIGNED_OUT]),
        [DISABLED.profileId],
      ),
    ).toBeNull();
  });
});

describe("soleSignedInProfileFromRows", () => {
  it("names the one enabled signed-in profile beside a disabled one", () => {
    expect(
      soleSignedInProfileFromRows(
        signedOutTerminal([DISABLED, signedIn("profile-work")]).profiles,
      ),
    ).toBe("profile-work");
  });

  it("names none when two profiles are signed in", () => {
    expect(
      soleSignedInProfileFromRows(signedOutTerminal(TWO_SIGNED_IN).profiles),
    ).toBeNull();
  });
});
