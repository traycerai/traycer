/**
 * `/settings/mcp-servers?account=` and `#github` through the real router, tab
 * navigation controller, route bridge, system modal and Settings panel: the
 * address asks Connectors for an account and a row, and both leave it.
 */
import type { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { type ReactNode } from "react";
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
} from "@/components/settings/panels/__tests__/credits-environment-fixture";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import { overlayPromotion } from "@/stores/tabs/system-overlay-registry";
import {
  ACME,
  BETA,
  BETA_PICK,
  NO_ACCESS,
  STRANGER,
  addressRouter,
  endSettingsAddress,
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
// The page is a line that names the account it is drawn for.
vi.mock(
  "@/components/settings/environment/environment-mcp-servers",
  async () => {
    const { useEnvironmentPick } =
      await import("@/stores/settings/settings-environment-pick-store");
    const { environmentPickValue } =
      await import("@/lib/settings-environment-pages");
    return {
      McpServersSettingsPanel: function ConnectorsLine() {
        return (
          <p>Connectors of {environmentPickValue(useEnvironmentPick())}</p>
        );
      },
    };
  },
);
// The Personal page's source frame and the picker's upkeep read computers,
// which have their own suites; neither chooses the account asked for.
vi.mock("@/components/settings/personal/personal-page-frame", () => ({
  PersonalPageFrame: (props: { readonly children: ReactNode }): ReactNode =>
    props.children,
  PersonalPageHeaderStatus: () => null,
}));
vi.mock("@/components/settings/environment/environment-pick-upkeep", () => ({
  EnvironmentPickUpkeep: () => null,
}));
// What the move offer of a computer in no environment reads of that computer.
vi.mock("@/components/settings/host-scope/use-host-scope", async (original) => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    ...(await original<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    usePersonalHostScope: () =>
      hostScopeFixture({ status: "following", hostId: "host-lab" }),
  };
});
vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLease: () => null,
}));
vi.mock("@/components/settings/move/use-move-progress", () => ({
  useMoveProgress: () => null,
}));
vi.mock(
  "@/components/settings/host-scope/host-scope-gate",
  async (original) => ({
    ...(await original<
      typeof import("@/components/settings/host-scope/host-scope-gate")
    >()),
    HostMinimumVersionGate: (props: {
      readonly children: ReactNode;
    }): ReactNode => props.children,
  }),
);

const { openRouter, openRouterOn } = addressRouter(new Set(["mcp-servers"]));

const CONNECTORS = "/settings/mcp-servers";
const PAGE_LINE = /^Connectors of /;
const PERSONAL_LINE = "Connectors of personal";
const ACME_LINE = `Connectors of team:${ACME.environmentId}`;
const BETA_LINE = `Connectors of team:${BETA.environmentId}`;
function connectorsAddress(account: string): string {
  return `${CONNECTORS}?account=${account}`;
}

beforeEach(resetSettingsAddress);
afterEach(endSettingsAddress);

const WIDTHS = [
  { surface: "modal", width: DESKTOP_WIDTH },
  { surface: "page", width: PHONE_WIDTH },
] as const;

describe.each(WIDTHS)("a Connectors address as the $surface", ({ width }) => {
  beforeEach(() => setWindowWidth(width));

  it.each([
    {
      account: "personal",
      saved: ACME,
      line: PERSONAL_LINE,
      picked: { kind: "personal" },
    },
    {
      account: ACME.teamId,
      saved: null,
      line: ACME_LINE,
      picked: { kind: "team", environmentId: ACME.environmentId },
    },
  ])(
    "shows $account, moves the picker there and drops the parameter",
    async ({ account, saved, line, picked }) => {
      if (saved !== null) pickTeam(saved);
      const { router } = openRouter([seedTask(), connectorsAddress(account)]);

      expect(await screen.findByText(line)).toBeTruthy();
      expect(pick()).toEqual(picked);
      expect(router.state.location.search).not.toHaveProperty("account");
    },
  );

  it("says there is no access to a team the person is not in, and keeps the saved pick", async () => {
    pickTeam(BETA);
    const { router } = openRouter([
      seedTask(),
      connectorsAddress(STRANGER.teamId),
    ]);

    expect(await screen.findByText(NO_ACCESS)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(PAGE_LINE)).toBeNull();
    expect(pick()).toEqual(BETA_PICK);
    expect(router.state.location.search).not.toHaveProperty("account");
  });
});

describe("a Connectors address", () => {
  it("opens the team it names in capitals", async () => {
    openRouter([seedTask(), connectorsAddress(ACME.teamId.toUpperCase())]);

    expect(await screen.findByText(ACME_LINE)).toBeTruthy();
    expect(pick()).toEqual({
      kind: "team",
      environmentId: ACME.environmentId,
    });
  });

  it("says a team that goes away was left, and shows no other account's page", async () => {
    const { queryClient } = openRouter([
      seedTask(),
      connectorsAddress(ACME.teamId),
    ]);
    expect(await screen.findByText(ACME_LINE)).toBeTruthy();

    await teamsBecome(queryClient, [BETA]);

    expect(await screen.findByText("You're no longer in acme.")).toBeTruthy();
    expect(screen.queryByText(PAGE_LINE)).toBeNull();
  });

  it.each([
    { team: ACME, name: "acme", line: ACME_LINE },
    { team: STRANGER, name: "the requested team", line: null },
  ])(
    "says $name's connectors can't be read when the list fails, and reads again on Retry",
    async ({ team, name, line }) => {
      pickTeam(BETA);
      creditsAuth.listEnvironments.mockResolvedValue({ kind: "no_response" });
      openRouter([seedTask(), connectorsAddress(team.teamId)]);

      expect(
        await screen.findByText(`Couldn't read ${name}'s connectors.`),
      ).toBeTruthy();
      expect(screen.queryByText(PAGE_LINE)).toBeNull();
      expect(pick()).toEqual(BETA_PICK);

      listCreditsEnvironments(creditsAuth, [ACME, BETA]);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(await screen.findByText(line ?? NO_ACCESS)).toBeTruthy();
    },
  );

  it("drops a value that names no account and shows the saved pick's page", async () => {
    pickTeam(BETA);
    const { router } = openRouter([seedTask(), connectorsAddress("acme")]);

    expect(await screen.findByText(BETA_LINE)).toBeTruthy();
    expect(pick()).toEqual(BETA_PICK);
    expect(router.state.location.search).not.toHaveProperty("account");
    expect(useSettingsScopeStore.getState().asked).toBeNull();
  });

  it("lets a later pick win, and Back and Forward do not ask again", async () => {
    setWindowWidth(PHONE_WIDTH);
    const taskPath = seedTask();
    const { router } = openRouter([taskPath, connectorsAddress(ACME.teamId)]);
    expect(await screen.findByText(ACME_LINE)).toBeTruthy();

    act(() => pickPersonal());
    expect(await screen.findByText(PERSONAL_LINE)).toBeTruthy();
    act(() => router.history.back());
    await waitFor(() => expect(router.state.location.pathname).toBe(taskPath));
    act(() => router.history.forward());

    expect(await screen.findByText(PERSONAL_LINE)).toBeTruthy();
    expect(pick()).toEqual({ kind: "personal" });
    expect(screen.queryByText(ACME_LINE)).toBeNull();
  });
});

describe.each(WIDTHS)(
  "after no access was said, as the $surface",
  ({ width }) => {
    beforeEach(() => {
      setWindowWidth(width);
      pickTeam(BETA);
    });

    async function openRefused() {
      const taskPath = seedTask();
      const opened = openRouter([taskPath, connectorsAddress(STRANGER.teamId)]);
      expect(await screen.findByText(NO_ACCESS)).toBeTruthy();
      return { ...opened, taskPath };
    }

    async function showSection(
      navigate: (href: string) => Promise<void>,
      section: "usage" | "mcp-servers",
    ): Promise<void> {
      if (width === PHONE_WIDTH) {
        await act(() => navigate(`/settings/${section}`));
      } else {
        act(() => shell.modal?.setSection(section));
      }
    }

    async function expectSavedPage(queryClient: QueryClient): Promise<void> {
      expect(await screen.findByText(BETA_LINE)).toBeTruthy();
      expect(screen.queryByText(NO_ACCESS)).toBeNull();
      // The team turns up in the list: nothing may move the picker to it.
      await teamsBecome(queryClient, [ACME, BETA, STRANGER]);
      expect(screen.getByText(BETA_LINE)).toBeTruthy();
      expect(pick()).toEqual(BETA_PICK);
    }

    it("shows the saved pick's page after another section and back", async () => {
      const { router, queryClient } = await openRefused();
      const navigate = (href: string) => router.navigate({ href });

      await showSection(navigate, "usage");
      expect(await screen.findByText("Another settings page")).toBeTruthy();
      await showSection(navigate, "mcp-servers");

      await expectSavedPage(queryClient);
    });

    it("shows the saved pick's page after Settings is closed and opened again", async () => {
      const { router, queryClient, taskPath } = await openRefused();

      if (width === PHONE_WIDTH) {
        await act(() => router.navigate({ href: taskPath }));
      } else {
        act(() => shell.modal?.close());
      }
      await waitFor(() => expect(screen.queryByText(NO_ACCESS)).toBeNull());
      await act(() => router.navigate({ href: CONNECTORS }));

      await expectSavedPage(queryClient);
    });

    it("shows the saved pick's page on a plain open of Connectors", async () => {
      const { queryClient } = await openRefused();

      act(() =>
        shell.modal?.openSettings({
          section: "mcp-servers",
          resetToGeneral: false,
          tab: null,
          draft: null,
          hostId: null,
        }),
      );

      await expectSavedPage(queryClient);
    });
  },
);

describe("a step back from a refused Connectors address on a phone", () => {
  beforeEach(() => {
    setWindowWidth(PHONE_WIDTH);
    pickTeam(BETA);
  });

  /** Connectors opened plainly, then asked for a team the person is not in. */
  async function refusedOverConnectors() {
    const opened = openRouter([seedTask(), CONNECTORS]);
    expect(await screen.findByText(BETA_LINE)).toBeTruthy();
    await act(() =>
      opened.router.navigate({
        href: connectorsAddress(STRANGER.teamId),
      }),
    );
    // The address is rewritten without the account, and the ask is still made.
    expect(await screen.findByText(NO_ACCESS)).toBeTruthy();
    expect(opened.router.state.location.search).not.toHaveProperty("account");
    return opened;
  }

  it("goes back to the saved pick's connectors and drops the ask", async () => {
    const { router, queryClient } = await refusedOverConnectors();

    act(() => router.history.back());

    expect(await screen.findByText(BETA_LINE)).toBeTruthy();
    expect(screen.queryByText(NO_ACCESS)).toBeNull();
    // The team turns up in the list: nothing may move the picker to it.
    await teamsBecome(queryClient, [ACME, BETA, STRANGER]);
    expect(screen.getByText(BETA_LINE)).toBeTruthy();
    expect(pick()).toEqual(BETA_PICK);
  });

  it("does not bring the refusal back on Forward and Back again", async () => {
    const { router } = await refusedOverConnectors();

    act(() => router.history.back());
    expect(await screen.findByText(BETA_LINE)).toBeTruthy();
    act(() => router.history.forward());
    await waitFor(() =>
      expect(router.history.location.state.__TSR_index).toBe(2),
    );

    expect(await screen.findByText(BETA_LINE)).toBeTruthy();
    expect(screen.queryByText(NO_ACCESS)).toBeNull();
    act(() => router.history.back());
    expect(await screen.findByText(BETA_LINE)).toBeTruthy();
    expect(screen.queryByText(NO_ACCESS)).toBeNull();
  });
});

describe("a Connectors address still waiting for the environment list", () => {
  /** Holds the list until the returned release. */
  function holdEnvironmentList(): () => void {
    const held = Promise.withResolvers<void>();
    const listed = creditsAuth.listEnvironments.getMockImplementation();
    if (listed === undefined) throw new Error("No environment list is set.");
    creditsAuth.listEnvironments.mockImplementation(async () => {
      await held.promise;
      return listed();
    });
    return () => held.resolve();
  }

  /** The app's own history, which the step back behind a page is read from. */
  async function openWaiting() {
    const release = holdEnvironmentList();
    const history = createPersistentMemoryHistory(null, null);
    history.push(seedTask());
    history.push(connectorsAddress(ACME.teamId));
    const { router } = openRouterOn(history);
    await waitFor(() =>
      expect(router.state.location.search).not.toHaveProperty("account"),
    );
    await waitFor(() =>
      expect(creditsAuth.listEnvironments).toHaveBeenCalled(),
    );
    expect(screen.queryByText(PAGE_LINE)).toBeNull();
    return { router, release };
  }

  async function expectAcme(release: () => void): Promise<void> {
    release();

    expect(await screen.findByText(ACME_LINE)).toBeTruthy();
    expect(pick()).toEqual({
      kind: "team",
      environmentId: ACME.environmentId,
    });
  }

  it("keeps the ask when the modal is opened as a tab", async () => {
    const { router, release } = await openWaiting();
    await waitFor(() => expect(shell.modal?.active?.kind).toBe("settings"));

    act(() => {
      const active = shell.modal?.active ?? null;
      if (active === null || shell.promote === null)
        throw new Error("No modal to open as a tab.");
      overlayPromotion(active)?.prepare();
      shell.promote(() => undefined);
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(CONNECTORS),
    );
    expect(screen.queryByTestId("settings-modal")).toBeNull();

    await expectAcme(release);
  });

  it("keeps the ask when a phone's page becomes the modal", async () => {
    setWindowWidth(PHONE_WIDTH);
    const { router, release } = await openWaiting();

    act(() => {
      setWindowWidth(DESKTOP_WIDTH);
      window.dispatchEvent(new Event("resize"));
    });
    expect(await screen.findByTestId("settings-modal")).toBeTruthy();
    expect(router.state.location.pathname).not.toBe(CONNECTORS);

    await expectAcme(release);
  });
});

describe("a Connectors address with a # part", () => {
  it.each(WIDTHS)(
    "takes the account and GitHub's row out of the address ($surface)",
    async ({ width }) => {
      setWindowWidth(width);
      const { router } = openRouter([
        seedTask(),
        `${connectorsAddress(ACME.teamId)}#github`,
      ]);

      expect(await screen.findByText(ACME_LINE)).toBeTruthy();
      expect(router.state.location.search).not.toHaveProperty("account");
      expect(router.state.location.hash).toBe("");
      expect(useSettingsScopeStore.getState().asked?.part).toBe("github");
    },
  );

  it.each(WIDTHS)(
    "takes GitHub's row alone and leaves the pick ($surface)",
    async ({ width }) => {
      setWindowWidth(width);
      pickTeam(BETA);
      const { router } = openRouter([seedTask(), `${CONNECTORS}#github`]);

      expect(await screen.findByText(BETA_LINE)).toBeTruthy();
      expect(router.state.location.hash).toBe("");
      expect(useSettingsScopeStore.getState().asked?.part).toBe("github");
      expect(pick()).toEqual(BETA_PICK);
    },
  );

  it("takes the account and keeps another # part", async () => {
    setWindowWidth(PHONE_WIDTH);
    const { router } = openRouter([
      seedTask(),
      `${connectorsAddress(ACME.teamId)}#other`,
    ]);

    expect(await screen.findByText(ACME_LINE)).toBeTruthy();
    expect(router.state.location.search).not.toHaveProperty("account");
    expect(router.state.location.hash).toBe("other");
    expect(useSettingsScopeStore.getState().asked?.part).toBeNull();
  });

  it("takes nothing from Billing's address", async () => {
    setWindowWidth(PHONE_WIDTH);
    const { router } = openRouter([seedTask(), "/settings/credits#github"]);

    expect(await screen.findByText("Another settings page")).toBeTruthy();
    expect(router.state.location.hash).toBe("github");
    expect(useSettingsScopeStore.getState().asked).toBeNull();
  });
});

describe("a computer in no environment", () => {
  beforeEach(() => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-lab", hostName: "Lab" },
    });
  });

  it("keeps the move offer, and shows Personal's page when an address asks for it", async () => {
    setWindowWidth(PHONE_WIDTH);
    const { router } = openRouter([seedTask(), CONNECTORS]);

    expect(
      await screen.findByRole("button", { name: "Move to Personal" }),
    ).toBeTruthy();
    expect(useSettingsScopeStore.getState().asked).toBeNull();

    await act(() => router.navigate({ href: connectorsAddress("personal") }));

    expect(await screen.findByText(PERSONAL_LINE)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Move to Personal" }),
    ).toBeNull();
  });
});
