import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { useSandboxDefaultAgent } from "@/hooks/sandboxes/use-sandbox-default-agent";
import * as mobileApp from "@/lib/mobile-app";
import { useAccountLastPickStore } from "@/stores/composer/account-last-pick-store";

const world = vi.hoisted(() => ({
  payer: "personal" as "personal" | null,
  /** The provider ids Personal holds an account for. */
  accounts: [] as string[],
}));

vi.mock("@/hooks/sandboxes/use-on-team-sandbox", () => ({
  useSandboxHostConfiguration: () =>
    world.payer === null ? undefined : { kind: world.payer },
}));
vi.mock("@/hooks/environment/use-addressed-environment", () => ({
  usePersonalEnvironment: () => ({ environmentId: "env-1", resolved: true }),
}));
vi.mock("@/hooks/environment/use-provider-environment-items", () => ({
  useEnvironmentItemsByIdQuery: () => ({ data: [], isFetching: false }),
}));
vi.mock("@/components/settings/hosts/tabs/host-provider-standing", () => ({
  useHostProviderExistingAuth: () => ({
    fetchingFor: () => false,
    hasExistingAuth: (providerId: string) =>
      world.accounts.includes(providerId),
  }),
}));

function pick(harnessId: GuiHarnessId) {
  return {
    harnessId,
    model: "picked-model",
    reasoningEffort: null,
    serviceTier: null,
  };
}

function startsOn() {
  return renderHook(() =>
    useSandboxDefaultAgent({
      settingsSeed: null,
      hostId: "host-1",
      stagedSurfaceKey: null,
    }),
  ).result.current;
}

beforeEach(() => {
  world.payer = "personal";
  world.accounts = [];
  useAccountLastPickStore.setState({ pick: pick("codex") });
});

afterEach(() => {
  cleanup();
  useAccountLastPickStore.setState({ pick: null });
  vi.restoreAllMocks();
});

describe("what a box starts on from the account's pick", () => {
  it("takes the pick on a person's own computer, with no account needed", () => {
    world.payer = null;

    expect(startsOn()).toEqual(pick("codex"));
  });

  it("takes it on a personal sandbox when Personal has an account for the agent", () => {
    world.accounts = ["codex"];

    expect(startsOn()).toEqual(pick("codex"));
  });

  it("passes over it when Personal has none, for the app's default", () => {
    expect(startsOn()).toBeNull();
  });

  it("then starts a website's sandbox on an agent Personal holds an account for", () => {
    vi.spyOn(mobileApp, "isWebApp").mockReturnValue(true);
    world.accounts = ["claude-code"];

    expect(startsOn()).toMatchObject({ harnessId: "claude", model: "" });
  });

  it("needs no account for Traycer's own agent", () => {
    useAccountLastPickStore.setState({ pick: pick("traycer") });

    expect(startsOn()).toEqual(pick("traycer"));
  });
});
