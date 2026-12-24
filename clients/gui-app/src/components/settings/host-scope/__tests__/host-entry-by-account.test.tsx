// A computer opened by name in Settings while its own machine is silent, slow
// or has just changed where its settings live: the real Settings over what the
// account answers and what the machine answers.
// First: registers the Settings shell's boundary mocks and its reset.
import {
  account,
  machine,
  mountAccount,
  renderSettings,
  SUBJECT_HOST,
} from "@/components/hosts/__tests__/account-hosts-fixture";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  deferred,
  listItem,
  RELAY_BASE_URL,
  shownHostName,
  TEAM_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { hostQueryKeys } from "@/lib/query-keys";
import { openHostPage } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

const NAME = "Studio";
const LISTED = [{ hostId: SUBJECT_HOST }];
const PERSONAL = { kind: "personal" };
const TEAM = { kind: "team", environmentId: TEAM_ID };
const LOCAL = { kind: "local", hostId: SUBJECT_HOST, hostName: NAME };

/** Settings on this window's computer, with the computer under test listed beside it. */
function mountComputer(): TeamPageHarness {
  const harness = mountAccount();
  const item = {
    ...listItem(SUBJECT_HOST, "connectable"),
    displayName: NAME,
  };
  world.registry = [...world.registry, item];
  world.directory = [
    ...world.directory,
    hostListItemToDirectoryEntry(item, RELAY_BASE_URL),
  ];
  world.options = null;
  renderSettings(harness, null);
  return harness;
}

function openComputer(): void {
  act(() => {
    openHostPage({
      hostId: SUBJECT_HOST,
      tab: "overview",
      providerId: null,
      segment: null,
      focusKey: null,
      returnTo: null,
      hostFilter: null,
      hostFilterLabel: null,
    });
  });
}

async function opensOn(pick: object): Promise<void> {
  await waitFor(() => {
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
    expect(shownHostName()).toBe(NAME);
  });
  expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
}

/** The computer's page has left Personal, and its row says why. */
async function leavesPersonal(): Promise<void> {
  await waitFor(() =>
    expect(screen.getByTestId("host-scope-vanished").textContent).toContain(
      `${NAME} is no longer here.`,
    ),
  );
  expect(shownHostName()).toBeNull();
}

/** The status read the machine kept waiting is answered. */
function machineAnswers(): Promise<void> {
  return act(async () => {
    machine.holdStatus?.resolve();
    await machine.holdStatus?.promise;
  });
}

function readHostListsAgain(harness: TeamPageHarness): Promise<void> {
  return act(() =>
    harness.queryClient.refetchQueries({
      predicate: (query) =>
        hostQueryKeys.matchesMethodOnAnyHost(
          query.queryKey,
          "environment.host.list",
        ),
    }),
  );
}

describe("a computer opened by name, placed by the account", () => {
  it.each([
    { silence: "refuses", binding: "personal", pick: PERSONAL },
    { silence: "never answers", binding: "personal", pick: PERSONAL },
    { silence: "refuses", binding: "team", pick: TEAM },
    { silence: "never answers", binding: "team", pick: TEAM },
  ] as const)(
    "opens on its $binding configuration when its machine $silence",
    async ({ silence, binding, pick }) => {
      account.binding = binding;
      if (binding === "team") account.teamMembers = LISTED;
      else account.personalMembers = LISTED;
      if (silence === "refuses") machine.statusFails = true;
      else machine.holdStatus = deferred();
      mountComputer();

      openComputer();

      await opensOn(pick);
    },
  );

  it.each([
    {
      known: "never reported to the account",
      facts: { hasLocalRow: null, lastReportedAt: null },
    },
    { known: "reported its own settings", facts: { hasLocalRow: true } },
  ])(
    "holds a silent computer that $known, and opens it as Local once it answers",
    async ({ facts }) => {
      // The account cannot say Local: its binding reads Personal.
      account.personalMembers = [{ ...LISTED[0], ...facts }];
      machine.settings = "local";
      machine.statusFails = true;
      mountComputer();

      openComputer();

      const tryAgain = await screen.findByRole("button", { name: "Try again" });
      expect(useSettingsHostScopeStore.getState()).toMatchObject({
        pendingHostId: SUBJECT_HOST,
        hostByEnvironment: {},
      });
      machine.statusFails = false;
      fireEvent.click(tryAgain);
      await opensOn(LOCAL);
    },
  );

  it("opens as Local a computer that has said so, whatever the account answers", async () => {
    account.personalMembers = LISTED;
    machine.settings = "local";
    mountComputer();
    // The Hosts list groups it as such.
    await screen.findByText("Still local");

    openComputer();

    await opensOn(LOCAL);
  });

  it.each(["personal", "team"] as const)(
    "holds a computer that said it is Local and then stopped answering, though the account answers %s",
    async (binding) => {
      account.binding = binding;
      if (binding === "team") account.teamMembers = LISTED;
      else account.personalMembers = LISTED;
      machine.settings = "local";
      const harness = mountComputer();
      await screen.findByText("Still local");
      machine.statusFails = true;
      await act(() =>
        harness.queryClient.refetchQueries({
          queryKey: hostQueryKeys.methodScope(
            SUBJECT_HOST,
            "environment.status",
          ),
        }),
      );

      openComputer();

      const tryAgain = await screen.findByRole("button", { name: "Try again" });
      expect(useSettingsHostScopeStore.getState()).toMatchObject({
        pendingHostId: SUBJECT_HOST,
        hostByEnvironment: {},
      });
      machine.statusFails = false;
      fireEvent.click(tryAgain);
      await opensOn(LOCAL);
    },
  );

  it("opens on its team a computer the Hosts list already shows as out of reach", async () => {
    account.binding = "team";
    account.teamMembers = LISTED;
    machine.statusFails = true;
    mountComputer();
    await screen.findByText("Can't reach");

    openComputer();

    await opensOn(TEAM);
  });

  it.each([
    { binding: "personal", pick: PERSONAL },
    { binding: "team", pick: TEAM },
  ] as const)(
    "opens a computer that has just moved to $binding before its machine is back",
    async ({ binding, pick }) => {
      account.binding = binding;
      const moved = [
        { ...LISTED[0], hasLocalRow: false, lastReportedAt: null },
      ];
      if (binding === "team") account.teamMembers = moved;
      else account.personalMembers = moved;
      machine.holdStatus = deferred();
      mountComputer();

      openComputer();
      await opensOn(pick);

      await machineAnswers();
      await opensOn(pick);
    },
  );

  it.each([
    { news: "its machine answers", arrive: machineAnswers },
    {
      news: "the account's next list has heard",
      arrive: (harness: TeamPageHarness) => {
        account.personalMembers = [{ ...LISTED[0], hasLocalRow: true }];
        return readHostListsAgain(harness);
      },
    },
  ])(
    "takes a computer that has just moved back to its own settings off Personal once $news",
    async ({ arrive }) => {
      // The account still answers as before the move.
      account.personalMembers = LISTED;
      machine.settings = "local";
      machine.holdStatus = deferred();
      const harness = mountComputer();
      openComputer();
      await opensOn(PERSONAL);

      await arrive(harness);

      await leavesPersonal();
    },
  );
});
