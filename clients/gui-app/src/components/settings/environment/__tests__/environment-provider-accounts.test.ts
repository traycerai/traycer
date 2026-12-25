import { describe, expect, it } from "vitest";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { environmentLocalSignInStatus } from "@/components/settings/environment/environment-provider-accounts";
import type { EnvironmentProviderComputer } from "@/components/settings/environment/use-environment-provider-computers";
import { providerState } from "./mcp-skills-test-support";
import { providerComputer } from "./team-providers-test-support";

type ProviderRow = ProvidersListResponse["providers"][number];

/** A computer that answered with `claude` as its Claude Code row. */
function computer(
  name: string,
  claude: Partial<ProviderRow>,
): EnvironmentProviderComputer {
  return providerComputer(name, name, {
    providers: [{ ...providerState("claude-code", null), ...claude }],
    native: null,
  });
}

function neverAnswered(name: string): EnvironmentProviderComputer {
  return { ...computer(name, {}), offline: true, list: undefined };
}

/** Offline since it answered with `claude`. */
function wentOffline(
  name: string,
  claude: Partial<ProviderRow>,
): EnvironmentProviderComputer {
  return { ...computer(name, claude), offline: true };
}

const signedOut: Partial<ProviderRow> = {
  localSignIn: { status: "signed-out", needsSignIn: true },
};
const unchecked: Partial<ProviderRow> = {
  localSignIn: { status: "unchecked", needsSignIn: false },
};

describe("environmentLocalSignInStatus", () => {
  it.each([
    {
      when: "one computer is signed out and another never answered",
      computers: [computer("Studio", signedOut), neverAnswered("Mac mini")],
      expected: "not signed in",
    },
    {
      when: "one computer is signed out and another has the provider off",
      computers: [
        computer("Studio", signedOut),
        computer("Mac mini", { ...unchecked, enabled: false }),
      ],
      expected: "not signed in",
    },
    {
      when: "one computer is signed out and an offline one could not check before",
      computers: [
        computer("Studio", signedOut),
        wentOffline("Mac mini", unchecked),
      ],
      expected: "not signed in",
    },
    {
      when: "no computer answered",
      computers: [neverAnswered("Studio")],
      expected: null,
    },
    {
      when: "only an offline computer was signed out",
      computers: [
        wentOffline("Studio", signedOut),
        computer("Mac mini", { ...unchecked, enabled: false }),
      ],
      expected: null,
    },
    {
      when: "a computer beside a signed-out one could not check",
      computers: [
        computer("Studio", signedOut),
        computer("Mac mini", unchecked),
      ],
      expected: null,
    },
    {
      when: "a computer with the provider off is signed in",
      computers: [
        computer("Studio", signedOut),
        computer("Mac mini", {
          enabled: false,
          localSignIn: { status: "signed-in", needsSignIn: false },
        }),
      ],
      expected: "local sign-in",
    },
  ])("says $expected when $when", ({ computers, expected }) => {
    expect(environmentLocalSignInStatus(computers, "claude-code")).toBe(
      expected,
    );
  });
});
