import { describe, expect, it } from "vitest";
import type {
  ProviderCliState,
  ProviderLocalSignIn,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { providerSetUp } from "@/components/onboarding/set-up-personal";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";

function withProfile(
  kind: ProviderProfile["kind"],
  authStatus: ProviderProfile["auth"]["status"],
): ProviderProfile {
  const base = profile(kind === "ambient" ? "ambient" : "work", kind);
  return { ...base, auth: { ...base.auth, status: authStatus } };
}

/** A row whose top-level sign-in says nothing, so its profiles decide. */
function unread(
  providerId: ProviderCliState["providerId"],
  profiles: ProviderProfile[],
): ProviderCliState {
  const row = provider(providerId, profiles);
  return { ...row, auth: { ...row.auth, status: "unknown" } };
}

function providerWith(
  profiles: ProviderProfile[],
  apiKey: ProviderCliState["apiKey"],
): ProviderCliState {
  return { ...unread("claude-code", profiles), apiKey };
}

const NO_KEY: ProviderCliState["apiKey"] = {
  supported: true,
  configured: false,
  source: null,
};

describe("providerSetUp", () => {
  const cases: ReadonlyArray<
    [
      label: string,
      providers: (ProviderCliState & { localSignIn?: ProviderLocalSignIn })[],
      done: boolean,
    ]
  > = [
    [
      "a stored API key",
      [
        providerWith([], {
          supported: true,
          configured: true,
          source: "stored",
        }),
      ],
      true,
    ],
    [
      "an authenticated managed profile",
      [providerWith([withProfile("managed", "authenticated")], NO_KEY)],
      true,
    ],
    [
      "an authenticated managed profile among others",
      [
        unread("codex", []),
        providerWith(
          [
            withProfile("ambient", "authenticated"),
            withProfile("managed", "authenticated"),
          ],
          NO_KEY,
        ),
      ],
      true,
    ],
    [
      "this computer's own sign-in",
      [providerWith([withProfile("ambient", "authenticated")], NO_KEY)],
      true,
    ],
    [
      "this computer's own sign-in, signed out",
      [providerWith([withProfile("ambient", "unauthenticated")], NO_KEY)],
      false,
    ],
    [
      "this computer's own sign-in, listed without a profile",
      [
        {
          ...providerWith([], NO_KEY),
          localSignIn: { status: "signed-in", needsSignIn: false },
        },
      ],
      true,
    ],
    [
      "this computer's own sign-in, signed out after its profile was read",
      [
        {
          ...providerWith([withProfile("ambient", "authenticated")], NO_KEY),
          localSignIn: { status: "signed-out", needsSignIn: true },
        },
      ],
      false,
    ],
    [
      "a key that comes from a shell variable",
      [providerWith([], { supported: true, configured: true, source: "env" })],
      false,
    ],
    [
      "a key that is not configured",
      [providerWith([], { supported: true, configured: false, source: null })],
      false,
    ],
    [
      "an unauthenticated managed profile",
      [providerWith([withProfile("managed", "unauthenticated")], NO_KEY)],
      false,
    ],
    [
      "Traycer's own account beside a signed-out coding agent",
      [
        { ...provider("traycer", []), enabled: false },
        providerWith([withProfile("ambient", "unauthenticated")], NO_KEY),
      ],
      false,
    ],
    ["no providers", [], false],
  ];
  it.each(cases)("%s", (_label, providers, done) => {
    expect(providerSetUp(providers)).toBe(done);
  });
});
