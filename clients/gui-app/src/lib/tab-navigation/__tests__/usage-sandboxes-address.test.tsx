/**
 * `?account=` on `/settings/usage` and `/settings/sandboxes`, and `#network` on
 * the second, through the real router, tab navigation controller, route bridge,
 * system modal, Settings panel and Sandboxes tab state.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  setWindowWidth,
} from "@/__tests__/window-width";
import {
  creditsAuth,
  useCreditsAuthFixture,
} from "@/components/settings/panels/__tests__/credits-auth-fixture";
import {
  listCreditsEnvironments,
  pickPersonal,
  pickTeam,
  type ListedTeam,
} from "@/components/settings/panels/__tests__/credits-environment-fixture";
import {
  resetSandboxesPage,
  useSandboxesPageStore,
  type SandboxesTab,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import {
  ACME,
  BETA,
  BETA_PICK,
  NO_ACCESS,
  STRANGER,
  addressRouter,
  endSettingsAddress,
  holdEnvironmentList,
  pick,
  resetSettingsAddress,
  seedTask,
  shell,
  teamsBecome,
} from "./settings-address-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => useCreditsAuthFixture(),
  useHostBinding: () => ({ auth: useCreditsAuthFixture() }),
}));
// Each page is a line that names the account it is drawn for.
vi.mock("@/components/settings/panels/usage-settings-panel", async () => {
  const { useEnvironmentPick } =
    await import("@/stores/settings/settings-environment-pick-store");
  const { environmentPickValue } =
    await import("@/lib/settings-environment-pages");
  return {
    UsageSettingsPanel: function UsageLine() {
      return <p>Usage of {environmentPickValue(useEnvironmentPick())}</p>;
    },
  };
});
// Sandboxes' line also says which tab its real tab state has selected.
vi.mock("@/components/settings/environment/sandboxes-page-slot", async () => {
  const { useSandboxesTab } =
    await import("@/components/settings/panels/sandboxes-tab-state");
  const { useEnvironmentPick } =
    await import("@/stores/settings/settings-environment-pick-store");
  const { environmentPickValue } =
    await import("@/lib/settings-environment-pages");
  return {
    SandboxesSettingsPanel: function SandboxesLine() {
      const value = environmentPickValue(useEnvironmentPick());
      const { tab } = useSandboxesTab(value);
      return (
        <p>
          Sandboxes of {value}, {tab} tab
        </p>
      );
    },
  };
});
// The Personal page's source frame and the picker's upkeep read computers,
// which have their own suites; neither chooses the account asked for.
vi.mock("@/components/settings/personal/personal-page-frame", () => ({
  PersonalPageFrame: (props: { readonly children: ReactNode }) =>
    props.children,
  PersonalPageHeaderStatus: () => null,
}));
vi.mock("@/components/settings/environment/environment-pick-upkeep", () => ({
  EnvironmentPickUpkeep: () => null,
}));
vi.mock(
  "@/components/settings/host-scope/host-scope-gate",
  async (original) => ({
    ...(await original<
      typeof import("@/components/settings/host-scope/host-scope-gate")
    >()),
    HostMinimumVersionGate: (props: { readonly children: ReactNode }) =>
      props.children,
  }),
);

const { openRouter } = addressRouter(new Set(["usage", "sandboxes"]));

const USAGE = "/settings/usage";
const SANDBOXES = "/settings/sandboxes";

const valueOf = (team: ListedTeam): string => `team:${team.environmentId}`;

const PAGES = [
  {
    name: "Usage",
    path: USAGE,
    unread: "Couldn't read acme's usage.",
    line: (account: string) => `Usage of ${account}`,
    any: /^Usage of /,
  },
  {
    name: "Sandboxes",
    path: SANDBOXES,
    unread: "Couldn't read acme's sandboxes.",
    line: (account: string) => `Sandboxes of ${account}, list tab`,
    any: /^Sandboxes of /,
  },
] as const;

const WIDTHS = [
  { surface: "modal", width: DESKTOP_WIDTH },
  { surface: "page", width: PHONE_WIDTH },
] as const;

/** The tab the page keeps for an account; `list` for one never moved. */
function tabOf(account: string): SandboxesTab {
  return useSandboxesPageStore.getState().views.get(account)?.tab ?? "list";
}

const asked = () => useSettingsScopeStore.getState().asked;

/** The list has answered, and the page has done what it does with it. */
async function listAnswers(queryClient: QueryClient): Promise<void> {
  await teamsBecome(queryClient, [ACME, BETA]);
}

beforeEach(() => {
  resetSettingsAddress();
  resetSandboxesPage();
});
afterEach(endSettingsAddress);

describe.each(PAGES)("a $name address", (page) => {
  describe.each(WIDTHS)("as the $surface", ({ width }) => {
    beforeEach(() => setWindowWidth(width));

    it.each([
      {
        who: "the team it names",
        account: ACME.teamId,
        saved: null,
        value: valueOf(ACME),
        picked: { kind: "team", environmentId: ACME.environmentId },
      },
      {
        who: "Personal over a saved team",
        account: "personal",
        saved: ACME,
        value: "personal",
        picked: { kind: "personal" },
      },
    ])(
      "opens on $who, moves the picker and drops the parameter",
      async ({ account, saved, value, picked }) => {
        if (saved !== null) pickTeam(saved);
        const { router } = openRouter([
          seedTask(),
          `${page.path}?account=${account}`,
        ]);

        expect(await screen.findByText(page.line(value))).toBeTruthy();
        expect(pick()).toEqual(picked);
        expect(router.state.location.search).not.toHaveProperty("account");
      },
    );

    it("shows the saved account after a later address names no account", async () => {
      pickTeam(BETA);
      const release = holdEnvironmentList();
      const { router, queryClient } = openRouter([
        seedTask(),
        `${page.path}?account=${ACME.teamId}`,
      ]);
      await waitFor(() => expect(asked()).not.toBeNull());

      await act(() => router.navigate({ href: `${page.path}?account=acme` }));
      release();
      await listAnswers(queryClient);

      expect(screen.getByText(page.line(valueOf(BETA)))).toBeTruthy();
      expect(pick()).toEqual(BETA_PICK);
    });

    it("drops what it still asks when another section is opened", async () => {
      pickTeam(BETA);
      const release = holdEnvironmentList();
      const { router, queryClient } = openRouter([
        seedTask(),
        `${page.path}?account=${ACME.teamId}`,
      ]);
      await waitFor(() => expect(asked()).not.toBeNull());
      if (width === DESKTOP_WIDTH)
        await waitFor(() => expect(shell.modal?.active?.kind).toBe("settings"));
      expect(screen.queryByText(page.any)).toBeNull();

      if (width === PHONE_WIDTH) {
        await act(() => router.navigate({ href: "/settings/credits" }));
      } else {
        act(() => shell.modal?.setSection("credits"));
      }

      expect(await screen.findByText("Another settings page")).toBeTruthy();
      expect(asked()).toBeNull();
      release();
      await listAnswers(queryClient);
      expect(pick()).toEqual(BETA_PICK);
    });
  });

  it("says there is no access to a team the person is not in, and keeps the saved pick", async () => {
    pickTeam(BETA);
    openRouter([seedTask(), `${page.path}?account=${STRANGER.teamId}`]);

    expect(await screen.findByText(NO_ACCESS)).toBeTruthy();
    expect(screen.queryByText(page.any)).toBeNull();
    expect(pick()).toEqual(BETA_PICK);
  });

  it("says the named team can't be read when the list fails, and opens it on Retry", async () => {
    pickTeam(BETA);
    creditsAuth.listEnvironments.mockResolvedValue({ kind: "no_response" });
    openRouter([seedTask(), `${page.path}?account=${ACME.teamId}`]);

    expect(await screen.findByText(page.unread)).toBeTruthy();
    expect(screen.queryByText(page.any)).toBeNull();
    expect(pick()).toEqual(BETA_PICK);

    listCreditsEnvironments(creditsAuth, [ACME, BETA]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText(page.line(valueOf(ACME)))).toBeTruthy();
  });
});

describe.each(WIDTHS)("a Sandboxes #network as the $surface", ({ width }) => {
  beforeEach(() => {
    setWindowWidth(width);
    pickTeam(BETA);
  });

  it("selects Network for the picked account", async () => {
    const { router } = openRouter([seedTask(), `${SANDBOXES}#network`]);

    expect(
      await screen.findByText(`Sandboxes of ${valueOf(BETA)}, network tab`),
    ).toBeTruthy();
    expect(pick()).toEqual(BETA_PICK);
    expect(router.state.location.hash).toBe("");
  });

  it("selects Network for the team it names, not the one picked before", async () => {
    openRouter([seedTask(), `${SANDBOXES}?account=${ACME.teamId}#network`]);

    expect(
      await screen.findByText(`Sandboxes of ${valueOf(ACME)}, network tab`),
    ).toBeTruthy();
    expect(tabOf(valueOf(BETA))).toBe("list");
  });
});

describe("a # part of these addresses", () => {
  beforeEach(() => {
    setWindowWidth(PHONE_WIDTH);
    pickTeam(BETA);
  });

  it("leaves the tab alone after a pick made before the list answers", async () => {
    const release = holdEnvironmentList();
    const { queryClient } = openRouter([
      seedTask(),
      `${SANDBOXES}?account=${ACME.teamId}#network`,
    ]);
    await waitFor(() => expect(asked()).not.toBeNull());

    act(() => pickPersonal());
    release();
    await listAnswers(queryClient);

    expect(screen.getByText("Sandboxes of personal, list tab")).toBeTruthy();
    expect(tabOf(valueOf(ACME))).toBe("list");
  });

  it("stays in the address and selects nothing when it names something else", async () => {
    const { router } = openRouter([
      seedTask(),
      `${SANDBOXES}?account=${ACME.teamId}#other`,
    ]);

    expect(
      await screen.findByText(`Sandboxes of ${valueOf(ACME)}, list tab`),
    ).toBeTruthy();
    expect(router.state.location.hash).toBe("other");
  });

  it.each([
    { path: USAGE, hash: "network", line: `Usage of ${valueOf(BETA)}` },
    {
      path: SANDBOXES,
      hash: "github",
      line: `Sandboxes of ${valueOf(BETA)}, list tab`,
    },
  ])(
    "does nothing and stays for #$hash on $path",
    async ({ path, hash, line }) => {
      const { router } = openRouter([seedTask(), `${path}#${hash}`]);

      expect(await screen.findByText(line)).toBeTruthy();
      expect(router.state.location.hash).toBe(hash);
      expect(asked()).toBeNull();
    },
  );
});
